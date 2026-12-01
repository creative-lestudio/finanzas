import { t as tr } from './i18n';
import { uid } from './money';
import type { Account, AppData, Transaction } from './types';

/** Categoría «Ajuste de saldo»: es de tipo traspaso, así que no cuenta como ingreso ni gasto en los informes. */
export const ADJUST_CATEGORY = 'adjust';

/**
 * Corrige el saldo de una cuenta SIN perder el rastro: en vez de sobrescribirlo se anota un movimiento de ajuste
 * por la diferencia exacta. Así el historial sigue cuadrando con el saldo y se puede revisar o deshacer.
 */
export function adjustBalance(data: AppData, accountId: string, newBalance: number, date: string): AppData {
  const acc = data.accounts.find((a) => a.id === accountId);
  if (!acc || acc.balance === newBalance) return data;
  const diff = newBalance - acc.balance;
  const tx: Transaction = {
    id: uid(),
    accountId,
    date,
    amount: diff,
    description: tr('Ajuste manual de saldo'),
    categoryId: ADJUST_CATEGORY,
    categorySource: 'user',
    channel: 'other',
  };
  return { ...data, transactions: [...data.transactions, tx], accounts: data.accounts.map((a) => (a.id === accountId ? { ...a, balance: newBalance } : a)) };
}

/**
 * Guarda una cuenta creada o editada. Una cuenta nueva abre con el saldo que se indique (incluso negativo: una deuda
 * en un banco). En una existente, nombre, tipo, logo… se guardan tal cual, pero el saldo solo cambia mediante un ajuste.
 */
export function saveAccount(data: AppData, a: Account, date: string): AppData {
  const old = data.accounts.find((x) => x.id === a.id);
  if (!old) return { ...data, accounts: [...data.accounts, a] };
  const replaced: AppData = { ...data, accounts: data.accounts.map((x) => (x.id === a.id ? { ...a, balance: old.balance } : x)) };
  return adjustBalance(replaced, a.id, a.balance, date);
}
