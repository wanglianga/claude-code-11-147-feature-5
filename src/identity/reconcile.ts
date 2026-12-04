/**
 * 核对推导：由冻结计划、现场观测与全部扫描证据，重算当前可行的一一匹配。
 *
 * 候选边只来自几何（姿态/尺寸相符 + 每轴位置容差）与明确前缀标签，
 * 不按“离得近”就近指派，也不允许不同槽重复使用同一只箱。
 * 计数只基于当前全部证据：成功读数是硬约束，读失败不排除任何候选。
 */
import {
  BipartiteGraph,
  buildGraph,
  countBySlotReading,
  enumeratePerfectMatchings,
  EXACT_COUNT_LIMIT,
  hallDiagnosis,
  HallDiagnosis,
  maxBipartiteMatching,
  reduceByFixed,
  removeSlotBox,
  safeCountPerfectMatchings,
} from './matching';
import {
  FrozenPlan,
  IdentityAnomaly,
  IdentityState,
  ObservedSlot,
  PlannedBox,
  ScanEvidence,
  sameFingerprint,
  SlotFingerprint,
} from './types';

/** 未知槽完整枚举上限：≤8 时给出全部完美匹配，否则只给精确计数。 */
export const ENUMERATE_LIMIT = 8;

export type ReconcileStatus =
  | 'no-plan' // 尚未冻结计划或无观测槽
  | 'anomaly' // 存在未消解异常，不能报合格
  | 'no-perfect-match' // 候选图不完美：缺件/多槽或一组槽不能同时分配
  | 'unique' // 全局唯一完美匹配，可逐槽确认
  | 'ambiguous'; // 多个完美匹配：身份待核，不任选首个贴合格

export interface SlotDerivation {
  slotId: string;
  /** 几何 + 前缀标签生成的原始候选箱（证据介入前）。 */
  geometryCandidates: string[];
  /** 同槽成功读数锁定的箱（多条一致才非 null）。 */
  fixedBox: string | null;
  /** 在当前全部证据下仍可行（出现在至少一个完美匹配中）的箱。 */
  feasibleBoxes: string[];
  /** 被其他槽扫描证据经全局排除而剔除的箱（展开唯一性依据用）。 */
  excludedByGlobal: string[];
  /** 每个可能读数对应的完美匹配数（精确 BigInt；非候选读数为 0，不列入）。 */
  matchCounts: Map<string, bigint>;
  /** 证据下唯一可配的箱；null = 仍待核。 */
  forcedBox: string | null;
  forcedBasis: 'scan' | 'global-exclusion' | null;
  /** 该槽证据已过期（槽位身份/标签变化），不参与当前约束，但记录保留。 */
  staleEvidence: ScanEvidence[];
}

export interface ReconcileResult {
  status: ReconcileStatus;
  plan: FrozenPlan;
  slots: ObservedSlot[];
  /** 原始候选图（几何 + 前缀，未施加扫描证据）。 */
  graph: BipartiteGraph;
  /** 施加成功读数固定约束后的未知二分图。 */
  feasibleGraph: BipartiteGraph;
  /** 固定指派 slot -> box（同槽读数一致且边仍存在）。 */
  fixed: Map<string, string>;
  /** 可行完美匹配总数（精确）；超过精确计数上限无法精确时为 null。 */
  totalMatchings: bigint | null;
  /** 总数与每读数计数是否精确（false = 大规模降级，仅给唯一/待核判定）。 */
  countExact: boolean;
  /** ≤8 未知槽时的全部完美匹配（含固定部分的完整 slot→box）；否则为 null。 */
  enumerated: Map<string, string>[] | null;
  truncated: boolean;
  perSlot: Map<string, SlotDerivation>;
  diagnosis: HallDiagnosis | null;
  unresolvedAnomalies: IdentityAnomaly[];
  staleEvidence: ScanEvidence[];
  /** status=unique 时的全局唯一映射；否则 null。 */
  uniqueMapping: Map<string, string> | null;
  /** 唯一映射中每槽的确认依据。 */
  uniqueBasis: Map<string, 'scan' | 'global-exclusion'>;
}

function withinTolerance(slot: ObservedSlot, box: PlannedBox, tol: readonly number[]): boolean {
  // 位置容差：每轴绝对差上限
  for (let k = 0; k < 3; k++) {
    if (Math.abs(slot.pos[k] - box.pos[k]) > tol[k]) return false;
  }
  // 姿态与姿态尺寸均须相符
  if (slot.orientation !== box.orientation) return false;
  for (let k = 0; k < 3; k++) if (slot.dims[k] !== box.dims[k]) return false;
  return true;
}

