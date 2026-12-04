import { describe, expect, it } from 'vitest';
import { exportProjectJSON, importProjectJSON, seedProject } from './project';
import { initAppState, reducer } from './store';
import { Placement } from './types';
import { validateProject } from './validate';

const stacked: Placement[] = [
  { cargoId: 'BX-01', pos: [0, 0, 0], orientation: 'XYZ', supportId: null },
  { cargoId: 'BX-02', pos: [0, 0, 2], orientation: 'XYZ', supportId: 'BX-01' },
];

describe('状态：版本与整笔撤销', () => {
  it('改重量抬高货源版本，旧校验/确认资格失效', () => {
    let s = initAppState(seedProject());
    s = reducer(s, { type: 'draft/set', placements: stacked });
    const { cargoVersion, draftVersion } = s.project;
    s = reducer(s, {
      type: 'confirm/record',
      record: { cargoVersion, draftVersion, confirmedAt: '2026-12-04T00:00:00Z', maxXEnd: 2, maxZEnd: 4, boxCount: 2, snapshot: stacked },
    });
    expect(s.project.confirmed!.cargoVersion).toBe(cargoVersion);
    // 修改重量 → cargoVersion+1 → 确认失效
    s = reducer(s, { type: 'cargo/update', id: 'BX-02', patch: { weight: '25' } });
    expect(s.project.cargoVersion).toBe(cargoVersion + 1);
    expect(s.project.confirmed!.cargoVersion).not.toBe(s.project.cargoVersion);
    // 且新重量导致超载
    const r = validateProject(s.project.container, s.project.cargo, s.project.draft);
    expect(r.violations.some((v) => v.code === 'overload')).toBe(true);
  });

  it('撤销恢复整笔变化（含版本戳）', () => {
    let s = initAppState(seedProject());
    const v0 = s.project.cargoVersion;
    s = reducer(s, { type: 'cargo/update', id: 'BX-01', patch: { weight: '99' } });
    s = reducer(s, { type: 'draft/set', placements: stacked });
    expect(s.project.draft).toHaveLength(2);
    s = reducer(s, { type: 'undo' }); // 撤销 draft/set
    expect(s.project.draft).toHaveLength(0);
    s = reducer(s, { type: 'undo' }); // 撤销改重
    expect(s.project.cargo[0].weight).toBe('10');
    expect(s.project.cargoVersion).toBe(v0);
    s = reducer(s, { type: 'redo' });
    expect(s.project.cargo[0].weight).toBe('99');
  });

  it('拖拽（checkpoint + 多次 transient）作为一笔撤销', () => {
    let s = initAppState(seedProject());
    s = reducer(s, { type: 'draft/set', placements: stacked });
    const pastLen = s.past.length;
    s = reducer(s, { type: 'history/checkpoint' });
    for (let x = 1; x <= 4; x++) {
      s = reducer(s, { type: 'placement/set', cargoId: 'BX-02', patch: { pos: [x, 0, 2] }, transient: true });
    }
    expect(s.past.length).toBe(pastLen + 1); // 多次拖动只压一次栈
    expect(s.project.draft[1].pos).toEqual([4, 0, 2]);
    s = reducer(s, { type: 'undo' });
    expect(s.project.draft[1].pos).toEqual([0, 0, 2]); // 整次拖拽一次撤销
  });

  it('拖上层不暗中拖动承载者', () => {
    let s = initAppState(seedProject());
    s = reducer(s, { type: 'draft/set', placements: stacked });
    s = reducer(s, { type: 'placement/set', cargoId: 'BX-02', patch: { pos: [2, 0, 2] } });
    expect(s.project.draft.find((p) => p.cargoId === 'BX-01')!.pos).toEqual([0, 0, 0]);
    // 且 BX-02 失支应被校验标出（顶面不重合）
    const r = validateProject(s.project.container, s.project.cargo, s.project.draft);
    expect(r.violations.some((v) => v.code === 'support-not-containing')).toBe(true);
  });

  it('删除承载者后上箱支承悬空，由校验整组显示而非自动改位', () => {
    let s = initAppState(seedProject());
    s = reducer(s, { type: 'draft/set', placements: stacked });
    s = reducer(s, { type: 'cargo/remove', id: 'BX-01' });
    const upper = s.project.draft.find((p) => p.cargoId === 'BX-02')!;
    expect(upper.pos).toEqual([0, 0, 2]); // 位置未被自动改动
    expect(upper.supportId).toBe('BX-01'); // 支承引用保留为悬空
    const r = validateProject(s.project.container, s.project.cargo, s.project.draft);
    expect(r.violations.some((v) => v.code === 'orphan-support')).toBe(true);
  });
});

