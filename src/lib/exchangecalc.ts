// Regla de tres de un cambio de divisa. Tres cantidades están ligadas:
//     recibes = (envías − comisión) × tasa
// Con dos de ellas (las últimas que escribió la persona) se calcula la tercera; la comisión es un extra
// opcional que se descuenta de lo que envías. La tasa es interna: unidades de destino por 1 de origen.
export type CalcField = 'send' | 'receive' | 'rate';

export interface CalcInput {
  /** Total que sale, comisión incluida (céntimos de origen). */
  send: number | null;
  /** Lo que llega (céntimos de destino). */
  receive: number | null;
  /** Unidades de destino por 1 de origen. */
  rate: number | null;
  /** Comisión (céntimos de origen), parte de lo que envías. */
  fee: number;
}

export interface CalcResult extends CalcInput {
  /** Campo que se ha calculado (el que no es de los dos últimos escritos). */
  derived: CalcField | null;
  /** Tasa real = recibes / envías, comisión incluida. */
  effectiveRate: number | null;
  ok: boolean;
}

/**
 * `edited` = los campos que la persona escribió, el más reciente al final. Si hay dos, el tercero se calcula.
 * Con menos de dos no se calcula nada todavía.
 */
export function solveExchange(input: CalcInput, edited: CalcField[]): CalcResult {
  const fee = Math.max(0, Math.round(input.fee || 0));
  let { send, receive, rate } = input;
  const drivers = [...new Set(edited)].slice(-2);
  let derived: CalcField | null = null;
  if (drivers.length === 2) {
    const missing = (['send', 'receive', 'rate'] as CalcField[]).find((f) => !drivers.includes(f))!;
    derived = missing;
    if (missing === 'rate' && send && receive && send - fee > 0) rate = receive / (send - fee);
    else if (missing === 'receive' && send && rate && rate > 0) receive = Math.max(0, Math.round((send - fee) * rate));
    else if (missing === 'send' && receive && rate && rate > 0) send = Math.round(receive / rate) + fee;
    else derived = null;
  }
  const ok = Boolean(send && receive && rate && send > 0 && receive > 0 && send > fee);
  return { send: send ?? null, receive: receive ?? null, rate: rate ?? null, fee, derived, effectiveRate: send && receive ? receive / send : null, ok };
}

/** Pasa una tasa «1 fuerte = r débil» (la que se ve) a la interna origen→destino, y al revés. */
export const toInternalRate = (shown: number, from: string, strong: string): number => (from === strong ? shown : 1 / shown);
export const toShownRate = (internal: number, from: string, strong: string): number => (from === strong ? internal : 1 / internal);

/** Lee un número tecleado con coma o punto decimal («1.234,56», «1,234.56», «970»). */
export function parseNumber(s: string): number {
  const t = s.replace(/\s/g, '');
  if (!t) return NaN;
  const lastComma = t.lastIndexOf(',');
  const lastDot = t.lastIndexOf('.');
  if (lastComma > lastDot) return Number(t.replace(/\./g, '').replace(',', '.'));
  if (lastDot > lastComma && lastComma !== -1) return Number(t.replace(/,/g, ''));
  // Un solo separador: «1.500» (tres decimales) se lee como mil quinientos.
  if (/^\d{1,3}([.,]\d{3})+$/.test(t)) return Number(t.replace(/[.,]/g, ''));
  return Number(t.replace(',', '.'));
}
