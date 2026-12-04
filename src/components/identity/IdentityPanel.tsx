import { useEffect, useMemo, useState } from 'react';
import { Action } from '../../store';
import {
  IdentityState,
  ObservedSlot,
  RecommendStrategy,
} from '../../identity/types';
import { ReconcileResult, SlotDerivation } from '../../identity/reconcile';
import { evaluateChoices, Recommendation } from '../../identity/recommend';
import { resolveAnomaly, resetSession, totalWalk } from '../../identity/evidence';

interface Props {
  identity: IdentityState;
  reconcile: ReconcileResult | null;
  dispatch: React.Dispatch<Action>;
  selectedSlot: string | null;
  onSelectSlot: (slotId: string | null) => void;
  onScan: (slotId: string) => void;
  onUnexpected: (slotId: string, fullId: string) => void;
  onArmFail: (slotId: string) => void;
  onConfirm: () => void;
  onFreeze: (tolerance: [number, number, number]) => void;
  onLoadSample: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
}

const natCmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="section">
      <h4>{title}</h4>
      {children}
    </div>
  );
}

const STATUS_TEXT: Record<ReconcileResult['status'], { label: string; cls: string }> = {
  'no-plan': { label: '未冻结计划', cls: 'warn' },
  anomaly: { label: '异常：未消解矛盾，不能报合格', cls: 'err' },
  'no-perfect-match': { label: '无完美匹配（缺件/多槽或槽组冲突）', cls: 'err' },
  unique: { label: '全局唯一：可逐槽确认', cls: 'ok' },
  ambiguous: { label: '身份待核：存在多个完美匹配', cls: 'warn' },
};

