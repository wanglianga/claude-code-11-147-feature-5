/**
 * 二分图匹配核心：槽位（左侧）↔ 计划箱完整号（右侧）。
 *
 * 一条候选边表示“该槽在当前全部证据下可能是这只箱”。完美匹配即一一全匹配：
 * 每槽恰好分到一只箱、每箱恰好被一个槽使用，不把不同槽的最近候选重复指到同箱。
 *
 * 全部结果确定性输出：槽与箱均按字典序处理，并列不依赖哈希遍历顺序。
 */

export interface BipartiteGraph {
  slotIds: string[];
  boxIds: string[];
  /** slot -> 候选箱集合。 */
  edges: Map<string, Set<string>>;
}

export interface MaxMatchingResult {
  /** 匹配数。 */
  size: number;
  /** slot -> box。 */
  pairBox: Map<string, string>;
  /** box -> slot。 */
  pairSlot: Map<string, string>;
}

export function buildGraph(slotIds: string[], boxIds: string[], edges: Map<string, Set<string>>): BipartiteGraph {
  const slots = [...slotIds].sort();
  const boxes = [...boxIds].sort();
  const norm = new Map<string, Set<string>>();
  for (const s of slots) norm.set(s, new Set([...(edges.get(s) ?? [])].sort()));
  return { slotIds: slots, boxIds: boxes, edges: norm };
}

/**
 * Kuhn 增广路最大匹配。槽、箱均按序处理，结果确定。
 */
export function maxBipartiteMatching(g: BipartiteGraph): MaxMatchingResult {
  const pairSlot = new Map<string, string>(); // box -> slot
  const pairBox = new Map<string, string>(); // slot -> box

  const tryAugment = (slot: string, seenBox: Set<string>): boolean => {
    for (const box of g.edges.get(slot) ?? []) {
      if (seenBox.has(box)) continue;
      seenBox.add(box);
      const occupant = pairSlot.get(box);
      if (occupant === undefined || tryAugment(occupant, seenBox)) {
        pairSlot.set(box, slot);
        pairBox.set(slot, box);
        return true;
      }
    }
    return false;
  };

  for (const slot of g.slotIds) {
    tryAugment(slot, new Set<string>());
  }
  return { size: pairSlot.size, pairBox, pairSlot };
}

export interface HallDiagnosis {
  /** 没有任何候选边的槽（无箱可配）。 */
  emptySlots: string[];
  /** 最大匹配后仍未分配的槽。 */
  unmatchedSlots: string[];
  /** 未被任何槽使用的箱（相对槽数的多箱/缺槽侧）。 */
  unmatchedBoxes: string[];
  /**
   * Hall 见证：一组不能同时分配的槽 R，其邻箱集合 N(R) 数量不足（|N(R)| < |R|）。
   * 由未匹配槽出发的交替可达集精确求得。
   */
  hallWitness: { slots: string[]; neighborBoxes: string[] } | null;
}

/**
 * 无完美匹配时给出可解释诊断：缺件/多槽，或一组不能同时分配的槽。
 */
export function hallDiagnosis(g: BipartiteGraph): HallDiagnosis {
  const mm = maxBipartiteMatching(g);
  const emptySlots = g.slotIds.filter((s) => (g.edges.get(s)?.size ?? 0) === 0);
  const unmatchedSlots = g.slotIds.filter((s) => !mm.pairBox.has(s));
  const unmatchedBoxes = g.boxIds.filter((b) => !mm.pairSlot.has(b));

  // 交替可达：自未匹配槽起，未匹配边 slot→box，匹配边 box→slot。
  const reachSlots = new Set<string>();
  const reachBoxes = new Set<string>();
  const stackSlots = [...unmatchedSlots];
  while (stackSlots.length) {
    const s = stackSlots.pop()!;
    if (reachSlots.has(s)) continue;
    reachSlots.add(s);
    for (const b of g.edges.get(s) ?? []) {
      if (reachBoxes.has(b)) continue;
      reachBoxes.add(b);
      const occupant = mm.pairSlot.get(b);
      if (occupant !== undefined && !reachSlots.has(occupant)) stackSlots.push(occupant);
    }
  }
  let hallWitness: HallDiagnosis['hallWitness'] = null;
  if (reachSlots.size > 0 && reachBoxes.size < reachSlots.size) {
    hallWitness = {
      slots: [...reachSlots].sort(),
      neighborBoxes: [...reachBoxes].sort(),
    };
  }
  return { emptySlots, unmatchedSlots, unmatchedBoxes, hallWitness };
}

/**
 * 枚举全部完美匹配（一一全匹配）。DFS 回溯，按槽序、箱序确定输出。
 * cap 限制返回数量；truncated=true 表示达到上限后停止（仍可能存在更多）。
 */
export function enumeratePerfectMatchings(
  g: BipartiteGraph,
  cap: number,
): { matchings: Map<string, string>[]; truncated: boolean } {
  const out: Map<string, string>[] = [];
  const usedBox = new Set<string>();
  const cur = new Map<string, string>();
  let truncated = false;

  const dfs = (i: number) => {
    if (truncated) return;
    if (i === g.slotIds.length) {
      if (g.boxIds.length === g.slotIds.length) out.push(new Map(cur));
      if (out.length >= cap) truncated = true;
      return;
    }
    const slot = g.slotIds[i];
    for (const box of g.edges.get(slot) ?? []) {
      if (usedBox.has(box)) continue;
      usedBox.add(box);
      cur.set(slot, box);
      dfs(i + 1);
      cur.delete(slot);
      usedBox.delete(box);
      if (truncated) return;
    }
  };

  if (g.slotIds.length === g.boxIds.length) dfs(0);
  return { matchings: out, truncated };
}

