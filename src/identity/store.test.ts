import { describe, expect, it } from 'vitest';
import { confirmIdentities, recordScan } from './evidence';
import { reconcile } from './reconcile';
import { sampleFrozenPlan, sampleSlots } from './sample';
import { emptyIdentityState, IdentityState, ObservedSlot } from './types';
import { initAppState, reducer } from '../store';
import { seedProject } from '../project';

const NOW = '2026-12-04T00:00:00Z';

function withSampleIdentity(): IdentityState {
  const s = emptyIdentityState();
  s.plan = sampleFrozenPlan(NOW);
  s.planVersion = 1;
  s.slots = sampleSlots();
  s.observationVersion = 1;
  return s;
}

describe('store：身份核对四套版本与整笔撤销', () => {
  it('冻结计划抬升 planVersion，重新冻结使旧确认历史化', () => {
    let app = initAppState(seedProject());
    const id0 = withSampleIdentity();
    app = reducer(app, { type: 'identity/replace', identity: id0 });
    // 扫到唯一并确认
    let id = recordScan(app.project.identity, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    id = confirmIdentities(id, NOW);
    app = reducer(app, { type: 'identity/replace', identity: id });
    expect(app.project.identity.confirmations).toHaveLength(3);

    // 重新冻结（计划内容相同也抬版本）→ 旧确认历史化
    app = reducer(app, { type: 'identity/freeze', plan: sampleFrozenPlan(NOW) });
    expect(app.project.identity.planVersion).toBe(2);
    expect(app.project.identity.confirmations).toHaveLength(0);
    expect(app.project.identity.history).toHaveLength(3);
    expect(app.project.identity.history[0].reason).toBe('plan-changed');

    // 撤销恢复确认
    app = reducer(app, { type: 'undo' });
    expect(app.project.identity.confirmations).toHaveLength(3);
    expect(app.project.identity.planVersion).toBe(1);
  });

  it('观测改动抬升 observationVersion 并历史化确认；证据按指纹复用', () => {
    let app = initAppState(seedProject());
    let id = withSampleIdentity();
    id = recordScan(id, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    id = confirmIdentities(id, NOW);
    app = reducer(app, { type: 'identity/replace', identity: id });

    const changedSlots: ObservedSlot[] = id.slots.map((x) =>
      x.slotId === 'S2' ? { ...x, checkCoord: 31 } : x,
    );
    app = reducer(app, { type: 'identity/slots/replace', slots: changedSlots });
    expect(app.project.identity.observationVersion).toBe(2);
    expect(app.project.identity.history[0].reason).toBe('observation-changed');
    // S1 指纹未变 → 证据仍有效，匹配仍唯一
    const r = reconcile(app.project.identity)!;
    expect(r.status).toBe('unique');
    expect(r.staleEvidence).toHaveLength(0);
  });

  it('改槽位身份指纹后旧证据变 stale，匹配回到待核', () => {
    let app = initAppState(seedProject());
    let id = withSampleIdentity();
    id = recordScan(id, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    app = reducer(app, { type: 'identity/replace', identity: id });
    const moved: ObservedSlot[] = id.slots.map((x) =>
      x.slotId === 'S1' ? { ...x, pos: [1, 1, 0] as [number, number, number] } : x,
    );
    app = reducer(app, { type: 'identity/slots/replace', slots: moved });
    const r = reconcile(app.project.identity)!;
    expect(r.staleEvidence).toHaveLength(1);
    expect(r.totalMatchings).toBe(4n);
  });

  it('策略切换与起点设置可撤销', () => {
    let app = initAppState(seedProject());
    app = reducer(app, { type: 'identity/replace', identity: withSampleIdentity() });
    app = reducer(app, { type: 'identity/strategy', strategy: 'min-expected-remaining' });
    expect(app.project.identity.strategy).toBe('min-expected-remaining');
    app = reducer(app, { type: 'identity/start', coord: 5 });
    expect(app.project.identity.startCoord).toBe(5);
    expect(app.project.identity.currentCoord).toBe(5);
    app = reducer(app, { type: 'undo' });
    expect(app.project.identity.startCoord).toBe(0);
    app = reducer(app, { type: 'undo' });
    expect(app.project.identity.strategy).toBe('nearest-informative');
  });
});
