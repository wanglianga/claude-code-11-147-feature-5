import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import AutoLoadPanel from './components/AutoLoadPanel';
import CargoPanel from './components/CargoPanel';
import IdentityPanel from './components/identity/IdentityPanel';
import Inspector from './components/Inspector';
import ProjectPanel from './components/ProjectPanel';
import TopBar from './components/TopBar';
import ValidationPanel from './components/ValidationPanel';
import Viewport3D from './components/Viewport3D';
import {
  deleteProject,
  getLastProjectId,
  listProjects,
  loadProject,
  newProjectId,
  ProjectMeta,
  saveProject,
  setLastProjectId,
} from './db';
import { confirmIdentities, recordScan } from './identity/evidence';
import { buildFrozenPlan, FreezeError } from './identity/plan';
import { exportIdentityJSON, replayIdentityJSON, ReplayError } from './identity/replay';
import {
  sampleCargo,
  sampleIdentity,
  samplePlacements,
} from './identity/sample';
import { armReadFailure, simulateScan } from './identity/simulator';
import { reconcile } from './identity/reconcile';
import { emptyProject, newCargoId, seedProject } from './project';
import { initAppState, reducer } from './store';
import { IVec3 } from './types';
import { validateProject } from './validate';

type Tab = 'inspect' | 'validate' | 'auto' | 'identity' | 'project';

