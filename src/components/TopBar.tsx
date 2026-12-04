import { ProjectMeta } from '../db';
import { ProjectState } from '../types';
import { ReconcileResult } from '../identity/reconcile';

interface Props {
  project: ProjectState;
  projectId: string | null;
  projectList: ProjectMeta[];
  canUndo: boolean;
  canRedo: boolean;
  saveNote: string;
  identityResult: ReconcileResult | null;
  onSwitchProject: (id: string) => void;
  onNewProject: () => void;
  onDeleteProject: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

/** 顶栏：工程切换、整笔撤销/重做、版本与资格徽章。 */
export default function TopBar({
  project,
  projectId,
  projectList,
  canUndo,
  canRedo,
  saveNote,
  identityResult,
  onSwitchProject,
  onNewProject,
  onDeleteProject,
  onUndo,
  onRedo,
}: Props) {
  const { cargoVersion, draftVersion, validation, confirmed } = project;
  const valFresh = validation && validation.cargoVersion === cargoVersion && validation.draftVersion === draftVersion;
  const confFresh = confirmed && confirmed.cargoVersion === cargoVersion && confirmed.draftVersion === draftVersion;
  return (
    <div className="topbar">
      <span className="title">三维装载</span>
      <select value={projectId ?? ''} onChange={(e) => e.target.value && onSwitchProject(e.target.value)}>
        {projectList.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        {projectId && !projectList.some((p) => p.id === projectId) && <option value={projectId}>{project.name}</option>}
      </select>
      <button onClick={onNewProject}>新建工程</button>
      <button onClick={onDeleteProject} disabled={!projectId}>
        删除
      </button>
      <span style={{ width: 10 }} />
      <button onClick={onUndo} disabled={!canUndo} title="撤销整笔变化（Ctrl+Z）">
        ↩ 撤销
      </button>
      <button onClick={onRedo} disabled={!canRedo} title="重做（Ctrl+Shift+Z / Ctrl+Y）">
        ↪ 重做
      </button>
      <span style={{ width: 10 }} />
      <span className="badge">货 v{cargoVersion}</span>
      <span className="badge">草 v{draftVersion}</span>
      <span className={`badge ${valFresh ? (validation!.ok ? 'ok' : 'err') : 'warn'}`}>
        {valFresh ? (validation!.ok ? '校验✓' : `校验✗${validation!.violationCount}`) : validation ? '校验已失效' : '未记录校验'}
      </span>
      <span className={`badge ${confFresh ? 'ok' : confirmed ? 'err' : ''}`}>
        {confFresh ? '确认✓有效' : confirmed ? '确认已失效' : '未确认'}
      </span>
      {project.identity.plan && (
        <>
          <span className="badge">核对 计v{project.identity.planVersion}/观v{project.identity.observationVersion}</span>
          <span
            className={`badge ${
              identityResult?.status === 'unique' ? 'ok' : identityResult?.status === 'ambiguous' ? 'warn' : 'err'
            }`}
          >
            {identityResult
              ? identityResult.status === 'unique'
                ? '身份✓唯一'
                : identityResult.status === 'ambiguous'
                  ? '身份待核'
                  : identityResult.status === 'anomaly'
                    ? '身份异常'
                    : identityResult.status === 'no-perfect-match'
                      ? '无完美匹配'
                      : '核对中'
              : '待核对'}
          </span>
        </>
      )}
      <span style={{ flex: 1 }} />
      <span className="badge">{saveNote}</span>
    </div>
  );
}
