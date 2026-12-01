/** Zonas (OB, FVG, RJB, BoS): estado lógico independente do desenho, como no Pine (secções 15, 17–20 e 22). */
import { NA, na } from './pine.ts';

export type Family = 'ob' | 'fvg' | 'rjb' | 'bos';
export interface Zone {
  left: number; top: number; right: number; bottom: number;
  born: number;
  /** Índice da vela do 1.º toque (`na` = intocada). */
  touched: number;
  family: Family; direction: 1 | -1; sequence: number;
  /** «Plot» ligado para a família (só afeta o desenho, nunca a lógica). */
  visible: boolean;
}

/** Pine `f_zoneTouched`: o reteste começa na vela SEGUINTE à criação, com sobreposição inclusiva. */
export const zoneTouched = (hi: number, lo: number, zb: number, zt: number, born: number, now: number): boolean => now > born && hi >= zb && lo <= zt;
/** Pine `f_zoneContext`: a vela do 1.º toque ainda conta (a zona estava intocada no seu início). */
export const zoneContext = (touched: number, now: number, aliveOnly: boolean): boolean => !aliveOnly || na(touched) || touched === now;
export const zoneUntouched = (touched: number): boolean => na(touched);

export interface ZoneBookOpts { obMax: number; fvgMax: number; rjbMax: number; bosMax: number; bosBoxFlag: boolean; bosBoxLength: number }

export class ZoneBook {
  readonly all: Zone[] = [];
  private seq = 0;
  readonly bearOB: Zone[] = []; readonly bullOB: Zone[] = [];
  readonly bearFVG: Zone[] = []; readonly bullFVG: Zone[] = [];
  readonly bearRJB: Zone[] = []; readonly bullRJB: Zone[] = [];
  readonly bearBOS: Zone[] = []; readonly bullBOS: Zone[] = [];
  constructor(private readonly o: ZoneBookOpts) {}

  /** `f_newZone` + `f_registerZone`: acrescenta e, se passar do máximo, remove a mais antiga (do conjunto e do registo). */
  add(list: Zone[], max: number, z: Omit<Zone, 'sequence' | 'touched'>): Zone {
    const zone: Zone = { ...z, touched: NA, sequence: ++this.seq };
    list.push(zone); this.all.push(zone);
    if (list.length > max) {
      const old = list.shift()!;
      const i = this.all.findIndex((x) => x.sequence === old.sequence);
      if (i >= 0) this.all.splice(i, 1);
    }
    return zone;
  }

  max(f: Family): number { return f === 'ob' ? this.o.obMax : f === 'fvg' ? this.o.fvgMax : f === 'rjb' ? this.o.rjbMax : this.o.bosMax; }

  /** `_controlBox`: toque, aresta direita (só desenho) — a mitigação só recolore (desenho). */
  control(boxes: Zone[], high: number, low: number, type: Family, bar: number): void {
    for (const z of boxes) {
      const hit = zoneTouched(high, low, z.bottom, z.top, z.born, bar);
      if (na(z.touched) && hit) z.touched = bar;
      if (this.o.bosBoxFlag && type === 'bos') {
        if (na(z.right) || (bar + this.o.bosBoxLength - 1 === z.right && !hit)) z.right = bar + this.o.bosBoxLength - 1;
      } else if (na(z.touched)) z.right = bar + 1;
    }
  }
}

export function zoneNear(boxes: readonly Zone[], tol: number, bar: number, low: number, high: number, aliveOnly: boolean): boolean {
  let res = false;
  for (const bx of boxes) {
    const alive = zoneContext(bx.touched, bar, aliveOnly);
    if ((alive || !aliveOnly) && low <= bx.top + tol && high >= bx.bottom - tol) res = true;
  }
  return res;
}

/** `f_edgeBelow`: maior aresta (topo ou base) abaixo de `ref` entre as zonas «vivas». */
export function edgeBelow(boxes: readonly Zone[], ref: number, useTop: boolean, bar: number, aliveOnly: boolean): number {
  let best = NA;
  for (const bx of boxes) {
    const alive = zoneContext(bx.touched, bar, aliveOnly);
    if (alive || !aliveOnly) { const v = useTop ? bx.top : bx.bottom; if (v < ref && (na(best) || v > best)) best = v; }
  }
  return best;
}
export function edgeAbove(boxes: readonly Zone[], ref: number, useTop: boolean, bar: number, aliveOnly: boolean): number {
  let best = NA;
  for (const bx of boxes) {
    const alive = zoneContext(bx.touched, bar, aliveOnly);
    if (alive || !aliveOnly) { const v = useTop ? bx.top : bx.bottom; if (v > ref && (na(best) || v < best)) best = v; }
  }
  return best;
}

/** `f_magnetBelow`: base mais baixa de zona intocada cujo topo fica abaixo do stop proposto, dentro do alcance. */
export function magnetBelow(boxes: readonly Zone[], refStop: number, px: number, maxDist: number): number {
  let best = NA;
  for (const bx of boxes) if (zoneUntouched(bx.touched) && bx.top < refStop && px - bx.bottom <= maxDist && (na(best) || bx.bottom < best)) best = bx.bottom;
  return best;
}
export function magnetAbove(boxes: readonly Zone[], refStop: number, px: number, maxDist: number): number {
  let best = NA;
  for (const bx of boxes) if (zoneUntouched(bx.touched) && bx.bottom > refStop && bx.top - px <= maxDist && (na(best) || bx.top > best)) best = bx.top;
  return best;
}

/** `f_zoneAboveBT`: base e topo da zona intocada mais próxima ACIMA do preço. */
export function zoneAboveBT(boxes: readonly Zone[], px: number, maxDist: number): [number, number] {
  let bb = NA; let tt = NA;
  for (const bx of boxes) if (zoneUntouched(bx.touched) && bx.bottom > px && bx.bottom - px <= maxDist && (na(bb) || bx.bottom < bb)) { bb = bx.bottom; tt = bx.top; }
  return [bb, tt];
}
export function zoneBelowBT(boxes: readonly Zone[], px: number, maxDist: number): [number, number] {
  let bb = NA; let tt = NA;
  for (const bx of boxes) if (zoneUntouched(bx.touched) && bx.top < px && px - bx.top <= maxDist && (na(tt) || bx.top > tt)) { bb = bx.bottom; tt = bx.top; }
  return [bb, tt];
}
