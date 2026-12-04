import { useEffect, useState } from 'react';
import { footprint, rectContains, rectOverlapArea } from '../geometry';
import { Rat } from '../rational';
import { Action } from '../store';
import {
  CargoItem,
  Container,
  ORIENTATIONS,
  OrientationKey,
  Placement,
  worldDims,
} from '../types';
import { ValidationResult } from '../validate';

interface Props {
  item: CargoItem | null;
  container: Container;
  cargo: CargoItem[];
  placements: Placement[];
  live: ValidationResult;
  dispatch: React.Dispatch<Action>;
}

function RationalField({
  label,
  value,
  allowZero,
  onCommit,
}: {
  label: string;
  value: string;
  allowZero?: boolean;
  onCommit: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  const [err, setErr] = useState(false);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    try {
      const r = Rat.parse(text);
      if (allowZero ? r.cmp(Rat.zero()) < 0 : !r.isPositive()) throw new Error('sign');
      setErr(false);
      if (r.toString() !== value) onCommit(r.toString());
      else setText(r.toString());
    } catch {
      setErr(true);
    }
  };
  return (
    <div className="field">
      <label>{label}</label>
      <input
        className={err ? 'invalid' : ''}
        value={text}
        title="支持整数、小数或分数，如 10、2.5、5/2"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </div>
  );
}

function IntField({
  label,
  value,
  min,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  onCommit: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isInteger(n) && (min === undefined || n >= min)) onCommit(n);
    else setText(String(value));
  };
  return (
    <div className="field">
      <label>{label}</label>
      <input value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </div>
  );
}

