import { describe, expect, it } from 'vitest';
import { reconcile } from './reconcile';
import { emptyIdentityState, IdentityState, ObservedSlot } from './types';
import { FrozenPlan, PlannedBox } from './types';

const NOW = '2026-12-04T00:00:00Z';

/** 构造 n 个槽/箱、几何全相连的核对态（用于大规模降级，不触发位掩码崩溃）。 */
function fullyConnected(n: number): IdentityState {
  const boxes: PlannedBox[] = Array.from({ length: n }, (_, i) => ({
    fullId: `B${String(i).padStart(2, '0')}`,
    cargoId: `C${i}`,
    orientation: 'XYZ' as const,
    dims: [1, 1, 1],
    pos: [i, 0, 0],
  }));
  const plan: FrozenPlan = {
    frozenAt: NOW,
    cargoVersion: 1,
    draftVersion: 1,
    tolerance: [n + 1, n + 1, n + 1],
    boxes,
  };
  const slots: ObservedSlot[] = Array.from({ length: n }, (_, i) => ({
    slotId: `S${i}`,
    pos: [i, 0, 0],
    orientation: 'XYZ' as const,
    dims: [1, 1, 1],
    partialLabel: null,
    checkCoord: i,
  }));
  const s = emptyIdentityState();
  s.plan = plan;
  s.planVersion = 1;
  s.slots = slots;
  s.observationVersion = 1;
  return s;
}

describe('大规模降级（>31 未知槽不崩溃）', () => {
  it('32 槽全相连：判待核、totalMatchings=null、countExact=false', () => {
    const r = reconcile(fullyConnected(32))!;
    expect(r.countExact).toBe(false);
    expect(r.totalMatchings).toBeNull();
    expect(r.status).toBe('ambiguous');
    // 每槽仍给出可行候选（降级用强制指派后子图完美匹配判定）
    for (const d of r.perSlot.values()) expect(d.feasibleBoxes.length).toBe(32);
  });

  it('32 槽但每槽几何唯一对应：降级仍能判全局唯一并给确认依据', () => {
    const s = fullyConnected(32);
    // 把容差收到 0：每槽只与同位置箱相连 → 唯一完美匹配
    s.plan = { ...s.plan!, tolerance: [0, 0, 0] };
    const r = reconcile(s)!;
    expect(r.status).toBe('unique');
    expect(r.uniqueMapping).not.toBeNull();
    expect(r.uniqueMapping!.get('S5')).toBe('B05');
  });

  it('小规模仍走精确路径（4 槽返回 BigInt 精确计数）', () => {
    const r = reconcile(fullyConnected(4))!;
    expect(r.countExact).toBe(true);
    expect(r.totalMatchings).toBe(24n); // 4!
  });
});
