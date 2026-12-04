import { cargoColor } from './colors';
import { emptyIdentityState } from './identity/types';
import { Rat } from './rational';
import {
  CargoItem,
  Container,
  IVec3,
  ORIENTATION_KEYS,
  Placement,
  ProjectState,
  isInt,
  isOrientationKey,
  isPositiveInt,
  worldDims,
} from './types';

export const APP_DISCLAIMER = '本应用使用虚构数据演示三维装载校验，不构成真实运输安全依据。';

/** 题目示例：车厢 6×2×4，两件 2×2×2、各重 10、可承上载 20、不旋转。 */
export function seedProject(): ProjectState {
  return {
    name: '示例：6×2×4 双箱',
    container: { L: 6, W: 2, H: 4 },
    cargo: [
      { id: 'BX-01', name: '箱A', dims: [2, 2, 2], weight: '10', allowedOrientations: ['XYZ'], maxLoadOnTop: '20' },
      { id: 'BX-02', name: '箱B', dims: [2, 2, 2], weight: '10', allowedOrientations: ['XYZ'], maxLoadOnTop: '20' },
    ],
    cargoVersion: 1,
    draft: [],
    draftVersion: 1,
    validation: null,
    confirmed: null,
    searchRecord: null,
    identity: emptyIdentityState(),
  };
}

export function emptyProject(name = '未命名工程'): ProjectState {
  return {
    name,
    container: { L: 6, W: 3, H: 3 },
    cargo: [],
    cargoVersion: 1,
    draft: [],
    draftVersion: 1,
    validation: null,
    confirmed: null,
    searchRecord: null,
    identity: emptyIdentityState(),
  };
}

/** 旧版 IndexedDB 记录没有 identity 字段，载入时补齐，保证刷新/升级不破坏老工程。 */
export function migrateProject(p: ProjectState): ProjectState {
  if (p.identity) return p;
  return { ...p, identity: emptyIdentityState() };
}

export function newCargoId(existing: CargoItem[]): string {
  let n = existing.length + 1;
  const ids = new Set(existing.map((c) => c.id));
  while (ids.has(`BX-${String(n).padStart(2, '0')}`)) n++;
  return `BX-${String(n).padStart(2, '0')}`;
}

// ---------- JSON 导出 ----------

export function exportProjectJSON(p: ProjectState): string {
  return JSON.stringify(
    {
      format: 'load3d-project',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      note: APP_DISCLAIMER,
      container: p.container,
      cargo: p.cargo,
      placements: p.draft,
    },
    null,
    2,
  );
}

// ---------- JSON 导入（由箱清单重算，不信任任何合格标签） ----------

export type ImportResult = { ok: true; project: ProjectState } | { ok: false; error: string };

function parseContainer(raw: unknown): Container | string {
  if (typeof raw !== 'object' || raw === null) return '车厢定义缺失或不是对象';
  const c = raw as Record<string, unknown>;
  if (!isPositiveInt(c.L) || !isPositiveInt(c.W) || !isPositiveInt(c.H))
    return '车厢长宽高必须为正整数';
  return { L: c.L, W: c.W, H: c.H };
}

