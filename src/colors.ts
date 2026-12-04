/** 货物 id → 稳定配色（3D 视口与 SVG 导出共用，保证两处指同一批货时颜色一致）。 */
export function cargoColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  return `hsl(${hue}, 62%, 52%)`;
}

export function cargoColorHex(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const hue = (h % 360) / 360;
  // 简易 HSL→RGB（s=0.62, l=0.52）
  const s = 0.62;
  const l = 0.52;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const r = Math.round(f(hue + 1 / 3) * 255);
  const g = Math.round(f(hue) * 255);
  const b = Math.round(f(hue - 1 / 3) * 255);
  return (r << 16) | (g << 8) | b;
}