function prefixMatches(label: string | null, fullId: string): boolean {
  return label === null || label === '' || fullId.startsWith(label);
}

/** 几何 + 前缀候选边。 */
export function candidateBoxes(slot: ObservedSlot, plan: FrozenPlan): string[] {
  const out: string[] = [];
  for (const box of plan.boxes) {
    if (!withinTolerance(slot, box, plan.tolerance)) continue;
    if (!prefixMatches(slot.partialLabel, box.fullId)) continue;
    out.push(box.fullId);
  }
  return out.sort();
}

export function buildCandidateGraph(plan: FrozenPlan, slots: ObservedSlot[]): BipartiteGraph {
  const boxIds = plan.boxes.map((b) => b.fullId);
  const edges = new Map<string, Set<string>>();
  for (const s of slots) edges.set(s.slotId, new Set(candidateBoxes(s, plan)));
  return buildGraph(
    slots.map((s) => s.slotId),
    boxIds,
    edges,
  );
}

interface ApplicableEvidence {
  fixed: Map<string, string>;
  /** slot -> 与其成功读数不一致的读数（冲突），保留并转异常状态。 */
  conflicts: { slotId: string; readings: string[] }[];
  /** 固定边在当前候选图中已不存在（错扫或计划/观测变化）。 */
  brokenEdges: { slotId: string; fullId: string }[];
  stale: ScanEvidence[];
}

/**
 * 逐条核对证据可复用性：同槽身份指纹未变且箱号仍在计划内才复用；
 * 读失败始终保留但不构成约束。矛盾记录不删除，交给异常状态处理。
 */
function applyEvidence(state: IdentityState, graph: BipartiteGraph, slots: ObservedSlot[]): ApplicableEvidence {
  const slotById = new Map(slots.map((s) => [s.slotId, s]));
  const planBoxIds = new Set(graph.boxIds);
  const successBySlot = new Map<string, ScanEvidence[]>();
  const stale: ScanEvidence[] = [];

  for (const ev of state.evidence) {
    if (ev.outcome.kind !== 'success') {
      // 读失败：槽位仍存在即保留为失败记录；槽位已删除则归入过期列表
      if (!slotById.has(ev.slotId)) stale.push(ev);
      continue;
    }
    const slot = slotById.get(ev.slotId);
    if (!slot || !sameFingerprint(ev.fingerprint, fingerprint(slot))) {
      stale.push(ev);
      continue;
    }
    const arr = successBySlot.get(ev.slotId) ?? [];
    arr.push(ev);
    successBySlot.set(ev.slotId, arr);
  }

  const fixed = new Map<string, string>();
  const conflicts: ApplicableEvidence['conflicts'] = [];
  const brokenEdges: ApplicableEvidence['brokenEdges'] = [];
  for (const [slotId, evs] of successBySlot) {
    const readings = [...new Set(evs.map((e) => (e.outcome as { kind: 'success'; fullId: string }).fullId))].sort();
    if (readings.length > 1) {
      conflicts.push({ slotId, readings });
      continue;
    }
    const fullId = readings[0];
    if (!planBoxIds.has(fullId) || !graph.edges.get(slotId)?.has(fullId)) {
      brokenEdges.push({ slotId, fullId });
      continue;
    }
    fixed.set(slotId, fullId);
  }
  return { fixed, conflicts, brokenEdges, stale };
}

function fingerprint(slot: ObservedSlot): SlotFingerprint {
  return {
    pos: [...slot.pos] as [number, number, number],
    orientation: slot.orientation,
    dims: [...slot.dims] as [number, number, number],
    partialLabel: slot.partialLabel,
  };
}

