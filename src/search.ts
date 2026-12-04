import { Box3, footprint, insideContainer, rectContains, rectOverlapArea, volumesIntersect } from './geometry';
import { Rat } from './rational';
import {
  CargoItem,
  Container,
  IVec3,
  ObjectiveMode,
  OrientationKey,
  Placement,
  orientationIndex,
  worldDims,
} from './types';
import { validateProject } from './validate';

export interface SearchParams {
  container: Container;
  cargo: CargoItem[];
  /** 有限位置网格：每轴步长（正整数），候选坐标为其倍数。 */
  grid: IVec3;
  /** 搜索预算：最多尝试的（姿态×位置）节点数。 */
  budget: number;
  /** 目标模式：先最短占长后低堆高，或先最低堆高后短占长。 */
  mode: ObjectiveMode;
  /** 保留的完整候选数（默认 5）。 */
  topK?: number;
}

export interface Candidate {
  placements: Placement[];
  maxXEnd: number;
  maxZEnd: number;
  /** 按箱号自然序展开的 [x,y,z,姿态序号] 向量，用于并列稳定裁决。 */
  vector: number[];
}

export interface SearchOutcome {
  candidates: Candidate[];
  nodesExplored: number;
  /** 预算耗尽而停止（不表示无解）。 */
  exhausted: boolean;
  /** 用户取消。 */
  aborted: boolean;
  /** 是否搜完全部有限空间（此时最优候选在给定网格内可证最优）。 */
  provenOptimal: boolean;
  /** 全部合格完整候选的目标极值（含未进 top-K 者），用于布局取舍说明。 */
  extremes: { minXEnd: number; maxXEnd: number; minZEnd: number; maxZEnd: number } | null;
}

const natCmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

function candidateVector(placements: Placement[]): number[] {
  const sorted = [...placements].sort((a, b) => natCmp(a.cargoId, b.cargoId));
  const v: number[] = [];
  for (const p of sorted) v.push(p.pos[0], p.pos[1], p.pos[2], orientationIndex(p.orientation));
  return v;
}

/** 候选比较：主目标 → 次目标 → 箱号序位置/姿态向量。返回负值表示 a 更优。 */
export function cmpCandidate(a: Candidate, b: Candidate, mode: ObjectiveMode): number {
  const [pa, pb] = mode === 'length' ? [a.maxXEnd, b.maxXEnd] : [a.maxZEnd, b.maxZEnd];
  if (pa !== pb) return pa - pb;
  const [sa, sb] = mode === 'length' ? [a.maxZEnd, b.maxZEnd] : [a.maxXEnd, b.maxXEnd];
  if (sa !== sb) return sa - sb;
  const n = Math.min(a.vector.length, b.vector.length);
  for (let i = 0; i < n; i++) if (a.vector[i] !== b.vector[i]) return a.vector[i] - b.vector[i];
  return a.vector.length - b.vector.length;
}

interface PlacedBox {
  cargoIdx: number; // cargo 数组下标
  box: Box3;
  orient: OrientationKey;
  supportIdx: number | null; // 在 placed 数组中的下标
  ancestors: number[]; // 被加过重量的祖先下标（含直接承载者）
}

interface Frame {
  cargoIdx: number;
  orients: OrientationKey[];
  orientPtr: number;
  positions: IVec3[];
  posPtr: number;
}

/**
 * 可中断 DFS 回溯搜索：全部件装齐才记为候选；预算停不称无解。
 * 每放置一件即做几何/支承/载重增量检查，完整候选再经独立全量校验复核。
 */
