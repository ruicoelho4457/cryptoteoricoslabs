/** Parâmetros de «Galaxylevel r24 — Backtest» (os `input.*` do Pine; o resto do script são constantes). */
/** Tamanho da entrada: % da equity (o do Pine) ou valor fixo em moeda de cotação. */
export const STAKE_PCT = '% da equity';
export const STAKE_FIXA = 'Valor fixo';
/** Só na carteira: % do saldo livre (não existe no Pine). */
export const STAKE_LIVRE = '% do saldo livre';
export interface GlParams {
  btcSym: string;
  modoEntradas: string; tipoStake: string; pesoEstrela: number; pesoRutura: number; stake: number; inicioEntradas: number; fimEntradas: number;
  initialCapital: number; commissionPct: number; slippageTicks: number;
  /** Só na carteira: derrapagem adicional, % do preço de cada execução (por omissão 0). */
  slippagePct?: number;
}
export const GL_DEFAULTS: GlParams = {
  btcSym: 'BINANCE:BTCUSDT',
  modoEntradas: 'Ambos', tipoStake: STAKE_PCT, pesoEstrela: 3.75, pesoRutura: 1.875, stake: 375, inicioEntradas: Date.UTC(2019, 0, 1, 0, 0), fimEntradas: Date.UTC(2099, 11, 31, 23, 59),
  initialCapital: 10000, commissionPct: 0.20, slippageTicks: 0,
};