/** 检查器：编辑选中货物的属性与摆放（位置/姿态/支承），并显示递归承重来源。 */
export default function Inspector({ item, container, cargo, placements, live, dispatch }: Props) {
  if (!item) {
    return <div className="small" style={{ padding: 4 }}>在左侧清单或 3D 视图中选择一件货物。</div>;
  }
  const placement = placements.find((p) => p.cargoId === item.id) ?? null;
  const info = live.byCargo.get(item.id);
  const placedOthers = placement
    ? placements.filter((p) => p.cargoId !== item.id && cargo.some((c) => c.id === p.cargoId))
    : [];
  const cargoById = new Map(cargo.map((c) => [c.id, c]));

  const boxOf = (p: Placement) => {
    const it = cargoById.get(p.cargoId)!;
    return { pos: p.pos, dims: worldDims(it.dims, p.orientation) };
  };
  const eligible = (carrierId: string): boolean => {
    if (!placement) return false;
    const carrier = placements.find((p) => p.cargoId === carrierId);
    if (!carrier) return false;
    const cb = boxOf(carrier);
    const mine = boxOf(placement);
    return cb.pos[2] + cb.dims[2] === mine.pos[2] && rectContains(footprint(cb), footprint(mine));
  };
  const autoMatch = () => {
    if (!placement) return;
    if (placement.pos[2] === 0) {
      dispatch({ type: 'placement/set', cargoId: item.id, patch: { supportId: null } });
      return;
    }
    const mine = boxOf(placement);
    const contacts = placedOthers.filter((p) => {
      const b = boxOf(p);
      return b.pos[2] + b.dims[2] === mine.pos[2] && rectOverlapArea(footprint(b), footprint(mine)) > 0;
    });
    if (contacts.length === 0) alert('当前位置下方没有任何箱顶接触（悬空）。');
    else if (contacts.length > 1)
      alert(`箱底同时接触 ${contacts.map((c) => c.cargoId).join('、')} 的顶面，属于多支点候选，规则拒绝；请调整位置。`);
    else if (!eligible(contacts[0].cargoId))
      alert(`${contacts[0].cargoId} 的顶面未完整包含箱底投影（搭桥/悬挑不允许）。`);
    else dispatch({ type: 'placement/set', cargoId: item.id, patch: { supportId: contacts[0].cargoId } });
  };

  const setPos = (axis: 0 | 1 | 2, v: number) => {
    if (!placement) return;
    const pos = [...placement.pos] as [number, number, number];
    pos[axis] = v;
    dispatch({ type: 'placement/set', cargoId: item.id, patch: { pos } });
  };

  return (
    <div>
      <div className="section">
        <h4>货物属性（{item.id}）</h4>
        <div className="field">
          <label>名称</label>
          <input value={item.name} onChange={(e) => dispatch({ type: 'cargo/update', id: item.id, patch: { name: e.target.value } })} />
        </div>
        {[0, 1, 2].map((axis) => (
          <IntField
            key={axis}
            label={`源边 ${'xyz'[axis]}`}
            value={item.dims[axis]}
            min={1}
            onCommit={(v) => {
              const dims = [...item.dims] as [number, number, number];
              dims[axis] = v;
              dispatch({ type: 'cargo/update', id: item.id, patch: { dims } });
            }}
          />
        ))}
        <RationalField label="重量" value={item.weight} onCommit={(v) => dispatch({ type: 'cargo/update', id: item.id, patch: { weight: v } })} />
        <RationalField
          label="承上载上限"
          value={item.maxLoadOnTop}
          allowZero
          onCommit={(v) => dispatch({ type: 'cargo/update', id: item.id, patch: { maxLoadOnTop: v } })}
        />
        <div className="field" style={{ alignItems: 'flex-start' }}>
          <label>允许姿态</label>
          <div className="orient-grid">
            {ORIENTATIONS.map((o) => {
              const checked = item.allowedOrientations.includes(o.key);
              const wd = worldDims(item.dims, o.key);
              return (
                <label key={o.key} title={`世界尺寸 ${wd.join('×')}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      const next = checked
                        ? item.allowedOrientations.filter((k) => k !== o.key)
                        : [...item.allowedOrientations, o.key];
                      if (next.length === 0) return; // 至少保留一种
                      dispatch({ type: 'cargo/update', id: item.id, patch: { allowedOrientations: next as OrientationKey[] } });
                    }}
                  />
                  {o.key}
                </label>
              );
            })}
          </div>
        </div>
        <div className="btn-row">
          <button className="danger" onClick={() => dispatch({ type: 'cargo/remove', id: item.id })}>
            删除货物
          </button>
        </div>
        <div className="small">修改重量/姿态/尺寸会抬高货源版本，旧校验与确认资格随之失效。</div>
      </div>

      <div className="section">
        <h4>摆放（车厢 {container.L}×{container.W}×{container.H}，门在 x=0）</h4>
        {!placement ? (
          <button className="primary" onClick={() => dispatch({ type: 'placement/add', cargoId: item.id })}>
            加入装载草稿
          </button>
        ) : (
          <>
            {(['x', 'y', 'z'] as const).map((axis, i) => (
              <IntField key={axis} label={`位置 ${axis}`} value={placement.pos[i]} onCommit={(v) => setPos(i as 0 | 1 | 2, v)} />
            ))}
            <div className="field">
              <label>姿态</label>
              <select
                value={placement.orientation}
                onChange={(e) => dispatch({ type: 'placement/set', cargoId: item.id, patch: { orientation: e.target.value as OrientationKey } })}
              >
                {ORIENTATIONS.map((o) => (
                  <option key={o.key} value={o.key} disabled={!item.allowedOrientations.includes(o.key)}>
                    {o.key}（{worldDims(item.dims, o.key).join('×')}）{item.allowedOrientations.includes(o.key) ? '' : ' · 未允许'}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>承载者</label>
              <select
                value={placement.supportId ?? ''}
                onChange={(e) =>
                  dispatch({ type: 'placement/set', cargoId: item.id, patch: { supportId: e.target.value || null } })
                }
              >
                <option value="">（地板，要求 z=0）</option>
                {placedOthers.map((p) => (
                  <option key={p.cargoId} value={p.cargoId}>
                    {p.cargoId} {eligible(p.cargoId) ? '✓ 几何可承' : '✗ 几何不符'}
                  </option>
                ))}
              </select>
            </div>
            <div className="btn-row">
              <button onClick={autoMatch}>自动匹配支承</button>
              <button className="danger" onClick={() => dispatch({ type: 'placement/remove', cargoId: item.id })}>
                移出草稿
              </button>
            </div>
          </>
        )}
      </div>

      {info && placement && (
        <div className="section">
          <h4>承重（递归，不含自重）</h4>
          <div className="kv">
            <b>上载 / 限额</b>
            <span className={info.overloaded ? 'mono' : 'mono'} style={{ color: info.overloaded ? 'var(--danger)' : 'var(--ok)' }}>
              {info.load.toDisplay()} / {info.loadLimit?.toDisplay() ?? '?'}
            </span>
            <b>承重来源</b>
            <span>{info.loadSources.length ? info.loadSources.map((s) => `${s.id}(${s.weight})`).join('、') : '无'}</span>
            <b>承载者</b>
            <span>{info.supporterId ?? (placement.pos[2] === 0 ? '地板' : '未指定（悬空）')}</span>
            <b>直接压载</b>
            <span>{info.childIds.length ? info.childIds.join('、') : '无'}</span>
            <b>支承链</b>
            <span style={{ color: info.chainValid ? 'var(--ok)' : 'var(--danger)' }}>{info.chainValid ? '有效到达地板' : '中断（整组违规）'}</span>
          </div>
        </div>
      )}

      {info && info.violations.length > 0 && (
        <div className="section">
          <h4>本箱违规（{info.violations.length}）</h4>
          {info.violations.map((v, i) => (
            <div key={i} className="violation">
              <span className="code">{v.code}</span>
              {v.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
