import { describe, expect, it } from 'vitest';
import { CargoItem, Container, Placement } from './types';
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

function pl(cargoId: string, pos: [number, number, number], supportId: string | null = null): Placement {
  return { cargoId, pos, orientation: 'XYZ', supportId };
}

const codes = (r: ReturnType<typeof validateProject>) => r.violations.map((v) => v.code);

describe('校验：题目示例两种布局均可确认', () => {
  const cargo = [box('BX-01'), box('BX-02')];
  it('完整叠放：占长2 堆高4', () => {
    const r = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [0, 0, 2], 'BX-01')]);
    expect(r.ok).toBe(true);
    expect(r.maxXEnd).toBe(2);
    expect(r.maxZEnd).toBe(4);
  });
  it('并排：占长4 堆高2', () => {
    const r = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [2, 0, 0])]);
    expect(r.ok).toBe(true);
    expect(r.maxXEnd).toBe(4);
    expect(r.maxZEnd).toBe(2);
  });
});

describe('校验：支承规则', () => {
  const cargo = [box('BX-01'), box('BX-02')];
  it('悬空（z>0 未指定承载者）', () => {
    const r = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [2, 0, 2])]);
    expect(codes(r)).toContain('floating');
  });
  it('孤立支承（承载者不存在）', () => {
    const r = validateProject(C, [box('BX-01')], [pl('BX-01', [0, 0, 2], 'GHOST')]);
    expect(codes(r)).toContain('orphan-support');
  });
  it('搭桥/悬挑（承载者未完整包含箱底）', () => {
    const r = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [1, 0, 2], 'BX-01')]);
    expect(codes(r)).toContain('support-not-containing');
  });
  it('多支点候选拒绝：箱底同时接触两个箱顶', () => {
    const big = box('BX-03', { dims: [4, 2, 1] });
    const r = validateProject(
      { L: 6, W: 2, H: 4 },
      [box('BX-01'), box('BX-02'), big],
      [pl('BX-01', [0, 0, 0]), pl('BX-02', [2, 0, 0]), pl('BX-03', [0, 0, 2], 'BX-01')],
    );
    expect(codes(r)).toContain('multi-support');
  });
  it('顶面不同高', () => {
    const r = validateProject(
      { L: 6, W: 2, H: 5 },
      [box('BX-01'), box('BX-02')],
      [pl('BX-01', [0, 0, 0]), pl('BX-02', [0, 0, 3], 'BX-01')],
    );
    expect(codes(r)).toContain('support-height-mismatch');
  });
  it('移动下箱使上箱失支：整组显示违规（断链传递）', () => {
    const cargo3 = [box('BX-01'), box('BX-02'), box('BX-03')];
    const C3: Container = { L: 6, W: 2, H: 6 };
    // 三层叠放后把 BX-01 挪走：BX-02 直接失支，BX-03 支承链中断
    const r = validateProject(C3, cargo3, [
      pl('BX-01', [3, 0, 0]),
      pl('BX-02', [0, 0, 2], 'BX-01'),
      pl('BX-03', [0, 0, 4], 'BX-02'),
    ]);
    expect(codes(r)).toContain('support-not-containing'); // BX-02 直接违规
    expect(codes(r)).toContain('chain-broken'); // BX-03 整组传递
    expect(r.byCargo.get('BX-02')!.violations.length).toBeGreaterThan(0);
    expect(r.byCargo.get('BX-03')!.violations.length).toBeGreaterThan(0);
  });
});

describe('校验：递归载重', () => {
  it('改重量后超载', () => {
    const cargo = [box('BX-01'), box('BX-02', { weight: '25' })];
    const r = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [0, 0, 2], 'BX-01')]);
    expect(codes(r)).toContain('overload');
    expect(r.byCargo.get('BX-01')!.load.toString()).toBe('25');
  });
  it('第三层祖先超载：上载含全部后代而非仅直接一层', () => {
    const C3: Container = { L: 6, W: 2, H: 6 };
    const cargo = [
      box('BX-01', { maxLoadOnTop: '20' }), // 底：上载 = 10+15 = 25 > 20
      box('BX-02', { weight: '10', maxLoadOnTop: '100' }), // 中：上载 = 15 ≤ 100
      box('BX-03', { weight: '15' }),
    ];
    const r = validateProject(C3, cargo, [
      pl('BX-01', [0, 0, 0]),
      pl('BX-02', [0, 0, 2], 'BX-01'),
      pl('BX-03', [0, 0, 4], 'BX-02'),
    ]);
    expect(codes(r)).toContain('overload');
    const ov = r.violations.find((v) => v.code === 'overload')!;
    expect(ov.cargoIds[0]).toBe('BX-01');
    expect(r.byCargo.get('BX-01')!.load.toString()).toBe('25');
    expect(r.byCargo.get('BX-02')!.overloaded).toBe(false);
  });
  it('有理数重量精确累加', () => {
    const cargo = [
      box('BX-01', { maxLoadOnTop: '0.5' }),
      box('BX-02', { weight: '0.2' }),
      box('BX-03', { weight: '0.3' }),
    ];
    const C3: Container = { L: 6, W: 2, H: 6 };
    const r = validateProject(C3, cargo, [
      pl('BX-01', [0, 0, 0]),
      pl('BX-02', [0, 0, 2], 'BX-01'),
      pl('BX-03', [0, 0, 4], 'BX-02'),
    ]);
    // 0.2+0.3 = 0.5 精确相等，不应误报超载
    expect(codes(r)).not.toContain('overload');
    expect(r.byCargo.get('BX-01')!.load.toString()).toBe('1/2');
  });
});

describe('校验：完整性与几何', () => {
  it('缺件：货物无摆放', () => {
    const r = validateProject(C, [box('BX-01'), box('BX-02')], [pl('BX-01', [0, 0, 0])]);
    expect(codes(r)).toContain('missing-placement');
  });
  it('摆放指向不存在的货物', () => {
    const r = validateProject(C, [box('BX-01')], [pl('BX-01', [0, 0, 0]), pl('BX-99', [2, 0, 0])]);
    expect(codes(r)).toContain('orphan-placement');
  });
  it('重名箱不同身份：按编号区分，均可正常装载', () => {
    const cargo = [box('BX-01', { name: '同名箱' }), box('BX-02', { name: '同名箱' })];
    const r = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [2, 0, 0])]);
    expect(r.ok).toBe(true);
    expect(r.byCargo.size).toBe(2);
  });
  it('两两相交与共面不冲突', () => {
    const cargo = [box('BX-01'), box('BX-02')];
    const bad = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [1, 0, 0])]);
    expect(codes(bad)).toContain('overlap');
    // 共面（面贴面）允许
    const ok = validateProject(C, cargo, [pl('BX-01', [0, 0, 0]), pl('BX-02', [2, 0, 0])]);
    expect(ok.ok).toBe(true);
  });
  it('越界与姿态未声明', () => {
    const cargo = [box('BX-01')];
    const oob = validateProject(C, cargo, [pl('BX-01', [5, 0, 0])]);
    expect(codes(oob)).toContain('out-of-bounds');
    const badOrient = validateProject(C, cargo, [{ cargoId: 'BX-01', pos: [0, 0, 0], orientation: 'ZYX', supportId: null }]);
    expect(codes(badOrient)).toContain('bad-orientation');
  });
  it('源箱不因摆放改尺寸', () => {
    const item = box('BX-01');
    validateProject(C, [item], [pl('BX-01', [0, 0, 0])]);
    expect(item.dims).toEqual([2, 2, 2]);
  });
});
