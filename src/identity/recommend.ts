/**
 * 下一步扫描推荐。两种开发者可选策略，只输出所选策略的唯一建议及其并列依据，
 * 不向检查员暴露内部可选算法族；推荐器只接收 ReconcileResult（当前证据下的可行图），
 * 绝不接触模拟器的隐藏真实分配。
 *
 * 策略 A nearest-informative：在仍有信息（可行候选 >1）的槽中，选距当前点最近者，
 *           平局按槽号自然序。
 * 策略 B min-expected-remaining：在“全部可行完美匹配等可能”模型下，用 Bellman 递归
 *           精确计算每槽的期望剩余扫描数（含本次），取最小；平局按本次路程、再按槽号。
 *           未知槽 ≤8（完整枚举区间）时递归精确；>8 时退化为一步展望（界面注明）。
 *
 * 读失败不改变可行图，期望模型只对成功读数的可能取值按匹配数加权（无给定失败率）。
 */
import {
  BipartiteGraph,
  countPerfectMatchings,
  removeSlotBox,
  safeCountPerfectMatchings,
} from './matching';
import { RecommendStrategy } from './types';
import { ReconcileResult } from './reconcile';

export interface Recommendation {
  slotId: string;
  /** 本槽到当前点的走路费用 |coord-current|。 */
  walkCost: number;
  /** 选本槽后，定位全部身份所需的期望扫描数（含本次）；最近策略不计算，为 NaN。 */
  expectedScans: number;
  /** 跟随最优策略的期望总行路（含本次）；最近策略不计算，为 NaN。 */
  expectedWalk: number;
  /** 并列依据说明（确定性裁决链）。 */
  rationale: string;
  exact: boolean;
}

export interface RecommendContext {
  currentCoord: number;
  coordOf: (slotId: string) => number;
  strategy: RecommendStrategy;
}

const natCmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const round4 = (x: number) => Math.round(x * 10000) / 10000;

/** 仍有信息的槽：可行候选多于 1（已被证据/全局排除锁定的槽不再推荐）。 */
export function informativeSlots(r: ReconcileResult): string[] {
  const out: string[] = [];
  for (const [slotId, d] of r.perSlot) {
    if (d.forcedBox === null && d.feasibleBoxes.length > 1) out.push(slotId);
  }
  return out.sort(natCmp);
}

/** 评估全部尚有信息货位（含未选中者，界面据此展开对照）。 */
export function evaluateChoices(r: ReconcileResult, ctx: RecommendContext): Recommendation[] {
  const open = informativeSlots(r);
  if (open.length === 0) return [];
  if (ctx.strategy === 'nearest-informative') {
    return open
      .map((slotId) => {
        const d = Math.abs(ctx.coordOf(slotId) - ctx.currentCoord);
        return {
          slotId,
          walkCost: d,
          expectedScans: NaN,
          expectedWalk: NaN,
          rationale: `最近的尚有信息货位：距当前点 ${d}，平局按槽号序裁决。`,
          exact: true,
        };
      })
      .sort((a, b) => a.walkCost - b.walkCost || natCmp(a.slotId, b.slotId));
  }
  return minExpectedChoices(r, ctx, open).sort(
    (a, b) =>
      a.expectedScans - b.expectedScans ||
      a.walkCost - b.walkCost ||
      natCmp(a.slotId, b.slotId),
  );
}

/** 推荐器唯一出口：返回所选策略裁决链下的第一建议。 */
export function recommend(r: ReconcileResult, ctx: RecommendContext): Recommendation | null {
  const choices = evaluateChoices(r, ctx);
  return choices[0] ?? null;
}

interface ExactPolicy {
  expectedScans: number;
  expectedWalk: number;
}

/**
 * 精确 Bellman：V(G) = 定位该图隐藏匹配所需的最小期望扫描数（成功读数模型）。
 * 状态以 (槽位掩码, 箱掩码, 当前坐标) 记忆；子图保持原图排序，掩码可作键。
 */