describe('导入导出：由箱清单重算，不信任合格标签', () => {
  it('导出→导入往返一致，确认记录不随文件恢复', () => {
    let s = initAppState(seedProject());
    s = reducer(s, { type: 'draft/set', placements: stacked });
    s = reducer(s, {
      type: 'confirm/record',
      record: {
        cargoVersion: s.project.cargoVersion,
        draftVersion: s.project.draftVersion,
        confirmedAt: '2026-12-04T00:00:00Z',
        maxXEnd: 2,
        maxZEnd: 4,
        boxCount: 2,
        snapshot: stacked,
      },
    });
    const json = exportProjectJSON(s.project);
    const res = importProjectJSON(json);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.project.cargo).toHaveLength(2);
    expect(res.project.draft).toHaveLength(2);
    expect(res.project.confirmed).toBeNull();
    expect(res.project.validation).toBeNull();
    // 重算合格
    expect(validateProject(res.project.container, res.project.cargo, res.project.draft).ok).toBe(true);
  });

  it('文件中夹带合格标签也被忽略', () => {
    const json = exportProjectJSON(seedProject()).replace('"placements"', '"confirmed": {"ok": true}, "placements"');
    const res = importProjectJSON(json);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.project.confirmed).toBeNull();
  });

  it('重名箱不同身份：编号唯一即可导入且互不合并', () => {
    const p = seedProject();
    p.cargo[1].name = p.cargo[0].name; // 同名
    const res = importProjectJSON(exportProjectJSON(p));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.project.cargo).toHaveLength(2);
      expect(new Set(res.project.cargo.map((c) => c.id)).size).toBe(2);
    }
  });

  it('编号重复拒绝导入', () => {
    const p = seedProject();
    p.cargo[1].id = p.cargo[0].id;
    const res = importProjectJSON(exportProjectJSON(p));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('重复');
  });

  it('孤立支承/缺件导入后由校验标出', () => {
    const p = seedProject();
    p.draft = [
      { cargoId: 'BX-01', pos: [0, 0, 0], orientation: 'XYZ', supportId: null },
      { cargoId: 'BX-02', pos: [0, 0, 2], orientation: 'XYZ', supportId: 'GHOST' },
      { cargoId: 'BX-99', pos: [4, 0, 0], orientation: 'XYZ', supportId: null }, // 缺件参照
    ];
    const res = importProjectJSON(exportProjectJSON(p));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r = validateProject(res.project.container, res.project.cargo, res.project.draft);
    const codes = r.violations.map((v) => v.code);
    expect(codes).toContain('orphan-support');
    expect(codes).toContain('orphan-placement');
  });

  it('非法格式与非法数值被拒绝', () => {
    expect(importProjectJSON('not json').ok).toBe(false);
    expect(importProjectJSON('{"format":"other"}').ok).toBe(false);
    const p = seedProject();
    const bad = JSON.parse(exportProjectJSON(p));
    bad.cargo[0].weight = '-5';
    expect(importProjectJSON(JSON.stringify(bad)).ok).toBe(false);
    bad.cargo[0].weight = '2.5';
    bad.container.H = 0;
    expect(importProjectJSON(JSON.stringify(bad)).ok).toBe(false);
  });

  it('小数重量导入后规范化为分数，超载判定精确', () => {
    const p = seedProject();
    p.cargo[0].maxLoadOnTop = '0.4';
    p.cargo[1].weight = '0.5';
    p.draft = stacked;
    const res = importProjectJSON(exportProjectJSON(p));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.project.cargo[1].weight).toBe('1/2');
    const r = validateProject(res.project.container, res.project.cargo, res.project.draft);
    expect(r.violations.some((v) => v.code === 'overload')).toBe(true);
  });
});
