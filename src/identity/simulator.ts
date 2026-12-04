/**
 * 现场扫描模拟器。
 *
 * 模拟器持有隐藏真实分配 groundTruth，仅在“扫描”时返回完整身份或明确读失败；
 * 返回值进入证据后由 reconcile 重算可行匹配，绝不直接覆盖另一槽。
 * 推荐器只能看到 ReconcileResult，拿不到 groundTruth——真值不泄漏给推荐算法。
 */
import { FrozenPlan, ObservedSlot, ScanOutcome, ScanSimulator } from './types';

export class SimulatorError extends Error {}

/** 由显式真值（槽 → 完整箱号）建立模拟器，校验一一对应且箱号都在计划内。 */
export function createSimulator(
  truth: Record<string, string>,
  plan: FrozenPlan,
  slots: ObservedSlot[],
  versions: { planVersion: number; observationVersion: number },
): ScanSimulator {
  const planIds = new Set(plan.boxes.map((b) => b.fullId));
  const slotIds = new Set(slots.map((s) => s.slotId));
  const usedBox = new Set<string>();
  for (const [slotId, fullId] of Object.entries(truth)) {
    if (!slotIds.has(slotId)) throw new SimulatorError(`真实分配引用了不存在的槽位 ${slotId}`);
    if (!planIds.has(fullId)) throw new SimulatorError(`真实分配的箱号 ${fullId} 不在冻结计划内`);
    if (usedBox.has(fullId)) throw new SimulatorError(`真实分配不是一一对应：${fullId} 被分配给多个槽`);
    usedBox.add(fullId);
  }
  const missing = slots.filter((s) => !truth[s.slotId]).map((s) => s.slotId);
  if (missing.length) throw new SimulatorError(`真实分配缺少槽位：${missing.join('、')}`);
  return {
    groundTruth: { ...truth },
    failNext: [],
    planVersion: versions.planVersion,
    observationVersion: versions.observationVersion,
  };
}

/** 安排下一次扫描某槽时返回明确读失败（手动模拟测量故障）。 */
export function armReadFailure(sim: ScanSimulator, slotId: string): ScanSimulator {
  return { ...sim, failNext: sim.failNext.includes(slotId) ? sim.failNext : [...sim.failNext, slotId] };
}

/**
 * 执行一次模拟扫描：返回完整身份或明确读失败，并消耗一次失败标记。
 * 本函数不修改证据，调用方负责把返回值作为证据录入。
 */
export function simulateScan(sim: ScanSimulator, slotId: string): { sim: ScanSimulator; outcome: ScanOutcome } {
  if (!Object.prototype.hasOwnProperty.call(sim.groundTruth, slotId)) {
    throw new SimulatorError(`槽位 ${slotId} 不在真实分配中`);
  }
  const failIdx = sim.failNext.indexOf(slotId);
  if (failIdx >= 0) {
    const failNext = sim.failNext.filter((_, i) => i !== failIdx);
    return { sim: { ...sim, failNext }, outcome: { kind: 'read-failed' } };
  }
  return { sim, outcome: { kind: 'success', fullId: sim.groundTruth[slotId] } };
}

/** 手动录入一个“意外身份”（不在计划内的箱号），用于演练异常路径；不经过 groundTruth。 */
export function manualUnexpectedOutcome(fullId: string): ScanOutcome {
  return { kind: 'success', fullId };
}
