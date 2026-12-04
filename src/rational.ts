/**
 * 正有理数（含零）精确运算：以 bigint 分子/分母最简形式存储。
 * 重量与载重限额只允许加法和比较，无需乘除。
 */
export class Rat {
  private constructor(
    readonly num: bigint,
    readonly den: bigint,
  ) {}

  static of(n: bigint | number, d: bigint | number = 1): Rat {
    let num = BigInt(n);
    let den = BigInt(d);
    if (den === 0n) throw new Error('分母不能为 0');
    if (den < 0n) {
      num = -num;
      den = -den;
    }
    const g = gcd(abs(num), den);
    return new Rat(num / g, den / g);
  }

  static zero(): Rat {
    return Rat.of(0);
  }

  /** 解析 "3"、"2.5"、"0.75"、"5/2"、"  1 / 4 " 等输入；非法抛错。 */
  static parse(s: string): Rat {
    const t = s.trim();
    if (!t) throw new Error('空数值');
    const frac = t.match(/^([+-]?\d+)\s*\/\s*([+-]?\d+)$/);
    if (frac) return Rat.of(BigInt(frac[1]), BigInt(frac[2]));
    const dec = t.match(/^([+-]?)(\d*)(?:\.(\d+))?$/);
    if (dec && (dec[2] !== '' || dec[3] !== undefined)) {
      const intPart = dec[2] || '0';
      const fracPart = dec[3] || '';
      const den = 10n ** BigInt(fracPart.length);
      const num = BigInt(intPart) * den + BigInt(fracPart || '0');
      return Rat.of(dec[1] === '-' ? -num : num, den);
    }
    throw new Error(`无法解析为有理数: "${s}"`);
  }

  add(o: Rat): Rat {
    return Rat.of(this.num * o.den + o.num * this.den, this.den * o.den);
  }

  sub(o: Rat): Rat {
    return Rat.of(this.num * o.den - o.num * this.den, this.den * o.den);
  }

  cmp(o: Rat): number {
    const l = this.num * o.den;
    const r = o.num * this.den;
    return l < r ? -1 : l > r ? 1 : 0;
  }

  gt(o: Rat): boolean {
    return this.cmp(o) > 0;
  }
  isZero(): boolean {
    return this.num === 0n;
  }
  isPositive(): boolean {
    return this.num > 0n;
  }

  /** 规范串：整数输出 "3"，否则 "5/2"。 */
  toString(): string {
    if (this.den === 1n) return this.num.toString();
    return `${this.num}/${this.den}`;
  }

  /** 界面显示：最简分数 + 括号内十进制近似（非整数时）。 */
  toDisplay(): string {
    if (this.den === 1n) return this.num.toString();
    const approx = Number(this.num) / Number(this.den);
    return `${this.num}/${this.den}（≈${+approx.toFixed(4)}）`;
  }
}

function abs(a: bigint): bigint {
  return a < 0n ? -a : a;
}
function gcd(a: bigint, b: bigint): bigint {
  let x = a;
  let y = b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}
