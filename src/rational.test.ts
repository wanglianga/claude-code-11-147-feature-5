import { describe, expect, it } from 'vitest';
import { Rat } from './rational';

describe('有理数', () => {
  it('解析整数/小数/分数并约分', () => {
    expect(Rat.parse('10').toString()).toBe('10');
    expect(Rat.parse('2.5').toString()).toBe('5/2');
    expect(Rat.parse(' 5 / 2 ').toString()).toBe('5/2');
    expect(Rat.parse('0.75').toString()).toBe('3/4');
    expect(Rat.parse('4/2').toString()).toBe('2');
  });
  it('拒绝非法输入与零分母', () => {
    expect(() => Rat.parse('')).toThrow();
    expect(() => Rat.parse('abc')).toThrow();
    expect(() => Rat.parse('1/0')).toThrow();
  });
  it('加法与比较精确', () => {
    expect(Rat.parse('1/2').add(Rat.parse('1/3')).toString()).toBe('5/6');
    expect(Rat.parse('0.1').add(Rat.parse('0.2')).toString()).toBe('3/10');
    expect(Rat.parse('1/3').cmp(Rat.parse('0.3334'))).toBeLessThan(0);
    expect(Rat.parse('5').cmp(Rat.parse('5.0'))).toBe(0);
  });
  it('正性判断', () => {
    expect(Rat.parse('0.5').isPositive()).toBe(true);
    expect(Rat.parse('0').isPositive()).toBe(false);
  });
});
