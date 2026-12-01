// Acciones que el asistente propone a partir de lo que dices («invertí 50 USDT en Render»).
// Nunca se aplican solas: el usuario las revisa, las edita y las confirma.
import { recordExchange } from './fx';
import { parseAmount, today, uid } from './money';
import type { Account, AccountKind, AppData, Debt, Transaction } from './types';

export interface NewAccountSpec { name: string; kind: AccountKind; currency: string }

export type Action =
  | { type: 'movement'; kind: 'expense' | 'income'; accountId: string; newAccount?: NewAccountSpec; amount: number; categoryId: string; description: string; date: string }
  | { type: 'exchange'; fromAccountId: string; fromNew?: NewAccountSpec; toAccountId: string; toNew?: NewAccountSpec; fromAmount: number; toAmount: number; platform: string; date: string; note: string }
  | { type: 'debt'; direction: 'owed' | 'owe'; person: string; title: string; amount: number; currency: string; dueDate?: string };

const cents = (v: unknown) => Math.round((Number(v) || 0) * 100);
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const KINDS: AccountKind[] = ['checking', 'savings', 'card', 'cash', 'investment', 'crypto', 'loan'];
const spec = (v: unknown): NewAccountSpec | undefined => {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const name = str(o.name).trim();
  if (!name) return undefined;
  const kind = KINDS.includes(o.kind as AccountKind) ? (o.kind as AccountKind) : 'checking';
  return { name, kind, currency: str(o.currency, 'USD').toUpperCase() };
};
const date = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : today());
const known = (data: AppData, id: unknown) => data.accounts.some((a) => a.id === id);

/** Convierte la llamada de herramienta del modelo en una acción tipada (importes en céntimos). */
export function actionFromTool(name: string, input: Record<string, unknown>, data: AppData): Action[] {
  if (name === 'propose_movements') {
    const items = Array.isArray(input.items) ? (input.items as Record<string, unknown>[]) : [];
    return items.map((i) => ({
      type: 'movement' as const,
      kind: i.kind === 'income' ? 'income' : 'expense',
      accountId: known(data, i.accountId) ? String(i.accountId) : '',
      newAccount: known(data, i.accountId) ? undefined : spec(i.newAccount),
      amount: Math.abs(cents(i.amount)),
      categoryId: data.categories.some((c) => c.id === i.categoryId) ? String(i.categoryId) : i.kind === 'income' ? 'income' : 'other',
      description: str(i.description, 'Movimiento'),
      date: date(i.date),
    }));
  }
  if (name === 'propose_exchange') {
    const fromOk = known(data, input.fromAccountId);
    const toOk = known(data, input.toAccountId);
    return [{
      type: 'exchange',
      fromAccountId: fromOk ? String(input.fromAccountId) : '',
      fromNew: fromOk ? undefined : spec(input.fromNewAccount),
      toAccountId: toOk ? String(input.toAccountId) : '',
      toNew: toOk ? undefined : spec(input.toNewAccount),
      fromAmount: Math.abs(cents(input.sent)),
      toAmount: Math.abs(cents(input.received)),
      platform: str(input.platform, 'Otra'),
      date: date(input.date),
      note: str(input.note),
    }];
  }
  if (name === 'propose_debt') {
    return [{
      type: 'debt',
      direction: input.direction === 'owe' ? 'owe' : 'owed',
      person: str(input.person, 'Alguien'),
      title: str(input.title, str(input.person, 'Deuda')),
      amount: Math.abs(cents(input.amount)),
      currency: str(input.currency, 'USD').toUpperCase(),
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(str(input.dueDate)) ? str(input.dueDate) : undefined,
    }];
  }
  return [];
}

const newAccount = (s: NewAccountSpec): Account => ({ id: uid(), name: s.name, kind: s.kind, balance: 0, currency: s.currency, source: 'manual' });

/** Problemas que impiden confirmar (vacío = listo). */
export function actionIssues(a: Action, data: AppData): string[] {
  const out: string[] = [];
  const acc = (id: string, n?: NewAccountSpec) => id ? data.accounts.find((x) => x.id === id) : n;
  if (a.type === 'movement') {
    if (!acc(a.accountId, a.newAccount)) out.push('Elige la cuenta');
    if (a.amount <= 0) out.push('Falta el importe');
  } else if (a.type === 'exchange') {
    const f = acc(a.fromAccountId, a.fromNew);
    const t = acc(a.toAccountId, a.toNew);
    if (!f || !t) out.push('Elige las dos cuentas');
    else if (f === t) out.push('Elige dos cuentas distintas');
    if (a.fromAmount <= 0 || a.toAmount <= 0) out.push('Faltan los importes');
  } else if (a.amount <= 0) out.push('Falta el importe');
  return out;
}

/** Aplica una acción confirmada. Devuelve los datos nuevos y un mensaje. */
export function applyAction(data: AppData, a: Action): { next: AppData; message: string } {
  if (a.type === 'movement') {
    let d = data;
    let accountId = a.accountId;
    if (!accountId && a.newAccount) {
      const acc = newAccount(a.newAccount);
      d = { ...d, accounts: [...d.accounts, acc] };
      accountId = acc.id;
    }
    const amount = a.kind === 'income' ? a.amount : -a.amount;
    const tx: Transaction = { id: uid(), accountId, date: a.date, amount, description: a.description, categoryId: a.categoryId, categorySource: 'ai' };
    return { next: { ...d, accounts: d.accounts.map((x) => (x.id === accountId ? { ...x, balance: x.balance + amount } : x)), transactions: [...d.transactions, tx] }, message: a.kind === 'income' ? 'Ingreso registrado' : 'Gasto registrado' };
  }
  if (a.type === 'exchange') {
    let d = data;
    let fromId = a.fromAccountId;
    let toId = a.toAccountId;
    if (!fromId && a.fromNew) { const acc = newAccount(a.fromNew); d = { ...d, accounts: [...d.accounts, acc] }; fromId = acc.id; }
    if (!toId && a.toNew) { const acc = newAccount(a.toNew); d = { ...d, accounts: [...d.accounts, acc] }; toId = acc.id; }
    const next = recordExchange(d, { date: a.date, fromAccountId: fromId, fromAmount: a.fromAmount, toAccountId: toId, toAmount: a.toAmount, fee: 0, platform: a.platform || 'Otra', note: a.note || undefined } as Parameters<typeof recordExchange>[1]);
    return { next, message: 'Movimiento entre cuentas registrado' };
  }
  const debt: Debt = {
    id: uid(), direction: a.direction, person: a.person, title: a.title, category: 'personal', priority: 'medium',
    amount: a.amount, currency: a.currency, dueDate: a.dueDate, createdAt: today(), payments: [],
  };
  return { next: { ...data, debts: [...data.debts, debt] }, message: 'Deuda anotada' };
}

export const amountText = (c: number) => (c ? String(c / 100).replace('.', ',') : '');
export const amountFrom = (s: string) => Math.abs(parseAmount(s) ?? 0);
