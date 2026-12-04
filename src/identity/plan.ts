/**
 * 冻结装载计划：把基础清单 + 三维货位快照成核对基准。
 * 完整箱号全局唯一——重复完整箱号在冻结时即拒绝，不进入后续匹配。
 */
import { CargoItem, Placement, worldDims } from '../types';
import { FrozenPlan, PlannedBox, Tolerance } from './types';

export class FreezeError extends Error {}

/**
 * 由当前清单与摆放构造冻结计划。
 * @param fullIdOf 货物 id -> 完整箱号（默认用货物 id）；重复完整箱号将被拒绝。
 */
export function buildFrozenPlan(
  cargo: CargoItem[],
  placements: Placement[],
  tolerance: Tolerance,
  versions: { cargoVersion: number; draftVersion: number; frozenAt: string },
  fullIdOf?: (cargoId: string) => string,
): FrozenPlan {
  const cargoById = new Map(cargo.map((c) => [c.id, c]));
  const boxes: PlannedBox[] = [];
  const seenFull = new Set<string>();
  const duplicateFull: string[] = [];
  for (const pl of placements) {
    const item = cargoById.get(pl.cargoId);
    if (!item) throw new FreezeError(`摆放指向不存在的货物 ${pl.cargoId}，无法冻结`);
    const fullId = (fullIdOf?.(pl.cargoId) ?? pl.cargoId).trim();
    if (!fullId) throw new FreezeError(`货物 ${pl.cargoId} 的完整箱号为空`);
    if (seenFull.has(fullId)) duplicateFull.push(fullId);
    seenFull.add(fullId);
    boxes.push({
      fullId,
      cargoId: pl.cargoId,
      orientation: pl.orientation,
      dims: worldDims(item.dims, pl.orientation),
      pos: [...pl.pos] as [number, number, number],
    });
  }
  if (duplicateFull.length > 0) {
    throw new FreezeError(`完整箱号全局唯一约束被破坏，重复箱号：${[...new Set(duplicateFull)].join('、')}`);
  }
  if (boxes.length === 0) throw new FreezeError('当前没有任何摆放，无法冻结装载计划');
  return {
    frozenAt: versions.frozenAt,
    cargoVersion: versions.cargoVersion,
    draftVersion: versions.draftVersion,
    tolerance: [...tolerance] as Tolerance,
    boxes,
  };
}