export default function IdentityPanel(props: Props) {
  const { identity: id, reconcile: r, dispatch } = props;
  const [tolerance, setTolerance] = useState<[number, number, number]>(
    id.plan ? [...id.plan.tolerance] : [1, 1, 1],
  );
  // 载入/重冻场景后，把容差输入同步到当前计划，避免显示陈旧值
  useEffect(() => {
    if (id.plan) setTolerance([...id.plan.tolerance]);
  }, [id.planVersion, id.plan]);
  const coordOf = useMemo(() => {
    const m = new Map(id.slots.map((s) => [s.slotId, s.checkCoord]));
    return (slotId: string) => m.get(slotId) ?? 0;
  }, [id.slots]);

  const choices: Recommendation[] = r
    ? evaluateChoices(r, { currentCoord: id.currentCoord, coordOf, strategy: id.strategy })
    : [];
  const recommendation = choices[0] ?? null;

  const updateSlots = (slots: ObservedSlot[]) =>
    dispatch({ type: 'identity/slots/replace', slots });

  const addSlot = () => {
    const n = id.slots.length;
    const slotId = `S${n}`;
    updateSlots([
      ...id.slots,
      { slotId, pos: [0, 0, 0], orientation: 'XYZ', dims: [1, 1, 1], partialLabel: null, checkCoord: 0 },
    ]);
    props.onSelectSlot(slotId);
  };

  const patchSlot = (slotId: string, patch: Partial<ObservedSlot>) =>
    updateSlots(id.slots.map((s) => (s.slotId === slotId ? { ...s, ...patch } : s)));

  const removeSlot = (slotId: string) =>
    updateSlots(id.slots.filter((s) => s.slotId !== slotId));

  const setTol = (axis: number, v: number) => {
    const t = [...tolerance] as [number, number, number];
    t[axis] = Math.max(0, Math.floor(v || 0));
    setTolerance(t);
  };

  return (
    <div>
      <Section title="冻结装载计划（核对基准）">
        <div className="btn-row">
          <button className="primary" onClick={props.onLoadSample}>
            一键载入题目样例（P-A/P-B/Q-C）
          </button>
        </div>
        <div className="field">
          <label>位置容差 x/y/z</label>
          {[0, 1, 2].map((i) => (
            <input
              key={i}
              style={{ width: 48, flex: 'none' }}
              type="number"
              min={0}
              value={tolerance[i]}
              onChange={(e) => setTol(i, Number(e.target.value))}
            />
          ))}
        </div>
        <div className="small">容差为每轴绝对差上限；完整箱号全局唯一，重复箱号冻结即拒。</div>
        <div className="btn-row">
          <button onClick={() => props.onFreeze(tolerance)}>
            {id.plan ? '重新冻结当前三维货位' : '冻结当前三维货位'}
          </button>
        </div>
        {id.plan && (
          <div className="kv">
            <b>计划版本</b>
            <span className="mono">plan v{id.planVersion}</span>
            <b>计划箱</b>
            <span>{id.plan.boxes.map((b) => b.fullId).join('、')}</span>
            <b>观测版本</b>
            <span className="mono">obs v{id.observationVersion}</span>
          </div>
        )}
      </Section>

      {id.plan && (
        <>
          <Section title="现场观测槽位（独立手动测量）">
            <div className="btn-row">
              <button onClick={addSlot}>+ 添加观测槽</button>
            </div>
            {id.slots
              .slice()
              .sort((a, b) => natCmp(a.slotId, b.slotId))
              .map((s) => (
                <SlotRow
                  key={s.slotId}
                  slot={s}
                  selected={props.selectedSlot === s.slotId}
                  derivation={r?.perSlot.get(s.slotId) ?? null}
                  countExact={r?.countExact ?? true}
                  onSelect={() => props.onSelectSlot(s.slotId)}
                  onPatch={(patch) => patchSlot(s.slotId, patch)}
                  onRemove={() => removeSlot(s.slotId)}
                  onScan={() => props.onScan(s.slotId)}
                  onArmFail={() => props.onArmFail(s.slotId)}
                  onUnexpected={(fullId) => props.onUnexpected(s.slotId, fullId)}
                />
              ))}
          </Section>

          <Section title="核对状态与匹配证明">
            {r ? (
              <>
                <div className={`badge ${STATUS_TEXT[r.status].cls}`} style={{ fontSize: 13, padding: '4px 10px' }}>
                  {STATUS_TEXT[r.status].label}
                </div>
                <div className="kv" style={{ marginTop: 8 }}>
                  <b>完美匹配总数</b>
                  <span className="mono">
                    {r.totalMatchings === null
                      ? '超精确计数上限，仅判唯一/待核（不精确）'
                      : `${r.totalMatchings.toString()}（${r.countExact ? '精确计数' : '不精确'}，仅基于当前全部证据）`}
                  </span>
                  <b>未知槽</b>
                  <span>{r.feasibleGraph.slotIds.length} 个{`（${r.feasibleGraph.slotIds.length <= 8 ? '已完整枚举' : '超过 8，仅精确计数/降级判定'}）`}</span>
                </div>
                {r.status === 'no-perfect-match' && r.diagnosis && <DiagnosisView r={r} />}
                {r.status === 'anomaly' && (
                  <div className="small">存在异常或证据冲突，矛盾记录保留，未消解前不能确认。见下方异常区。</div>
                )}
              </>
            ) : (
              <div className="small">尚无观测槽，无法核对。</div>
            )}
          </Section>

          <Section title="下一步扫描推荐（真值不进入推荐器）">
            <div className="field">
              <label>策略</label>
              <select
                value={id.strategy}
                onChange={(e) =>
                  dispatch({ type: 'identity/strategy', strategy: e.target.value as RecommendStrategy })
                }
              >
                <option value="nearest-informative">最近的尚有信息货位</option>
                <option value="min-expected-remaining">期望剩余扫描最小（等可能模型）</option>
              </select>
            </div>
            <div className="small">
              当前坐标 {id.currentCoord} · 起点 {id.startCoord} · 已走路程 {totalWalk(id)} · 成功 {id.successCount} / 失败 {id.failureCount}
            </div>
            {recommendation ? (
              <div className="ok-box">
                推荐先扫 <b>{recommendation.slotId}</b>（走路 {recommendation.walkCost}）。{recommendation.rationale}
              </div>
            ) : (
              <div className="small">没有尚有信息的货位（已全部锁定或无法核对）。</div>
            )}
            {choices.length > 1 && (
              <details>
                <summary>全部候选货位对照（{choices.length}）</summary>
                <table className="mono" style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th align="left">槽</th>
                      <th align="right">路程</th>
                      <th align="right">期望扫描</th>
                      <th align="right">期望行路</th>
                    </tr>
                  </thead>
                  <tbody>
                    {choices.map((c) => (
                      <tr key={c.slotId} style={{ background: c === recommendation ? '#eef9ef' : undefined }}>
                        <td>{c.slotId}</td>
                        <td align="right">{c.walkCost}</td>
                        <td align="right">{Number.isNaN(c.expectedScans) ? '—' : c.expectedScans}</td>
                        <td align="right">{Number.isNaN(c.expectedWalk) ? '—' : c.expectedWalk}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
            <div className="btn-row">
              <button onClick={() => dispatch({ type: 'identity/start', coord: id.currentCoord })}>
                把当前点设为新起点
              </button>
            </div>
          </Section>

          <Section title="扫描证据 / 异常 / 确认">
            <EvidenceView identity={id} r={r} dispatch={dispatch} onConfirm={props.onConfirm} />
          </Section>

          <Section title="导出 / 复演">
            <div className="btn-row">
              <button onClick={props.onExport}>导出核对 JSON（计划/观测/扫描/证明）</button>
              <ImportButton onImport={props.onImport} />
            </div>
            <div className="small">读入端逐条复演证据并重算，不信任文件中的合格标签；覆盖错扫、读失败、无完美匹配、取消、刷新。</div>
          </Section>
        </>
      )}
    </div>
  );
}

function DiagnosisView({ r }: { r: ReconcileResult }) {
  const d = r.diagnosis!;
  return (
    <div className="warn-box" style={{ marginTop: 6 }}>
      {d.emptySlots.length > 0 && <div>无候选槽（缺件）：{d.emptySlots.join('、')}</div>}
      {d.unmatchedSlots.length > 0 && <div>未分配槽：{d.unmatchedSlots.join('、')}</div>}
      {d.unmatchedBoxes.length > 0 && <div>未被使用的箱（多箱）：{d.unmatchedBoxes.join('、')}</div>}
      {d.hallWitness && (
        <div>
          一组不能同时分配的槽：{d.hallWitness.slots.join('、')}；其邻箱仅 {d.hallWitness.neighborBoxes.join('、')}
          （|邻集|={d.hallWitness.neighborBoxes.length} &lt; |槽组|={d.hallWitness.slots.length}）
        </div>
      )}
    </div>
  );
}

function ImportButton({ onImport }: { onImport: (file: File) => void }) {
  return (
    <>
      <button onClick={() => document.getElementById('identity-import')?.click()}>导入并逐条复演…</button>
      <input
        id="identity-import"
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImport(f);
          e.target.value = '';
        }}
      />
    </>
  );
}

function SlotRow({
  slot,
  selected,
  derivation,
  countExact,
  onSelect,
  onPatch,
  onRemove,
  onScan,
  onArmFail,
  onUnexpected,
}: {
  slot: ObservedSlot;
  selected: boolean;
  derivation: SlotDerivation | null;
  countExact: boolean;
  onSelect: () => void;
  onPatch: (patch: Partial<ObservedSlot>) => void;
  onRemove: () => void;
  onScan: () => void;
  onArmFail: () => void;
  onUnexpected: (fullId: string) => void;
}) {
  const [unexpected, setUnexpected] = useState('');
  const forced = derivation?.forcedBox ?? null;
  return (
    <div className={`candidate ${selected ? 'best' : ''}`} style={{ cursor: 'pointer' }} onClick={onSelect}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <b>{slot.slotId}</b>
        <span className="mono">检查坐标 {slot.checkCoord}</span>
      </div>
      <div className="field" style={{ marginTop: 4 }} onClick={(e) => e.stopPropagation()}>
        <label>位置</label>
        {([0, 1, 2] as const).map((i) => (
          <input
            key={i}
            style={{ width: 44, flex: 'none' }}
            type="number"
            value={slot.pos[i]}
            onChange={(e) => {
              const pos = [...slot.pos] as [number, number, number];
              pos[i] = Math.max(0, Math.floor(Number(e.target.value) || 0));
              onPatch({ pos });
            }}
          />
        ))}
      </div>
      <div className="field" onClick={(e) => e.stopPropagation()}>
        <label>实测三边</label>
        {([0, 1, 2] as const).map((i) => (
          <input
            key={i}
            style={{ width: 44, flex: 'none' }}
            type="number"
            min={1}
            value={slot.dims[i]}
            onChange={(e) => {
              const dims = [...slot.dims] as [number, number, number];
              dims[i] = Math.max(1, Math.floor(Number(e.target.value) || 1));
              onPatch({ dims });
            }}
          />
        ))}
      </div>
      <div className="field" onClick={(e) => e.stopPropagation()}>
        <label>部分标签</label>
        <input
          value={slot.partialLabel ?? ''}
          placeholder="无标签留空"
          onChange={(e) => onPatch({ partialLabel: e.target.value === '' ? null : e.target.value })}
        />
        <label style={{ width: 'auto' }}>检查坐标</label>
        <input
          type="number"
          min={0}
          value={slot.checkCoord}
          onChange={(e) => onPatch({ checkCoord: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
        />
      </div>
      {derivation && (
        <div className="small" style={{ marginTop: 4 }}>
          候选 {derivation.geometryCandidates.join('、') || '（无）'}
          {forced && <> · <b style={{ color: 'var(--ok)' }}>锁定 {forced}（{forced === derivation.fixedBox ? '扫描' : '全局排除'}）</b></>}
          {countExact && derivation.matchCounts.size > 0 && (
            <details style={{ marginTop: 2 }}>
              <summary>每可能读数的匹配数</summary>
              <span className="mono">
                {[...derivation.matchCounts.entries()]
                  .sort((a, b) => a[0].localeCompare(b[0]))
                  .map(([box, n]) => `${box}:${n.toString()}`)
                  .join('  ')}
              </span>
            </details>
          )}
        </div>
      )}
      <div className="btn-row" onClick={(e) => e.stopPropagation()}>
        <button className="primary" onClick={onScan}>
          模拟扫描
        </button>
        <button onClick={onArmFail}>安排下次读失败</button>
        <button className="danger" onClick={onRemove}>
          删槽
        </button>
      </div>
      <div className="field" onClick={(e) => e.stopPropagation()}>
        <input
          value={unexpected}
          placeholder="手动录入意外箱号"
          onChange={(e) => setUnexpected(e.target.value)}
        />
        <button disabled={!unexpected.trim()} onClick={() => { onUnexpected(unexpected.trim()); setUnexpected(''); }}>
          录入异常
        </button>
      </div>
    </div>
  );
}

function EvidenceView({
  identity,
  r,
  dispatch,
  onConfirm,
}: {
  identity: IdentityState;
  r: ReconcileResult | null;
  dispatch: React.Dispatch<Action>;
  onConfirm: () => void;
}) {
  const unresolved = identity.anomalies.filter((a) => !a.resolved);
  return (
    <>
      <div className="btn-row">
        <button className="primary" disabled={r?.status !== 'unique'} onClick={onConfirm} title="仅全局唯一且每槽几何合格可确认">
          确认身份对应（不移动实物）
        </button>
        <button
          className="danger"
          onClick={() => {
            if (window.confirm('取消当前核对会话？证据、异常、确认与路线将清空，计划与观测保留。')) {
              dispatch({ type: 'identity/replace', identity: resetSession(identity) });
            }
          }}
        >
          取消会话
        </button>
      </div>

      {identity.confirmations.length > 0 && (
        <div className="ok-box">
          已确认 {identity.confirmations.length} 槽：
          {identity.confirmations.map((c) => (
            <span key={c.slotId} style={{ marginRight: 8 }}>
              {c.slotId}→{c.fullId}（{c.basis === 'scan' ? '扫描' : '全局排除'}）
            </span>
          ))}
        </div>
      )}

      {unresolved.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {unresolved.map((a) => (
            <div key={a.id} className="violation">
              <span className="code">{a.kind}</span>
              {a.message}
              <div style={{ marginTop: 4 }}>
                <button
                  onClick={() =>
                    dispatch({ type: 'identity/replace', identity: resolveAnomaly(identity, a.id) })
                  }
                >
                  标记已人工处理
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <details style={{ marginTop: 6 }} open={identity.evidence.length > 0}>
        <summary>扫描次序与读数（{identity.evidence.length}）</summary>
        <table className="mono" style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th align="left">#</th>
              <th align="left">槽</th>
              <th align="left">读数</th>
            </tr>
          </thead>
          <tbody>
            {identity.evidence.map((e) => (
              <tr key={e.seq}>
                <td>{e.seq}</td>
                <td>{e.slotId}</td>
                <td>{e.outcome.kind === 'success' ? e.outcome.fullId : '读失败（不排除候选）'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {r && r.staleEvidence.length > 0 && (
          <div className="small">过期证据 {r.staleEvidence.length} 条（槽位身份/标签已变，不参与当前约束但保留）。</div>
        )}
      </details>

      {r && r.enumerated && (
        <details style={{ marginTop: 6 }}>
          <summary>全部完美匹配（{r.enumerated.length}）</summary>
          <ol className="mono" style={{ fontSize: 11, margin: 0, paddingLeft: 18 }}>
            {r.enumerated.map((m, i) => (
              <li key={i}>
                {[...m.entries()]
                  .sort((a, b) => natCmp(a[0], b[0]))
                  .map(([s, b]) => `${s}=${b}`)
                  .join('  ')}
              </li>
            ))}
          </ol>
        </details>
      )}

      {identity.history.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary>历史化确认（{identity.history.length}）</summary>
          <div className="small">
            {identity.history.map((h, i) => (
              <div key={i}>
                {h.slotId}→{h.fullId}（{h.reason === 'plan-changed' ? '计划改动' : '观测改动'}，{new Date(h.supersededAt).toLocaleString()}）
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