/**
 * 子集 DP 位掩码可处理的实际安全上限。
 * ≤8 完整枚举；9..16 仍用子集 DP 精确求总数与每读数计数；>16 走多项式级降级，不做组合爆炸。
 */
export const EXACT_COUNT_LIMIT = 16;

/**
 * 子集 DP 精确计数完美匹配数（0/1 矩阵积和式）。BigInt 精确，不做浮点近似。
 * 约定槽数与箱数相等，否则完美匹配数为 0。
 */
export function countPerfectMatchings(g: BipartiteGraph): bigint {
  const n = g.slotIds.length;
  if (n !== g.boxIds.length || n === 0) return n === 0 && g.boxIds.length === 0 ? 1n : 0n;
  if (n > EXACT_COUNT_LIMIT) throw new Error(`子集精确计数支持至多 ${EXACT_COUNT_LIMIT} 个未知槽`);
  const boxIndex = new Map<string, number>();
  g.boxIds.forEach((b, i) => boxIndex.set(b, i));
  const adjBits = g.slotIds.map((s) => {
    let bits = 0;
    for (const b of g.edges.get(s) ?? []) bits |= 1 << boxIndex.get(b)!;
    return bits;
  });
  const size = 1 << n;
  const dp = new Array<bigint>(size).fill(0n);
  dp[0] = 1n;
  for (let i = 0; i < n; i++) {
    // 只处理已用箱数恰为 i 的掩码（即准备给第 i 个槽选箱）
    for (let mask = 0; mask < size; mask++) {
      if (popCount(mask) !== i) continue;
      const base = dp[mask];
      if (base === 0n) continue;
      let avail = adjBits[i] & ~mask;
      while (avail) {
        const bit = avail & -avail;
        dp[mask | bit] += base;
        avail ^= bit;
      }
    }
  }
  return dp[size - 1];
}

function popCount(x: number): number {
  let n = x;
  let c = 0;
  while (n) {
    n &= n - 1;
    c++;
  }
  return c;
}

/**
 * 每槽每可能读数（候选箱）对应的完美匹配数：强制该槽→该箱后，对剩余图计数。
 * 只统计当前边；非候选读数为 0（界面据此把意外读数转异常）。
 */
/** 精确计数；超过位掩码上限返回 null（调用方降级为最大匹配/限量枚举，不得崩溃）。 */
export function safeCountPerfectMatchings(g: BipartiteGraph): bigint | null {
  if (g.slotIds.length > EXACT_COUNT_LIMIT) return null;
  return countPerfectMatchings(g);
}

export function countBySlotReading(g: BipartiteGraph): Map<string, Map<string, bigint>> {
  const result = new Map<string, Map<string, bigint>>();
  for (const slot of g.slotIds) {
    const per = new Map<string, bigint>();
    for (const box of g.edges.get(slot) ?? []) {
      const reduced = removeSlotBox(g, slot, box);
      per.set(box, countPerfectMatchings(reduced));
    }
    result.set(slot, per);
  }
  return result;
}

/** 返回删去指定槽与箱后的子图（强制 slot→box 后的剩余分配问题）。 */
export function removeSlotBox(g: BipartiteGraph, slot: string, box: string): BipartiteGraph {
  const slotIds = g.slotIds.filter((s) => s !== slot);
  const boxIds = g.boxIds.filter((b) => b !== box);
  const edges = new Map<string, Set<string>>();
  for (const s of slotIds) {
    edges.set(
      s,
      new Set([...(g.edges.get(s) ?? [])].filter((b) => b !== box)),
    );
  }
  return buildGraph(slotIds, boxIds, edges);
}

/**
 * 施加固定指派（成功扫描证据）：每条固定边必须存在，否则返回 null（调用方转异常）。
 * 固定槽/箱移出未知问题，返回剩余二分图。
 */
export function reduceByFixed(
  g: BipartiteGraph,
  fixed: Map<string, string>,
): BipartiteGraph | null {
  const fixedSlots = new Set<string>();
  const fixedBoxes = new Set<string>();
  for (const [slot, box] of fixed) {
    if (!g.edges.get(slot)?.has(box)) return null;
    if (fixedBoxes.has(box)) return null; // 两只槽被指到同箱：硬冲突
    fixedSlots.add(slot);
    fixedBoxes.add(box);
  }
  const slotIds = g.slotIds.filter((s) => !fixedSlots.has(s));
  const boxIds = g.boxIds.filter((b) => !fixedBoxes.has(b));
  const edges = new Map<string, Set<string>>();
  for (const s of slotIds) {
    edges.set(
      s,
      new Set([...(g.edges.get(s) ?? [])].filter((b) => !fixedBoxes.has(b))),
    );
  }
  return buildGraph(slotIds, boxIds, edges);
}
