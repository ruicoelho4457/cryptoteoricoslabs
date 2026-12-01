/** Esquema dos parâmetros: rótulos, grupos, padrões e limites copiados dos `input.*` do Pine. */
import type { ParamSpec } from '../../indicators/types.ts';
import { GL_DEFAULTS as D, STAKE_PCT, STAKE_FIXA } from './params.ts';

export interface GlSpec extends ParamSpec { /** `true`: só desenho/vista (não altera o cálculo). */ view?: boolean }
const G = { apres: 'Apresentacao', score: 'Score / Qualidade', sinais: 'Sinais', backtest: 'Backtest', props: 'Propriedades (Settings › Properties)', app: 'Dados (só da app)' };

export const GL_SPECS: readonly GlSpec[] = [
  { key: 'showEmas', label: 'Mostrar medias', group: G.apres, type: 'bool', default: true, view: true },
  { key: 'btcSym', label: 'BTC de contexto (referencia: Binance)', group: G.score, type: 'string', default: D.btcSym, hint: 'Símbolo do BTC usado como contexto, no formato do TradingView (BINANCE:BTCUSDT) ou como chave da app (binance:spot:BTC/USDT). Tem de ter velas do mesmo timeframe.' },
  { key: 'showBuy', label: 'Mostrar BUY', group: G.sinais, type: 'bool', default: true, view: true },
  { key: 'showWarn', label: 'Show Avisos', group: G.sinais, type: 'bool', default: true, view: true },
  { key: 'modoEntradas', label: 'Entradas', group: G.backtest, type: 'enum', default: D.modoEntradas, options: [{ value: 'Ambos', label: 'Ambos' }, { value: 'Só BUY ★', label: 'Só BUY ★' }, { value: 'Só BUY ★★', label: 'Só BUY ★★' }] },
  { key: 'tipoStake', label: 'Tamanho da entrada', group: G.backtest, type: 'enum', default: D.tipoStake, options: [{ value: STAKE_PCT, label: '% da equity (Pine)' }, { value: STAKE_FIXA, label: 'Valor fixo (stake)' }], hint: '«% da equity»: o do Pine, cresce e encolhe com o saldo. «Valor fixo»: cada BUY ★ / ★★ usa sempre o mesmo valor em moeda de cotação.' },
  { key: 'pesoEstrela', label: 'BUY ★ · % da equity', group: G.backtest, type: 'float', default: D.pesoEstrela, min: 0.01, max: 100, step: 0.001, hint: 'Usado quando «Tamanho da entrada» = «% da equity» (o do Pine): percentagem da equity no fecho do sinal.' },
  { key: 'pesoRutura', label: 'BUY ★★ · % da equity', group: G.backtest, type: 'float', default: D.pesoRutura, min: 0.01, max: 100, step: 0.001, hint: 'Usado quando «Tamanho da entrada» = «% da equity» (o do Pine).' },
  { key: 'stake', label: 'Stake fixa por entrada (BUY ★ e BUY ★★)', group: G.backtest, type: 'float', default: D.stake, min: 0.01, step: 1, hint: 'Usado quando «Tamanho da entrada» = «Valor fixo»: valor em moeda de cotação (ex.: USDT) de cada entrada, igual para BUY ★ e BUY ★★ e independente do saldo.' },
  { key: 'inicioEntradas', label: 'Primeiro dia de sinal', group: G.backtest, type: 'date', default: D.inicioEntradas },
  { key: 'fimEntradas', label: 'Último dia de sinal', group: G.backtest, type: 'date', default: D.fimEntradas, endOfDay: true },
  { key: 'initialCapital', label: 'Capital inicial', group: G.props, type: 'float', default: D.initialCapital, min: 1, step: 100, hint: 'initial_capital da declaração strategy(): 10000. No TradingView muda-se em Settings > Properties > Initial capital.' },
  { key: 'commissionPct', label: 'Comissão (% por execução)', group: G.props, type: 'float', default: D.commissionPct, min: 0, max: 100, step: 0.01, hint: 'commission_value da declaração strategy() (percentagem): 0,20.' },
  { key: 'slippageTicks', label: 'Derrapagem (ticks)', group: G.props, type: 'int', default: D.slippageTicks, min: 0, max: 1000, hint: 'slippage da declaração strategy(): 0 ticks.' },
  { key: 'history', label: 'Histórico para o backtest', group: G.app, type: 'enum', default: 'max', view: true, options: [{ value: '1000', label: '1000 velas' }, { value: '5000', label: '5000 velas' }, { value: '20000', label: '20 000 velas' }, { value: 'max', label: 'Todo o histórico' }], hint: 'Velas do gráfico a usar. O TradingView usa todo o histórico; com menos, a estratégia começa na 1.ª vela carregada e os totais diferem.' },
];
