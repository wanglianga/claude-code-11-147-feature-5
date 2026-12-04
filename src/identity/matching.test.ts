import { describe, expect, it } from 'vitest';
import {
  buildGraph,
  countBySlotReading,
  countPerfectMatchings,
  enumeratePerfectMatchings,
  hallDiagnosis,
  maxBipartiteMatching,
  reduceByFixed,
} from './matching';

function graph(
  slots: string[],
  boxes: string[],
  edgeList: [string, string][],
) {
  const edges = new Map<string, Set<string>>();
  for (const s of slots) edges.set(s, new Set());
  for (const [s, b] of edgeList) edges.get(s)!.add(b);
  return buildGraph(slots, boxes, edges);
}

describe('二分图匹配核心', () => {
  it('Kuhn 求最大匹配（确定结果）', () => {
    const g = graph(['S0', 'S1'], ['A', 'B'], [
      ['S0', 'A'],
      ['S0', 'B'],
      ['S1', 'B'],
    ]);
    const m = maxBipartiteMatching(g);
    expect(m.size).toBe(2);
    expect(m.pairBox.get('S0')).toBe('A');
    expect(m.pairBox.get('S1')).toBe('B');
  });

  it('不允许不同槽重复使用同箱：只能匹配 1', () => {
    const g = graph(['S0', 'S1'], ['A'], [
      ['S0', 'A'],
      ['S1', 'A'],
    ]);
    expect(maxBipartiteMatching(g).size).toBe(1);
    expect(countPerfectMatchings(g)).toBe(0n);
  });

  it('样例全相连 3×3 恰有 3!=6 个完美匹配', () => {
    const g = graph(
      ['S0', 'S1', 'S2'],
      ['A', 'B', 'C'],
      ([] as [string, string][]).concat(
        ...['S0', 'S1', 'S2'].map((s) => ['A', 'B', 'C'].map((b) => [s, b] as [string, string])),
      ),
    );
    expect(countPerfectMatchings(g)).toBe(6n);
    expect(enumeratePerfectMatchings(g, 100).matchings).toHaveLength(6);
  });

  it('样例 S0 只许 A/B 时恰有 4 个完美匹配', () => {
    const edges: [string, string][] = [
      ['S0', 'A'],
      ['S0', 'B'],
      ...(['S1', 'S2'].flatMap((s) => ['A', 'B', 'C'].map((b) => [s, b] as [string, string]))),
    ];
    const g = graph(['S0', 'S1', 'S2'], ['A', 'B', 'C'], edges);
    expect(countPerfectMatchings(g)).toBe(4n);
    const en = enumeratePerfectMatchings(g, 100);
    expect(en.matchings).toHaveLength(4);
    expect(en.truncated).toBe(false);
  });

  it('Hall 诊断：空候选槽与邻集不足的槽组', () => {
    const g = graph(['S0', 'S1', 'S2'], ['A', 'B'], [
      ['S0', 'A'],
      ['S1', 'A'],
      ['S2', 'A'],
    ]);
    const d = hallDiagnosis(g);
    expect(d.unmatchedSlots.length).toBeGreaterThan(0);
    expect(d.hallWitness).not.toBeNull();
    expect(d.hallWitness!.neighborBoxes.length).toBeLessThan(d.hallWitness!.slots.length);
  });

  it('空候选槽被显式列出（多槽/缺件）', () => {
    const g = graph(['S0', 'S1'], ['A'], [['S0', 'A']]);
    const d = hallDiagnosis(g);
    expect(d.emptySlots).toEqual(['S1']);
  });

  it('每槽每读数计数：强制指派后的剩余匹配数', () => {
    const g = graph(['S0', 'S1'], ['A', 'B'], [
      ['S0', 'A'],
      ['S0', 'B'],
      ['S1', 'A'],
      ['S1', 'B'],
    ]);
    const per = countBySlotReading(g);
    expect(per.get('S0')!.get('A')).toBe(1n);
    expect(per.get('S0')!.get('B')).toBe(1n);
  });

  it('reduceByFixed：固定边不存在或同箱双槽返回 null', () => {
    const g = graph(['S0', 'S1'], ['A', 'B'], [
      ['S0', 'A'],
      ['S1', 'A'],
      ['S1', 'B'],
    ]);
    expect(reduceByFixed(g, new Map([['S0', 'B']]))).toBeNull();
    const fixed = new Map([
      ['S0', 'A'],
      ['S1', 'A'],
    ]);
    expect(reduceByFixed(g, fixed)).toBeNull();
    const ok = reduceByFixed(g, new Map([['S0', 'A']]));
    expect(ok!.slotIds).toEqual(['S1']);
    expect(ok!.boxIds).toEqual(['B']);
  });

  it('枚举 cap 截断标记 truncated', () => {
    const g = graph(['S0', 'S1', 'S2', 'S3'], ['A', 'B', 'C', 'D'],
      ([] as [string, string][]).concat(
        ...['S0', 'S1', 'S2', 'S3'].map((s) => ['A', 'B', 'C', 'D'].map((b) => [s, b] as [string, string])),
      ));
    const en = enumeratePerfectMatchings(g, 10);
    expect(en.matchings).toHaveLength(10);
    expect(en.truncated).toBe(true);
    expect(countPerfectMatchings(g)).toBe(24n);
  });
});
