// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import App from './App';

afterEach(cleanup);

/**
 * 端到端：载入题目样例 → 4 匹配待核 → 策略推荐 → 模拟扫描唯一 → 全局排除确认
 * → 读失败不排除 → 异常身份；jsdom 无 WebGL/IndexedDB，应用应降级不崩溃。
 */
describe('App 实扫核对集成', () => {
  it('样例全流程：4 匹配 → 扫描锁定 → 全局排除唯一 → 确认', async () => {
    render(<App />);
    await waitFor(() => expect(document.querySelectorAll('.cargo-row').length).toBe(2));

    // 进入实扫核对页并一键载入样例
    fireEvent.click(screen.getByRole('button', { name: '实扫核对' }));
    fireEvent.click(screen.getByRole('button', { name: /一键载入题目样例/ }));
    await waitFor(() => expect(document.body.textContent).toContain('身份待核'));
    expect(document.body.textContent).toContain('P-A');

    // 恰 4 个完美匹配
    expect(document.body.textContent).toMatch(/完美匹配总数[\s\S]*4/);
    // 全部完美匹配可展开
    fireEvent.click(screen.getByText(/全部完美匹配/));
    await waitFor(() => expect(document.querySelectorAll('ol li').length).toBe(4));

    // 期望剩余最小策略默认最近策略 → 切到期望模型，推荐应指向 S1
    const strategySelect = screen.getByDisplayValue('最近的尚有信息货位');
    fireEvent.change(strategySelect, { target: { value: 'min-expected-remaining' } });
    await waitFor(() => expect(document.body.textContent).toContain('推荐先扫 S1'));
    expect(document.body.textContent).toContain('1.5');

    // 对 S1 执行模拟扫描（真值 P-B）→ 全局唯一
    const slotCards = document.querySelectorAll('.candidate');
    const s1Card = [...slotCards].find((el) => el.textContent?.includes('S1'))!;
    fireEvent.click(within(s1Card as HTMLElement).getByRole('button', { name: '模拟扫描' }));
    await waitFor(() => expect(document.body.textContent).toContain('全局唯一'));
    // S2 经全局排除锁定 Q-C，依据可展开
    expect(document.body.textContent).toContain('Q-C');

    // 确认身份对应
    fireEvent.click(screen.getByRole('button', { name: /确认身份对应/ }));
    await waitFor(() => expect(document.body.textContent).toContain('已确认 3 槽'));
    expect(document.body.textContent).toContain('全局排除');
  }, 30000);

  it('读失败不排除候选；意外身份转异常且不报合格', async () => {
    render(<App />);
    await waitFor(() => expect(document.querySelectorAll('.cargo-row').length).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: '实扫核对' }));
    fireEvent.click(screen.getByRole('button', { name: /一键载入题目样例/ }));
    await waitFor(() => expect(document.body.textContent).toContain('身份待核'));

    const slotCards = () => document.querySelectorAll('.candidate');
    const cardOf = (sid: string) =>
      [...slotCards()].find((el) => el.textContent?.includes(sid)) as HTMLElement;

    // 安排 S2 下次读失败并扫描 → 失败计数 +1，仍是 4 匹配
    fireEvent.click(within(cardOf('S2')).getByRole('button', { name: '安排下次读失败' }));
    fireEvent.click(within(cardOf('S2')).getByRole('button', { name: '模拟扫描' }));
    await waitFor(() => expect(document.body.textContent).toContain('失败 1'));
    expect(document.body.textContent).toContain('读失败（不排除候选）');
    expect(document.body.textContent).toMatch(/完美匹配总数[\s\S]*4/);

    // 手动录入意外箱号 → 异常状态
    const s0 = cardOf('S0');
    const input = within(s0).getByPlaceholderText('手动录入意外箱号');
    fireEvent.change(input, { target: { value: 'X-99' } });
    fireEvent.click(within(s0).getByRole('button', { name: '录入异常' }));
    await waitFor(() => expect(document.body.textContent).toContain('异常：未消解矛盾'));
    expect(document.body.textContent).toContain('unknown-identity');
    // 矛盾证据保留，确认按钮仍禁用
    const confirmBtn = screen.getByRole('button', { name: /确认身份对应/ }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
  }, 30000);
});
