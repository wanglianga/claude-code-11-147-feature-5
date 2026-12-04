import { describe, expect, it } from 'vitest';
import { searchLoadPlan } from './search';
import { CargoItem, Container } from './types';
import { validateProject } from './validate';

const C: Container = { L: 6, W: 2, H: 4 };

function box(id: string, over: Partial<CargoItem> = {}): CargoItem {
  return {
    id,
    name: `箱${id}`,
    dims: [2, 2, 2],
    weight: '10',
    allowedOrientations: ['XYZ'],
    maxLoadOnTop: '20',
    ...over,
  };
}

const twoBoxes = () => [box('BX-01'), box('BX-02')];

describe('自动搜索：题目示例双布局', () => {
  it('先短占长：推荐完整叠放（占长2 堆高4）', async () => {
    const out = await searchLoadPlan({ container: C, cargo: twoBoxes(), grid: [1, 1, 1], budget: 100000, mode: 'length' });
    expect(out.candidates.length).toBeGreaterThan(0);
    const best = out.candidates[0];
    expect(best.maxXEnd).toBe(2);
    expect(best.maxZEnd).toBe(4);
    // 上层箱必须显式指向下层为承载者
    const upper = best.placements.find((p) => p.pos[2] === 2)!;
    const lower = best.placements.find((p) => p.pos[2] === 0)!;
    expect(upper.supportId).toBe(lower.cargoId);
    expect(validateProject(C, twoBoxes(), best.placements).ok).toBe(true);
    expect(out.provenOptimal).toBe(true);
  });

  it('先低堆高：推荐并排（占长4 堆高2）', async () => {
    const out = await searchLoadPlan({ container: C, cargo: twoBoxes(), grid: [1, 1, 1], budget: 100000, mode: 'height' });
    const best = out.candidates[0];
    expect(best.maxZEnd).toBe(2);
    expect(best.maxXEnd).toBe(4);
    expect(best.placements.every((p) => p.supportId === null)).toBe(true);
  });

  it('承上载不足时叠放被排除', async () => {
    const cargo = [box('BX-01', { maxLoadOnTop: '5' }), box('BX-02', { maxLoadOnTop: '5' })];
    const out = await searchLoadPlan({ container: C, cargo, grid: [1, 1, 1], budget: 100000, mode: 'length' });
    expect(out.candidates.length).toBeGreaterThan(0);
    const best = out.candidates[0];
    expect(best.maxZEnd).toBe(2); // 只能并排
    expect(best.maxXEnd).toBe(4);
  });

  it('预算耗尽不称无解，也不放半车', async () => {
    const out = await searchLoadPlan({ container: C, cargo: twoBoxes(), grid: [1, 1, 1], budget: 1, mode: 'length' });
    expect(out.exhausted).toBe(true);
    expect(out.provenOptimal).toBe(false);
    expect(out.candidates.length).toBe(0); // 未找齐不输出部分方案
  });

  it('全部候选均通过独立全量校验', async () => {
    const cargo = [box('BX-01'), box('BX-02'), box('BX-03')];
    const out = await searchLoadPlan({ container: C, cargo, grid: [1, 1, 1], budget: 200000, mode: 'length' });
    expect(out.candidates.length).toBeGreaterThan(0);
    for (const cand of out.candidates) {
      expect(validateProject(C, cargo, cand.placements).ok).toBe(true);
    }
    // 三件 2×2×2 在 6×2×4 中最短占长为 2（两叠一？不，载重 20 允许一叠二）：
    // 底+上=2层叠放占长2，第三件可并排放 x=2 → 占长 4？或三件两叠：占长2+2=4。实际最优占长4堆高4或占长6堆高2
    expect(out.candidates[0].maxXEnd).toBe(4);
  });

  it('并列按箱号序位置/姿态向量稳定裁决（确定性）', async () => {
    const a = await searchLoadPlan({ container: C, cargo: twoBoxes(), grid: [1, 1, 1], budget: 100000, mode: 'length' });
    const b = await searchLoadPlan({ container: C, cargo: twoBoxes(), grid: [1, 1, 1], budget: 100000, mode: 'length' });
    expect(a.candidates[0].vector).toEqual(b.candidates[0].vector);
    // 向量按箱号自然序展开
    expect(a.candidates[0].vector.length).toBe(8);
  });

  it('用户取消：中止且不声称完成', async () => {
    const signal = { aborted: false };
    const p = searchLoadPlan(
      { container: { L: 12, W: 6, H: 6 }, cargo: Array.from({ length: 8 }, (_, i) => box(`BX-${i + 1}`)), grid: [1, 1, 1], budget: 50_000_000, mode: 'length' },
      () => {
        signal.aborted = true; // 第一批节点后即取消
      },
      signal,
    );
    const out = await p;
    expect(out.aborted).toBe(true);
    expect(out.provenOptimal).toBe(false);
  });
});
