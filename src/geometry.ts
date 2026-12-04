import type { Container, IVec3 } from './types';

/** 半开轴对齐盒：[pos, pos+dims)。 */
export interface Box3 {
  pos: IVec3;
  dims: IVec3;
}

export function boxEnd(b: Box3): IVec3 {
  return [b.pos[0] + b.dims[0], b.pos[1] + b.dims[1], b.pos[2] + b.dims[2]];
}

/** 两盒体积相交（半开区间，共面不算相交）。 */
export function volumesIntersect(a: Box3, b: Box3): boolean {
  return (
    a.pos[0] < b.pos[0] + b.dims[0] &&
    b.pos[0] < a.pos[0] + a.dims[0] &&
    a.pos[1] < b.pos[1] + b.dims[1] &&
    b.pos[1] < a.pos[1] + a.dims[1] &&
    a.pos[2] < b.pos[2] + b.dims[2] &&
    b.pos[2] < a.pos[2] + a.dims[2]
  );
}

/** 盒是否完整落在车厢内（含边界）。 */
export function insideContainer(b: Box3, c: Container): boolean {
  return (
    b.pos[0] >= 0 &&
    b.pos[1] >= 0 &&
    b.pos[2] >= 0 &&
    b.pos[0] + b.dims[0] <= c.L &&
    b.pos[1] + b.dims[1] <= c.W &&
    b.pos[2] + b.dims[2] <= c.H
  );
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function footprint(b: Box3): Rect {
  return { x: b.pos[0], y: b.pos[1], w: b.dims[0], h: b.dims[1] };
}

/** 两矩形交集面积（整数格下为非负整数）。 */
export function rectOverlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** outer 是否完整包含 inner（含共边）。 */
export function rectContains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}