export async function searchLoadPlan(
  params: SearchParams,
  onProgress?: (nodes: number) => void,
  signal?: { aborted: boolean },
): Promise<SearchOutcome> {
  const { container, cargo, grid, budget, mode } = params;
  const topK = params.topK ?? 5;
  const n = cargo.length;
  const weightOf = cargo.map((c) => Rat.parse(c.weight));
  const limitOf = cargo.map((c) => Rat.parse(c.maxLoadOnTop));
  // 放置顺序：体积降序、箱号自然序升序（确定性）
  const order = cargo
    .map((c, i) => ({ i, vol: c.dims[0] * c.dims[1] * c.dims[2] }))
    .sort((a, b) => b.vol - a.vol || natCmp(cargo[a.i].id, cargo[b.i].id))
    .map((e) => e.i);
  const orientsOf = order.map((ci) =>
    [...cargo[ci].allowedOrientations].sort((a, b) => orientationIndex(a) - orientationIndex(b)),
  );

  const genPositions = (cargoIdx: number, orient: OrientationKey): IVec3[] => {
    const d = worldDims(cargo[cargoIdx].dims, orient);
    const out: IVec3[] = [];
    for (let z = 0; z + d[2] <= container.H; z += grid[2])
      for (let x = 0; x + d[0] <= container.L; x += grid[0])
        for (let y = 0; y + d[1] <= container.W; y += grid[1]) out.push([x, y, z]);
    return out;
  };

  const placed: PlacedBox[] = [];
  const loads: Rat[] = cargo.map(() => Rat.zero());
  let curMaxX = 0;
  let curMaxZ = 0;
  let nodes = 0;
  let exhausted = false;
  const candidates: Candidate[] = [];
  let extremes: SearchOutcome['extremes'] = null;
  const trackExtremes = (maxXEnd: number, maxZEnd: number) => {
    if (!extremes) {
      extremes = { minXEnd: maxXEnd, maxXEnd, minZEnd: maxZEnd, maxZEnd };
    } else {
      extremes.minXEnd = Math.min(extremes.minXEnd, maxXEnd);
      extremes.maxXEnd = Math.max(extremes.maxXEnd, maxXEnd);
      extremes.minZEnd = Math.min(extremes.minZEnd, maxZEnd);
      extremes.maxZEnd = Math.max(extremes.maxZEnd, maxZEnd);
    }
  };

  const pruneByIncumbent = (): boolean => {
    if (candidates.length === 0) return false;
    const best = candidates[0];
    const [curP, bestP] = mode === 'length' ? [curMaxX, best.maxXEnd] : [curMaxZ, best.maxZEnd];
    if (curP > bestP) return true;
    const [curS, bestS] = mode === 'length' ? [curMaxZ, best.maxZEnd] : [curMaxX, best.maxXEnd];
    return curP === bestP && curS > bestS;
  };

  const recomputeMax = () => {
    curMaxX = 0;
    curMaxZ = 0;
    for (const p of placed) {
      curMaxX = Math.max(curMaxX, p.box.pos[0] + p.box.dims[0]);
      curMaxZ = Math.max(curMaxZ, p.box.pos[2] + p.box.dims[2]);
    }
  };

  /** 尝试把 order[ord] 放到 pos/orient；成功返回 PlacedBox（已生效），失败返回 null。 */
  const tryPlace = (ord: number, pos: IVec3, orient: OrientationKey): PlacedBox | null => {
    const cargoIdx = order[ord];
    const box: Box3 = { pos, dims: worldDims(cargo[cargoIdx].dims, orient) };
    if (!insideContainer(box, container)) return null;
    for (const pb of placed) if (volumesIntersect(pb.box, box)) return null;
    let supportIdx: number | null = null;
    if (pos[2] > 0) {
      // 几何推导唯一承载者：顶面同高、正面积接触、且完整包含箱底；悬空与多支点均拒绝
      let contacts = 0;
      let carrierIdx = -1;
      const bottom = footprint(box);
      for (let k = 0; k < placed.length; k++) {
        const pb = placed[k];
        if (pb.box.pos[2] + pb.box.dims[2] !== pos[2]) continue;
        if (rectOverlapArea(footprint(pb.box), bottom) > 0) {
          contacts++;
          carrierIdx = k;
        }
      }
      if (contacts !== 1) return null;
      if (!rectContains(footprint(placed[carrierIdx].box), bottom)) return null;
      supportIdx = carrierIdx;
    }
    // 载重：沿承载者祖先链累加并逐一比对限额
    const ancestors: number[] = [];
    const w = weightOf[cargoIdx];
    for (let cur = supportIdx; cur !== null; cur = placed[cur].supportIdx) {
      const ci = placed[cur].cargoIdx;
      if (loads[ci].add(w).gt(limitOf[ci])) return null;
      ancestors.push(cur);
    }
    // 目标剪枝（当前最大值只会继续增大）
    const oldMaxX = curMaxX;
    const oldMaxZ = curMaxZ;
    curMaxX = Math.max(curMaxX, pos[0] + box.dims[0]);
    curMaxZ = Math.max(curMaxZ, pos[2] + box.dims[2]);
    if (pruneByIncumbent()) {
      curMaxX = oldMaxX;
      curMaxZ = oldMaxZ;
      return null;
    }
    for (const a of ancestors) {
      const ci = placed[a].cargoIdx;
      loads[ci] = loads[ci].add(w);
    }
    return { cargoIdx, box, orient, supportIdx, ancestors };
  };

  /** 撤销一件放置（placed 中已弹出该项后调用）。 */
  const undoPlace = (pb: PlacedBox) => {
    const w = weightOf[pb.cargoIdx];
    for (const a of pb.ancestors) {
      const ci = placed[a].cargoIdx;
      loads[ci] = loads[ci].sub(w);
    }
    recomputeMax();
  };

  const recordCandidate = () => {
    const placements: Placement[] = placed.map((pb) => ({
      cargoId: cargo[pb.cargoIdx].id,
      pos: [...pb.box.pos] as IVec3,
      orientation: pb.orient,
      supportId: pb.supportIdx === null ? null : cargo[placed[pb.supportIdx].cargoIdx].id,
    }));
    // 独立全量校验复核，确认候选真正合格
    const check = validateProject(container, cargo, placements);
    if (!check.ok) return;
    trackExtremes(check.maxXEnd, check.maxZEnd);
    const cand: Candidate = {
      placements,
      maxXEnd: check.maxXEnd,
      maxZEnd: check.maxZEnd,
      vector: candidateVector(placements),
    };
    if (candidates.some((c) => c.vector.join(',') === cand.vector.join(','))) return;
    let i = 0;
    while (i < candidates.length && cmpCandidate(candidates[i], cand, mode) <= 0) i++;
    candidates.splice(i, 0, cand);
    if (candidates.length > topK) candidates.length = topK;
  };

  const stack: Frame[] = [];
  const pushFrame = (ord: number) => {
    const orients = orientsOf[ord];
    stack.push({
      cargoIdx: order[ord],
      orients,
      orientPtr: 0,
      positions: orients.length ? genPositions(order[ord], orients[0]) : [],
      posPtr: 0,
    });
  };
  if (n > 0) pushFrame(0);

  while (stack.length > 0) {
    if (signal?.aborted) break;
    const f = stack[stack.length - 1];
    let placedBox: PlacedBox | null = null;
    while (true) {
      if (f.posPtr >= f.positions.length) {
        f.orientPtr++;
        if (f.orientPtr >= f.orients.length) break;
        f.positions = genPositions(f.cargoIdx, f.orients[f.orientPtr]);
        f.posPtr = 0;
        continue;
      }
      const pos = f.positions[f.posPtr++];
      nodes++;
      if (nodes > budget) {
        exhausted = true;
        break;
      }
      placedBox = tryPlace(stack.length - 1, pos, f.orients[f.orientPtr]);
      if (placedBox) break;
      if (nodes % 4096 === 0) {
        onProgress?.(nodes);
        await new Promise((r) => setTimeout(r, 0));
        if (signal?.aborted) break;
      }
    }
    if (exhausted || signal?.aborted) break;
    if (placedBox) {
      placed.push(placedBox);
      if (placed.length === n) {
        recordCandidate();
        undoPlace(placed.pop()!);
      } else {
        pushFrame(stack.length);
      }
    } else {
      stack.pop();
      if (stack.length > 0) undoPlace(placed.pop()!);
    }
  }

  return {
    candidates,
    nodesExplored: nodes,
    exhausted,
    aborted: !!signal?.aborted,
    provenOptimal: !exhausted && !signal?.aborted,
    extremes,
  };
}

