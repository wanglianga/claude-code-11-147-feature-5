import { Box3, footprint, insideContainer, rectContains, rectOverlapArea, volumesIntersect } from './geometry';
import { Rat } from './rational';
import { CargoItem, Container, Placement, worldDims } from './types';

export type ViolationCode =
  | 'missing-placement' // 缺件：货物无摆放
  | 'orphan-placement' // 摆放指向不存在的货物
  | 'duplicate-placement' // 同一货物多条摆放
  | 'bad-orientation' // 姿态不在声明列表
  | 'out-of-bounds' // 越出车厢
  | 'overlap' // 两两体积相交
  | 'floor-with-support' // z=0 却指定承载者
  | 'floating' // z>0 未指定承载者（悬空）
  | 'orphan-support' // 承载者不存在
  | 'self-support' // 自承载
  | 'support-height-mismatch' // 承载者顶面与箱底不同高
  | 'support-not-containing' // 承载者顶面未完整包含箱底（搭桥/悬挑）
  | 'multi-support' // 同底面与其他箱顶正面积接触（多支点）
  | 'support-cycle' // 支承环
  | 'chain-broken' // 支承链未达地面（祖先失支，整组显示）
  | 'overload'; // 递归上载超限

export interface Violation {
  code: ViolationCode;
  cargoIds: string[];
  message: string;
}

export interface CargoCheckInfo {
  id: string;
  placed: boolean;
  /** 全部后代（递归）重量之和，不含自重。 */
  load: Rat;
  loadLimit: Rat | null;
  overloaded: boolean;
  /** 直接承载者 id（摆放声明）。 */
  supporterId: string | null;
  /** 直接压在本箱上的货物 id。 */
  childIds: string[];
  /** 全部后代（承重来源）。 */
  loadSources: { id: string; name: string; weight: string }[];
  /** 支承链是否一路有效到地板。 */
  chainValid: boolean;
  violations: Violation[];
}

export interface ValidationResult {
  ok: boolean;
  violations: Violation[];
  byCargo: Map<string, CargoCheckInfo>;
  /** 各通过校验的统计，供界面/确认摘要使用。 */
  maxXEnd: number;
  maxZEnd: number;
}

interface Ctx {
  container: Container;
  cargoById: Map<string, CargoItem>;
  placements: Placement[];
  placeByCargo: Map<string, Placement[]>;
  boxOf: Map<string, Box3>; // cargoId -> 世界盒（仅摆放引用有效货物时）
  violations: Violation[];
}

function push(ctx: Ctx, code: ViolationCode, cargoIds: string[], message: string) {
  ctx.violations.push({ code, cargoIds, message });
}

function nameOf(ctx: Ctx, id: string): string {
  const c = ctx.cargoById.get(id);
  return c ? `${c.name}(${id})` : `未知箱(${id})`;
}

