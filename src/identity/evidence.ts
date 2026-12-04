/**
 * 扫描证据录入、异常分类、检查路线与核对确认。
 *
 * 所有变更返回新的 IdentityState（配合 store 的整笔撤销）；矛盾证据一律保留，
 * 是否合格由 reconcile 依据原始证据硬裁决，异常标记只作可追溯展示。
 */
import { candidateBoxes, reconcile } from './reconcile';
import {
  IdentityAnomaly,
  IdentityConfirmation,
  IdentityState,
  ObservedSlot,
  ScanEvidence,
  ScanOutcome,
  fingerprintOf,
} from './types';

/** 证据序号完全由当前状态推导，保证整笔撤销/导入复演后仍连续且不依赖模块全局。 */
function nextEvidenceSeq(state: IdentityState): number {
  return state.evidence.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
}

function nextAnomalySeq(state: IdentityState): number {
  return state.anomalies.reduce((m, a) => Math.max(m, a.seq), 0) + 1;
}

/** 测试辅助：当前状态下一条证据序号。 */
export function peekNextSeq(state: IdentityState): number {
  return nextEvidenceSeq(state);
}

export interface RecordResult {
  state: IdentityState;
  anomaly: IdentityAnomaly | null;
  walkAdded: number;
}

/**
 * 录入一次扫描返回值。成功读数进入证据后由 reconcile 重算可行匹配，
 * 不直接覆盖另一槽；读失败另列且不排除任何候选。
 */
export function recordScan(state: IdentityState, slotId: string, outcome: ScanOutcome, now: string): RecordResult {
  const slot = state.slots.find((x) => x.slotId === slotId);
  if (!slot) throw new Error(`槽位 ${slotId} 不存在，无法录入扫描`);
  const seq = nextEvidenceSeq(state);
  const ev: ScanEvidence = {
    seq,
    slotId,
    outcome,
    recordedAt: now,
    fingerprint: fingerprintOf(slot),
    planVersion: state.planVersion,
    observationVersion: state.observationVersion,
  };

  let anomaly: IdentityAnomaly | null = null;
  if (outcome.kind === 'success') {
    const planIds = new Set(state.plan?.boxes.map((b) => b.fullId) ?? []);
    const priorSuccess = state.evidence.filter(
      (e) => e.slotId === slotId && e.outcome.kind === 'success',
    ) as ScanEvidence[];
    const conflictingPrior = priorSuccess.find(
      (e) => (e.outcome as { kind: 'success'; fullId: string }).fullId !== outcome.fullId,
    );
    const aSeq = nextAnomalySeq(state);
    const mkAnomaly = (kind: IdentityAnomaly['kind'], message: string): IdentityAnomaly => ({
      id: `AN-${String(aSeq).padStart(3, '0')}`,
      seq,
      slotId,
      kind,
      message,
      fullId: outcome.kind === 'success' ? outcome.fullId : '',
      resolved: false,
    });
    if (!planIds.has(outcome.fullId)) {
      anomaly = mkAnomaly('unknown-identity', `槽 ${slotId} 读到意外身份 ${outcome.fullId}：该完整箱号不在冻结计划内`);
    } else if (conflictingPrior) {
      anomaly = mkAnomaly(
        'evidence-conflict',
        `槽 ${slotId} 新读数 ${outcome.fullId} 与既有读数 ${
          (conflictingPrior.outcome as { kind: 'success'; fullId: string }).fullId
        } 冲突；两条证据均保留，未消解前不能报合格`,
      );
    } else if (!isGeometryCandidate(state, slot, outcome.fullId)) {
      anomaly = mkAnomaly(
        'candidate-conflict',
        `槽 ${slotId} 读数 ${outcome.fullId} 与其几何/标签候选不符（疑似错扫）；证据保留，转异常处理`,
      );
    }
  }

  const walkAdded = Math.abs(slot.checkCoord - state.currentCoord);
  const next: IdentityState = {
    ...state,
    evidence: [...state.evidence, ev],
    anomalies: anomaly ? [...state.anomalies, anomaly] : state.anomalies,
    currentCoord: slot.checkCoord,
    route: [...state.route, { slotId, coord: slot.checkCoord, seq }],
    successCount: state.successCount + (outcome.kind === 'success' ? 1 : 0),
    failureCount: state.failureCount + (outcome.kind === 'read-failed' ? 1 : 0),
  };

  // 新证据若使已确认的唯一映射不再成立，旧确认按 evidence-changed 历史化，不继续显示为有效
  let guarded = next;
  if (next.confirmations.length > 0) {
    const after = reconcile(next);
    const stillUnique =
      after?.status === 'unique' &&
      after.uniqueMapping !== null &&
      next.confirmations.every((c) => after.uniqueMapping!.get(c.slotId) === c.fullId);
    if (!stillUnique) guarded = historicizeConfirmations(next, 'evidence-changed', now);
  }
  return { state: guarded, anomaly, walkAdded };
}

