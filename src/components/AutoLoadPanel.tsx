import { useRef, useState } from 'react';
import { explainOutcome, SearchOutcome, searchWithTradeoff } from '../search';
import { Action } from '../store';
import { IVec3, ObjectiveMode, ProjectState } from '../types';

interface Props {
  project: ProjectState;
  dispatch: React.Dispatch<Action>;
}

const MAX_AUTO_ITEMS = 10;

/** 自动装载：用户给有限位置网格与搜索预算，程序自选算法提出完整候选；未找齐不放半车。 */
export default function AutoLoadPanel({ project, dispatch }: Props) {
  const [grid, setGrid] = useState<IVec3>([1, 1, 1]);
  const [budget, setBudget] = useState(200000);
  const [mode, setMode] = useState<ObjectiveMode>('length');
  const [running, setRunning] = useState(false);
  const [nodes, setNodes] = useState(0);
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  const [altOutcome, setAltOutcome] = useState<SearchOutcome | null>(null);
  const abortRef = useRef<{ aborted: boolean } | null>(null);

  const itemCount = project.cargo.length;
  const tooMany = itemCount > MAX_AUTO_ITEMS;

  const run = async () => {
    setRunning(true);
    setNodes(0);
    setOutcome(null);
    setAltOutcome(null);
    const signal = { aborted: false };
    abortRef.current = signal;
    try {
      const { main, alternative } = await searchWithTradeoff(
        { container: project.container, cargo: project.cargo, grid, budget, mode },
        (n) => setNodes(n),
        signal,
      );
      setOutcome(main);
      setAltOutcome(alternative);
      setNodes(main.nodesExplored);
      dispatch({
        type: 'search/record',
        record: {
          cargoVersion: project.cargoVersion,
          ranAt: new Date().toISOString(),
          grid,
          budget,
          nodesExplored: main.nodesExplored,
          exhausted: main.exhausted,
          provenOptimal: main.provenOptimal,
          candidateCount: main.candidates.length,
          mode,
        },
      });
    } catch (e) {
      alert(`搜索出错：${(e as Error).message}`);
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const apply = (idx: number) => {
    if (!outcome) return;
    const cand = outcome.candidates[idx];
    dispatch({
      type: 'draft/set',
      placements: cand.placements.map((p) => ({ ...p, pos: [...p.pos] as [number, number, number] })),
    });
  };

  return (
    <div>
      <div className="section">
        <h4>搜索设置</h4>
        {tooMany && (
          <div className="warn-box">当前 {itemCount} 件货物，超过自动装载上限 {MAX_AUTO_ITEMS} 件；请减少货物或改用手工摆放。</div>
        )}
        {itemCount === 0 && <div className="warn-box">清单为空，无法搜索。</div>}
        <div className="field">
          <label>网格步长 x/y/z</label>
          {[0, 1, 2].map((i) => (
            <input
              key={i}
              style={{ width: 44, flex: 'none' }}
              value={grid[i]}
              onChange={(e) => {
                const v = Math.max(1, Math.floor(Number(e.target.value) || 1));
                setGrid((g) => {
                  const ng = [...g] as IVec3;
                  ng[i] = v;
                  return ng;
                });
              }}
            />
          ))}
        </div>
        <div className="field">
          <label>搜索预算</label>
          <input
            type="number"
            min={100}
            step={1000}
            value={budget}
            onChange={(e) => setBudget(Math.max(100, Math.floor(Number(e.target.value) || 100)))}
          />
        </div>
        <div className="field">
          <label>目标顺序</label>
          <select value={mode} onChange={(e) => setMode(e.target.value as ObjectiveMode)}>
            <option value="length">先最短占长，后最低堆高</option>
            <option value="height">先最低堆高，后最短占长</option>
          </select>
        </div>
        <div className="small">并列时按箱号自然序的位置/姿态向量稳定裁决；算法由程序自选（DFS 回溯 + 增量校验）。</div>
        <div className="btn-row">
          {!running ? (
            <button className="primary" disabled={tooMany || itemCount === 0} onClick={run}>
              开始搜索
            </button>
          ) : (
            <button className="danger" onClick={() => abortRef.current && (abortRef.current.aborted = true)}>
              取消搜索
            </button>
          )}
        </div>
        {running && (
          <>
            <div className="progress">
              <div style={{ width: `${Math.min(100, (nodes / budget) * 100)}%` }} />
            </div>
            <div className="small">已探索 {nodes.toLocaleString()} / 预算 {budget.toLocaleString()} 节点</div>
          </>
        )}
      </div>

      {outcome && (
        <div className="section">
          <h4>搜索结果</h4>
          <div className={outcome.candidates.length ? 'ok-box' : 'warn-box'} style={{ whiteSpace: 'pre-line' }}>
            {explainOutcome(outcome, mode, project.container, altOutcome)}
          </div>
          {outcome.candidates.map((c, i) => (
            <div key={i} className={`candidate ${i === 0 ? 'best' : ''}`}>
              <div>
                <b>候选 {i + 1}</b>
                {i === 0 && '（推荐）'}：占长 {c.maxXEnd} · 堆高 {c.maxZEnd}
              </div>
              <div className="mono" style={{ margin: '4px 0' }}>
                {c.placements
                  .slice()
                  .sort((a, b) => a.cargoId.localeCompare(b.cargoId, undefined, { numeric: true }))
                  .map((p) => `${p.cargoId}@(${p.pos.join(',')})${p.orientation}${p.supportId ? `←${p.supportId}` : ''}`)
                  .join('  ')}
              </div>
              <button onClick={() => apply(i)}>应用到草稿（整笔，可撤销）</button>
            </div>
          ))}
          {project.searchRecord && (
            <div className="small">
              搜索覆盖记录：货 v{project.searchRecord.cargoVersion}
              {project.searchRecord.cargoVersion !== project.cargoVersion && '（货源已变更，记录失效）'} ·{' '}
              {project.searchRecord.nodesExplored.toLocaleString()} 节点 ·{' '}
              {project.searchRecord.provenOptimal ? '空间穷尽' : project.searchRecord.exhausted ? '预算耗尽' : '已取消'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
