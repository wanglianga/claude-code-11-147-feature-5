import { describe, expect, it } from 'vitest';
import { recordScan } from './evidence';
import { reconcile } from './reconcile';
import {
  exportIdentityJSON,
  IDENTITY_FORMAT,
  replayCancellation,
  ReplayError,
  replayIdentityJSON,
} from './replay';
import { emptyIdentityState, IdentityState } from './types';
import { sampleFrozenPlan, sampleSlots } from './sample';

const NOW = '2026-12-04T00:00:00Z';

function baseState(): IdentityState {
  const s = emptyIdentityState();
  s.plan = sampleFrozenPlan(NOW);
  s.planVersion = 1;
  s.slots = sampleSlots();
  s.observationVersion = 1;
  return s;
}

describe('导出与逐条复演', () => {
  it('往返：导出后由读入端逐条复演，结论与实时一致', () => {
    let s = baseState();
    s = recordScan(s, 'S1', { kind: 'read-failed' }, NOW).state;
    s = recordScan(s, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    const json = exportIdentityJSON(s, NOW);
    const rep = replayIdentityJSON(json);
    expect(rep.final!.status).toBe('unique');
    expect(rep.final!.uniqueMapping!.get('S2')).toBe('Q-C');
    // 复演步骤记录了每条证据后的状态迁移
    expect(rep.steps).toHaveLength(2);
    expect(rep.steps[0].statusAfter).toBe('ambiguous');
    expect(rep.steps[1].statusAfter).toBe('unique');
    expect(rep.state.failureCount).toBe(1);
    expect(rep.state.successCount).toBe(1);
  });

  it('复演不信任文件内 proof：篡改 proof 不影响重算结论', () => {
    const s = baseState();
    const json = exportIdentityJSON(s, NOW).replace('"status": "ambiguous"', '"status": "unique"');
    const rep = replayIdentityJSON(json);
    // 实际仍有 4 个匹配，proof 被忽略
    expect(rep.final!.status).toBe('ambiguous');
    expect(rep.final!.totalMatchings).toBe(4n);
  });

  it('重复完整箱号在复演时被拒绝', () => {
    const s = baseState();
    let json = exportIdentityJSON(s, NOW);
    json = json.replace('"fullId": "P-B"', '"fullId": "P-A"');
    expect(() => replayIdentityJSON(json)).toThrow(ReplayError);
  });

  it('错扫读数复演为 candidate-conflict 异常且证据保留', () => {
    let s = baseState();
    s = recordScan(s, 'S0', { kind: 'success', fullId: 'Q-C' }, NOW).state;
    const rep = replayIdentityJSON(exportIdentityJSON(s, NOW));
    expect(rep.final!.status).toBe('anomaly');
    expect(rep.state.evidence).toHaveLength(1);
    expect(rep.state.anomalies[0].kind).toBe('candidate-conflict');
  });

  it('意外身份复演为 unknown-identity 异常', () => {
    let s = baseState();
    s = recordScan(s, 'S2', { kind: 'success', fullId: 'ZZ-9' }, NOW).state;
    const rep = replayIdentityJSON(exportIdentityJSON(s, NOW));
    expect(rep.final!.status).toBe('anomaly');
    expect(rep.state.anomalies[0].kind).toBe('unknown-identity');
  });

  it('无完美匹配：超差槽复演出 no-perfect-match 与 Hall 诊断', () => {
    const s = baseState();
    s.slots = s.slots.map((x) => (x.slotId === 'S2' ? { ...x, pos: [9, 0, 0] as [number, number, number] } : x));
    const rep = replayIdentityJSON(exportIdentityJSON(s, NOW));
    expect(rep.final!.status).toBe('no-perfect-match');
    expect(rep.final!.diagnosis!.emptySlots).toContain('S2');
  });

  it('取消：清空会话后回到 4 匹配的初始核对态', () => {
    let s = baseState();
    s = recordScan(s, 'S0', { kind: 'success', fullId: 'P-A' }, NOW).state;
    const cancelled = replayCancellation(s);
    expect(cancelled.evidence).toHaveLength(0);
    expect(reconcile(cancelled)!.totalMatchings).toBe(4n);
  });

  it('刷新等价：从空状态复演同一文件得到相同匹配总数与状态', () => {
    let s = baseState();
    s = recordScan(s, 'S0', { kind: 'success', fullId: 'P-A' }, NOW).state;
    s = recordScan(s, 'S2', { kind: 'read-failed' }, NOW).state;
    const json = exportIdentityJSON(s, NOW);
    const fresh1 = replayIdentityJSON(json);
    const fresh2 = replayIdentityJSON(json);
    expect(fresh1.final!.totalMatchings).toBe(fresh2.final!.totalMatchings);
    expect(fresh1.final!.status).toBe(fresh2.final!.status);
  });

  it('格式/版本不符与坏 JSON 报错', () => {
    expect(() => replayIdentityJSON('{bad')).toThrow(ReplayError);
    expect(() => replayIdentityJSON(JSON.stringify({ format: 'other' }))).toThrow(IDENTITY_FORMAT);
    expect(() =>
      replayIdentityJSON(JSON.stringify({ format: IDENTITY_FORMAT, formatVersion: 99 })),
    ).toThrow(/formatVersion/);
  });

  it('读失败步骤单独记录且不改变候选', () => {
    let s = baseState();
    s = recordScan(s, 'S1', { kind: 'read-failed' }, NOW).state;
    const rep = replayIdentityJSON(exportIdentityJSON(s, NOW));
    expect(rep.steps[0].outcome).toEqual({ kind: 'read-failed' });
    expect(rep.final!.totalMatchings).toBe(4n);
  });
});
