/**
 * Serviço da carteira: reúne as velas FECHADAS de cada ativo da lista (e, se a estratégia o pede, do instrumento de contexto e de outros timeframes de cada ativo)
 * e corre a simulação com um saldo único. Só leitura: nada é enviado; só dados públicos de velas.
 */
import { BadRequestError } from '../errors.ts';
import { CandleStore } from '../candle-store.ts';
import type { MarketDataService } from '../market-data-service.ts';
import { normalizeParams } from '../indicators/params.ts';
import { simulatePortfolioWith, type AssetResult, type PortfolioAsset, type PortfolioOut, type PortfolioRejection, type PortfolioTrade } from './portfolio-core.ts';
import { MARKET_TYPE, MAX_ASSETS, adaptLegacyParams, marketOf, portfolioSpecs, type Market } from './portfolio-spec.ts';
import { getPortfolioStrategy } from './portfolio-strategies.ts';
import { STRATEGIES } from './index.ts';
import type { Kline } from './types.ts';

export { MAX_ASSETS };
export interface PortfolioQuery { strategy: string; instruments: string[]; /** Por omissão `1d`. */ timeframe?: string; params?: Record<string, unknown> }
export interface PortfolioTradeOut extends PortfolioTrade { exitReason: string }
export interface PortfolioResult {
  strategy: { id: string; name: string; version: string }; timeframe: string; instruments: string[]; params: Record<string, unknown>;
  /** Contadores de sinais de cada ativo: [chave, etiqueta]. */
  signalLabels: Array<[string, string]>;
  range: { from: number; to: number; days: number };
  /** Período simulado (o pedido, em ms) e o 1.º e o último dia com velas dentro dele. */
  period: { from: number; to: number };
  summary: PortfolioOut['summary']; trades: PortfolioTradeOut[]; assets: AssetResult[];
  rejections: PortfolioRejection[]; rejectionsByReason: Record<string, number>;
  /** Uma entrada por dia (reduzida a ≤ 1500 pontos): equity, saldo livre, posições abertas e valor investido. */
  days: PortfolioOut['days'];
  open: PortfolioOut['open']; pending: PortfolioOut['pending'];
  stats: { maxPositions: number; avgInvestedPct: number; maxInvestedPct: number; commissionsPaid: number; interestPaid: number; liquidations: number };
  /** A banca rebentou (equity ≤ 0) neste dia e a simulação terminou aí; null se não rebentou. */
  ruin: { t: number; equity: number } | null;
  notes: string[]; computedAt: number;
}

const downsample = <T>(a: T[], max: number): T[] => { if (a.length <= max) return a; const out: T[] = []; const k = (a.length - 1) / (max - 1); for (let i = 0; i < max; i++) out.push(a[Math.round(i * k)]!); return out; };

export class PortfolioService {
  private readonly store: CandleStore;
  private readonly results = new Map<string, { at: number; value: Promise<PortfolioResult> }>();
  constructor(private readonly svc: Pick<MarketDataService, 'candles' | 'instrument' | 'registry'>, private readonly now: () => number = Date.now) { this.store = new CandleStore(svc, now); }

  async compute(q: PortfolioQuery): Promise<PortfolioResult> {
    const strat = getPortfolioStrategy(q.strategy); const def = STRATEGIES[q.strategy]!;
    const tf = q.timeframe ?? '1d';
    const tfErr = strat.checkTimeframe(tf); if (tfErr) throw new BadRequestError(tfErr);
    const keys = [...new Set(q.instruments.map((k) => k.trim()).filter(Boolean))];
    if (keys.length === 0) throw new BadRequestError('A lista de ativos está vazia');
    if (keys.length > MAX_ASSETS) throw new BadRequestError(`A lista tem ${keys.length} ativos; o máximo é ${MAX_ASSETS}`);
    // o mercado escolhido dá os padrões dos outros campos: lê-se primeiro
    const raw = adaptLegacyParams(q.params ?? {}); const rawMarket = raw['market'];
    if (rawMarket !== undefined && marketOf(rawMarket) !== rawMarket) throw new BadRequestError('Parâmetro market: tem de ser um de: Spot, Futuros, Perpétuos');
    const market = marketOf(rawMarket);
    const params = normalizeParams(portfolioSpecs(def, market), raw, 'strict');
    if (market === 'Spot' && (params['leverage'] as number) > 1) throw new BadRequestError('Em Spot não há alavancagem (1×): escolhe Futuros ou Perpétuos para usar alavancagem.');
    if (!((params['periodFrom'] as number) < (params['periodTo'] as number))) throw new BadRequestError('O início do período tem de ser anterior ao fim.');
    const key = `${q.strategy}|${tf}|${keys.join('|')}|${JSON.stringify(Object.keys(params).sort().map((k) => [k, params[k]]))}`;
    const hit = this.results.get(key);
    if (hit && this.now() - hit.at < 60_000) return hit.value;
    const value = this.build(keys, params, q.strategy, tf);
    this.results.set(key, { at: this.now(), value });
    value.catch(() => this.results.delete(key));
    if (this.results.size > 6) this.results.delete(this.results.keys().next().value!);
    return value;
  }

