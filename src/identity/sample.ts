/**
 * 题目样例：三只外形相同箱 P-A、P-B、Q-C（简称 A/B/C）。
 * S0 带部分标签 P-（只许 A/B），S1、S2 无标签（均许 A/B/C）；
 * 几何容差使三槽均可与三箱相配，恰有 4 个完美匹配。
 * 检查坐标 S0=1、S1=10、S2=30，起点 0。
 */
import { CargoItem, Placement } from '../types';
import { emptyProject } from '../project';
import { buildFrozenPlan } from './plan';
import { createSimulator } from './simulator';
import { emptyIdentityState, IdentityState, ObservedSlot } from './types';

export const SAMPLE_BOX_IDS = ['P-A', 'P-B', 'Q-C'] as const;

export function sampleCargo(): CargoItem[] {
  return SAMPLE_BOX_IDS.map((id) => ({
    id,
    name: id,
    dims: [1, 1, 1],
    weight: '1',
    allowedOrientations: ['XYZ'] as const,
    maxLoadOnTop: '0',
  })) as CargoItem[];
}

export function samplePlacements(): Placement[] {
  return SAMPLE_BOX_IDS.map((id, i) => ({
    cargoId: id,
    pos: [i, 0, 0] as [number, number, number],
    orientation: 'XYZ' as const,
    supportId: null,
  })) as Placement[];
}

export function sampleSlots(): ObservedSlot[] {
  return [
    { slotId: 'S0', pos: [0, 0, 0], orientation: 'XYZ', dims: [1, 1, 1], partialLabel: 'P-', checkCoord: 1 },
    { slotId: 'S1', pos: [1, 0, 0], orientation: 'XYZ', dims: [1, 1, 1], partialLabel: null, checkCoord: 10 },
    { slotId: 'S2', pos: [2, 0, 0], orientation: 'XYZ', dims: [1, 1, 1], partialLabel: null, checkCoord: 30 },
  ];
}

/** 容差 2：最远箱与最远槽每轴差 2，仍在容差内，保证三槽三箱全相连。 */
export const SAMPLE_TOLERANCE: [number, number, number] = [2, 2, 2];

export function sampleFrozenPlan(now: string) {
  return buildFrozenPlan(
    sampleCargo(),
    samplePlacements(),
    SAMPLE_TOLERANCE,
    { cargoVersion: 1, draftVersion: 1, frozenAt: now },
  );
}

/** 样例隐藏真实分配（模拟器持有，推荐器不可见）。 */
export function sampleGroundTruth(): Record<string, string> {
  return { S0: 'P-A', S1: 'P-B', S2: 'Q-C' };
}

/** 一键载入的完整样例核对态：已冻结计划、三观测槽、带隐藏真值的模拟器。 */
export function sampleIdentity(now: string): IdentityState {
  const plan = sampleFrozenPlan(now);
  const slots = sampleSlots();
  const s = emptyIdentityState();
  s.plan = plan;
  s.planVersion = 1;
  s.slots = slots;
  s.observationVersion = 1;
  s.simulator = createSimulator(sampleGroundTruth(), plan, slots, { planVersion: 1, observationVersion: 1 });
  return s;
}

/** 样例工程：基础清单 + 三维货位（与冻结计划同源）。 */
export function sampleProjectState(name: string, now: string) {
  const p = emptyProject(name);
  p.container = { L: 6, W: 2, H: 2 };
  p.cargo = sampleCargo();
  p.draft = samplePlacements();
  p.identity = sampleIdentity(now);
  return p;
}