function parseCargoItem(raw: unknown, index: number): CargoItem | string {
  if (typeof raw !== 'object' || raw === null) return `第 ${index + 1} 件货物不是对象`;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id.trim()) return `第 ${index + 1} 件货物缺少稳定编号 id`;
  if (typeof c.name !== 'string') return `货物 ${c.id} 缺少名称 name`;
  const dims = c.dims;
  if (!Array.isArray(dims) || dims.length !== 3 || !dims.every(isPositiveInt))
    return `货物 ${c.id} 的三边 dims 必须为三个正整数`;
  if (typeof c.weight !== 'string' && typeof c.weight !== 'number') return `货物 ${c.id} 缺少重量 weight`;
  let weight: Rat;
  try {
    weight = Rat.parse(String(c.weight));
  } catch {
    return `货物 ${c.id} 的重量 "${String(c.weight)}" 无法解析为有理数`;
  }
  if (!weight.isPositive()) return `货物 ${c.id} 的重量必须为正有理数`;
  if (!Array.isArray(c.allowedOrientations) || c.allowedOrientations.length === 0)
    return `货物 ${c.id} 的允许姿态 allowedOrientations 必须为非空数组`;
  const orients = c.allowedOrientations as unknown[];
  if (!orients.every(isOrientationKey))
    return `货物 ${c.id} 的允许姿态含非法值（合法值：${ORIENTATION_KEYS.join('/')}）`;
  const uniq = [...new Set(orients)] as typeof orients;
  if (typeof c.maxLoadOnTop !== 'string' && typeof c.maxLoadOnTop !== 'number')
    return `货物 ${c.id} 缺少最大可承上载重 maxLoadOnTop`;
  let limit: Rat;
  try {
    limit = Rat.parse(String(c.maxLoadOnTop));
  } catch {
    return `货物 ${c.id} 的 maxLoadOnTop 无法解析为有理数`;
  }
  if (limit.cmp(Rat.zero()) < 0) return `货物 ${c.id} 的 maxLoadOnTop 不能为负`;
  return {
    id: c.id.trim(),
    name: c.name,
    dims: dims as unknown as IVec3,
    weight: weight.toString(),
    allowedOrientations: uniq as CargoItem['allowedOrientations'],
    maxLoadOnTop: limit.toString(),
  };
}

function parsePlacement(raw: unknown, index: number): Placement | string {
  if (typeof raw !== 'object' || raw === null) return `第 ${index + 1} 条摆放不是对象`;
  const p = raw as Record<string, unknown>;
  if (typeof p.cargoId !== 'string' || !p.cargoId.trim()) return `第 ${index + 1} 条摆放缺少 cargoId`;
  const pos = p.pos;
  if (!Array.isArray(pos) || pos.length !== 3 || !pos.every(isInt))
    return `摆放 ${p.cargoId} 的位置 pos 必须为三个整数`;
  if (!isOrientationKey(p.orientation)) return `摆放 ${p.cargoId} 的姿态非法`;
  if (p.supportId !== null && typeof p.supportId !== 'string')
    return `摆放 ${p.cargoId} 的 supportId 必须为 null 或字符串`;
  return {
    cargoId: p.cargoId.trim(),
    pos: pos as unknown as IVec3,
    orientation: p.orientation,
    supportId: (p.supportId as string | null) ?? null,
  };
}

/**
 * 导入工程：只接受结构合法的清单与摆放；合格与否一律由校验模块重算，
 * 文件中的任何“已校验/已确认”标记均被忽略。重名箱按 id 区分身份，互不合并。
 */
export function importProjectJSON(text: string): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `JSON 解析失败：${(e as Error).message}` };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: '文件内容不是 JSON 对象' };
  const root = raw as Record<string, unknown>;
  if (root.format !== 'load3d-project') return { ok: false, error: 'format 不是 load3d-project' };
  if (root.formatVersion !== 1) return { ok: false, error: `不支持的 formatVersion：${String(root.formatVersion)}` };

  const container = parseContainer(root.container);
  if (typeof container === 'string') return { ok: false, error: container };

  if (!Array.isArray(root.cargo)) return { ok: false, error: 'cargo 必须是数组' };
  const cargo: CargoItem[] = [];
  const idSet = new Set<string>();
  for (let i = 0; i < root.cargo.length; i++) {
    const item = parseCargoItem(root.cargo[i], i);
    if (typeof item === 'string') return { ok: false, error: item };
    if (idSet.has(item.id)) return { ok: false, error: `货物编号 ${item.id} 重复（重名允许，编号必须唯一）` };
    idSet.add(item.id);
    cargo.push(item);
  }

  if (!Array.isArray(root.placements)) return { ok: false, error: 'placements 必须是数组' };
  const placements: Placement[] = [];
  for (let i = 0; i < root.placements.length; i++) {
    const pl = parsePlacement(root.placements[i], i);
    if (typeof pl === 'string') return { ok: false, error: pl };
    placements.push(pl);
  }

  const name = typeof root.name === 'string' && root.name.trim() ? root.name.trim() : '导入的工程';
  return {
    ok: true,
    project: {
      name,
      container,
      cargo,
      cargoVersion: 1,
      draft: placements,
      draftVersion: 1,
      validation: null,
      confirmed: null,
      searchRecord: null,
      identity: emptyIdentityState(),
    },
  };
}