/** 主搜索 + 相反目标顺序的参照搜索：用于解释所选布局的腾长/叠高取舍，用户无需指定算法。 */
export interface TradeoffResult {
  main: SearchOutcome;
  /** 相反目标顺序的参照搜索结果（取消时可能为 null）。 */
  alternative: SearchOutcome | null;
}

export async function searchWithTradeoff(
  params: SearchParams,
  onProgress?: (nodes: number) => void,
  signal?: { aborted: boolean },
): Promise<TradeoffResult> {
  const main = await searchLoadPlan(params, onProgress, signal);
  if (signal?.aborted) return { main, alternative: null };
  const altMode: ObjectiveMode = params.mode === 'length' ? 'height' : 'length';
  const alternative = await searchLoadPlan({ ...params, mode: altMode, topK: 1 }, onProgress, signal);
  return { main, alternative };
}

/** 生成布局说明：占长/堆高与对照方案间的取舍。 */
export function explainOutcome(
  outcome: SearchOutcome,
  mode: ObjectiveMode,
  container: Container,
  alternative?: SearchOutcome | null,
): string {
  if (outcome.candidates.length === 0) {
    if (outcome.exhausted)
      return `搜索预算耗尽（已探索 ${outcome.nodesExplored} 节点），未在预算内找到完整候选；这不表示无解，可增大预算或加粗网格重试。`;
    if (outcome.aborted) return '搜索已取消，未找到完整候选。';
    return '搜索空间已穷尽，未找到任何完整候选（在给定网格下无解）。';
  }
  const best = outcome.candidates[0];
  const lines = [
    `推荐方案：占长 ${best.maxXEnd}（车厢长 ${container.L}，门口起腾出纵向空间 ${container.L - best.maxXEnd}），堆高 ${best.maxZEnd}。`,
  ];
  const alt = alternative?.candidates[0];
  if (alt && (alt.maxXEnd !== best.maxXEnd || alt.maxZEnd !== best.maxZEnd)) {
    if (mode === 'length') {
      lines.push(
        `对照（若改为最低堆高优先）：占长 ${alt.maxXEnd}、堆高 ${alt.maxZEnd}。` +
          `本方案占长短 ${alt.maxXEnd - best.maxXEnd}（多腾出纵向空间），叠高代价是堆高多 ${best.maxZEnd - alt.maxZEnd}。`,
      );
    } else {
      lines.push(
        `对照（若改为最短占长优先）：占长 ${alt.maxXEnd}、堆高 ${alt.maxZEnd}。` +
          `本方案堆高低 ${alt.maxZEnd - best.maxZEnd}，代价是占长多 ${best.maxXEnd - alt.maxXEnd}（门口腾出空间相应减少）。`,
      );
    }
  } else if (alt) {
    lines.push('两种目标顺序得到相同布局，无腾长/叠高取舍。');
  }
  lines.push(
    outcome.provenOptimal
      ? '搜索已穷尽给定网格全部空间，上述目标值在该网格内可证最优。'
      : `搜索在 ${outcome.nodesExplored} 节点处停止（预算/取消），候选合格但未证最优。`,
  );
  lines.push(
    mode === 'length'
      ? '目标顺序：先最短占长，后最低堆高，并列按箱号序位置/姿态向量裁决。'
      : '目标顺序：先最低堆高，后最短占长，并列按箱号序位置/姿态向量裁决。',
  );
  return lines.join('\n');
}