  private async build(keys: string[], params: Record<string, unknown>, strategyId: string, tf: string): Promise<PortfolioResult> {
    const strat = getPortfolioStrategy(strategyId); const def = STRATEGIES[strategyId]!;
    // o período da carteira manda: a janela de datas própria da estratégia fica aberta
    const market = params['market'] as Market; const deriv = market !== 'Spot';
    // spot: 1×, sem dívida nem funding; só os perpétuos pagam funding; vencimento só nos futuros
    const eff: Record<string, any> = { ...params, leverage: deriv ? params['leverage'] : 1, financingPctYear: deriv ? params['financingPctYear'] : 0, fundingPct8h: market === 'Perpétuos' ? params['fundingPct8h'] : 0 };
    const p = { ...eff, ...strat.openWindow, ...strat.fromCommon(eff) } as unknown as Record<string, any> & { initialCapital: number; maxPositions: number; maxInvestedPct: number; periodFrom: number; periodTo: number; leverage: number; financingPctYear: number; market: string };
    const notes: string[] = [];
    // instrumento de contexto (por exemplo o BTC), no mesmo timeframe, histórico completo
    let ctxBars: Kline[] | null = null;
    const need = strat.context?.(p, tf) ?? null;
    if (need) {
      try {
        const cinst = await this.svc.instrument(need.instrument);
        if (!this.svc.registry.forInstrument(cinst).timeframes.includes(tf)) throw new BadRequestError(`O contexto ${need.instrument} não tem velas de ${tf}.`);
        ctxBars = (await this.store.series(need.instrument, tf, { untilTs: 0 })).filter((k) => k.closed);
      } catch (err) { if (err instanceof BadRequestError) throw err; throw new BadRequestError(`Instrumento de contexto desconhecido: ${need.instrument}`); }
    }

    // velas de cada ativo (poucas em simultâneo para não sobrecarregar as exchanges)
    const loaded: Array<PortfolioAsset | null> = new Array(keys.length).fill(null);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = cursor++; if (i >= keys.length) return;
        const key = keys[i]!;
        try {
          const inst = await this.svc.instrument(key); const ex = this.svc.registry.forInstrument(inst);
          if (inst.marketType !== MARKET_TYPE[market]) { notes.push(`${key}: é ${inst.marketType === 'swap' ? 'um perpétuo' : inst.marketType === 'future' ? 'um futuro' : 'spot'} e o mercado escolhido é ${market}: ignorado.`); continue; }
          if (!ex.timeframes.includes(tf)) { notes.push(`${key}: sem velas de ${tf}, ignorado.`); continue; }
          const tick = ex.priceTick(inst.symbol);
          if (tick === null) { notes.push(`${key}: tick de preço desconhecido, ignorado.`); continue; }
          const bars = (await this.store.series(key, tf, { untilTs: 0 })).filter((k) => k.closed);
          if (bars.length < strat.minBars) { notes.push(`${key}: só ${bars.length} velas de ${tf} fechadas (mínimo ${strat.minBars}), ignorado.`); continue; }
          const series: Record<string, Kline[]> = {};
          if (strat.prepare) {
            const plan = strat.prepare(p, tf, ex.timeframes);
            for (const n of plan.notes) if (!notes.includes(n)) notes.push(`${key}: ${n}`);
            for (const s of plan.series) series[s.key] = await this.store.series(key, s.tf, s.mode === 'all' ? { untilTs: 0 } : { untilTs: bars[0]!.t });
          }
          let fees: { makerPct: number; takerPct: number } | undefined;
          if (params['feeSource'] === 'Exchange') {
            const f = typeof (ex as { feeRates?: unknown }).feeRates === 'function' ? (ex as { feeRates(s: string): { makerPct: number; takerPct: number } | null }).feeRates(inst.symbol) : null;
            if (f) fees = f; else notes.push(`${key}: a exchange não publica taxas verificáveis para este mercado; usam-se as manuais (${params['makerPct']} % maker, ${params['takerPct']} % taker).`);
          }
          loaded[i] = { key, fees, ticker: `${inst.base}${inst.quote}${inst.marketType === 'swap' ? '.P' : ''}`, bars, tick, amountStep: ex.amountStep(inst.symbol), series };
        } catch (err) { if (err instanceof BadRequestError && err.message.includes('exige')) throw err; notes.push(`${key}: ${(err as Error).message}, ignorado.`); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, keys.length) }, () => worker()));
    const assets = loaded.filter((a): a is PortfolioAsset => a !== null);
    if (assets.length === 0) throw new BadRequestError(`Nenhum ativo utilizável. ${notes.join(' ')}`);
    if (assets.some((a) => a.amountStep === null)) notes.push('Alguns ativos não dão o passo mínimo da quantidade: usam-se quantidades sem arredondamento ao lote.');

    const out = simulatePortfolioWith(strat, assets, ctxBars, p, tf);
    if (out.days.length === 0) throw new BadRequestError(`Nenhuma vela de ${tf} dentro do período escolhido (${new Date(p.periodFrom).toISOString().slice(0, 10)} a ${p.periodTo > Date.UTC(2090, 0, 1) ? 'à última vela' : new Date(p.periodTo).toISOString().slice(0, 10)}).`);
    const byReason: Record<string, number> = {}; for (const r of out.rejections) byReason[r.reason] = (byReason[r.reason] ?? 0) + 1;
    return {
      strategy: { id: def.id, name: def.name, version: def.version }, timeframe: tf, instruments: assets.map((a) => a.key), params, period: { from: p.periodFrom, to: p.periodTo }, signalLabels: strat.signalLabels.map(([k, l]) => [k, l]),
      range: { from: out.days[0]!.t, to: out.days.at(-1)!.t, days: out.days.length },
      summary: out.summary, trades: out.trades.map((t) => ({ ...t, exitReason: strat.exitReasons[t.exitComment] ?? t.exitComment })), assets: out.assets,
      rejections: out.rejections, rejectionsByReason: byReason, days: downsample(out.days, 1500), open: out.open, pending: out.pending,
      stats: { maxPositions: out.maxPositions, avgInvestedPct: out.avgInvestedPct, maxInvestedPct: out.maxInvestedPct, commissionsPaid: out.commissionsPaid, interestPaid: out.interestPaid, liquidations: out.liquidations },
      ruin: out.ruin, notes, computedAt: this.now(),
    };
  }
}
