// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import App from './App';

afterEach(cleanup);

/**
 * 端到端集成（jsdom）：WebGL 走兜底分支，验证“清单→自动搜索→应用候选→校验→确认→版本失效”全流程。
 * IndexedDB 在 jsdom 不可用，App 应降级为“本地存储不可用”而不崩溃。
 */
describe('App 集成流程', () => {
  it('种子工程 → 自动搜索 → 应用 → 校验 → 确认 → 改重后资格失效', async () => {
    render(<App />);

    // 种子两件货物渲染进清单
    await waitFor(() => expect(document.querySelectorAll('.cargo-row').length).toBe(2));
    expect(screen.getByText('BX-01')).toBeTruthy();
    // WebGL 兜底提示
    expect(document.body.textContent).toContain('WebGL');
    // 未摆放时实时预检报缺件（校验页签内）
    fireEvent.click(screen.getByRole('button', { name: /^校验/ }));
    await waitFor(() => expect(document.body.textContent).toContain('缺件'));

    // 自动装载：先短占长模式应推荐叠放（占长2 堆高4）
    fireEvent.click(screen.getByRole('button', { name: '自动装载' }));
    fireEvent.click(screen.getByRole('button', { name: '开始搜索' }));
    await waitFor(() => expect(document.querySelectorAll('.candidate').length).toBeGreaterThan(0), {
      timeout: 15000,
    });
    const best = document.querySelector('.candidate.best')!;
    expect(best.textContent).toContain('占长 2');
    expect(best.textContent).toContain('堆高 4');
    expect(document.body.textContent).toContain('腾出纵向空间 4');
    fireEvent.click(best.querySelector('button')!);

    // 校验页：实时预检通过 → 确认装载
    fireEvent.click(screen.getByRole('button', { name: /^校验/ }));
    await waitFor(() => expect(document.querySelector('.ok-box')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /确认装载/ }));
    await waitFor(() => expect(screen.getByText('确认✓有效')).toBeTruthy());

    // 改上层 BX-02 重量（10→25 超 BX-01 承上载 20）→ 确认资格失效 + 超载违规出现
    fireEvent.click(document.querySelectorAll('.cargo-row')[1]);
    await waitFor(() => expect(screen.getByDisplayValue('10')).toBeTruthy());
    const weightInput = screen.getByDisplayValue('10');
    fireEvent.change(weightInput, { target: { value: '25' } });
    fireEvent.blur(weightInput);
    await waitFor(() => expect(screen.getByText('确认已失效')).toBeTruthy());
    // 超载违规（BX-01 上载 25 超过限额 20）在校验页签可见
    fireEvent.click(screen.getByRole('button', { name: /^校验/ }));
    await waitFor(() => expect(document.body.textContent).toContain('超过限额'));

    // 撤销整笔：重量恢复 10，确认资格回到有效
    fireEvent.click(screen.getByRole('button', { name: /撤销/ }));
    await waitFor(() => expect(screen.getByText('确认✓有效')).toBeTruthy());
  }, 30000);

  it('手工摆放相交被实时标出，撤销整笔移除', async () => {
    render(<App />);
    await waitFor(() => expect(document.querySelectorAll('.cargo-row').length).toBe(2));
    // 两件都加入草稿（默认都在原点 → 相交违规）
    for (const row of document.querySelectorAll('.cargo-row')) {
      fireEvent.click(row);
      await waitFor(() => expect(screen.getByRole('button', { name: '加入装载草稿' })).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: '加入装载草稿' }));
    }
    fireEvent.click(screen.getByRole('button', { name: /^校验/ }));
    await waitFor(() => expect(document.body.textContent).toContain('体积相交'));
    // 撤销一步应移除第二件的摆放，相交消失
    fireEvent.click(screen.getByRole('button', { name: /撤销/ }));
    await waitFor(() => expect(document.body.textContent).not.toContain('体积相交'));
  }, 30000);
});