/** 核对主入口：纯函数，只依赖当前状态，不触碰隐藏真实分配。 */
export function reconcile(state: IdentityState): ReconcileResult | null {
  const plan = state.plan;
  if (!plan || state.slots.length === 0) return null;
  const slots = [...state.slots].sort((a, b) => a.slotId.localeCompare(b.slotId, undefined, { numeric: true }));
  const graph = buildCandidateGraph(plan, slots);
  const applicable = applyEvidence(state, graph, slots);
  // 过期证据（槽位身份/标签已变）关联的异常不再阻塞核对，但异常记录仍保留在状态中可追溯
  const staleSeqs = new Set(applicable.stale.map((e) => e.seq));
  const unresolvedAnomalies = state.anomalies.filter((a) => !a.resolved && !staleSeqs.has(a.seq));

  const base: Omit<ReconcileResult, 'status' | 'feasibleGraph' | 'totalMatchings' | 'enumerated' | 'truncated' | 'perSlot' | 'diagnosis' | 'uniqueMapping' | 'uniqueBasis'> = {
    plan,
    slots,
    graph,
    fixed: applicable.fixed,
    staleEvidence: applicable.stale,
    unresolvedAnomalies,
    countExact: true,
  };

  const failResult = (
    status: ReconcileStatus,
    feasibleGraph: BipartiteGraph,
    diagnosis: HallDiagnosis | null,
  ): ReconcileResult => ({
    ...base,
    status,
    feasibleGraph,
    totalMatchings: 0n,
    countExact: true,
    enumerated: null,
    truncated: false,
    perSlot: buildPerSlot(graph, applicable.fixed, new Map()),
    diagnosis,
    uniqueMapping: null,
    uniqueBasis: new Map(),
  });

  // 异常优先：未消解矛盾前不报合格
  if (unresolvedAnomalies.length > 0 || applicable.conflicts.length > 0 || applicable.brokenEdges.length > 0) {
    const feasibleGraph = reduceByFixed(graph, applicable.fixed) ?? graph;
    return failResult('anomaly', feasibleGraph, hallDiagnosis(feasibleGraph));
  }

  const reduced = reduceByFixed(graph, applicable.fixed);
  if (!reduced) return failResult('anomaly', graph, hallDiagnosis(graph));

  const exactTotal = safeCountPerfectMatchings(reduced);
  if (exactTotal === 0n) {
    return failResult('no-perfect-match', reduced, hallDiagnosis(reduced));
  }

  const unknownCount = reduced.slotIds.length;

  // 大规模降级（未知槽 >31）：不做精确积和式，改用最大匹配 + 限量枚举判唯一/待核
  if (exactTotal === null) {
    return degradedResult(graph, reduced, applicable.fixed, base);
  }

  const totalMatchings = exactTotal;
  let enumerated: Map<string, string>[] | null = null;
  let truncated = false;
  if (unknownCount <= ENUMERATE_LIMIT) {
    const en = enumeratePerfectMatchings(reduced, 50000);
    enumerated = en.matchings.map((m) => withFixed(m, applicable.fixed));
    truncated = en.truncated;
  }

  const countsBySlot = countBySlotReading(reduced);
  const perSlot = buildPerSlot(graph, applicable.fixed, countsBySlot);

  let uniqueMapping: Map<string, string> | null = null;
  const uniqueBasis = new Map<string, 'scan' | 'global-exclusion'>();
  let status: ReconcileStatus = 'ambiguous';
  if (totalMatchings === 1n) {
    status = 'unique';
    uniqueMapping = new Map();
    for (const [s, b] of applicable.fixed) {
      uniqueMapping.set(s, b);
      uniqueBasis.set(s, 'scan');
    }
    for (const s of reduced.slotIds) {
      const forced = perSlot.get(s)!.forcedBox!;
      uniqueMapping.set(s, forced);
      uniqueBasis.set(s, 'global-exclusion');
    }
  }

  return {
    ...base,
    status,
    feasibleGraph: reduced,
    totalMatchings,
    countExact: true,
    enumerated,
    truncated,
    perSlot,
    diagnosis: null,
    uniqueMapping,
    uniqueBasis,
  };
}

/**
 * 大规模降级结果：Kuhn 最大匹配确认是否存在完美匹配；限量枚举 2 个判定唯一/待核；
 * 每槽可行箱用“强制指派后子图是否仍有完美匹配”判定（不依赖位掩码）。
 * 总数不精确时 totalMatchings=null，界面明示仅给唯一/待核结论。
 */
