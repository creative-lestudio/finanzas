// Gastos e ingresos fijos detectados a partir de tu historial: mismo concepto, importe
// parecido y cadencia regular. Es una predicción: cada importe se puede corregir a mano.
import { toBase, txCurrency } from './fx';
import { daysBetween, merchantKey, monthKey, today } from './money';
import { monthlyEquivalent, nextOccurrence } from './recurring';
import type { AppData, Transaction } from './types';

export type FixedFreq = 'weekly' | 'biweekly' | 'monthly';

export interface FixedItem {
  key: string;
  name: string;
  sign: 1 | -1;
  categoryId: string;
  accountId: string;
  currency: string;
  freq: FixedFreq;
  /** Importe típico detectado (céntimos, positivo, en la moneda del movimiento). */
  typical: number;
  /** Importe que cuenta: el corregido a mano o el detectado. */
  amount: number;
  edited: boolean;
  min: number;
  max: number;
  count: number;
  lastDate: string;
  nextDate: string;
  /** Equivalente mensual en la moneda principal (céntimos, positivo). */
  perMonth: number;
  /** Ya lo cubre un recurrente que se anota solo. */
  covered: boolean;
  ignored: boolean;
  /** Dejó de repetirse (no aparece desde hace más de lo normal). */
  stopped: boolean;
}

const PERIODS: [FixedFreq, number, number][] = [
  ['weekly', 7, 2],
  ['biweekly', 14, 3],
  ['monthly', 30.4, 6],
];
const PER_MONTH: Record<FixedFreq, number> = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1 };
/** Margen de importe para considerar «el mismo». */
const BAND = 0.25;
/** Gasto de consumo variable: solo es fijo si el importe es casi idéntico cada vez. */
const VARIABLE = new Set(['groceries', 'restaurants', 'coffee', 'fuel', 'shopping', 'leisure', 'travel', 'transport', 'bizum_out', 'cash']);
const TIGHT = 0.05;

export const FIXED_LABEL: Record<FixedFreq, string> = { weekly: 'cada semana', biweekly: 'cada 2 semanas', monthly: 'cada mes' };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function detectFixed(data: AppData, now = today()): FixedItem[] {
  const kinds = new Map(data.categories.map((c) => [c.id, c.kind]));
  const overrides = data.settings.fixedOverrides ?? {};
  const rules = (data.recurring ?? []).filter((r) => r.active);
  const ruleKeys = new Set(rules.map((r) => merchantKey(r.description)));
  const groups = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    if (t.exchangeId || t.categoryId === 'transfer' || t.categoryId === 'adjust' || kinds.get(t.categoryId) === 'transfer') continue;
    if (t.amount < 0 && (t.channel === 'atm' || t.channel === 'bizum')) continue;
    const merchant = merchantKey(t.description);
    if (!merchant) continue;
    const sign = t.amount >= 0 ? '+' : '-';
    const key = `${sign}${merchant}|${txCurrency(data, t)}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(t);
  }

  const out: FixedItem[] = [];
  for (const [key, txs] of groups) {
    if (txs.length < 2) continue;
    txs.sort((a, b) => a.date.localeCompare(b.date));
    const mags = txs.map((t) => Math.abs(t.amount));
    const med = median(mags);
    const band = txs[0].amount < 0 && VARIABLE.has(txs[txs.length - 1].categoryId) ? TIGHT : BAND;
    const similar = txs.filter((t) => Math.abs(Math.abs(t.amount) - med) <= med * band);
    if (similar.length < 2) continue;
    const gaps = similar.slice(1).map((t, i) => daysBetween(similar[i].date, t.date));
    const gap = median(gaps);
    const period = PERIODS.find(([, days, tol]) => Math.abs(gap - days) <= tol);
    if (!period) continue;
    const [freq, days, tol] = period;
    if (gaps.filter((g) => Math.abs(g - days) <= tol * 1.6).length < Math.ceil(gaps.length * 0.7)) continue;
    // Una cadencia semanal necesita más repeticiones para fiarse; la mensual, dos meses distintos.
    if (freq !== 'monthly' && similar.length < 3) continue;
    if (freq === 'monthly' && new Set(similar.map((t) => monthKey(t.date))).size < 2) continue;

    const last = similar[similar.length - 1];
    const sign = last.amount >= 0 ? 1 : -1;
    const typical = Math.round(median(similar.map((t) => Math.abs(t.amount))));
    const ov = overrides[key];
    const amount = ov?.amount && ov.amount > 0 ? ov.amount : typical;
    const currency = txCurrency(data, last);
    const day = Number(last.date.slice(8));
    const nextDate = freq === 'monthly' ? nextOccurrence(last.date, 'monthly', day) : new Date(Date.parse(last.date) + days * 86_400_000).toISOString().slice(0, 10);
    const ruled = similar.filter((t) => t.recurringId).length >= similar.length * 0.6;
    out.push({
      key,
      name: last.description.replace(/\s+/g, ' ').trim(),
      sign,
      categoryId: last.categoryId,
      accountId: last.accountId,
      currency,
      freq,
      typical,
      amount,
      edited: amount !== typical,
      min: Math.min(...similar.map((t) => Math.abs(t.amount))),
      max: Math.max(...similar.map((t) => Math.abs(t.amount))),
      count: similar.length,
      lastDate: last.date,
      nextDate,
      perMonth: Math.round(toBase(data, amount, currency, last.date) * PER_MONTH[freq]),
      covered: ruled || ruleKeys.has(key.slice(1).split('|')[0]),
      ignored: !!ov?.ignore,
      stopped: daysBetween(last.date, now) > days * 1.6 + 5,
    });
  }
  return out.sort((a, b) => b.perMonth - a.perMonth);
}

export interface FixedTotals {
  income: number;
  expenses: number;
  net: number;
  /** Detectados que cuentan + recurrentes activos. */
  items: number;
}

/** Suma mensual estimada (moneda principal): detectados vigentes más los recurrentes activos. */
export function fixedTotals(data: AppData, items: FixedItem[], now = today()): FixedTotals {
  let income = 0;
  let expenses = 0;
  let n = 0;
  for (const i of items) {
    if (i.ignored || i.covered || i.stopped) continue;
    n++;
    if (i.sign > 0) income += i.perMonth;
    else expenses += i.perMonth;
  }
  for (const r of (data.recurring ?? []).filter((x) => x.active)) {
    const cur = data.accounts.find((a) => a.id === r.accountId)?.currency ?? data.settings.currency;
    const v = toBase(data, monthlyEquivalent(r), cur, now);
    n++;
    if (v < 0) expenses += -v;
    else income += v;
  }
  return { income, expenses, net: income - expenses, items: n };
}
