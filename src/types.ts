/**
 * 领域模型：车厢、货物、摆放。全部几何量为正整数（位置为非负整数格）。
 * 重量/载重以有理数字符串存储（如 "10"、"2.5"、"5/2"），计算时解析为 Rat。
 */
import type { IdentityState } from './identity/types';

export type IVec3 = [number, number, number];

/** 六种轴向姿态：标签字母表示源箱 x/y/z 轴分别落到世界哪个轴上。
 *  例如 'YZX' 表示 世界x←源y, 世界y←源z, 世界z←源x。 */
export const ORIENTATIONS = [
  { key: 'XYZ', perm: [0, 1, 2] },
  { key: 'XZY', perm: [0, 2, 1] },
  { key: 'YXZ', perm: [1, 0, 2] },
  { key: 'YZX', perm: [1, 2, 0] },
  { key: 'ZXY', perm: [2, 0, 1] },
  { key: 'ZYX', perm: [2, 1, 0] },
] as const;

export type OrientationKey = (typeof ORIENTATIONS)[number]['key'];

export const ORIENTATION_KEYS: OrientationKey[] = ORIENTATIONS.map((o) => o.key);

export function orientationIndex(key: OrientationKey): number {
  return ORIENTATIONS.findIndex((o) => o.key === key);
}

export function isOrientationKey(s: unknown): s is OrientationKey {
  return typeof s === 'string' && (ORIENTATION_KEYS as string[]).includes(s);
}

/** 源三边经姿态置换后的世界三边。源箱尺寸永不因摆放改变。 */
export function worldDims(src: IVec3, orient: OrientationKey): IVec3 {
  const perm = ORIENTATIONS[orientationIndex(orient)].perm;
  return [src[perm[0]], src[perm[1]], src[perm[2]]];
}

export interface Container {
  L: number; // x 方向长度（门在 x=0 端）
  W: number; // y 方向宽度
  H: number; // z 方向高度
}

export interface CargoItem {
  /** 稳定身份编号；重名不视为同一箱。 */
  id: string;
  name: string;
  /** 源三边，正整数，不随摆放改变。 */
  dims: IVec3;
  /** 正有理重量，字符串形式。 */
  weight: string;
  /** 允许的轴向姿态集合（非空子集）。 */
  allowedOrientations: OrientationKey[];
  /** 最大可承上载重（≥0 的有理数；不含自重）。 */
  maxLoadOnTop: string;
}

export interface Placement {
  cargoId: string;
  /** 整数格位置（半开盒起点）。 */
  pos: IVec3;
  orientation: OrientationKey;
  /** null = 地板支承（要求 z=0）；否则为唯一承载者货物 id。 */
  supportId: string | null;
}

/** 校验记录：与 (cargoVersion, draftVersion) 绑定，版本不符即失效。 */
export interface ValidationRecord {
  cargoVersion: number;
  draftVersion: number;
  ranAt: string;
  ok: boolean;
  violationCount: number;
}

/** 确认装载记录：同样按版本持有资格；改重量/姿态等会使其失效。 */
export interface ConfirmedRecord {
  cargoVersion: number;
  draftVersion: number;
  confirmedAt: string;
  maxXEnd: number;
  maxZEnd: number;
  boxCount: number;
  snapshot: Placement[];
}

/** 最近一次自动搜索的覆盖记录。 */
export interface SearchRecord {
  cargoVersion: number;
  ranAt: string;
  grid: IVec3;
  budget: number;
  nodesExplored: number;
  exhausted: boolean;
  provenOptimal: boolean;
  candidateCount: number;
  mode: ObjectiveMode;
}

export type ObjectiveMode = 'length' | 'height';

export interface ProjectState {
  name: string;
  container: Container;
  cargo: CargoItem[];
  cargoVersion: number;
  draft: Placement[];
  draftVersion: number;
  validation: ValidationRecord | null;
  confirmed: ConfirmedRecord | null;
  searchRecord: SearchRecord | null;
  /** 装载身份实扫核对状态：计划/观测/证据/确认分开持版。 */
  identity: IdentityState;
}

export function isInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n);
}

export function isPositiveInt(n: unknown): n is number {
  return isInt(n) && n > 0;
}