function minExpectedChoices(r: ReconcileResult, ctx: RecommendContext, open: string[]): Recommendation[] {
  const g = r.feasibleGraph;
  const n = g.slotIds.length;
  if (n > 8) return oneStepLookahead(r, ctx, open);

  const slotIndex = new Map<string, number>();
  g.slotIds.forEach((s, i) => slotIndex.set(s, i));
  const boxIndex = new Map<string, number>();
  g.boxIds.forEach((b, i) => boxIndex.set(b, i));
  const adj = g.slotIds.map((s) => {
    let bits = 0;
    for (const b of g.edges.get(s) ?? []) bits |= 1 << boxIndex.get(b)!;
    return bits;
  });
  const total = countPerfectMatchings(g);
  const memo = new Map<string, ExactPolicy>();

  const value = (slotMask: number, boxMask: number, cur: number): ExactPolicy => {
    const key = `${slotMask}|${boxMask}|${cur}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const sub = inducedGraph(g, adj, slotMask, boxMask);
    const T = countPerfectMatchings(sub);
    if (T <= 1n) {
      const v = { expectedScans: 0, expectedWalk: 0 };
      memo.set(key, v);
      return v;
    }
    let bestEs = Infinity;
    let bestEw = Infinity;
    for (const slotId of sub.slotIds) {
      const si = slotIndex.get(slotId)!;
      const coord = ctx.coordOf(slotId);
      const walk = Math.abs(coord - cur);
      let es = 1;
      let ew = walk; // 本次路程与读数无关，先计入
      let avail = adj[si] & boxMask;
      while (avail) {
        const bit = avail & -avail;
        const child = inducedGraph(g, adj, slotMask ^ (1 << si), boxMask ^ bit);
        const c = countPerfectMatchings(child);
        if (c === 0n) {
          avail ^= bit;
          continue;
        }
        const p = Number(c) / Number(T);
        const subVal = value(slotMask ^ (1 << si), boxMask ^ bit, coord);
        es += p * subVal.expectedScans;
        ew += p * subVal.expectedWalk;
        avail ^= bit;
      }
      if (es < bestEs - 1e-12 || (Math.abs(es - bestEs) <= 1e-12 && ew < bestEw - 1e-12)) {
        bestEs = es;
        bestEw = ew;
      }
    }
    const v = { expectedScans: bestEs, expectedWalk: bestEw };
    memo.set(key, v);
    return v;
  };

  const fullMask = (1 << n) - 1;
  const choices: Recommendation[] = [];
  for (const slotId of open) {
    const si = slotIndex.get(slotId)!;
    const coord = ctx.coordOf(slotId);
    const walk = Math.abs(coord - ctx.currentCoord);
    let es = 1;
    let ew = walk;
    let avail = adj[si] & fullMask;
    while (avail) {
      const bit = avail & -avail;
      const child = inducedGraph(g, adj, fullMask ^ (1 << si), fullMask ^ bit);
      const c = countPerfectMatchings(child);
      if (c === 0n) {
        avail ^= bit;
        continue;
      }
      const p = Number(c) / Number(total);
      const subVal = value(fullMask ^ (1 << si), fullMask ^ bit, coord);
      es += p * subVal.expectedScans;
      ew += p * subVal.expectedWalk;
      avail ^= bit;
    }
    choices.push({
      slotId,
      walkCost: walk,
      expectedScans: round4(es),
      expectedWalk: round4(ew),
      rationale: `等可能模型下期望扫描 ${round4(es)}（含本次）、期望行路 ${round4(ew)}；平局按本次路程 ${walk}、再按槽号序裁决。`,
      exact: true,
    });
  }
  return choices;
}

/**
 * 一步展望（未知槽 >8 时）：以“扫描后仍有 >1 候选的槽数”的期望为代理指标，
 * 非精确最优，仅作大规模降级；界面明确标注“一步展望”。
 * 超过精确计数上限（>31）时无法求概率，退化为按可行候选数（越少信息量越大）、路程、槽号裁决。
 */
function oneStepLookahead(r: ReconcileResult, ctx: RecommendContext, open: string[]): Recommendation[] {
  const g = r.feasibleGraph;
  const total = safeCountPerfectMatchings(g);
  return open.map((slotId) => {
    const walk = Math.abs(ctx.coordOf(slotId) - ctx.currentCoord);
    if (total === null) {
      const feasible = (g.edges.get(slotId)?.size ?? 0);
      return {
        slotId,
        walkCost: walk,
        expectedScans: NaN,
        expectedWalk: NaN,
        rationale: `超精确计数上限：按可行候选数 ${feasible}（越少信息量越大）、路程 ${walk}、槽号序裁决（非精确最优）。`,
        exact: false,
      };
    }
    let expectedAmbiguous = 0;
    for (const box of g.edges.get(slotId) ?? []) {
      const child = removeSlotBox(g, slotId, box);
      const c = safeCountPerfectMatchings(child) ?? 0n;
      if (c === 0n) continue;
      const p = Number(c) / Number(total);
      let ambiguous = 0;
      for (const s of child.slotIds) if ((child.edges.get(s)?.size ?? 0) > 1) ambiguous++;
      expectedAmbiguous += p * ambiguous;
    }
    return {
      slotId,
      walkCost: walk,
      expectedScans: round4(1 + expectedAmbiguous),
      expectedWalk: NaN,
      rationale: `一步展望：扫描后期望剩余模糊槽 ${round4(expectedAmbiguous)}（大规模降级，非精确最优）；平局按路程 ${walk}、槽号序。`,
      exact: false,
    };
  });
}

function inducedGraph(g: BipartiteGraph, adj: number[], slotMask: number, boxMask: number): BipartiteGraph {
  const slotIds: string[] = [];
  const boxIds: string[] = [];
  g.slotIds.forEach((s, i) => {
    if (slotMask & (1 << i)) slotIds.push(s);
  });
  g.boxIds.forEach((b, i) => {
    if (boxMask & (1 << i)) boxIds.push(b);
  });
  const boxAt = new Map<number, string>();
  g.boxIds.forEach((b, i) => boxAt.set(1 << i, b));
  const edges = new Map<string, Set<string>>();
  slotIds.forEach((s) => {
    const originalIndex = g.slotIds.indexOf(s);
    let bits = adj[originalIndex] & boxMask;
    const set = new Set<string>();
    while (bits) {
      const bit = bits & -bits;
      set.add(boxAt.get(bit)!);
      bits ^= bit;
    }
    edges.set(s, set);
  });
  return { slotIds, boxIds, edges };
}
