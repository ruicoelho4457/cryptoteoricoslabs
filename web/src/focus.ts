/**
 * Re-render sem perder o foco do teclado. Várias listas da interface reescrevem o `innerHTML` periodicamente (mercados a cada 15 s, indicadores):
 * o elemento focado desaparece, o foco cai para `<body>` e quem navega por teclado ou leitor de ecrã perde o sítio. Aqui guarda-se uma identificação estável do
 * elemento focado (o seu atributo de identidade ou o do antepassado + o seu marcador `data-*`) e repõe-se o foco no elemento equivalente depois de `render`.
 */
const ID_ATTRS = ['data-key', 'data-ind', 'data-t', 'data-start', 'id'];
const q = (v: string): string => v.replace(/["\\]/g, '\\$&');
const idSel = (el: Element): string | null => { for (const a of ID_ATTRS) { const v = el.getAttribute(a); if (v) return `[${a}="${q(v)}"]`; } return null; };

function identify(host: HTMLElement, a: HTMLElement): string | null {
  const own = idSel(a);
  if (own) return own;
  const anc = a.closest(ID_ATTRS.map((x) => `[${x}]`).join(','));
  if (!anc || !host.contains(anc)) return null;
  const base = idSel(anc);
  if (!base) return null;
  const marker = a.getAttributeNames().find((n) => n.startsWith('data-'));
  return `${base} ${marker ? `[${marker}="${q(a.getAttribute(marker) ?? '')}"]` : a.tagName.toLowerCase()}`;
}

export function keepFocus(host: HTMLElement, render: () => void): void {
  const a = document.activeElement as HTMLElement | null;
  const sel = a && a !== document.body && host.contains(a) ? identify(host, a) : null;
  render();
  if (!sel) return;
  const el = host.querySelector<HTMLElement>(sel);
  if (el && el !== document.activeElement) el.focus({ preventScroll: true });
}