function isGeometryCandidate(state: IdentityState, slot: ObservedSlot, fullId: string): boolean {
  if (!state.plan) return false;
  // 复用 reconcile 的候选边判定，避免两处规则漂移
  return candidateBoxes(slot, state.plan).includes(fullId);
}

/** 累计已走总路程（相邻检查点距离之和）。 */
export function totalWalk(state: IdentityState): number {
  let sum = 0;
  for (let i = 1; i < state.route.length; i++) sum += Math.abs(state.route[i].coord - state.route[i - 1].coord);
  return sum;
}

/** 移动检查员当前点（不产生扫描），用于手动走位与路线回放。 */
export function moveTo(state: IdentityState, coord: number): IdentityState {
  return { ...state, currentCoord: coord };
}

/** 回到起点：记录路线点但不产生扫描。 */
export function returnToStart(state: IdentityState): IdentityState {
  return {
    ...state,
    currentCoord: state.startCoord,
    route: [...state.route, { slotId: null, coord: state.startCoord, seq: null }],
  };
}

/**
 * 仅当 reconcile 给出全局唯一完美匹配且每槽几何合格时，生成槽→箱确认。
 * 确认不移动实物；返回与既有确认合并后的新状态。
 */
export function confirmIdentities(state: IdentityState, now: string): IdentityState {
  const r = reconcile(state);
  if (!r || r.status !== 'unique' || !r.uniqueMapping) {
    throw new Error('只有全局唯一完美匹配且每槽几何合格时才能确认身份对应');
  }
  const confirmations: IdentityConfirmation[] = r.slots.map((slot) => ({
    slotId: slot.slotId,
    fullId: r.uniqueMapping!.get(slot.slotId)!,
    basis: r.uniqueBasis.get(slot.slotId)!,
    planVersion: state.planVersion,
    observationVersion: state.observationVersion,
    confirmedAt: now,
  }));
  return { ...state, confirmations };
}

/** 计划或观测改动：旧确认整组历史化，保留可追溯。 */
export function historicizeConfirmations(
  state: IdentityState,
  reason: 'plan-changed' | 'observation-changed' | 'evidence-changed',
  now: string,
): IdentityState {
  if (state.confirmations.length === 0) return state;
  const history = [
    ...state.history,
    ...state.confirmations.map((c) => ({ ...c, supersededAt: now, reason })),
  ];
  return { ...state, confirmations: [], history };
}

/** 手动消解异常标记；矛盾若仍存在，reconcile 仍会硬性判 anomaly，不能据此报合格。 */
export function resolveAnomaly(state: IdentityState, anomalyId: string): IdentityState {
  return {
    ...state,
    anomalies: state.anomalies.map((a) => (a.id === anomalyId ? { ...a, resolved: true } : a)),
  };
}

/** 取消当前核对会话：清空证据/异常/确认/路线，保留冻结计划与观测槽。 */
export function resetSession(state: IdentityState): IdentityState {
  return {
    ...state,
    evidence: [],
    anomalies: [],
    confirmations: [],
    currentCoord: state.startCoord,
    route: [{ slotId: null, coord: state.startCoord, seq: null }],
    successCount: 0,
    failureCount: 0,
  };
}
