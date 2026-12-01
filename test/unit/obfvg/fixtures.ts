import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const DIR = join(process.cwd(), 'test', 'fixtures', 'obfvg');
export interface Kline { t: number; o: number; h: number; l: number; c: number; v: number }

function parseCsv(text: string): Array<Record<string, string>> {
  const [head, ...lines] = text.trim().split('\n');
  const cols = head!.split(',');
  return lines.map((ln) => { const v = ln.split(','); const o: Record<string, string> = {}; cols.forEach((c, i) => { o[c] = v[i] ?? ''; }); return o; });
}
/** Klines da Binance (spot BTCUSDT, volume BASE) descarregados por `scripts/validation/obfvg/download.py`. `t` em ms. */
export function loadKlines(iv: '1d' | '1h' | '1w', sym = 'BTCUSDT'): Kline[] {
  const text = gunzipSync(readFileSync(join(DIR, `binance_${sym}_${iv}.csv.gz`))).toString();
  return parseCsv(text).map((r) => ({ t: Number(r['t']), o: Number(r['o']), h: Number(r['h']), l: Number(r['l']), c: Number(r['c']), v: Number(r['v']) }));
}
/** Exportação do TradingView (`ST_*`, `EX_*` e OHLC). `time` em segundos. Valores vazios = `na` (NaN). */
export interface TvRow { time: number; [k: string]: number }
/** Exportações do TradingView: duas versões do Pine (14703 = v14.7.3; 14704 = v14.7.4-R, a do ficheiro do utilizador). */
export const DATASETS = [
  { sym: 'BTCUSDT', ver: 'v14703' }, { sym: 'ETHUSDT', ver: 'v14703' }, { sym: 'BTCUSDT', ver: 'v14704' }, { sym: 'ETHUSDT', ver: 'v14704' },
] as const;
export function loadTv(sym = 'BTCUSDT', ver = 'v14703'): TvRow[] {
  const text = readFileSync(join(DIR, `tv_${sym}_1D_${ver}.csv`), 'utf8');
  return parseCsv(text).map((r) => { const o: TvRow = { time: Number(r['time']) }; for (const [k, v] of Object.entries(r)) o[k] = v === '' ? NaN : Number(v); return o; });
}
