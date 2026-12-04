/**
 * 导出与逐条复演。
 *
 * 导出包含：原冻结计划、现场观测、扫描次序/读数、检查路线、核对确认与匹配证明。
 * 读入端不信任任何合格结论：由计划+观测重建状态，再把证据逐条经 recordScan 复演，
 * 重新生成候选变化、异常与匹配状态，覆盖重复箱号、错扫、读失败、无完美匹配、取消、刷新。
 */
import { recordScan, resetSession, totalWalk } from './evidence';
import { buildCandidateGraph, reconcile, ReconcileResult } from './reconcile';
import {
  emptyIdentityState,
  FrozenPlan,
  IdentityState,
  isNonNegativeInt,
  ObservedSlot,
  ScanEvidence,
  ScanOutcome,
} from './types';
import { isInt, isOrientationKey, IVec3, OrientationKey } from '../types';

export const IDENTITY_FORMAT = 'load3d-identity';
export const IDENTITY_FORMAT_VERSION = 1;

export class ReplayError extends Error {}

export interface MatchingProof {
  status: ReconcileResult['status'];
  /** BigInt 序列化为字符串；大规模不精确时为 null（countExact=false）。 */
  totalMatchings: string | null;
  countExact: boolean;
  truncated: boolean;
  enumerated: Record<string, string>[] | null;
  perSlot: {
    slotId: string;
    geometryCandidates: string[];
    feasibleBoxes: string[];
    excludedByGlobal: string[];
    matchCounts: Record<string, string>;
    forcedBox: string | null;
    forcedBasis: 'scan' | 'global-exclusion' | null;
  }[];
  uniqueMapping: Record<string, string> | null;
  diagnosis: ReconcileResult['diagnosis'];
}

export function buildMatchingProof(r: ReconcileResult): MatchingProof {
  return {
    status: r.status,
    totalMatchings: r.totalMatchings === null ? null : r.totalMatchings.toString(),
    countExact: r.countExact,
    truncated: r.truncated,
    enumerated: r.enumerated ? r.enumerated.map((m) => Object.fromEntries(m)) : null,
    perSlot: [...r.perSlot.values()].map((d) => ({
      slotId: d.slotId,
      geometryCandidates: d.geometryCandidates,
      feasibleBoxes: d.feasibleBoxes,
      excludedByGlobal: d.excludedByGlobal,
      matchCounts: Object.fromEntries([...d.matchCounts].map(([k, v]) => [k, v.toString()])),
      forcedBox: d.forcedBox,
      forcedBasis: d.forcedBasis,
    })),
    uniqueMapping: r.uniqueMapping ? Object.fromEntries(r.uniqueMapping) : null,
    diagnosis: r.diagnosis,
  };
}

export interface IdentityExport {
  format: string;
  formatVersion: number;
  exportedAt: string;
  plan: FrozenPlan;
  startCoord: number;
  strategy: IdentityState['strategy'];
  slots: ObservedSlot[];
  scans: { seq: number; slotId: string; outcome: ScanOutcome; recordedAt: string }[];
  route: IdentityState['route'];
  totalWalk: number;
  confirmations: IdentityState['confirmations'];
  proof: MatchingProof | null;
}

export function exportIdentityJSON(state: IdentityState, now: string): string {
  const r = reconcile(state);
  const data: IdentityExport = {
    format: IDENTITY_FORMAT,
    formatVersion: IDENTITY_FORMAT_VERSION,
    exportedAt: now,
    plan: state.plan!,
    startCoord: state.startCoord,
    strategy: state.strategy,
    slots: state.slots,
    scans: state.evidence.map((e) => ({ seq: e.seq, slotId: e.slotId, outcome: e.outcome, recordedAt: e.recordedAt })),
    route: state.route,
    totalWalk: totalWalk(state),
    confirmations: state.confirmations,
    proof: r ? buildMatchingProof(r) : null,
  };
  return JSON.stringify(data, null, 2);
}

// ---------- 解析与校验（读入端） ----------