export default function App() {
  const [state, dispatch] = useReducer(reducer, undefined, () => initAppState(seedProject()));
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectList, setProjectList] = useState<ProjectMeta[]>([]);
  const [ready, setReady] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('inspect');
  const [showSupport, setShowSupport] = useState(true);
  const [saveNote, setSaveNote] = useState('尚未保存');
  const initRef = useRef(false);

  // 启动：恢复最近工程，否则写入种子示例（刷新不丢数据）
  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    (async () => {
      try {
        let metas = await listProjects();
        let state0 = null;
        let id0 = getLastProjectId();
        if (id0) state0 = await loadProject(id0);
        if (!state0 && metas.length > 0) {
          id0 = metas[0].id;
          state0 = await loadProject(id0);
        }
        if (state0 && id0) {
          dispatch({ type: 'project/replace', project: state0 });
          setProjectId(id0);
        } else {
          const seed = seedProject();
          const id = newProjectId();
          await saveProject(id, seed);
          setLastProjectId(id);
          setProjectId(id);
          metas = await listProjects();
        }
        setProjectList(metas);
        setSaveNote('已从本地存储恢复');
      } catch (e) {
        console.error('IndexedDB 初始化失败', e);
        setSaveNote('本地存储不可用');
      } finally {
        setReady(true);
      }
    })();
  }, []);

  // 自动保存（防抖），三维图与清单共用同一份状态
  useEffect(() => {
    if (!ready || !projectId) return;
    const t = setTimeout(async () => {
      try {
        await saveProject(projectId, state.project);
        setLastProjectId(projectId);
        setProjectList(await listProjects());
        setSaveNote(`已自动保存 ${new Date().toLocaleTimeString()}`);
      } catch {
        setSaveNote('保存失败');
      }
    }, 400);
    return () => clearTimeout(t);
  }, [state.project, ready, projectId]);

  // 撤销/重做快捷键
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      } else if (k === 'y') {
        e.preventDefault();
        dispatch({ type: 'redo' });
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const { project } = state;
  const live = useMemo(
    () => validateProject(project.container, project.cargo, project.draft),
    [project.container, project.cargo, project.draft],
  );
  const identityResult = useMemo(() => reconcile(project.identity), [project.identity]);
  const selectedItem = project.cargo.find((c) => c.id === selectedId) ?? null;

  const selectCargo = (id: string | null) => {
    setSelectedId(id);
    if (id) setTab('inspect');
  };

  const addCargo = () => {
    const id = newCargoId(project.cargo);
    dispatch({
      type: 'cargo/add',
      item: { id, name: `新箱${id}`, dims: [1, 1, 1], weight: '1', allowedOrientations: ['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'], maxLoadOnTop: '10' },
    });
    selectCargo(id);
  };

  const switchProject = async (id: string) => {
    const st = await loadProject(id);
    if (!st) return;
    setProjectId(id);
    setLastProjectId(id);
    setSelectedId(null);
    dispatch({ type: 'project/replace', project: st });
  };

  const newProject = async () => {
    const name = window.prompt('新工程名称：', '未命名工程');
    if (name === null) return;
    const p = emptyProject(name.trim() || '未命名工程');
    const id = newProjectId();
    await saveProject(id, p);
    setProjectList(await listProjects());
    setProjectId(id);
    setLastProjectId(id);
    setSelectedId(null);
    dispatch({ type: 'project/replace', project: p });
  };

  const removeProject = async () => {
    if (!projectId) return;
    if (!window.confirm(`确定删除工程「${project.name}」？此操作不可恢复。`)) return;
    await deleteProject(projectId);
    const metas = await listProjects();
    setProjectList(metas);
    if (metas.length > 0) {
      await switchProject(metas[0].id);
    } else {
      const seed = seedProject();
      const id = newProjectId();
      await saveProject(id, seed);
      setProjectList(await listProjects());
      setProjectId(id);
      setLastProjectId(id);
      setSelectedId(null);
      dispatch({ type: 'project/replace', project: seed });
    }
  };

  const previewMove = (cargoId: string, pos: IVec3) =>
    dispatch({ type: 'placement/set', cargoId, patch: { pos }, transient: true });

  // —— 装载身份实扫核对 ——
  const id = project.identity;
  const nowIso = () => new Date().toISOString();

  const loadSampleScene = () => {
    const identity = sampleIdentity(nowIso());
    dispatch({
      type: 'identity/load-scene',
      container: { L: 6, W: 2, H: 2 },
      cargo: sampleCargo(),
      placements: samplePlacements(),
      identity,
    });
    setSelectedSlot(null);
    setTab('identity');
  };

  const freezePlan = (tolerance: [number, number, number]) => {
    try {
      const plan = buildFrozenPlan(project.cargo, project.draft, tolerance, {
        cargoVersion: project.cargoVersion,
        draftVersion: project.draftVersion,
        frozenAt: nowIso(),
      });
      dispatch({ type: 'identity/freeze', plan });
    } catch (e) {
      alert(`无法冻结：${(e as FreezeError).message}`);
    }
  };

  const runScan = (slotId: string) => {
    if (!id.simulator) {
      alert('尚未建立现场模拟器：请先“一键载入题目样例”，或配置隐藏真实分配。');
      return;
    }
    const { sim, outcome } = simulateScan(id.simulator, slotId);
    // 模拟器更新与证据录入合并为一笔，保证整笔撤销
    const rec = recordScan({ ...id, simulator: sim }, slotId, outcome, nowIso());
    dispatch({ type: 'identity/replace', identity: rec.state });
    if (rec.anomaly) alert(`扫描异常：${rec.anomaly.message}`);
  };

  const armFail = (slotId: string) => {
    if (!id.simulator) return;
    dispatch({ type: 'identity/simulator', simulator: armReadFailure(id.simulator, slotId) });
  };

  const recordUnexpected = (slotId: string, fullId: string) => {
    const rec = recordScan(id, slotId, { kind: 'success', fullId }, nowIso());
    dispatch({ type: 'identity/replace', identity: rec.state });
    if (rec.anomaly) alert(`扫描异常：${rec.anomaly.message}`);
  };

  const confirmIdentity = () => {
    try {
      dispatch({ type: 'identity/replace', identity: confirmIdentities(id, nowIso()) });
    } catch (e) {
      alert(`无法确认：${(e as Error).message}`);
    }
  };

  const exportIdentity = () => {
    if (!id.plan) {
      alert('尚未冻结计划，无可导出的核对数据。');
      return;
    }
    const blob = new Blob([exportIdentityJSON(id, nowIso())], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name}.identity.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importIdentity = async (file: File) => {
    const text = await file.text();
    try {
      const rep = replayIdentityJSON(text);
      if (
        !window.confirm(
          `复演得到 ${rep.state.slots.length} 个观测槽、${rep.state.evidence.length} 条扫描，最终状态：${
            rep.final?.status ?? 'unknown'
          }。\n读入端已忽略文件内合格标签并逐条重算，是否载入到当前工程的核对会话？`,
        )
      )
        return;
      dispatch({ type: 'identity/replace', identity: rep.state });
      setTab('identity');
    } catch (e) {
      alert(`复演失败：${(e as ReplayError).message}`);
    }
  };

  return (
    <div className="app">
      <TopBar
        project={project}
        projectId={projectId}
        projectList={projectList}
        canUndo={state.past.length > 0}
        canRedo={state.future.length > 0}
        saveNote={saveNote}
        identityResult={identityResult}
        onSwitchProject={(id) => void switchProject(id)}
        onNewProject={() => void newProject()}
        onDeleteProject={() => void removeProject()}
        onUndo={() => dispatch({ type: 'undo' })}
        onRedo={() => dispatch({ type: 'redo' })}
      />
      <div className="main">
        <CargoPanel
          cargo={project.cargo}
          placements={project.draft}
          live={live}
          selectedId={selectedId}
          onSelect={selectCargo}
          onAdd={addCargo}
        />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <Viewport3D
            container={project.container}
            cargo={project.cargo}
            placements={project.draft}
            violations={live.violations}
            selectedId={selectedId}
            showSupportLines={showSupport}
            onSelect={selectCargo}
            onDragCheckpoint={() => dispatch({ type: 'history/checkpoint' })}
            onPreviewMove={previewMove}
            identitySlots={project.identity.slots}
            identityReconcile={identityResult}
            identityMode={tab === 'identity'}
            selectedSlotId={selectedSlot}
            route={project.identity.route}
            onSelectSlot={(sid) => {
              setSelectedSlot(sid);
              if (sid) setTab('identity');
            }}
          />
          <div style={{ padding: '2px 10px', background: '#eceff2', fontSize: 12, display: 'flex', gap: 14 }}>
            <label>
              <input type="checkbox" checked={showSupport} onChange={(e) => setShowSupport(e.target.checked)} /> 显示支承链
            </label>
            <span className="small">
              占长 {live.maxXEnd} / {project.container.L} · 堆高 {live.maxZEnd} / {project.container.H} · 违规 {live.violations.length} 项
            </span>
          </div>
        </div>
        <div className="panel panel-right">
          <div className="tabs">
            {(
              [
                ['inspect', '检查器'],
                ['validate', `校验${live.violations.length ? `(${live.violations.length})` : ''}`],
                ['auto', '自动装载'],
                ['identity', '实扫核对'],
                ['project', '工程'],
              ] as [Tab, string][]
            ).map(([k, label]) => (
              <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
          </div>
          <div className="tab-body">
            {tab === 'inspect' && (
              <Inspector
                item={selectedItem}
                container={project.container}
                cargo={project.cargo}
                placements={project.draft}
                live={live}
                dispatch={dispatch}
              />
            )}
            {tab === 'validate' && <ValidationPanel project={project} live={live} dispatch={dispatch} onSelectCargo={selectCargo} />}
            {tab === 'auto' && <AutoLoadPanel project={project} dispatch={dispatch} />}
            {tab === 'identity' && (
              <IdentityPanel
                identity={project.identity}
                reconcile={identityResult}
                dispatch={dispatch}
                selectedSlot={selectedSlot}
                onSelectSlot={setSelectedSlot}
                onScan={runScan}
                onUnexpected={recordUnexpected}
                onArmFail={armFail}
                onConfirm={confirmIdentity}
                onFreeze={freezePlan}
                onLoadSample={loadSampleScene}
                onExport={exportIdentity}
                onImport={(f) => void importIdentity(f)}
              />
            )}
            {tab === 'project' && <ProjectPanel project={project} dispatch={dispatch} />}
          </div>
        </div>
      </div>
      <div className="footer">
        <span>虚构数据演示 · 不构成真实运输安全依据</span>
        <span>全部数据仅存于本机浏览器 IndexedDB</span>
      </div>
    </div>
  );
}
