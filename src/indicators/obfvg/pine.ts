/**
 * Primitivas do Pine Script v6 (`ta.*`, `math.*`) com o tratamento de `na` do Pine. `na` = `NaN`.
 * Cada primitiva com memória é um objeto com `update(valor)` chamado UMA vez por vela (como o Pine executa o script vela a vela).
 */
export const NA = NaN;
export const na = (x: number): boolean => Number.isNaN(x);
export const nz = (x: number, d = 0): number => (Number.isNaN(x) ? d : x);

/** Histórico de uma série: `at(0)` = vela atual (depois do `push`), `at(n)` = n velas atrás; fora do histórico = `na`. */
export class Hist {
  readonly a: number[] = [];
  push(x: number): void { this.a.push(x); }
  at(n = 0): number { const i = this.a.length - 1 - n; return i >= 0 ? this.a[i]! : NA; }
  get length(): number { return this.a.length; }
}

/** `ta.sma`: média das últimas `len` velas; `na` enquanto não houver `len` valores ou se algum for `na`. */
export class Sma {
  private readonly w: number[] = [];
  constructor(private readonly len: number) {}
  update(src: number): number {
    this.w.push(src);
    if (this.w.length > this.len) this.w.shift();
    if (this.w.length < this.len) return NA;
    let s = 0;
    for (const v of this.w) s += v;
    return s / this.len;
  }
}

/** `ta.ema`: `sum := na(sum[1]) ? ta.sma(src, len) : alpha*src + (1-alpha)*nz(sum[1])` (semente = SMA das primeiras `len` velas, como na definição do Pine). */
export class Ema {
  private prev = NA;
  private readonly alpha: number;
  private readonly sma: Sma;
  constructor(len: number) { this.alpha = 2 / (len + 1); this.sma = new Sma(len); }
  update(src: number): number {
    const s = this.sma.update(src);
    const out = na(this.prev) ? s : this.alpha * src + (1 - this.alpha) * this.prev;
    this.prev = out;
    return out;
  }
}

/** `ta.rma` (média de Wilder): semente = `ta.sma(src, len)` na 1.ª vela em que existe. */
export class Rma {
  private prev = NA;
  private readonly sma: Sma;
  private readonly alpha: number;
  constructor(len: number) { this.sma = new Sma(len); this.alpha = 1 / len; }
  update(src: number): number {
    const s = this.sma.update(src);
    const out = na(this.prev) ? s : this.alpha * src + (1 - this.alpha) * this.prev;
    this.prev = out;
    return out;
  }
}

/** `ta.atr`: RMA do `ta.tr(true)` (1.ª vela: máx − mín). */
export class Atr {
  private readonly rma: Rma;
  private prevClose = NA;
  constructor(len: number) { this.rma = new Rma(len); }
  update(h: number, l: number, c: number): number {
    const tr = na(this.prevClose) ? h - l : Math.max(h - l, Math.abs(h - this.prevClose), Math.abs(l - this.prevClose));
    this.prevClose = c;
    return this.rma.update(tr);
  }
}

/**
 * `ta.highest` / `ta.lowest` incluindo a vela atual; `na` até haver `len` velas. Os valores `na` DENTRO da janela são ignorados (o resultado só é `na`
 * se todos forem `na`): medido contra o TradingView, é isto que dá a um `ta.stoch` sobre um RSI (que só existe a partir da vela 14) valores
 * desde a vela 15 e não só a partir da 27.
 */
export class Extreme {
  private readonly w: number[] = [];
  constructor(private readonly len: number, private readonly kind: 'max' | 'min') {}
  update(src: number): number {
    this.w.push(src);
    if (this.w.length > this.len) this.w.shift();
    if (this.w.length < this.len) return NA;
    let r = NA;
    for (const v of this.w) { if (na(v)) continue; if (na(r) || (this.kind === 'max' ? v > r : v < r)) r = v; }
    return r;
  }
}

/** `math.sum(x, len)`: soma das últimas `len` velas; `na` até haver `len` valores. */
export class SumWin {
  private readonly w: number[] = [];
  constructor(private readonly len: number) {}
  update(src: number): number {
    this.w.push(src);
    if (this.w.length > this.len) this.w.shift();
    if (this.w.length < this.len) return NA;
    let s = 0;
    for (const v of this.w) s += v;
    return s;
  }
}

/** `ta.stdev` (população, `biased = true`). */
export class Stdev {
  private readonly w: number[] = [];
  constructor(private readonly len: number) {}
  update(src: number): number {
    this.w.push(src);
    if (this.w.length > this.len) this.w.shift();
    if (this.w.length < this.len) return NA;
    let s = 0;
    for (const v of this.w) s += v;
    const m = s / this.len;
    let q = 0;
    for (const v of this.w) q += (v - m) * (v - m);
    return Math.sqrt(q / this.len);
  }
}

/** `ta.rsi`: `100 - 100/(1 + rma(subidas)/rma(descidas))`. */
export class Rsi {
  private readonly up: Rma; private readonly dn: Rma;
  private prev = NA;
  constructor(len: number) { this.up = new Rma(len); this.dn = new Rma(len); }
  update(x: number): number {
    const u = Math.max(x - this.prev, 0); const d = Math.max(this.prev - x, 0);
    this.prev = x;
    const rs = this.up.update(u) / this.dn.update(d);
    return 100 - 100 / (1 + rs);
  }
}

/** `ta.bb(close, len, mult)` → [base, superior, inferior]. */
export class Bb {
  private readonly sma: Sma; private readonly sd: Stdev;
  constructor(len: number, private readonly mult: number) { this.sma = new Sma(len); this.sd = new Stdev(len); }
  update(src: number): [number, number, number] {
    const b = this.sma.update(src); const d = this.mult * this.sd.update(src);
    return [b, b + d, b - d];
  }
}

/** `ta.stoch(source, high, low, len)`. */
export class Stoch {
  private readonly hi: Extreme; private readonly lo: Extreme;
  constructor(len: number) { this.hi = new Extreme(len, 'max'); this.lo = new Extreme(len, 'min'); }
  update(src: number, h: number, l: number): number {
    const hh = this.hi.update(h); const ll = this.lo.update(l);
    return (100 * (src - ll)) / (hh - ll);
  }
}

/** `ta.crossover(a, b)` e `ta.crossunder(a, b)`. */
export class Cross {
  private pa = NA; private pb = NA;
  update(a: number, b: number): { over: boolean; under: boolean } {
    const over = a > b && this.pa <= this.pb;
    const under = a < b && this.pa >= this.pb;
    this.pa = a; this.pb = b;
    return { over, under };
  }
}

/** `math.round` do Pine (metade arredonda para longe do zero). */
export const pineRound = (x: number): number => (x < 0 ? -Math.round(-x) : Math.round(x));
