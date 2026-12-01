/**
 * Fórmulas puras do painel de fluxo (Volume, Delta, CVD, Liq Δ). Sem I/O: tudo o que depende de uma exchange fica nos adaptadores
 * e aqui só há aritmética testável. Todos os valores monetários estão em moeda de cotação (USD/USDT/USDC) — nunca em moeda base —
 * para que Volume, Delta e Liq Δ sejam comparáveis entre velas com preços diferentes.
 *
 * Definições (únicas, usadas em todo o projeto):
 *  - Volume  = Σ (preço × quantidade) de todas as transações da vela, em moeda de cotação.
 *  - Compra agressiva (taker buy)  = volume em que o AGRESSOR comprou (o comprador lifta a oferta de venda).
 *  - Venda agressiva  (taker sell) = Volume − Compra agressiva.
 *  - Delta   = Compra agressiva − Venda agressiva = 2 × Compra agressiva − Volume.
 *  - CVD     = soma acumulada de Delta, vela a vela, desde o início de um segmento contínuo (uma vela sem Delta fiável quebra o segmento).
 *  - Liq Δ   = Σ liquidações cuja ordem foi de COMPRA (shorts liquidados) − Σ liquidações cuja ordem foi de VENDA (longs liquidados),
 *              em moeda de cotação. Mesmo sinal que o Delta: positivo = pressão compradora forçada.
 * Nada é estimado: sem dados completos o valor é `null` (a UI mostra «—»).
 */

