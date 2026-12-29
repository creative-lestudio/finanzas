import { accountBase, toBase } from './fx';
import { remainingOf, statusOf } from './debts';
import { addMonths, daysInMonth, today } from './money';
import { t as tr } from './i18n';
import type { Account, AppData, CardTerms, Debt, Transaction } from './types';

// Tarjetas de crédito y préstamos como cuentas: se puede gastar desde ellas, se pagan como un gasto
// normal y cada mes se cargan solos los intereses y comisiones. Todo aditivo: nada se reescribe.

export type Priority = Debt['priority'];
export const isCreditKind = (k: Account['kind']): boolean => k === 'card' || k === 'loan';
export const PRIORITY_NAME: Record<Priority, string> = { high: 'Alta', medium: 'Media', low: 'Baja' };

/** Saldo de la cuenta al final de `date` (deshaciendo lo posterior). */
export function balanceAt(data: Pick<AppData, 'transactions'>, a: Account, date: string): number {
  return a.balance - data.transactions.filter((t) => t.accountId === a.id && t.date > date).reduce((s, t) => s + t.amount, 0);
}

export const chargeDate = (ym: string, dueDay?: number): string => {
  const last = daysInMonth(ym);
  const day = dueDay && dueDay >= 1 ? Math.min(dueDay, last) : last;
  return `${ym}-${String(day).padStart(2, '0')}`;
};

/** Mes a partir del cual empiezan a cargarse intereses: sin retroactivos. */
export function initialCharged(terms: CardTerms, now = today()): string {
  const ym = now.slice(0, 7);
  return chargeDate(ym, terms.dueDay) <= now ? ym : addMonths(ym, -1);
}

/**
 * Carga los intereses y comisiones mensuales de tarjetas y préstamos que ya tocan. Idempotente:
 * cada cargo lleva una huella y la cuenta recuerda hasta qué mes se cargó. Devuelve null si no hay nada que cargar.
 */
export function applyCardCharges(data: AppData, now = today()): AppData | null {
  let next = data;
  let changed = false;
  for (const acc of data.accounts) {
    const terms = acc.card;
    if (!terms || !isCreditKind(acc.kind) || !terms.chargedThrough || (!terms.apr && !terms.monthlyFee)) continue;
    let ym = terms.chargedThrough;
    let through = ym;
    const add: Transaction[] = [];
    for (let i = 0; i < 36; i++) {
      ym = addMonths(ym, 1);
      const date = chargeDate(ym, terms.dueDay);
      if (date > now) break;
      through = ym;
      const owe = Math.max(0, -balanceAt({ transactions: [...next.transactions, ...add] }, acc, date));
      const interest = terms.apr ? Math.round((owe * terms.apr) / 100 / 12) : 0;
      const mk = (amount: number, kind: string, description: string): Transaction => ({ id: `${acc.id}-${kind}-${ym}`, accountId: acc.id, date, amount: -amount, description, categoryId: 'fees', categorySource: 'rule', channel: 'card', fingerprint: `card:${acc.id}:${ym}:${kind}` });
      if (interest > 0) add.push(mk(interest, 'int', `${tr('Interés mensual')} · ${acc.name}`));
      if (terms.monthlyFee && terms.monthlyFee > 0) add.push(mk(terms.monthlyFee, 'fee', `${tr('Comisión mensual')} · ${acc.name}`));
    }
    if (through === terms.chargedThrough) continue;
    const fresh = add.filter((t) => !next.transactions.some((x) => x.fingerprint === t.fingerprint));
    const total = fresh.reduce((s, t) => s + t.amount, 0);
    next = {
      ...next,
      transactions: [...next.transactions, ...fresh],
      accounts: next.accounts.map((a) => (a.id === acc.id ? { ...a, balance: a.balance + total, card: { ...terms, chargedThrough: through } } : a)),
    };
    changed = true;
  }
  return changed ? next : null;
}

export interface DebtItem {
  key: string;
  source: 'account' | 'debt';
  title: string;
  subtitle: string;
  priority: Priority;
  currency: string;
  /** Lo que se debe, en la moneda de la deuda (positivo). */
  native: number;
  /** Lo que se debe, en la moneda principal. */
  base: number;
  overdue: boolean;
  account?: Account;
  debt?: Debt;
}

/** Todo lo que debo: tarjetas y préstamos con saldo negativo (cuentas) y deudas con personas o bancos. */
export function owedItems(data: AppData, now = today()): DebtItem[] {
  const out: DebtItem[] = [];
  for (const a of data.accounts) {
    if (!isCreditKind(a.kind) || a.balance >= 0) continue;
    out.push({ key: `a:${a.id}`, source: 'account', title: a.name, subtitle: a.kind === 'card' ? tr('Tarjeta de crédito') : tr('Préstamo'), priority: a.card?.priority ?? 'medium', currency: a.currency, native: -a.balance, base: -accountBase(data, a, now), overdue: false, account: a });
  }
  for (const d of data.debts ?? []) {
    if (d.direction !== 'owe' || remainingOf(d) === 0) continue;
    out.push({ key: `d:${d.id}`, source: 'debt', title: d.person || d.title, subtitle: d.title, priority: d.priority, currency: d.currency, native: remainingOf(d), base: toBase(data, remainingOf(d), d.currency, now), overdue: statusOf(d, now).overdue, debt: d });
  }
  const rank: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.priority] - rank[b.priority] || b.base - a.base);
}

/** Total de lo que debo, segmentado por prioridad (en la moneda principal). */
export function debtsByPriority(data: AppData, now = today()): { total: number; items: DebtItem[]; by: Record<Priority, { total: number; items: DebtItem[] }> } {
  const items = owedItems(data, now);
  const by = { high: { total: 0, items: [] as DebtItem[] }, medium: { total: 0, items: [] as DebtItem[] }, low: { total: 0, items: [] as DebtItem[] } };
  for (const i of items) {
    by[i.priority].total += i.base;
    by[i.priority].items.push(i);
  }
  return { total: items.reduce((s, i) => s + i.base, 0), items, by };
}
