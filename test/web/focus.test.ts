import { describe, expect, it } from 'vitest';
import { keepFocus } from '../../web/src/focus.ts';

describe('keepFocus', () => {
  const mk = () => { document.body.innerHTML = '<div id="h"></div>'; return document.getElementById('h')!; };
  const rows = (host: HTMLElement) => { host.innerHTML = [1, 2, 3].map((i) => `<div class="r" tabindex="0" data-key="k${i}"><button data-fav data-x="${i}">★</button></div>`).join(''); };
  it('um re-render que recria os elementos devolve o foco ao mesmo elemento (linha com data-key)', () => {
    const h = mk(); rows(h);
    h.querySelector<HTMLElement>('[data-key="k2"]')!.focus();
    keepFocus(h, () => rows(h));
    expect(document.activeElement).toBe(h.querySelector('[data-key="k2"]'));
  });
  it('e a um botão interior dessa linha', () => {
    const h = mk(); rows(h);
    h.querySelector<HTMLElement>('[data-key="k3"] [data-fav]')!.focus();
    keepFocus(h, () => rows(h));
    expect(document.activeElement).toBe(h.querySelector('[data-key="k3"] [data-fav]'));
  });
  it('sem foco dentro do contentor não rouba o foco; se o elemento já não existe não rebenta', () => {
    const h = mk(); rows(h);
    const out = document.createElement('input'); document.body.appendChild(out); out.focus();
    keepFocus(h, () => rows(h));
    expect(document.activeElement).toBe(out);
    h.querySelector<HTMLElement>('[data-key="k1"]')!.focus();
    expect(() => keepFocus(h, () => { h.innerHTML = '<p>vazio</p>'; })).not.toThrow();
  });
});