export interface FlowBar {
  /** Abertura da vela (ms UTC). */
  t: number;
  /** Volume negociado em moeda de cotação; null se desconhecido. */
  volume: number | null;
  /** Compra agressiva (taker buy) em moeda de cotação. */
  buy: number | null;
  /** Venda agressiva (taker sell) em moeda de cotação. */
  sell: number | null;
  /** buy − sell. */
  delta: number | null;
  /** Delta acumulado dentro do segmento contínuo; null onde o Delta é desconhecido. */
  cvd: number | null;
  /** Liquidações forçadas de compra (shorts liquidados), moeda de cotação. */
  liqBuy: number | null;
  /** Liquidações forçadas de venda (longs liquidados), moeda de cotação. */
  liqSell: number | null;
  /** liqBuy − liqSell. */
  liqDelta: number | null;
  /** true se a vela ainda está a formar-se (valores parciais). */
  forming: boolean;
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Delta a partir do volume total e da compra agressiva (Delta = 2·buy − volume). Null se algum valor for inválido ou incoerente. */
export function deltaFromTaker(volume: number | null | undefined, takerBuy: number | null | undefined): { buy: number; sell: number; delta: number } | null {
  if (!finite(volume) || !finite(takerBuy) || volume < 0 || takerBuy < 0) return null;
  // Tolerância de arredondamento da exchange; acima disso o dado é incoerente e não se usa.
  if (takerBuy > volume * (1 + 1e-9) + 1e-9) return null;
  const buy = Math.min(takerBuy, volume);
  const sell = volume - buy;
  return { buy, sell, delta: buy - sell };
}

/**
 * Linha de kline nativa da Binance (`/klines`), tal como a API a devolve (strings numéricas).
 *  - Spot e USDⓈ-M (linear): [0]=abertura, [5]=volume base, [7]=volume em cotação, [9]=taker buy base, [10]=taker buy cotação.
 *  - COIN-M (inverso): [5]=volume em CONTRATOS, [7]=volume em moeda base, [9]=taker buy em CONTRATOS, [10]=taker buy em moeda base;
 *    cada contrato vale `contractSize` USD, logo USD = contratos × contractSize.
 */
export type BinanceKlineRow = ReadonlyArray<string | number>;

export function binanceKlineToFlow(row: BinanceKlineRow, kind: 'quote' | 'inverse', contractSize = 1): { t: number; volume: number; buy: number; sell: number; delta: number } | null {
  const t = Number(row[0]);
  if (!Number.isFinite(t)) return null;
  let volume: number; let takerBuy: number;
  if (kind === 'quote') {
    volume = Number(row[7]); takerBuy = Number(row[10]);
  } else {
    if (!(contractSize > 0)) return null;
    volume = Number(row[5]) * contractSize; takerBuy = Number(row[9]) * contractSize;
  }
  const d = deltaFromTaker(volume, takerBuy);
  return d ? { t, volume, ...d } : null;
}

/** Valor nocional em moeda de cotação de uma transação. Inverso: quantidade já vem em contratos de `contractSize` USD. */
export function tradeQuote(price: number, amount: number, kind: 'quote' | 'inverse', contractSize = 1): number | null {
  if (!finite(price) || !finite(amount) || price <= 0 || amount < 0) return null;
  if (kind === 'inverse') return contractSize > 0 ? amount * contractSize : null;
  return price * amount;
}

/** Um minuto de fluxo gravado localmente (Bybit/OKX transações; liquidações de todas as exchanges). */
export interface FlowMinute {
  /** Início do minuto (ms UTC, múltiplo de 60 000). */
  t: number;
  buy: number; sell: number;
  liqBuy: number; liqSell: number;
  /** O gravador esteve ligado ao canal de transações durante todo o minuto. */
  tradesComplete: boolean;
  /** O gravador esteve ligado ao canal de liquidações durante todo o minuto. */
  liqComplete: boolean;
}

export interface BucketAggregate {
  volume: number | null; buy: number | null; sell: number | null; delta: number | null;
  liqBuy: number | null; liqSell: number | null; liqDelta: number | null;
}

/**
 * Agrega minutos gravados para o intervalo [from, to). Só devolve valores quando TODOS os minutos esperados existem e estão completos.
 * Vela em formação: `until` (= agora) trunca o intervalo ao fim do minuto corrente; continua a exigir que cada minuto desde a abertura
 * da vela esteja completo — se o gravador só arrancou a meio da vela, não há valor (um Delta parcial seria enganador).
 */
export function aggregateMinutes(minutes: ReadonlyMap<number, FlowMinute>, from: number, to: number, opts: { until?: number } = {}): BucketAggregate {
  const none: BucketAggregate = { volume: null, buy: null, sell: null, delta: null, liqBuy: null, liqSell: null, liqDelta: null };
  if (from % 60_000 !== 0 || to % 60_000 !== 0) return none;
  const end = opts.until === undefined ? to : Math.min(to, Math.ceil(opts.until / 60_000) * 60_000);
  const expected = Math.round((end - from) / 60_000);
  if (!(expected > 0)) return none;
  let buy = 0; let sell = 0; let liqBuy = 0; let liqSell = 0; let tradesOk = 0; let liqOk = 0;
  for (let t = from; t < end; t += 60_000) {
    const m = minutes.get(t);
    if (!m) continue;
    if (m.tradesComplete) { tradesOk += 1; buy += m.buy; sell += m.sell; }
    if (m.liqComplete) { liqOk += 1; liqBuy += m.liqBuy; liqSell += m.liqSell; }
  }
  const out = { ...none };
  if (tradesOk === expected) { out.buy = buy; out.sell = sell; out.volume = buy + sell; out.delta = buy - sell; }
  if (liqOk === expected) { out.liqBuy = liqBuy; out.liqSell = liqSell; out.liqDelta = liqBuy - liqSell; }
  return out;
}

/** Calcula o CVD (soma acumulada de Delta); uma vela sem Delta termina o segmento e o seguinte recomeça em 0. Não altera a entrada. */
export function withCvd<T extends { delta: number | null }>(bars: readonly T[]): Array<T & { cvd: number | null }> {
  let acc = 0;
  return bars.map((b) => {
    if (b.delta === null || !Number.isFinite(b.delta)) { acc = 0; return { ...b, cvd: null }; }
    acc += b.delta;
    return { ...b, cvd: acc };
  });
}

const trimZeros = (s: string): string => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
/** 3 algarismos significativos (1.23 · 12.3 · 123); `short`: 2 (1.2 · 12 · 120) para células estreitas. */
const sig = (x: number, short: boolean): string => {
  // Abaixo de 1 mantêm-se os algarismos significativos (0,04 não pode virar «0»: ETH/BTC, spreads de cêntimos, deltas pequenos).
  if (x > 0 && x < 1) return trimZeros(x.toFixed(Math.min(12, -Math.floor(Math.log10(x)) + (short ? 1 : 2))));
  return trimZeros(x.toFixed(short ? (x >= 10 ? 0 : 1) : x >= 100 ? 0 : x >= 10 ? 1 : 2));
};

/** Arredonda a 10 algarismos significativos (tira a sujidade da vírgula flutuante sem perder valores pequenos, ao contrário de `toFixed(2)`). `null`/não finito → `null`. */
export function roundSig(n: number | null | undefined, digits = 10): number | null {
  return finite(n) ? Number(n.toPrecision(digits)) : null;
}

/**
 * Formato compacto (K/M/B) usado no painel: 1 234 → 1.23K, −14 200 000 → −14.2M, 999 600 → 1M (promove a unidade ao arredondar).
 * Sinal explícito com `signed`; `short` usa 2 algarismos (−14M) para caber em células estreitas.
 */
export function formatCompact(v: number | null | undefined, opts: { signed?: boolean; short?: boolean } = {}): string {
  if (!finite(v)) return '—';
  const short = opts.short === true;
  const sign = v < 0 ? '−' : opts.signed && v > 0 ? '+' : '';
  const units: Array<[number, string]> = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  const a = Math.abs(v);
  for (let i = 0; i < units.length; i++) {
    const [div, suf] = units[i]!;
    if (a >= div) {
      const txt = sig(a / div, short);
      if (Number(txt) >= 1000 && i > 0) { const [pdiv, psuf] = units[i - 1]!; return `${sign}${sig(a / pdiv, short)}${psuf}`; }
      return `${sign}${txt}${suf}`;
    }
  }
  const txt = sig(a, short);
  if (Number(txt) >= 1000) return `${sign}${sig(a / 1e3, short)}K`;
  return `${sign}${txt}`;
}
