/** Formulário «Banca e parâmetros» da simulação de carteira: que campos se mostram em cada mercado, os valores predefinidos de cada mercado e a leitura dos campos (funções puras, testáveis). */
import { normalizeParams } from '../../src/indicators/params.ts';
import type { ParamSpec } from '../../src/indicators/types.ts';
import { getStrategy } from '../../src/strategies/index.ts';
import { FIELD_META, PRESETS, adaptLegacyParams, marketOf, portfolioSpecs, portfolioSpecSplit, type Market } from '../../src/strategies/portfolio-spec.ts';
import { fieldsHtml, readParams } from './param-fields.ts';

/** O mercado de uns valores (Spot se faltar ou for inválido). */
export const marketIn = (values: Record<string, unknown>): Market => marketOf(values['market']);

/** Valida/normaliza valores (modo `lenient`: o inválido volta ao padrão DESSE mercado); aceita as chaves antigas (`commissionPct`, `slippageTicks`). */
export function normPf(strategyId: string, raw: unknown, mode: 'strict' | 'lenient' = 'lenient'): Record<string, unknown> {
  const r = adaptLegacyParams((raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}));
  return normalizeParams(portfolioSpecs(getStrategy(strategyId)!, marketOf(r['market'])), r, mode);
}

/** O campo aplica-se ao mercado e ao valor de outro campo (ex.: o valor em % só com o tamanho em %)? */
export function isVisible(spec: Pick<ParamSpec, 'key'>, values: Record<string, unknown>): boolean {
  const m = FIELD_META[spec.key]; if (!m) return true;
  if (m.markets && !m.markets.includes(marketIn(values))) return false;
  if (m.when && !m.when.values.includes(String(values[m.when.key]))) return false;
  return true;
}

/** Aplica os valores predefinidos do mercado escolhido (só os campos que os têm); o resto fica como está. */
export function applyPreset(values: Record<string, unknown>, market: Market): Record<string, unknown> { return { ...values, ...PRESETS[market], market }; }

/** Os campos comuns visíveis: `main` (à vista) e `advanced` (secção «Avançado»), pela ordem e com os grupos da especificação. */
export function visibleFields(strategyId: string, values: Record<string, unknown>): { main: ParamSpec[]; advanced: ParamSpec[] } {
  const { main } = portfolioSpecSplit(strategyId, getStrategy(strategyId)!, marketIn(values));
  const vis = main.filter((s) => isVisible(s, values));
  return { main: vis.filter((s) => !FIELD_META[s.key]?.advanced), advanced: vis.filter((s) => FIELD_META[s.key]?.advanced) };
}

const NOTE: Record<Market, string> = {
  Spot: 'Spot: sem alavancagem (1×), sem juros nem funding.',
  Futuros: 'Futuros com vencimento: no fim das velas de cada contrato, as posições abertas liquidam-se ao último fecho dele.',
  Perpétuos: 'Perpétuos: sem vencimento; pagam funding (valor manual constante) sobre o nocional das posições.',
};

export function formHtml(strategyId: string, values: Record<string, unknown>): string {
  const { main, advanced } = visibleFields(strategyId, values); const market = marketIn(values);
  const hasLev = main.some((s) => s.group === 'Alavancagem');
  return fieldsHtml('pf', main, values) + (hasLev ? '' : `<div class="ind-grp">Alavancagem</div>`) + `<p class="pf-sub">${NOTE[market]}</p>` +
    (advanced.length ? `<details class="pf-adv"><summary>Avançado</summary>${fieldsHtml('pf', advanced, values)}</details>` : '') +
    `<p class="pf-sub">Os sinais e a gestão da posição usam a configuração da estratégia (popover Estratégias).</p>`;
}

/** Lê os campos desenhados e junta-os aos valores guardados: os campos que não estão à vista (outro mercado ou outro modo) conservam o valor que tinham. */
export function mergeRead(root: HTMLElement, strategyId: string, old: Record<string, unknown>): Record<string, unknown> {
  const shown = new Set([...root.querySelectorAll<HTMLElement>('[data-param]')].map((e) => e.dataset['param']!));
  const read = readParams(root, (raw, mode) => normPf(strategyId, { ...old, ...(raw as Record<string, unknown>) }, mode));
  const out = { ...old }; for (const k of shown) out[k] = read[k];
  return out;
}

/** Campos cuja mudança altera quais os outros que se mostram (a página redesenha-se). */
export const REDRAW_KEYS = new Set(['market', 'sizingMode', 'slippageMode']);
