import { Action } from '../store';
import { ProjectState } from '../types';
import { ValidationResult } from '../validate';

interface Props {
  project: ProjectState;
  live: ValidationResult;
  dispatch: React.Dispatch<Action>;
  onSelectCargo: (id: string) => void;
}

/** 校验与确认：实时预检 + 显式记录 + 版本化确认资格。 */
export default function ValidationPanel({ project, live, dispatch, onSelectCargo }: Props) {
  const { cargoVersion, draftVersion, validation, confirmed } = project;
  const valFresh = validation !== null && validation.cargoVersion === cargoVersion && validation.draftVersion === draftVersion;
  const confFresh = confirmed !== null && confirmed.cargoVersion === cargoVersion && confirmed.draftVersion === draftVersion;

  const recordValidation = () => {
    dispatch({
      type: 'validate/record',
      record: {
        cargoVersion,
        draftVersion,
        ranAt: new Date().toISOString(),
        ok: live.ok,
        violationCount: live.violations.length,
      },
    });
  };

  const confirmLoad = () => {
    // 确认前独立逐件复核（完整性/两两相交/支承/递归载重），live 即该全量结果
    recordValidation();
    if (!live.ok) {
      alert(`存在 ${live.violations.length} 项违规，不能确认装载。请先修正。`);
      return;
    }
    dispatch({
      type: 'confirm/record',
      record: {
        cargoVersion,
        draftVersion,
        confirmedAt: new Date().toISOString(),
        maxXEnd: live.maxXEnd,
        maxZEnd: live.maxZEnd,
        boxCount: project.draft.length,
        snapshot: project.draft.map((p) => ({ ...p, pos: [...p.pos] as [number, number, number] })),
      },
    });
  };

  return (
    <div>
      <div className="section">
        <h4>实时预检（随编辑即时重算）</h4>
        {live.ok ? (
          <div className="ok-box">✓ 全部 {project.cargo.length} 件通过：完整性、两两相交、支承、递归载重均合格。</div>
        ) : (
          live.violations.map((v, i) => (
            <div key={i} className="violation" onClick={() => v.cargoIds[0] && onSelectCargo(v.cargoIds[0])}>
              <span className="code">{v.code}</span>
              {v.message}
            </div>
          ))
        )}
      </div>

      <div className="section">
        <h4>校验记录（按版本持有）</h4>
        <div className="kv">
          <b>当前版本</b>
          <span className="mono">货 v{cargoVersion} · 草 v{draftVersion}</span>
          <b>最近校验</b>
          <span>
            {validation
              ? `${validation.ok ? '通过' : `${validation.violationCount} 项违规`}（货 v${validation.cargoVersion} · 草 v${validation.draftVersion}）`
              : '尚未记录'}
          </span>
          <b>状态</b>
          <span>{validation ? (valFresh ? '✓ 与当前版本一致' : '⚠ 已失效（版本不符）') : '—'}</span>
        </div>
        <div className="btn-row">
          <button onClick={recordValidation}>记录当前校验</button>
          <button className="primary" onClick={confirmLoad} disabled={project.cargo.length === 0}>
            确认装载（先独立复核）
          </button>
        </div>
      </div>

      <div className="section">
        <h4>确认装载资格</h4>
        {confirmed ? (
          <div className="kv">
            <b>确认时间</b>
            <span className="mono">{new Date(confirmed.confirmedAt).toLocaleString()}</span>
            <b>基于版本</b>
            <span className="mono">货 v{confirmed.cargoVersion} · 草 v{confirmed.draftVersion}</span>
            <b>规模</b>
            <span>
              {confirmed.boxCount} 件 · 占长 {confirmed.maxXEnd} · 堆高 {confirmed.maxZEnd}
            </span>
            <b>状态</b>
            <span style={{ color: confFresh ? 'var(--ok)' : 'var(--danger)', fontWeight: 600 }}>
              {confFresh ? '✓ 有效' : '✗ 已失效（改重量/姿态/摆放等需重新确认）'}
            </span>
          </div>
        ) : (
          <div className="small">尚未确认。手工草稿允许暂不合法，但确认必须所有件通过。</div>
        )}
      </div>
    </div>
  );
}
