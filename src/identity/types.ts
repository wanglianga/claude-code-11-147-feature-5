/**
 * 装载身份实扫核对领域模型。
 *
 * 四套数据分开持版，互不覆盖：
 *  1. 冻结装载计划（plan）—— 来自基础清单与三维货位，一旦冻结即作为核对基准；
 *  2. 现场观测槽位（observations）—— 独立于计划的手动模拟测量；
 *  3. 扫描证据（evidence）—— 现场扫描器的成功读数 / 明确读失败；
 *  4. 核对确认（confirmations）—— 仅当全局唯一且每槽几何合格才产生，确认不移动实物。
 *
 * 全部几何量为整数；检查坐标为沿检查走道的一维非负数。
 */
import type { IVec3, OrientationKey } from '../types';

/** 位置容差：每轴绝对差上限（|实测-计划| ≤ tol 才允许该候选边）。 */
export type Tolerance = IVec3;

/**
 * 冻结的计划箱身份：完整箱号全局唯一（重复完整箱号在冻结时即拒绝）。
 * 姿态/尺寸/声明位置来自冻结瞬间的基础清单与三维货位。
 */
export interface PlannedBox {
  /** 完整箱号，冻结计划内全局唯一。 */
  fullId: string;
  /** 关联基础清单货物 id（用于证据复用判定与界面回链）。 */
  cargoId: string;
  /** 声明姿态（取自冻结时的摆放）。 */
  orientation: OrientationKey;
  /** 计划姿态下的世界三边。 */
  dims: IVec3;
  /** 声明位置（整数格）。 */
  pos: IVec3;
}

/** 冻结装载计划：一次成型，改动需重新冻结并使旧确认历史化。 */
export interface FrozenPlan {
  frozenAt: string;
  /** 冻结时的货源/草稿版本，用于资格判定。 */
  cargoVersion: number;
  draftVersion: number;
  tolerance: Tolerance;
  boxes: PlannedBox[];
}

/**
 * 现场观测槽位：独立于计划的手动模拟测量。
 * 观测给整数位置、姿态尺寸与可选部分标签；checkCoord 为沿走道的一维非负检查坐标。
 */
export interface ObservedSlot {
  /** 槽位稳定编号（S0、S1…），与计划箱号无关。 */
  slotId: string;
  /** 实测整数位置。 */
  pos: IVec3;
  /** 实测姿态（决定实测尺寸的轴向置换）。 */
  orientation: OrientationKey;
  /** 实测世界三边（姿态尺寸）。 */
  dims: IVec3;
  /** 可选部分标签；按明确前缀规则筛选（候选完整号须以此串为前缀）。null = 无标签。 */
  partialLabel: string | null;
  /** 沿检查走道的一维非负检查坐标。 */
  checkCoord: number;
}

/** 扫描结果取值：成功读到完整身份，或明确读失败。 */
export type ScanOutcome =
  | { kind: 'success'; fullId: string }
  | { kind: 'read-failed' };

/**
 * 一条扫描证据。读失败单列且不排除任何候选；成功读数作为硬约束参与匹配。
 * 同槽重复扫描全部保留，矛盾（读数互相冲突 / 不在当前候选集）转异常而非删除。
 */
export interface ScanEvidence {
  /** 证据序号，按扫描次序递增。 */
  seq: number;
  slotId: string;
  outcome: ScanOutcome;
  recordedAt: string;
  /** 记录时槽位的身份指纹（位置/姿态尺寸/部分标签），用于复用与冲突判定。 */
  fingerprint: SlotFingerprint;
  /** 记录时的计划版本；计划重冻后旧证据按指纹判定能否复用。 */
  planVersion: number;
  observationVersion: number;
}

/** 槽位身份指纹：同槽身份与标签未变才允许复用旧证据。 */
export interface SlotFingerprint {
  pos: IVec3;
  orientation: OrientationKey;
  dims: IVec3;
  partialLabel: string | null;
}

export function fingerprintOf(slot: ObservedSlot): SlotFingerprint {
  return {
    pos: [...slot.pos] as IVec3,
    orientation: slot.orientation,
    dims: [...slot.dims] as IVec3,
    partialLabel: slot.partialLabel,
  };
}

