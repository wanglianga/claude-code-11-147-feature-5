import { describe, expect, it } from 'vitest';
import { recordScan, confirmIdentities, resetSession, resolveAnomaly, totalWalk } from './evidence';
import { reconcile } from './reconcile';
import { evaluateChoices } from './recommend';
import { armReadFailure, createSimulator, simulateScan } from './simulator';
import {
  emptyIdentityState,
  IdentityState,
  ObservedSlot,
} from './types';
import { sampleFrozenPlan, sampleGroundTruth, sampleSlots } from './sample';

const NOW = '2026-12-04T00:00:00Z';

function baseState(): IdentityState {
  const s = emptyIdentityState();
  s.plan = sampleFrozenPlan(NOW);
  s.planVersion = 1;
  s.slots = sampleSlots();
  s.observationVersion = 1;
  return s;
}

const coordOf = (s: IdentityState) => (id: string) => s.slots.find((x) => x.slotId === id)!.checkCoord;

describe('核对推导 reconcile', () => {
  it('样例：S0 只许 A/B、三槽几何全相连，恰 4 个完美匹配', () => {
    const r = reconcile(baseState())!;
    expect(r.status).toBe('ambiguous');
    expect(r.totalMatchings).toBe(4n);
    expect(r.perSlot.get('S0')!.geometryCandidates).toEqual(['P-A', 'P-B']);
    expect(r.perSlot.get('S1')!.geometryCandidates).toEqual(['P-A', 'P-B', 'Q-C']);
    expect(r.enumerated).toHaveLength(4);
  });

  it('前缀规则：部分标签 P- 排除 Q-C', () => {
    const s = baseState();
    s.slots = s.slots.map((x) => (x.slotId === 'S2' ? { ...x, partialLabel: 'Q' } : x));
    const r = reconcile(s)!;
    expect(r.perSlot.get('S2')!.geometryCandidates).toEqual(['Q-C']);
  });

  it('位置容差是每轴绝对差上限：超差槽无候选 → 无完美匹配 + Hall 诊断', () => {
    const s = baseState();
    // 把 S2 移到 x=9，与最近计划箱 x=2 差 7 > 容差 2
    s.slots = s.slots.map((x) => (x.slotId === 'S2' ? { ...x, pos: [9, 0, 0] as [number, number, number] } : x));
    const r = reconcile(s)!;
    expect(r.status).toBe('no-perfect-match');
    expect(r.diagnosis!.emptySlots).toContain('S2');
  });

  it('姿态/尺寸不符不产生候选', () => {
    const s = baseState();
    s.slots = s.slots.map((x) => (x.slotId === 'S0' ? { ...x, dims: [2, 2, 2] } : x));
    const r = reconcile(s)!;
    expect(r.perSlot.get('S0')!.geometryCandidates).toEqual([]);
    expect(r.status).toBe('no-perfect-match');
  });

  it('成功扫描锁定并经全局排除使他槽唯一；读失败不排除候选', () => {
    let s = baseState();
    // S1 读失败：不改变可行匹配数
    let rec = recordScan(s, 'S1', { kind: 'read-failed' }, NOW);
    s = rec.state;
    expect(s.failureCount).toBe(1);
    expect(reconcile(s)!.totalMatchings).toBe(4n);

    // S1 扫到 P-B：S1 锁定，剩余 S0∈{A}、S2∈{A,C} 组合后应唯一
    rec = recordScan(s, 'S1', { kind: 'success', fullId: 'P-B' }, NOW);
    s = rec.state;
    const r = reconcile(s)!;
    expect(r.status).toBe('unique');
    expect(r.uniqueMapping!.get('S1')).toBe('P-B');
    expect(r.uniqueMapping!.get('S0')).toBe('P-A');
    expect(r.uniqueMapping!.get('S2')).toBe('Q-C');
    expect(r.uniqueBasis.get('S1')).toBe('scan');
    expect(r.uniqueBasis.get('S2')).toBe('global-exclusion');
    // 全局排除依据可展开：S2 的可行候选只剩 Q-C，P-A/P-B 被排除
    const d2 = r.perSlot.get('S2')!;
    expect(d2.feasibleBoxes).toEqual(['Q-C']);
    expect(d2.excludedByGlobal.sort()).toEqual(['P-A', 'P-B']);
  });

  it('扫描结果进入证据后重算，不覆盖另一槽', () => {
    let s = baseState();
    const r0 = recordScan(s, 'S0', { kind: 'success', fullId: 'P-A' }, NOW);
    s = r0.state;
    // S1、S2 仍各自保留候选，未被直接写入身份
    const r = reconcile(s)!;
    expect(r.perSlot.get('S1')!.fixedBox).toBeNull();
    expect(r.perSlot.get('S1')!.feasibleBoxes.sort()).toEqual(['P-B', 'Q-C']);
  });

  it('意外身份（不在计划内）转异常且保留证据，不报合格', () => {
    let s = baseState();
    const rec = recordScan(s, 'S0', { kind: 'success', fullId: 'X-Z' }, NOW);
    s = rec.state;
    expect(rec.anomaly?.kind).toBe('unknown-identity');
    expect(reconcile(s)!.status).toBe('anomaly');
    // 证据未被删除
    expect(s.evidence).toHaveLength(1);
  });

  it('错扫（几何/标签不符的计划箱号）转 candidate-conflict', () => {
    let s = baseState();
    // S0 只许 P-A/P-B，扫到 Q-C 属候选冲突
    const rec = recordScan(s, 'S0', { kind: 'success', fullId: 'Q-C' }, NOW);
    s = rec.state;
    expect(rec.anomaly?.kind).toBe('candidate-conflict');
    expect(reconcile(s)!.status).toBe('anomaly');
  });

  it('同槽冲突读数转 evidence-conflict，两条都保留', () => {
    let s = baseState();
    s = recordScan(s, 'S1', { kind: 'success', fullId: 'P-A' }, NOW).state;
    const rec2 = recordScan(s, 'S1', { kind: 'success', fullId: 'Q-C' }, NOW);
    s = rec2.state;
    expect(rec2.anomaly?.kind).toBe('evidence-conflict');
    expect(s.evidence.filter((e) => e.slotId === 'S1')).toHaveLength(2);
    expect(reconcile(s)!.status).toBe('anomaly');
  });

  it('手动消解异常标记后，硬矛盾仍使 reconcile 判 anomaly', () => {
    let s = baseState();
    const rec = recordScan(s, 'S0', { kind: 'success', fullId: 'X-Z' }, NOW);
    s = rec.state;
    s = resolveAnomaly(s, rec.anomaly!.id);
    expect(s.anomalies[0].resolved).toBe(true);
    // 读数仍不在候选内，applyEvidence 仍产生 broken edge → anomaly
    expect(reconcile(s)!.status).toBe('anomaly');
  });

  it('观测改动使同槽旧证据按指纹过期（stale），不参与约束', () => {
    let s = baseState();
    s = recordScan(s, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    expect(reconcile(s)!.status).toBe('unique');
    // 改动 S1 位置 → 指纹变化
    const changed: ObservedSlot = { ...s.slots.find((x) => x.slotId === 'S1')!, pos: [1, 1, 0] as [number, number, number] };
    s.slots = s.slots.map((x) => (x.slotId === 'S1' ? changed : x));
    const r = reconcile(s)!;
    expect(r.staleEvidence).toHaveLength(1);
    expect(r.status).toBe('ambiguous');
    expect(r.totalMatchings).toBe(4n);
  });

  it('过期证据关联的异常不再阻塞核对（异常记录仍保留）', () => {
    let s = baseState();
    const rec = recordScan(s, 'S1', { kind: 'success', fullId: 'X-Z' }, NOW);
    s = rec.state;
    expect(reconcile(s)!.status).toBe('anomaly');
    // 改动 S1 指纹 → 该证据与其异常一同过期，核对回到待核而非异常
    const changed: ObservedSlot = { ...s.slots.find((x) => x.slotId === 'S1')!, pos: [1, 1, 0] as [number, number, number] };
    s.slots = s.slots.map((x) => (x.slotId === 'S1' ? changed : x));
    const r = reconcile(s)!;
    expect(r.status).toBe('ambiguous');
    expect(r.unresolvedAnomalies).toHaveLength(0);
    // 原始异常记录仍在状态中，未被删除
    expect(s.anomalies).toHaveLength(1);
  });

  it('全局唯一且几何合格才能确认；确认不改变证据', () => {
    let s = baseState();
    expect(() => confirmIdentities(s, NOW)).toThrow();
    s = recordScan(s, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    const before = s.evidence.length;
    s = confirmIdentities(s, NOW);
    expect(s.confirmations).toHaveLength(3);
    expect(s.confirmations.find((c) => c.slotId === 'S2')!.basis).toBe('global-exclusion');
    expect(s.evidence).toHaveLength(before);
  });

  it('走路费用按相邻检查点距离累计，成功计 1、失败另列', () => {
    let s = baseState();
    s = recordScan(s, 'S0', { kind: 'success', fullId: 'P-A' }, NOW).state; // 0→1
    s = recordScan(s, 'S2', { kind: 'read-failed' }, NOW).state; // 1→30
    expect(totalWalk(s)).toBe(30);
    expect(s.successCount).toBe(1);
    expect(s.failureCount).toBe(1);
  });

  it('取消会话清空证据/路线/计数，保留计划与观测', () => {
    let s = baseState();
    s = recordScan(s, 'S0', { kind: 'success', fullId: 'P-A' }, NOW).state;
    s = resetSession(s);
    expect(s.evidence).toHaveLength(0);
    expect(s.route).toEqual([{ slotId: null, coord: 0, seq: null }]);
    expect(s.plan).not.toBeNull();
    expect(s.slots).toHaveLength(3);
    expect(reconcile(s)!.totalMatchings).toBe(4n);
  });

  it('确认后新证据破坏唯一映射，旧确认按 evidence-changed 历史化且不再显示有效', () => {
    let s = baseState();
    s = recordScan(s, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    s = confirmIdentities(s, NOW);
    expect(s.confirmations).toHaveLength(3);
    // 对 S0 录入与当前唯一映射（S0=P-A）冲突的错扫 → 异常且唯一不再成立
    const rec = recordScan(s, 'S0', { kind: 'success', fullId: 'Q-C' }, NOW);
    s = rec.state;
    expect(rec.anomaly?.kind).toBe('candidate-conflict');
    expect(s.confirmations).toHaveLength(0);
    expect(s.history).toHaveLength(3);
    expect(s.history.every((h) => h.reason === 'evidence-changed')).toBe(true);
  });
});

describe('推荐策略（真值不泄漏）', () => {
  it('最近的尚有信息货位：起点选 S0（坐标 1）', () => {
    const s = baseState();
    const r = reconcile(s)!;
    const near = evaluateChoices(r, { currentCoord: 0, coordOf: coordOf(s), strategy: 'nearest-informative' });
    expect(near[0].slotId).toBe('S0');
  });

  it('期望剩余最小：S1=1.5 扫/14.5，优于 S0=2 扫/10，平局按路程槽号', () => {
    const s = baseState();
    const r = reconcile(s)!;
    const choices = evaluateChoices(r, { currentCoord: 0, coordOf: coordOf(s), strategy: 'min-expected-remaining' });
    expect(choices[0].slotId).toBe('S1');
    expect(choices[0].expectedScans).toBe(1.5);
    expect(choices[0].expectedWalk).toBe(14.5);
    const s0 = choices.find((c) => c.slotId === 'S0')!;
    expect(s0.expectedScans).toBe(2);
    expect(s0.expectedWalk).toBe(10);
  });

  it('已唯一锁定的槽不再被推荐', () => {
    let s = baseState();
    s = recordScan(s, 'S1', { kind: 'success', fullId: 'P-B' }, NOW).state;
    const r = reconcile(s)!;
    const choices = evaluateChoices(r, { currentCoord: 10, coordOf: coordOf(s), strategy: 'nearest-informative' });
    expect(choices.every((c) => c.slotId !== 'S1')).toBe(true);
  });
});

describe('现场模拟器', () => {
  it('建立时校验一一对应，重复箱号被拒', () => {
    const s = baseState();
    expect(() =>
      createSimulator({ S0: 'P-A', S1: 'P-A', S2: 'Q-C' }, s.plan!, s.slots, { planVersion: 1, observationVersion: 1 }),
    ).toThrow();
  });

  it('扫描返回真值；安排读失败后返回 read-failed 且不排除候选', () => {
    const s = baseState();
    let sim = createSimulator(sampleGroundTruth(), s.plan!, s.slots, { planVersion: 1, observationVersion: 1 });
    const ok = simulateScan(sim, 'S0');
    expect(ok.outcome).toEqual({ kind: 'success', fullId: 'P-A' });
    sim = armReadFailure(sim, 'S2');
    const fail = simulateScan(sim, 'S2');
    expect(fail.outcome).toEqual({ kind: 'read-failed' });
    // 失败标记只生效一次
    expect(simulateScan(fail.sim, 'S2').outcome).toEqual({ kind: 'success', fullId: 'Q-C' });
  });

  it('模拟端真值不进入推荐输入：recommend 只消费 reconcile 结果', () => {
    const s = baseState();
    const sim = createSimulator(sampleGroundTruth(), s.plan!, s.slots, { planVersion: 1, observationVersion: 1 });
    const r = reconcile(s)!;
    // 推荐结果与是否建立模拟器无关（同图同坐标同策略必相同）
    const a = evaluateChoices(r, { currentCoord: 0, coordOf: coordOf(s), strategy: 'min-expected-remaining' })[0];
    void sim;
    expect(a.slotId).toBe('S1');
  });
});
