/** A mensagem do servidor pertence à subscrição atual deste id? (o servidor etiqueta cada mensagem com o instrumento e o timeframe) */
export function matches(sub: { params: Record<string, unknown> }, m: Record<string, unknown>): boolean {
  if (m.i !== undefined && m.i !== sub.params['instrument']) return false;
  if (m.tf !== undefined && sub.params['timeframe'] !== undefined && m.tf !== sub.params['timeframe']) return false;
  return true;
}
