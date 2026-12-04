import { cargoColor } from '../colors';
import { CargoItem, Placement } from '../types';
import { ValidationResult } from '../validate';

interface Props {
  cargo: CargoItem[];
  placements: Placement[];
  live: ValidationResult;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
}

/** 左侧货物清单：与 3D 视口共享同一份状态，始终指同一批货。 */
export default function CargoPanel({ cargo, placements, live, selectedId, onSelect, onAdd }: Props) {
  const placedIds = new Set(placements.map((p) => p.cargoId));
  return (
    <div className="panel panel-left">
      <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
        <button className="primary" style={{ width: '100%' }} onClick={onAdd}>
          + 添加货物
        </button>
      </div>
      {cargo.length === 0 && <div style={{ padding: 12 }} className="small">清单为空，请先添加货物。</div>}
      {cargo.map((c) => {
        const info = live.byCargo.get(c.id);
        const vcount = info?.violations.length ?? 0;
        return (
          <div
            key={c.id}
            className={`cargo-row ${selectedId === c.id ? 'selected' : ''}`}
            onClick={() => onSelect(c.id)}
          >
            <span className="chip" style={{ background: cargoColor(c.id) }} />
            <div className="meta">
              <div>
                <b>{c.id}</b> {c.name}
              </div>
              <div className="sub">
                {c.dims.join('×')} · 重 {c.weight} · 承 {c.maxLoadOnTop} · 姿态 {c.allowedOrientations.length}种
              </div>
            </div>
            <div className="flags">
              {placedIds.has(c.id) ? '📦' : '—'}
              {vcount > 0 && <span title={`${vcount} 项违规`}> ⚠️{vcount}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