/** 独立全量校验：完整性 → 姿态 → 越界 → 两两相交 → 支承（含多支点拒绝/断链整组）→ 递归载重。 */
export function validateProject(
  container: Container,
  cargo: CargoItem[],
  placements: Placement[],
): ValidationResult {
  const ctx: Ctx = {
    container,
    cargoById: new Map(cargo.map((c) => [c.id, c])),
    placements,
    placeByCargo: new Map(),
    boxOf: new Map(),
    violations: [],
  };
  for (const p of placements) {
    const arr = ctx.placeByCargo.get(p.cargoId) ?? [];
    arr.push(p);
    ctx.placeByCargo.set(p.cargoId, arr);
  }

  // 1) 完整性：每件恰装一次；摆放必须指向存在的货物
  for (const c of cargo) {
    const arr = ctx.placeByCargo.get(c.id) ?? [];
    if (arr.length === 0) push(ctx, 'missing-placement', [c.id], `缺件：${nameOf(ctx, c.id)} 没有任何摆放`);
    if (arr.length > 1) push(ctx, 'duplicate-placement', [c.id], `${nameOf(ctx, c.id)} 被摆放了 ${arr.length} 次`);
  }
  const seenCargoIds = new Set<string>();
  for (const p of placements) {
    if (!ctx.cargoById.has(p.cargoId)) {
      push(ctx, 'orphan-placement', [p.cargoId], `摆放指向不存在的货物 id=${p.cargoId}`);
      continue;
    }
    if (seenCargoIds.has(p.cargoId)) continue; // 重复摆放只取第一条参与几何检查
    seenCargoIds.add(p.cargoId);
    const item = ctx.cargoById.get(p.cargoId)!;
    if (!item.allowedOrientations.includes(p.orientation)) {
      push(
        ctx,
        'bad-orientation',
        [p.cargoId],
        `${nameOf(ctx, p.cargoId)} 的姿态 ${p.orientation} 不在允许列表 [${item.allowedOrientations.join(', ')}]`,
      );
    }
    ctx.boxOf.set(p.cargoId, { pos: p.pos, dims: worldDims(item.dims, p.orientation) });
  }

  // 2) 越界
  for (const [id, b] of ctx.boxOf) {
    if (!insideContainer(b, container)) {
      push(
        ctx,
        'out-of-bounds',
        [id],
        `${nameOf(ctx, id)} 越出车厢：位置(${b.pos.join(',')}) 尺寸(${b.dims.join(',')}) 超出 ${container.L}×${container.W}×${container.H}`,
      );
    }
  }

  // 3) 两两相交（半开盒，共面允许）
  const ids = [...ctx.boxOf.keys()];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ctx.boxOf.get(ids[i])!;
      const b = ctx.boxOf.get(ids[j])!;
      if (volumesIntersect(a, b)) {
        push(ctx, 'overlap', [ids[i], ids[j]], `${nameOf(ctx, ids[i])} 与 ${nameOf(ctx, ids[j])} 体积相交`);
      }
    }
  }

  // 4) 支承（直接几何检查）
  const placeOf = new Map<string, Placement>();
  for (const id of ids) placeOf.set(id, ctx.placeByCargo.get(id)![0]);

  const directOk = new Map<string, boolean>();
  for (const id of ids) {
    const p = placeOf.get(id)!;
    const b = ctx.boxOf.get(id)!;
    let ok = true;
    if (p.pos[2] === 0) {
      if (p.supportId !== null) {
        push(ctx, 'floor-with-support', [id], `${nameOf(ctx, id)} 底面在地板(z=0)，不应指定承载箱`);
        ok = false;
      }
    } else {
      if (p.supportId === null) {
        push(ctx, 'floating', [id], `${nameOf(ctx, id)} 底面 z=${p.pos[2]} 离开地板且未指定承载者（悬空）`);
        ok = false;
      } else if (p.supportId === id) {
        push(ctx, 'self-support', [id], `${nameOf(ctx, id)} 不能以自己为承载者`);
        ok = false;
      } else if (!ctx.boxOf.has(p.supportId)) {
        push(ctx, 'orphan-support', [id], `${nameOf(ctx, id)} 的承载者 ${p.supportId} 不存在或未摆放（孤立支承）`);
        ok = false;
      } else {
        const carrier = ctx.boxOf.get(p.supportId)!;
        const carrierTop = carrier.pos[2] + carrier.dims[2];
        if (carrierTop !== p.pos[2]) {
          push(
            ctx,
            'support-height-mismatch',
            [id, p.supportId],
            `${nameOf(ctx, id)} 箱底 z=${p.pos[2]}，承载者 ${nameOf(ctx, p.supportId)} 顶面 z=${carrierTop}，不同高`,
          );
          ok = false;
        } else if (!rectContains(footprint(carrier), footprint(b))) {
          push(
            ctx,
            'support-not-containing',
            [id, p.supportId],
            `承载者 ${nameOf(ctx, p.supportId)} 顶面未完整包含 ${nameOf(ctx, id)} 的箱底投影（搭桥/悬挑不允许）`,
          );
          ok = false;
        }
      }
      // 多支点拒绝：同底面与“指定承载者之外”的任何箱顶存在正面积接触即违规
      if (p.supportId !== null && ctx.boxOf.has(p.supportId)) {
        const bottom = footprint(b);
        const others: string[] = [];
        for (const [qid, qb] of ctx.boxOf) {
          if (qid === id || qid === p.supportId) continue;
          if (qb.pos[2] + qb.dims[2] !== p.pos[2]) continue;
          if (rectOverlapArea(footprint(qb), bottom) > 0) others.push(qid);
        }
        if (others.length > 0) {
          push(
            ctx,
            'multi-support',
            [id, p.supportId, ...others],
            `${nameOf(ctx, id)} 的箱底除 ${nameOf(ctx, p.supportId)} 外还与 ${others
              .map((o) => nameOf(ctx, o))
              .join('、')} 的顶面接触（多支点候选，拒绝）`,
          );
          ok = false;
        }
      }
    }
    directOk.set(id, ok);
  }

  // 支承链有效性（含环检测）：有效 ⇔ 直接检查通过 且 祖先链一路到地板
  const chainState = new Map<string, 'valid' | 'invalid'>();
  const visiting = new Set<string>();
  const cycleMembers = new Set<string>();
  const resolveChain = (id: string, path: string[]): boolean => {
    const memo = chainState.get(id);
    if (memo) return memo === 'valid';
    if (visiting.has(id)) {
      // 环：path 中自 id 起均为环成员
      const idx = path.indexOf(id);
      for (const m of path.slice(idx)) cycleMembers.add(m);
      return false;
    }
    visiting.add(id);
    path.push(id);
    let valid = directOk.get(id) === true;
    if (valid) {
      const p = placeOf.get(id)!;
      if (p.pos[2] !== 0) {
        valid = p.supportId !== null && ctx.boxOf.has(p.supportId) && resolveChain(p.supportId, path);
      }
    }
    path.pop();
    visiting.delete(id);
    chainState.set(id, valid ? 'valid' : 'invalid');
    return valid;
  };
  for (const id of ids) resolveChain(id, []);
  for (const id of ids) {
    if (cycleMembers.has(id)) {
      push(ctx, 'support-cycle', [id], `${nameOf(ctx, id)} 处于支承环中`);
    } else if (chainState.get(id) !== 'valid' && directOk.get(id)) {
      // 自身直接检查通过但祖先失支：整组显示违规
      push(ctx, 'chain-broken', [id], `${nameOf(ctx, id)} 的支承链未有效到达地板（下方祖先失支）`);
    }
  }

  // 5) 递归载重：上载 = 全部后代重量之和（不含自重）
  const childrenOf = new Map<string, string[]>();
  for (const id of ids) childrenOf.set(id, []);
  for (const id of ids) {
    const p = placeOf.get(id)!;
    if (p.supportId !== null && ctx.boxOf.has(p.supportId) && p.supportId !== id) {
      childrenOf.get(p.supportId)!.push(id);
    }
  }
  const loadOf = new Map<string, Rat>();
  const sourcesOf = new Map<string, string[]>();
  const computing = new Set<string>();
  const computeLoad = (id: string): Rat => {
    const memo = loadOf.get(id);
    if (memo) return memo;
    if (computing.has(id)) return Rat.zero(); // 环已被单独报告，避免死循环
    computing.add(id);
    let sum = Rat.zero();
    const sources: string[] = [];
    for (const child of childrenOf.get(id) ?? []) {
      const w = Rat.parse(ctx.cargoById.get(child)!.weight);
      sum = sum.add(w).add(computeLoad(child));
      sources.push(child, ...(sourcesOf.get(child) ?? []));
    }
    computing.delete(id);
    loadOf.set(id, sum);
    sourcesOf.set(id, sources);
    return sum;
  };
  for (const id of ids) computeLoad(id);
  for (const id of ids) {
    const item = ctx.cargoById.get(id)!;
    const limit = Rat.parse(item.maxLoadOnTop);
    const load = loadOf.get(id)!;
    if (load.gt(limit)) {
      const srcNames = (sourcesOf.get(id) ?? []).map((s) => nameOf(ctx, s)).join('、');
      push(
        ctx,
        'overload',
        [id, ...(sourcesOf.get(id) ?? [])],
        `${nameOf(ctx, id)} 上载 ${load.toDisplay()} 超过限额 ${limit.toDisplay()}（来源：${srcNames}）`,
      );
    }
  }

  // 汇总
  const byCargo = new Map<string, CargoCheckInfo>();
  for (const c of cargo) {
    const placed = (ctx.placeByCargo.get(c.id) ?? []).length === 1;
    const p = placeOf.get(c.id);
    byCargo.set(c.id, {
      id: c.id,
      placed,
      load: loadOf.get(c.id) ?? Rat.zero(),
      loadLimit: safeParse(c.maxLoadOnTop),
      overloaded: ctx.violations.some((v) => v.code === 'overload' && v.cargoIds[0] === c.id),
      supporterId: p?.supportId ?? null,
      childIds: childrenOf.get(c.id) ?? [],
      loadSources: (sourcesOf.get(c.id) ?? []).map((sid) => {
        const item = ctx.cargoById.get(sid)!;
        return { id: sid, name: item.name, weight: item.weight };
      }),
      chainValid: chainState.get(c.id) === 'valid',
      violations: [],
    });
  }
  for (const v of ctx.violations) {
    for (const id of v.cargoIds) byCargo.get(id)?.violations.push(v);
  }
  let maxXEnd = 0;
  let maxZEnd = 0;
  for (const b of ctx.boxOf.values()) {
    maxXEnd = Math.max(maxXEnd, b.pos[0] + b.dims[0]);
    maxZEnd = Math.max(maxZEnd, b.pos[2] + b.dims[2]);
  }
  return { ok: ctx.violations.length === 0, violations: ctx.violations, byCargo, maxXEnd, maxZEnd };
}

function safeParse(s: string): Rat | null {
  try {
    return Rat.parse(s);
  } catch {
    return null;
  }
}
