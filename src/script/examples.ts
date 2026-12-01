/** Scripts de exemplo (abrem-se no editor). A API segue o Pine: séries `close[1]`, `ta.*`, `plot`, `strategy.*`; ver o separador «Ajuda» do editor. */
export interface ScriptExample { id: string; name: string; code: string; lang: 'js' | 'pine' }

export const EXAMPLES: readonly ScriptExample[] = [
  {
    id: 'sma-cross', name: 'Cruzamento de médias (estratégia)', lang: 'js',
    code: `// Estratégia: compra quando a média rápida cruza acima da lenta, vende quando cruza abaixo.
// Tudo o que está fora de onBar() corre uma só vez; onBar() corre em cada vela fechada.
strategy({ name: 'Cruzamento de médias', initialCapital: 10000, commissionPct: 0.1, slippageTicks: 1, qtyType: 'percent_of_equity', qtyValue: 100 });

const fastLen = input.int('Média rápida', 9, { min: 1 });
const slowLen = input.int('Média lenta', 21, { min: 2 });
const useShort = input.bool('Também vender (short)', false);

function onBar() {
  const fast = ta.sma(close, fastLen);
  const slow = ta.sma(close, slowLen);
  plot(fast, { title: 'Rápida', color: color.orange });
  plot(slow, { title: 'Lenta', color: color.blue });

  const up = ta.crossover(fast, slow);     // chama sempre as funções ta.*; usa o resultado dentro do if
  const down = ta.crossunder(fast, slow);
  if (up) strategy.entry('L', 'long', { comment: 'COMPRA' });
  if (down) {
    if (useShort) strategy.entry('S', 'short', { comment: 'VENDA' });
    else strategy.close('L', { comment: 'SAÍDA' });
  }
}
`,
  },
  {
    id: 'rsi-ind', name: 'RSI com níveis (indicador)', lang: 'js',
    code: `// Indicador num painel próprio (overlay: false).
indicator({ name: 'RSI', overlay: false });

const len = input.int('Período', 14, { min: 2 });
const ob = input.float('Sobrecomprado', 70);
const os = input.float('Sobrevendido', 30);

function onBar() {
  const r = ta.rsi(close, len);
  plot(r, { title: 'RSI', color: color.purple });
  hline(ob, { color: color.red, title: 'Sobrecomprado' });
  hline(os, { color: color.green, title: 'Sobrevendido' });
  plotshape(ta.crossunder(r, ob), { text: 'S', location: 'above', color: color.red });
  plotshape(ta.crossover(r, os), { text: 'B', location: 'below', color: color.green });
}
`,
  },
  {
    id: 'bb-atr', name: 'Bandas de Bollinger + stop ATR (estratégia)', lang: 'js',
    code: `// Compra ao fechar abaixo da banda inferior, com stop de 2 ATR e alvo na média.
strategy({ name: 'Bollinger + ATR', initialCapital: 10000, commissionPct: 0.1, qtyType: 'percent_of_equity', qtyValue: 50 });

const len = input.int('Período das bandas', 20, { min: 2 });
const mult = input.float('Desvios', 2, { min: 0.5, step: 0.5 });
const atrMult = input.float('Stop (× ATR)', 2, { min: 0.5, step: 0.5 });

function onBar() {
  const [mid, upper, lower] = ta.bb(close, len, mult);
  const atr = ta.atr(14);
  plot(upper, { title: 'Superior', color: color.gray, width: 1 });
  plot(mid, { title: 'Média', color: color.yellow, width: 1 });
  plot(lower, { title: 'Inferior', color: color.gray, width: 1 });

  if (strategy.position_size === 0 && close < lower) {
    strategy.entry('L', 'long', { comment: 'COMPRA' });
  }
  if (strategy.position_size > 0) {
    // stop e alvo calculados ao fecho, executam-se nas velas seguintes
    strategy.exit('X', { from: 'L', stop: strategy.position_avg_price - atrMult * atr, limit: mid, comment: 'SAÍDA' });
  }
}
`,
  },
  {
    id: 'pine-ema-rsi', name: 'Pine · EMA + RSI com trailing stop (estratégia)', lang: 'pine',
    code: `//@version=5
strategy("EMA + RSI", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=50, commission_type=strategy.commission.percent, commission_value=0.1, slippage=1)

emaLen = input.int(50, "EMA", minval=2)
rsiLen = input.int(14, "RSI", minval=2)
rsiMin = input.float(55.0, "RSI mínimo para comprar")
trailTicks = input.int(2000, "Trailing (ticks)", minval=1)

ema = ta.ema(close, emaLen)
rsi = ta.rsi(close, rsiLen)
longOk = close > ema and rsi > rsiMin and ta.crossover(close, ema)

if longOk
    strategy.entry("L", strategy.long, comment="COMPRA")
if strategy.position_size > 0
    strategy.exit("T", "L", trail_points=trailTicks, trail_offset=trailTicks, comment="TRAIL")

plot(ema, "EMA", color=color.orange, linewidth=2)
plotshape(longOk, "Compra", shape.triangleup, location.belowbar, color.green, text="B")
`,
  },
  {
    id: 'pine-supertrend', name: 'Pine · Supertrend com filtro semanal (estratégia)', lang: 'pine',
    code: `//@version=5
strategy("Supertrend + filtro semanal", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=100, commission_value=0.1)

factor = input.float(3.0, "Fator", minval=0.5, step=0.5)
atrLen = input.int(10, "ATR", minval=1)
usaFiltro = input.bool(true, "Só comprar com a semana acima da EMA 20")

[st, dir] = ta.supertrend(factor, atrLen)
// valor da última semana FECHADA (outro timeframe, sem repintar)
semanaAcima = request.security(syminfo.tickerid, "W", close > ta.ema(close, 20))
filtro = not usaFiltro or semanaAcima

if ta.change(dir) < 0 and filtro
    strategy.entry("L", strategy.long, comment="COMPRA")
if ta.change(dir) > 0
    strategy.close("L", comment="SAÍDA")

plot(st, "Supertrend", color = dir < 0 ? color.green : color.red, linewidth=2)
bgcolor(filtro ? color.new(color.green, 92) : na)
`,
  },
];

export const NEW_SCRIPT = `// Novo script. Declara indicator({...}) ou strategy({...}) e define onBar().
indicator({ name: 'Meu indicador', overlay: true });

function onBar() {
  plot(ta.ema(close, 21), { title: 'EMA 21', color: color.orange });
}
`;