function degradedResult(
  graph: BipartiteGraph,
  reduced: BipartiteGraph,
  fixed: Map<string, string>,
  base: Omit<
    ReconcileResult,
    'status' | 'feasibleGraph' | 'totalMatchings' | 'countExact' | 'enumerated' | 'truncated' | 'perSlot' | 'diagnosis' | 'uniqueMapping' | 'uniqueBasis'
  >,
): ReconcileResult {
  const n = reduced.slotIds.length;
  const mm = maxBipartiteMatching(reduced);
  if (mm.size !== n || reduced.boxIds.length !== n) {
    return {
      ...base,
      status: 'no-perfect-match',
      feasibleGraph: reduced,
      totalMatchings: 0n,
      countExact: true,
      enumerated: null,
      truncated: false,
      perSlot: buildPerSlot(graph, fixed, new Map()),
      diagnosis: hallDiagnosis(reduced),
      uniqueMapping: null,
      uniqueBasis: new Map(),
    };
  }
  // 限量枚举 2 个：只找到 1 个即唯一（DFS 找到第二个前停止，开销有界）
  const en = enumeratePerfectMatchings(reduced, 2);
  const unique = en.matchings.length === 1 && !en.truncated;
  const perSlot = buildPerSlot(graph, fixed, feasibleCountsDegraded(reduced));

  let uniqueMapping: Map<string, string> | null = null;
  const uniqueBasis = new Map<string, 'scan' | 'global-exclusion'>();
  if (unique) {
    uniqueMapping = withFixed(en.matchings[0], fixed);
    for (const s of fixed.keys()) uniqueBasis.set(s, 'scan');
    for (const s of reduced.slotIds) uniqueBasis.set(s, 'global-exclusion');
  }
  return {
    ...base,
    status: unique ? 'unique' : 'ambiguous',
    feasibleGraph: reduced,
    totalMatchings: null,
    countExact: false,
    enumerated: null,
    truncated: true,
    perSlot,
    diagnosis: null,
    uniqueMapping,
    uniqueBasis,
  };
}

/** 降级模式的每槽可行箱：强制 slot→box 后子图仍有完美匹配者才可行（计数不给精确值）。 */
function feasibleCountsDegraded(reduced: BipartiteGraph): Map<string, Map<string, bigint>> {
  const result = new Map<string, Map<string, bigint>>();
  for (const slot of reduced.slotIds) {
    const per = new Map<string, bigint>();
    for (const box of reduced.edges.get(slot) ?? []) {
      const child = removeSlotBox(reduced, slot, box);
      const m = maxBipartiteMatching(child);
      if (m.size === child.slotIds.length && child.slotIds.length === child.boxIds.length) per.set(box, 1n);
    }
    result.set(slot, per);
  }
  return result;
}

export { EXACT_COUNT_LIMIT };

function withFixed(m: Map<string, string>, fixed: Map<string, string>): Map<string, string> {
  const out = new Map(m);
  for (const [s, b] of fixed) out.set(s, b);
  return out;
}

function buildPerSlot(
  graph: BipartiteGraph,
  fixed: Map<string, string>,
  countsBySlot: Map<string, Map<string, bigint>>,
): Map<string, SlotDerivation> {
  const perSlot = new Map<string, SlotDerivation>();
  for (const slotId of graph.slotIds) {
    const geometryCandidates = [...(graph.edges.get(slotId) ?? [])].sort();
    const fixedBox = fixed.get(slotId) ?? null;
    const counts = countsBySlot.get(slotId) ?? new Map<string, bigint>();
    // 未知槽：在至少一个完美匹配中出现的箱才可行；其余几何候选即被全局约束排除
    const feasibleBoxes = [...counts.keys()].filter((b) => counts.get(b)! > 0n).sort();
    const feasibleSet = new Set(feasibleBoxes);
    const excludedByGlobal =
      fixedBox !== null
        ? geometryCandidates.filter((b) => b !== fixedBox)
        : geometryCandidates.filter((b) => !feasibleSet.has(b));
    let forcedBox: string | null = null;
    let forcedBasis: SlotDerivation['forcedBasis'] = null;
    if (fixedBox !== null) {
      forcedBox = fixedBox;
      forcedBasis = 'scan';
    } else if (feasibleBoxes.length === 1) {
      forcedBox = feasibleBoxes[0];
      forcedBasis = 'global-exclusion';
    }
    perSlot.set(slotId, {
      slotId,
      geometryCandidates,
      fixedBox,
      feasibleBoxes: fixedBox !== null ? [fixedBox] : feasibleBoxes,
      excludedByGlobal,
      matchCounts: counts,
      forcedBox,
      forcedBasis,
      staleEvidence: [],
    });
  }
  return perSlot;
}
