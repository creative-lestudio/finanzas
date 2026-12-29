import { useMemo, useRef, useState } from 'react';
import { isCreditKind, owedItems } from '../lib/cards';
import { convert } from '../lib/fx';
import { t as _t } from '../lib/i18n';
import { formatMoney, parseAmount, today } from '../lib/money';
import { newPayment, statusOf } from '../lib/debts';
import type { AppData } from '../lib/types';
import { useStore } from '../store';
import { saveTransaction } from './QuickAdd';
import { toast } from './ui';

const text = (c: number) => (c / 100).toFixed(2).replace('.', ',');

/**
 * Pagar una tarjeta, un préstamo o una deuda como si fuera un gasto: eliges qué pagas y con qué cuenta.
 * El dinero sale de la cuenta de pago y baja la deuda (en una tarjeta entra como abono; en una deuda queda como pago).
 */
export function PayEditor({ onDone, initial }: { onDone: () => void; initial?: { accountId?: string; debtId?: string } }) {
  const { data, update } = useStore();
  const items = useMemo(() => owedItems(data), [data]);
  const firstKey = initial?.accountId ? `a:${initial.accountId}` : initial?.debtId ? `d:${initial.debtId}` : items[0]?.key ?? '';
  const [key, setKey] = useState(firstKey);
  const item = items.find((i) => i.key === key);
  const sources = data.accounts.filter((a) => !isCreditKind(a.kind) && a.kind !== 'investment' && a.kind !== 'crypto' && a.id !== item?.account?.id);
  const pick = (cur?: string) => sources.find((a) => a.currency === cur && a.balance > 0) ?? sources.find((a) => a.currency === cur) ?? sources[0];
  const [sourceId, setSourceId] = useState(pick(items.find((i) => i.key === firstKey)?.currency)?.id ?? '');
  const source = data.accounts.find((a) => a.id === sourceId);
  const [amount, setAmount] = useState(() => {
    const it = items.find((i) => i.key === firstKey);
    const next = it?.debt ? statusOf(it.debt).next?.amount : undefined;
    return it ? text(Math.min(next ?? it.native, it.native)) : '';
  });
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [manualDebit, setManualDebit] = useState('');
  const saving = useRef(false);

  const cents = Math.abs(parseAmount(amount) ?? 0);
  const sameCur = !item || !source || item.currency === source.currency;
  const auto = !sameCur && item && source ? convert(data, cents, item.currency, source.currency, date) : null;
  const debitC = sameCur ? cents : manualDebit.trim() ? Math.abs(parseAmount(manualDebit) ?? 0) : auto ?? 0;

  const changeTarget = (k: string) => {
    setKey(k);
    const it = items.find((i) => i.key === k);
    if (it) {
      const next = it.debt ? statusOf(it.debt).next?.amount : undefined;
      setAmount(text(Math.min(next ?? it.native, it.native)));
      if (source?.currency !== it.currency) setSourceId(pick(it.currency)?.id ?? sourceId);
    }
    setManualDebit('');
  };

  const save = () => {
    if (saving.current || !item || !source || !cents || !debitC) return;
    saving.current = true;
    const name = item.title;
    const desc = `${_t('Pago de')} ${name}`;
    update((cur) => {
      let next: AppData = saveTransaction(cur, { accountId: source.id, date, amount: -debitC, description: desc, categoryId: item.account ? 'transfer' : 'other', categorySource: 'user', channel: 'transfer', note: note.trim() || undefined }).next;
      if (item.account) {
        next = saveTransaction(next, { accountId: item.account.id, date, amount: cents, description: desc, categoryId: 'transfer', categorySource: 'user', channel: 'transfer', note: note.trim() || undefined }).next;
      } else if (item.debt) {
        const p = newPayment(Math.min(cents, item.native), date, note);
        p.txId = next.transactions[next.transactions.length - 1].id;
        next = { ...next, debts: next.debts.map((x) => (x.id === item.debt!.id ? { ...x, payments: [...x.payments, p] } : x)) };
      }
      return next;
    });
    toast(`${_t('Pago anotado')} · ${formatMoney(cents, item.currency)} → ${name}`);
    onDone();
  };

  if (!items.length) {
    return <p className="small muted center" style={{ padding: '18px 0' }}>{_t("No tienes deudas ni tarjetas con saldo pendiente. Añade una tarjeta en Cuentas (tipo «Tarjeta») o una deuda en Presupuestos › Deudas.")}</p>;
  }

  return (
    <>
      <div className="field">
        <label>{_t("¿Qué pagas?")}
          <select value={key} onChange={(e) => changeTarget(e.target.value)}>
            {items.map((i) => <option key={i.key} value={i.key}>{i.title} · {formatMoney(i.native, i.currency)}</option>)}
          </select>
        </label>
      </div>
      <div className="amount-wrap">
        <input className="amount-input" inputMode="decimal" placeholder="0" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={_t("Importe")} style={{ width: `${Math.max(2, amount.length + 1)}ch`, maxWidth: '80%' }} />
        <span className="cur">{item?.currency}</span>
      </div>
      {item && <div className="row" style={{ gap: 8, justifyContent: 'center', marginBottom: 10 }}>
        <button type="button" className="chip" onClick={() => setAmount(text(item.native))}>{_t("Todo")} · {formatMoney(item.native, item.currency)}</button>
      </div>}
      <div className="grid2">
        <div className="field">
          <label>{_t("Pagar con")}
            <select value={sourceId} onChange={(e) => { setSourceId(e.target.value); setManualDebit(''); }}>
              {sources.map((a) => <option key={a.id} value={a.id}>{a.name} · {formatMoney(a.balance, a.currency)}</option>)}
            </select>
          </label>
        </div>
        <div className="field">
          <label>{_t("Fecha")}<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
      </div>
      {!sameCur && source && item && (
        <div className="field">
          <label>{_t("Se restan de")} {source.name} ({source.currency})
            <input inputMode="decimal" value={manualDebit} placeholder={auto !== null ? text(auto) : _t('Escribe lo que salió de la cuenta')} onChange={(e) => setManualDebit(e.target.value)} />
          </label>
          {auto === null && !manualDebit.trim() && <div className="tiny muted">{_t("No hay tasa para convertir: escribe cuánto salió de tu cuenta.")}</div>}
        </div>
      )}
      <div className="field"><input placeholder={_t("Nota (opcional)")} value={note} onChange={(e) => setNote(e.target.value)} aria-label={_t("Nota")} /></div>
      <div className="sticky-save">
        <button className="btn primary block" disabled={!item || !source || !cents || !debitC} onClick={save}>
          {_t("Pagar")} {cents ? formatMoney(cents, item?.currency) : ''}
        </button>
      </div>
    </>
  );
}
