import { useRef, useState } from 'react';
import { APP_DISCLAIMER, exportLayeredSVG, exportProjectJSON, importProjectJSON } from '../project';
import { Action } from '../store';
import { Container, ProjectState } from '../types';

interface Props {
  project: ProjectState;
  dispatch: React.Dispatch<Action>;
}

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 工程：车厢尺寸、JSON 导入导出（导入重算不信任标签）、分层 SVG。 */
export default function ProjectPanel({ project, dispatch }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const c = project.container;

  const setDim = (key: keyof Container, raw: string) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return;
    dispatch({ type: 'container/set', container: { ...c, [key]: n } });
  };

  const onImportFile = async (file: File) => {
    const text = await file.text();
    const res = importProjectJSON(text);
    if (!res.ok) {
      setImportMsg(`导入失败：${res.error}`);
      return;
    }
    const ok = window.confirm(
      `即将导入工程「${res.project.name}」（${res.project.cargo.length} 件货物、${res.project.draft.length} 条摆放）。\n` +
        '导入后由箱清单重新校验，文件中的任何合格标签均不被信任。\n当前工程将被替换（导入前请先导出备份）。',
    );
    if (!ok) {
      setImportMsg('已取消导入。');
      return;
    }
    dispatch({ type: 'project/replace', project: res.project });
    setImportMsg(`已导入「${res.project.name}」，校验结果见“校验”页。`);
  };

  return (
    <div>
      <div className="section">
        <h4>工程名称</h4>
        <div className="field">
          <input value={project.name} onChange={(e) => dispatch({ type: 'project/rename', name: e.target.value })} />
        </div>
      </div>

      <div className="section">
        <h4>车厢（正整数，门在 x=0 端）</h4>
        {(['L', 'W', 'H'] as const).map((k) => (
          <div className="field" key={k}>
            <label>{k === 'L' ? '长 L（x）' : k === 'W' ? '宽 W（y）' : '高 H（z）'}</label>
            <input type="number" min={1} step={1} value={c[k]} onChange={(e) => setDim(k, e.target.value)} />
          </div>
        ))}
        <div className="small">修改车厢会抬高货源版本，旧校验/确认资格失效。</div>
      </div>

      <div className="section">
        <h4>导出</h4>
        <div className="btn-row">
          <button onClick={() => download(`${project.name}.load3d.json`, exportProjectJSON(project), 'application/json')}>
            导出箱位/姿态/支承 JSON
          </button>
          <button onClick={() => download(`${project.name}.layers.svg`, exportLayeredSVG(project), 'image/svg+xml')}>
            导出分层 SVG
          </button>
        </div>
      </div>

      <div className="section">
        <h4>导入</h4>
        <div className="btn-row">
          <button onClick={() => fileRef.current?.click()}>选择 JSON 文件…</button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
        {importMsg && <div className="warn-box">{importMsg}</div>}
        <div className="small">
          重名箱按编号区分身份；孤立支承、缺件、超载等问题导入后由校验逐件标出，不会沿用文件中的合格结论。
        </div>
      </div>

      <div className="section">
        <h4>声明</h4>
        <div className="small">{APP_DISCLAIMER}</div>
      </div>
    </div>
  );
}
