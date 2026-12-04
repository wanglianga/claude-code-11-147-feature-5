import { describe, expect, it } from 'vitest';
import { exportLayeredSVG, seedProject } from './project';
import { explainOutcome, searchWithTradeoff } from './search';
import { Placement } from './types';

const stacked: Placement[] = [
  { cargoId: 'BX-01', pos: [0, 0, 0], orientation: 'XYZ', supportId: null },
  { cargoId: 'BX-02', pos: [0, 0, 2], orientation: 'XYZ', supportId: 'BX-01' },
];

describe('搜索说明：布局取舍对照', () => {
  it('先短占长：说明叠高代价（对照最低堆高方案）', async () => {
    const p = seedProject();
    const { main, alternative } = await searchWithTradeoff({
      container: p.container,
      cargo: p.cargo,
      grid: [1, 1, 1],
      budget: 100000,
      mode: 'length',
    });
    // 极值覆盖全部合格候选：并排（堆高2）即使不在 top-K 也被记录
    expect(main.extremes!.minZEnd).toBe(2);
    expect(main.extremes!.minXEnd).toBe(2);
    // 对照搜索给出最低堆高方案（占长4 堆高2）
    expect(alternative!.candidates[0].maxZEnd).toBe(2);
    const text = explainOutcome(main, 'length', p.container, alternative);
    expect(text).toContain('腾出纵向空间 4');
    expect(text).toContain('叠高代价是堆高多 2');
  });

  it('先低堆高：说明占长代价（对照最短占长方案）', async () => {
    const p = seedProject();
    const { main, alternative } = await searchWithTradeoff({
      container: p.container,
      cargo: p.cargo,
      grid: [1, 1, 1],
      budget: 100000,
      mode: 'height',
    });
    expect(main.candidates[0].maxZEnd).toBe(2);
    expect(alternative!.candidates[0].maxXEnd).toBe(2);
    const text = explainOutcome(main, 'height', p.container, alternative);
    expect(text).toContain('代价是占长多 2');
  });
});

describe('分层 SVG 导出', () => {
  it('包含每层分组、门标记与箱块', () => {
    const p = seedProject();
    p.draft = stacked;
    const svg = exportLayeredSVG(p);
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
    expect(svg).toContain('层 z=0');
    expect(svg).toContain(`层 z=${p.container.H - 1}`);
    expect(svg).toContain('门（x=0）');
    expect(svg).toContain('BX-01');
    expect(svg).toContain('BX-02');
    // 叠放：两件都应出现在 z=2 层（BX-02 底）——BX-01 仅占 z=0,1
    expect(svg).toContain('虚构数据');
  });
});
