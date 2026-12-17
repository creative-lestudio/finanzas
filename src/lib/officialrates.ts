import { addRate, txCurrency } from './fx';
import { today } from './money';
import type { AppData } from './types';

// Tasas oficiales del día de cada movimiento en otra moneda (Banco Central Europeo vía Frankfurter).
// Solo se descargan tasas públicas; nada de tus datos sale del dispositivo. Nunca pisan una tasa
// que hayas escrito tú ese día. Cada movimiento se valora con la tasa de SU fecha.

const API = 'https://api.frankfurter.dev/v1';
const PEG: Record<string, string> = { USDT: 'USD', USDC: 'USD', PAB: 'USD' };
const norm = (c: string) => PEG[c] ?? c;

export interface RateNeed {
  /** Moneda principal normalizada (la del ajuste). */
  base: string;
  /** moneda → fechas (YYYY-MM-DD) de movimientos que necesitan su tasa del día. */
  byCurrency: Record<string, string[]>;
}

/** Movimientos en moneda distinta a la principal que no tienen tasa registrada para su día exacto. */
export function ratesNeeded(data: AppData): RateNeed | null {
  const base = norm(data.settings.currency);
  if (base === 'VES') return null;
  const byCurrency: Record<string, Set<string>> = {};
  const limit = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
  const has = (cur: string, date: string) => data.rates.some((r) => r.date === date && ((norm(r.base) === base && norm(r.quote) === cur) || (norm(r.quote) === base && norm(r.base) === cur)));
  const want = (cur0: string, date: string) => {
    const cur = norm(cur0);
    if (cur === base || cur === 'VES' || date < limit || has(cur, date)) return;
    (byCurrency[cur] ??= new Set()).add(date);
  };
  for (const t of data.transactions) {
    want(t.fx && t.fx.amount > 0 ? t.fx.currency : txCurrency(data, t), t.date);
  }
  const td = today();
  for (const a of data.accounts) want(a.currency, td);
  const out: Record<string, string[]> = {};
  for (const [c, s] of Object.entries(byCurrency)) out[c] = [...s].sort();
  return Object.keys(out).length ? { base, byCurrency: out } : null;
}

type Series = Record<string, Record<string, number>>;

/** Serie diaria «1 base = x moneda» desde `start` hasta hoy. */
export async function fetchOfficialSeries(base: string, symbols: string[], start: string): Promise<Series | null> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10000);
    const r = await fetch(`${API}/${start}..?base=${base}&symbols=${symbols.join(',')}`, { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    const j = (await r.json()) as { rates?: Series };
    return j.rates && Object.keys(j.rates).length ? j.rates : null;
  } catch {
    return null;
  }
}

/** Guarda la tasa oficial de cada fecha necesaria (el último día hábil publicado en fines de semana/festivos). */
export function applyOfficialSeries(data: AppData, need: RateNeed, series: Series): AppData | null {
  const days = Object.keys(series).sort();
  let next = data;
  let changed = false;
  for (const [cur, dates] of Object.entries(need.byCurrency)) {
    for (const date of dates) {
      let day: string | undefined;
      for (const d of days) if (d <= date && series[d][cur]) day = d;
      day ??= days.find((d) => series[d][cur]);
      const rate = day ? series[day][cur] : 0;
      if (!rate || rate <= 0) continue;
      if (next.rates.some((r) => r.date === date && ((norm(r.base) === need.base && norm(r.quote) === cur) || (norm(r.quote) === need.base && norm(r.base) === cur)))) continue;
      next = addRate(next, { date, base: need.base, quote: cur, rate, source: 'Personalizada' });
      changed = true;
    }
  }
  return changed ? next : null;
}
