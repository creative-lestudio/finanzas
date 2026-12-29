import { txBase } from './fx';
import { today } from './money';
import type { AppData } from './types';

const n = (c: number) => Math.round(c) / 100;

/**
 * Consulta de movimientos para el asesor: filtra y totaliza en la moneda principal. Se ejecuta en el
 * dispositivo; solo viaja a la IA el resultado resumido (nunca la lista completa de movimientos).
 */
export function queryMovements(data: AppData, input: Record<string, unknown>): Record<string, unknown> {
  const from = typeof input.from === 'string' ? input.from : `${today().slice(0, 7)}-01`;
  const to = typeof input.to === 'string' ? input.to : today();
  const catId = typeof input.categoryId === 'string' && input.categoryId ? input.categoryId : '';
  const accId = typeof input.accountId === 'string' && input.accountId ? input.accountId : '';
  const text = typeof input.text === 'string' ? input.text.trim().toLowerCase() : '';
  const kinds = new Map(data.categories.map((c) => [c.id, c]));
  const missing = new Set<string>();
  const rows = data.transactions.filter((t) => {
    if (t.date < from || t.date > to) return false;
    if (accId && t.accountId !== accId) return false;
    if (catId && t.categoryId !== catId && kinds.get(t.categoryId)?.parentId !== catId) return false;
    if (text && !`${t.description} ${t.note ?? ''}`.toLowerCase().includes(text)) return false;
    return kinds.get(t.categoryId)?.kind !== 'transfer';
  });
  let income = 0;
  let expenses = 0;
  const byCat: Record<string, number> = {};
  const byMonth: Record<string, number> = {};
  for (const t of rows) {
    const v = txBase(data, t, missing);
    if (v >= 0) income += v;
    else {
      expenses -= v;
      const name = kinds.get(t.categoryId)?.name ?? t.categoryId;
      byCat[name] = (byCat[name] ?? 0) - v;
      byMonth[t.date.slice(0, 7)] = (byMonth[t.date.slice(0, 7)] ?? 0) - v;
    }
  }
  const top = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => [k, n(v)]));
  return {
    desde: from,
    hasta: to,
    movimientos: rows.length,
    ingresos: n(income),
    gastos: n(expenses),
    gastoPorCategoria: top(byCat),
    gastoPorMes: Object.fromEntries(Object.entries(byMonth).sort().map(([k, v]) => [k, n(v)])),
    ultimos: rows.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12).map((t) => ({ fecha: t.date, concepto: t.description, importe: n(t.amount), moneda: data.accounts.find((a) => a.id === t.accountId)?.currency, categoria: kinds.get(t.categoryId)?.name })),
    ...(missing.size ? { sinTasaDeCambio: [...missing] } : {}),
  };
}

export const QUERY_TOOL = {
  name: 'consultar_movimientos',
  description: 'Consulta los movimientos del usuario (en su dispositivo) y devuelve totales en su moneda principal: gasto por categoría y por mes y los últimos movimientos. Úsala para responder con datos exactos (p. ej. «¿cuánto gasté en supermercado en noviembre?») en vez de estimar.',
  input_schema: {
    type: 'object' as const,
    properties: {
      from: { type: 'string', description: 'fecha inicial YYYY-MM-DD (por defecto, el día 1 del mes actual)' },
      to: { type: 'string', description: 'fecha final YYYY-MM-DD (por defecto, hoy)' },
      categoryId: { type: 'string', description: 'id de categoría (incluye sus subcategorías)' },
      accountId: { type: 'string', description: 'id de cuenta' },
      text: { type: 'string', description: 'texto a buscar en el concepto (p. ej. «shopify»)' },
    },
  },
};
