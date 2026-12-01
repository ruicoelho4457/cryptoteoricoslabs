import type { ParamSpec } from '../../src/indicators/index.ts';
import { esc } from './format.ts';

/** Campo de um parâmetro no painel (indicadores e estratégias): `owner` + chave dão o `id`; a dica (tooltip do Pine) vai no `title`. */
export function fieldHtml(owner: string, s: ParamSpec, v: unknown): string {
  const id = `ip-${owner}-${s.key}`; const tip = s.hint ? ` title="${esc(s.hint)}"` : '';
  const label = `<label for="${id}"${tip}>${esc(s.label)}</label>`;
  if (s.type === 'bool') return `<div class="ind-f">${label}<button type="button" class="switch" id="${id}" role="switch" data-param="${s.key}" aria-checked="${v === true}"><i></i></button></div>`;
  if (s.type === 'string') return `<div class="ind-f">${label}<input id="${id}" type="text" data-param="${s.key}" value="${esc(String(v ?? ''))}" maxlength="80" spellcheck="false"></div>`;
  if (s.type === 'date') return `<div class="ind-f">${label}<input id="${id}" type="date" data-param="${s.key}" value="${esc(new Date(Number(v)).toISOString().slice(0, 10))}"></div>`;
  if (s.type === 'enum') return `<div class="ind-f">${label}<select id="${id}" data-param="${s.key}">${(s.options ?? []).map((o) => `<option value="${esc(o.value)}"${o.value === v ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>`;
  return `<div class="ind-f">${label}<input id="${id}" type="number" inputmode="decimal" data-param="${s.key}" value="${esc(String(v))}"${s.min !== undefined ? ` min="${s.min}"` : ''}${s.max !== undefined ? ` max="${s.max}"` : ''}${s.step !== undefined ? ` step="${s.step}"` : ''}></div>`;
}

/** Todos os campos, com um título de secção sempre que o grupo muda. */
export function fieldsHtml(owner: string, params: readonly ParamSpec[], values: Record<string, unknown>): string {
  return params.map((s, i) => (s.group && s.group !== params[i - 1]?.group ? `<div class="ind-grp">${esc(s.group)}</div>` : '') + fieldHtml(owner, s, values[s.key])).join('');
}

/** Lê os campos desenhados em `root` e devolve-os normalizados (valores inválidos voltam ao predefinido). */
export function readParams(root: HTMLElement, normalize: (raw: unknown, mode?: 'strict' | 'lenient') => Record<string, any>): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  root.querySelectorAll<HTMLElement>('[data-param]').forEach((el) => {
    const k = el.dataset.param!;
    if (el instanceof HTMLInputElement) raw[k] = el.value;
    else if (el instanceof HTMLSelectElement) raw[k] = el.value;
    else raw[k] = el.getAttribute('aria-checked') === 'true';
  });
  return normalize(raw, 'lenient');
}