function parseVec3(raw: unknown, label: string, nonNegative: boolean): IVec3 {
  if (!Array.isArray(raw) || raw.length !== 3 || !raw.every(nonNegative ? isNonNegativeInt : isInt)) {
    throw new ReplayError(`${label} 必须是三个${nonNegative ? '非负' : ''}整数`);
  }
  return [...raw] as IVec3;
}

function parsePlan(raw: unknown): FrozenPlan {
  if (typeof raw !== 'object' || raw === null) throw new ReplayError('plan 不是对象');
  const p = raw as Record<string, unknown>;
  if (!Array.isArray(p.boxes) || p.boxes.length === 0) throw new ReplayError('plan.boxes 为空');
  const seen = new Set<string>();
  const boxes = p.boxes.map((b0, i) => {
    if (typeof b0 !== 'object' || b0 === null) throw new ReplayError(`plan.boxes[${i}] 不是对象`);
    const b = b0 as Record<string, unknown>;
    if (typeof b.fullId !== 'string' || !b.fullId.trim()) throw new ReplayError(`plan.boxes[${i}] 缺完整箱号`);
    if (seen.has(b.fullId)) throw new ReplayError(`重复完整箱号：${b.fullId}（完整箱号必须全局唯一）`);
    seen.add(b.fullId);
    if (typeof b.cargoId !== 'string') throw new ReplayError(`计划箱 ${b.fullId} 缺 cargoId`);
    if (!isOrientationKey(b.orientation)) throw new ReplayError(`计划箱 ${b.fullId} 姿态非法`);
    return {
      fullId: b.fullId,
      cargoId: b.cargoId,
      orientation: b.orientation as OrientationKey,
      dims: parseVec3(b.dims, `计划箱 ${b.fullId} 的 dims`, false),
      pos: parseVec3(b.pos, `计划箱 ${b.fullId} 的 pos`, true),
    };
  });
  return {
    frozenAt: typeof p.frozenAt === 'string' ? p.frozenAt : '',
    cargoVersion: isInt(p.cargoVersion) ? p.cargoVersion : 0,
    draftVersion: isInt(p.draftVersion) ? p.draftVersion : 0,
    tolerance: parseVec3(p.tolerance, 'tolerance', true),
    boxes,
  };
}

function parseSlots(raw: unknown): ObservedSlot[] {
  if (!Array.isArray(raw)) throw new ReplayError('slots 必须是数组');
  const ids = new Set<string>();
  return raw.map((s0, i) => {
    if (typeof s0 !== 'object' || s0 === null) throw new ReplayError(`slots[${i}] 不是对象`);
    const s = s0 as Record<string, unknown>;
    if (typeof s.slotId !== 'string' || !s.slotId.trim()) throw new ReplayError(`slots[${i}] 缺 slotId`);
    if (ids.has(s.slotId)) throw new ReplayError(`槽位编号重复：${s.slotId}`);
    ids.add(s.slotId);
    if (!isOrientationKey(s.orientation)) throw new ReplayError(`槽 ${s.slotId} 姿态非法`);
    if (s.partialLabel !== null && typeof s.partialLabel !== 'string')
      throw new ReplayError(`槽 ${s.slotId} 的 partialLabel 必须为字符串或 null`);
    if (!isNonNegativeInt(s.checkCoord)) throw new ReplayError(`槽 ${s.slotId} 的 checkCoord 必须为非负整数`);
    return {
      slotId: s.slotId,
      pos: parseVec3(s.pos, `槽 ${s.slotId} 的 pos`, true),
      orientation: s.orientation as OrientationKey,
      dims: parseVec3(s.dims, `槽 ${s.slotId} 的 dims`, false),
      partialLabel: s.partialLabel as string | null,
      checkCoord: s.checkCoord,
    };
  });
}

function parseOutcome(raw: unknown, seq: number): ScanOutcome {
  if (typeof raw !== 'object' || raw === null) throw new ReplayError(`第 ${seq} 条扫描结果不是对象`);
  const o = raw as Record<string, unknown>;
  if (o.kind === 'read-failed') return { kind: 'read-failed' };
  if (o.kind === 'success') {
    if (typeof o.fullId !== 'string' || !o.fullId.trim()) throw new ReplayError(`第 ${seq} 条成功扫描缺 fullId`);
    return { kind: 'success', fullId: o.fullId };
  }
  throw new ReplayError(`第 ${seq} 条扫描结果 kind 非法`);
}