export function sameFingerprint(a: SlotFingerprint, b: SlotFingerprint): boolean {
  return (
    a.pos[0] === b.pos[0] &&
    a.pos[1] === b.pos[1] &&
    a.pos[2] === b.pos[2] &&
    a.orientation === b.orientation &&
    a.dims[0] === b.dims[0] &&
    a.dims[1] === b.dims[1] &&
    a.dims[2] === b.dims[2] &&
    a.partialLabel === b.partialLabel
  );
}

/** 核对异常：意外身份或与旧证据冲突。异常不删除矛盾记录，未消解前不能报合格。 */
export interface IdentityAnomaly {
  id: string;
  seq: number;
  slotId: string;
  kind:
    | 'unknown-identity' // 读到的完整号不属于冻结计划
    | 'candidate-conflict' // 与该槽几何/标签证据不相容（错扫）
    | 'evidence-conflict'; // 与同槽既有成功读数冲突
  message: string;
  /** 触发异常的读数（读失败不会产生异常）。 */
  fullId: string;
  resolved: boolean;
}

/** 一条确认：槽 → 完整箱号。仅当该映射在全局唯一完美匹配中且每槽几何合格时产生。 */
export interface IdentityConfirmation {
  slotId: string;
  fullId: string;
  /** 唯一性依据：是直接扫描锁定，还是其他槽扫描后经全局排除而唯一。 */
  basis: 'scan' | 'global-exclusion';
  /** 产生确认时的计划/观测版本。 */
  planVersion: number;
  observationVersion: number;
  confirmedAt: string;
}

/** 被历史化的旧确认：计划/观测/证据改动后不再有效，但保留可追溯。 */
export interface HistoricalConfirmation extends IdentityConfirmation {
  supersededAt: string;
  reason: 'plan-changed' | 'observation-changed' | 'evidence-changed';
}

/** 检查路线上的一次停留（起点或某槽扫描点）。 */
export interface RoutePoint {
  slotId: string | null; // null = 起点
  coord: number;
  seq: number | null; // 对应扫描证据序号；起点为 null
}

/** 持版的身份核对整体状态，挂在 ProjectState.identity 下。 */
export interface IdentityState {
  plan: FrozenPlan | null;
  /** 计划版本号：每次冻结 +1。 */
  planVersion: number;
  slots: ObservedSlot[];
  /** 观测版本号：槽位增删/测量改动 +1。 */
  observationVersion: number;
  evidence: ScanEvidence[];
  anomalies: IdentityAnomaly[];
  confirmations: IdentityConfirmation[];
  history: HistoricalConfirmation[];
  /** 检查员起点坐标与当前所在坐标（走路费用按相邻检查点距离累计）。 */
  startCoord: number;
  currentCoord: number;
  /** 已走路线（含起点），用于界面回放与导出。 */
  route: RoutePoint[];
  /** 推荐策略：最近的尚有信息货位，或等可能模型下期望剩余最小。 */
  strategy: RecommendStrategy;
  /** 扫描成功/失败计数（失败另列，不排除候选）。 */
  successCount: number;
  failureCount: number;
  /** 现场扫描模拟器（含隐藏真实分配）；与证据/确认分开持版。 */
  simulator: ScanSimulator | null;
}

export type RecommendStrategy = 'nearest-informative' | 'min-expected-remaining';

/**
 * 现场扫描模拟器：持有隐藏真实分配（槽 → 完整箱号的一一对应）。
 * 推荐器与 reconcile 只读取扫描“返回值”（证据），绝不读取 groundTruth。
 */
export interface ScanSimulator {
  /** 隐藏真实分配 slot -> fullId（完美匹配，建立时校验一一对应）。 */
  groundTruth: Record<string, string>;
  /** 手动模拟：下一次对该槽的扫描返回明确读失败（触发后移除标记）。 */
  failNext: string[];
  planVersion: number;
  observationVersion: number;
}

export function emptyIdentityState(): IdentityState {
  return {
    plan: null,
    planVersion: 0,
    slots: [],
    observationVersion: 0,
    evidence: [],
    anomalies: [],
    confirmations: [],
    history: [],
    startCoord: 0,
    currentCoord: 0,
    route: [{ slotId: null, coord: 0, seq: null }],
    strategy: 'nearest-informative',
    successCount: 0,
    failureCount: 0,
    simulator: null,
  };
}

export function isNonNegativeInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0;
}