// ---------- 分层 SVG 导出 ----------

const SVG_SCALE = 42;

export function exportLayeredSVG(p: ProjectState): string {
  const { container, cargo } = p;
  const placeByCargo = new Map<string, Placement>();
  for (const pl of p.draft) if (!placeByCargo.has(pl.cargoId)) placeByCargo.set(pl.cargoId, pl);
  const cargoById = new Map(cargo.map((c) => [c.id, c]));

  const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(container.H))));
  const rows = Math.ceil(container.H / cols);
  const cellW = container.W * SVG_SCALE + 90;
  const cellH = container.L * SVG_SCALE + 64;
  const width = cols * cellW + 20;
  const height = rows * cellH + 70;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif">`,
  );
  parts.push(`<rect width="100%" height="100%" fill="#fafafa"/>`);
  parts.push(
    `<text x="20" y="26" font-size="16" font-weight="bold">${esc(p.name)} — 分层俯视图（门在 x=0 端，即每层下缘）</text>`,
  );
  parts.push(`<text x="20" y="46" font-size="11" fill="#888">${esc(APP_DISCLAIMER)}</text>`);

  for (let z = 0; z < container.H; z++) {
    const col = z % cols;
    const row = Math.floor(z / cols);
    const ox = 20 + col * cellW + 20;
    // 俯视：x 轴（车厢长）竖直向下，门端 x=0 在上；y 轴（宽）水平
    const oy = 60 + row * cellH + 20;
    parts.push(`<g>`);
    parts.push(
      `<rect x="${ox}" y="${oy}" width="${container.W * SVG_SCALE}" height="${container.L * SVG_SCALE}" fill="#fff" stroke="#333" stroke-width="1.5"/>`,
    );
    // 门标记：x=0 边
    parts.push(
      `<line x1="${ox}" y1="${oy}" x2="${ox + container.W * SVG_SCALE}" y2="${oy}" stroke="#2e9e4f" stroke-width="5"/>`,
    );
    parts.push(`<text x="${ox}" y="${oy - 6}" font-size="12" fill="#2e9e4f">门（x=0）</text>`);
    parts.push(`<text x="${ox + container.W * SVG_SCALE + 8}" y="${oy + 14}" font-size="12" fill="#555">层 z=${z}</text>`);
    for (const [cid, pl] of placeByCargo) {
      const item = cargoById.get(cid);
      if (!item) continue;
      const d = worldDims(item.dims, pl.orientation);
      if (!(pl.pos[2] <= z && z < pl.pos[2] + d[2])) continue;
      const rx = ox + pl.pos[1] * SVG_SCALE;
      const ry = oy + pl.pos[0] * SVG_SCALE;
      const rw = d[1] * SVG_SCALE;
      const rh = d[0] * SVG_SCALE;
      const color = cargoColor(cid);
      const isBottom = pl.pos[2] === z;
      parts.push(
        `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="${color}" fill-opacity="${isBottom ? 0.85 : 0.35}" stroke="#222" stroke-width="1"/>`,
      );
      parts.push(
        `<text x="${rx + rw / 2}" y="${ry + rh / 2}" font-size="12" text-anchor="middle" dominant-baseline="middle" fill="#111">${esc(cid)}</text>`,
      );
    }
    parts.push(`</g>`);
  }
  parts.push(`</svg>`);
  return parts.join('\n');
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