export interface ReplayStep {
  seq: number;
  slotId: string;
  outcome: ScanOutcome;
  /** 该条证据录入后，每槽候选箱快照与总体状态。 */
  candidatesAfter: Record<string, string[]>;
  statusAfter: ReconcileResult['status'] | 'no-plan';
  anomalyAfter: string | null;
}

export interface ReplayResult {
  state: IdentityState;
  steps: ReplayStep[];
  final: ReconcileResult | null;
}

/**
 * 逐条复演：忽略文件中的 proof/合格标签，只信计划、观测与原始扫描读数，
 * 由 recordScan 重新生成证据序号、异常、路线与计数，再由 reconcile 重算匹配。
 */
export function replayIdentityJSON(text: string): ReplayResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ReplayError(`JSON 解析失败：${(e as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null) throw new ReplayError('内容不是 JSON 对象');
  const root = raw as Record<string, unknown>;
  if (root.format !== IDENTITY_FORMAT) throw new ReplayError(`format 不是 ${IDENTITY_FORMAT}`);
  if (root.formatVersion !== IDENTITY_FORMAT_VERSION)
    throw new ReplayError(`不支持的 formatVersion：${String(root.formatVersion)}`);

  const plan = parsePlan(root.plan);
  const slots = parseSlots(root.slots);
  if (!Array.isArray(root.scans)) throw new ReplayError('scans 必须是数组');

  const state0 = emptyIdentityState();
  state0.plan = plan;
  state0.planVersion = 1;
  state0.slots = slots;
  state0.observationVersion = 1;
  state0.startCoord = isNonNegativeInt(root.startCoord) ? root.startCoord : 0;
  state0.currentCoord = state0.startCoord;
  state0.route = [{ slotId: null, coord: state0.startCoord, seq: null }];
  state0.strategy = root.strategy === 'min-expected-remaining' ? 'min-expected-remaining' : 'nearest-informative';

  const slotIds = new Set(slots.map((s) => s.slotId));
  const orderedScans = [...(root.scans as Record<string, unknown>[])]
    .map((s, i) => ({ raw: s, order: isInt(s.seq) ? (s.seq as number) : i + 1 }))
    .sort((a, b) => a.order - b.order);

  let state = state0;
  const steps: ReplayStep[] = [];
  for (const item of orderedScans) {
    const s = item.raw;
    if (typeof s.slotId !== 'string' || !slotIds.has(s.slotId))
      throw new ReplayError(`第 ${item.order} 条扫描引用不存在的槽位 ${String(s.slotId)}`);
    const outcome = parseOutcome(s.outcome, item.order);
    const rec = recordScan(state, s.slotId, outcome, typeof s.recordedAt === 'string' ? s.recordedAt : '');
    state = rec.state;
    const rAfter = reconcile(state);
    const gAfter = rAfter ? rAfter.graph : buildCandidateGraph(plan, slots);
    const candidatesAfter: Record<string, string[]> = {};
    for (const slot of slots) candidatesAfter[slot.slotId] = [...(gAfter.edges.get(slot.slotId) ?? [])];
    steps.push({
      seq: rec.state.evidence[rec.state.evidence.length - 1].seq,
      slotId: s.slotId,
      outcome,
      candidatesAfter,
      statusAfter: rAfter ? rAfter.status : 'no-plan',
      anomalyAfter: rec.anomaly ? rec.anomaly.id : null,
    });
  }

  return { state, steps, final: reconcile(state) };
}

/** 取消会话复演：清证据后状态应回到仅有计划+观测的初始核对态。 */
export function replayCancellation(state: IdentityState): IdentityState {
  return resetSession(state);
}

/** 仅供测试与复演使用的证据类型再导出。 */
export type { ScanEvidence };
