import { useRef, useState } from 'react';
import { actionIssues, amountFrom, amountText, applyAction, type Action } from '../lib/actions';
import { formatMoney } from '../lib/money';
import { useStore } from '../store';
import { t as _t } from '../lib/i18n';
import { Field, toast } from './ui';

/**
 * Tarjeta de confirmación de lo que el asistente ha entendido: se ve el detalle,
 * se puede editar cualquier dato y solo se registra al pulsar «Confirmar».
 */
export function ActionCard({ action, done, onDone }: { action: Action; done: boolean; onDone: () => void }) {
  const { data, update } = useStore();
  const [a, setA] = useState<Action>(action);
  const [editing, setEditing] = useState(false);
  const issues = actionIssues(a, data);
  const accName = (id: string, n?: { name: string; currency: string }) => (id ? data.accounts.find((x) => x.id === id)?.name : n ? `${n.name} (${_t('nueva')})` : '—');
  const accCur = (id: string, n?: { currency: string }) => (id ? data.accounts.find((x) => x.id === id)?.currency : n?.currency) ?? data.settings.currency;
  const patch = (p: Partial<Action>) => setA((x) => ({ ...x, ...p }) as Action);

  const once = useRef(false);
  const confirm = () => {
    if (once.current) return;
    if (issues.length) return toast(_t(issues[0]));
    once.current = true;
    let message = '';
    update((d) => {
      const r = applyAction(d, a);
      message = r.message;
      return r.next;
    });
    toast(_t(message));
    onDone();
  };

  let head: string;
  let body: React.ReactNode;
  if (a.type === 'movement') {
    const cur = accCur(a.accountId, a.newAccount);
    head = a.kind === 'income' ? _t('Ingreso') : _t('Gasto');
    body = (
      <div className="kv">
        <span className="muted">{_t('Importe')}</span><b className={a.kind === 'income' ? 'pos' : 'neg'}>{a.kind === 'income' ? '+' : '−'}{formatMoney(a.amount, cur)}</b>
        <span className="muted">{_t('Cuenta')}</span><span>{accName(a.accountId, a.newAccount)}</span>
        <span className="muted">{_t('Categoría')}</span><span>{data.categories.find((c) => c.id === a.categoryId)?.name ?? a.categoryId}</span>
        <span className="muted">{_t('Concepto')}</span><span>{a.description}</span>
        <span className="muted">{_t('Fecha')}</span><span>{a.date}</span>
      </div>
    );
  } else if (a.type === 'exchange') {
    const fc = accCur(a.fromAccountId, a.fromNew);
    const tc = accCur(a.toAccountId, a.toNew);
    const diff = fc === tc ? a.fromAmount - a.toAmount : 0;
    head = _t('Movimiento entre cuentas');
    body = (
      <div className="kv">
        <span className="muted">{_t('Sale de')}</span><b className="neg">−{formatMoney(a.fromAmount, fc)} · {accName(a.fromAccountId, a.fromNew)}</b>
        <span className="muted">{_t('Entra en')}</span><b className="pos">+{formatMoney(a.toAmount, tc)} · {accName(a.toAccountId, a.toNew)}</b>
        {fc === tc && diff !== 0 && <><span className="muted">{diff > 0 ? _t('Pérdida') : _t('Ganancia')}</span><b className={diff > 0 ? 'neg' : 'pos'}>{formatMoney(Math.abs(diff), fc)}</b></>}
        {fc !== tc && a.fromAmount > 0 && <><span className="muted">{_t('Tasa')}</span><span>1 {fc} = {(a.toAmount / a.fromAmount).toLocaleString(undefined, { maximumFractionDigits: 6 })} {tc}</span></>}
        <span className="muted">{_t('Fecha')}</span><span>{a.date}</span>
      </div>
    );
  } else {
    head = a.direction === 'owed' ? _t('Me deben') : _t('Debo');
    body = (
      <div className="kv">
        <span className="muted">{_t('Persona')}</span><b>{a.person}</b>
        <span className="muted">{_t('Importe')}</span><b>{formatMoney(a.amount, a.currency)}</b>
        {a.dueDate && <><span className="muted">{_t('Vence')}</span><span>{a.dueDate}</span></>}
      </div>
    );
  }

  const accountSelect = (value: string, on: (id: string) => void, hasNew: boolean) => (
    <select value={value} onChange={(e) => on(e.target.value)}>
      {!value && <option value="">{hasNew ? _t('Cuenta nueva (se crea al confirmar)') : _t('Elige…')}</option>}
      {data.accounts.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.currency}</option>)}
    </select>
  );

  const form = (
    <div className="mt">
      {a.type === 'movement' && (
        <>
          <Field label={_t('Cuenta')}>{accountSelect(a.accountId, (id) => patch({ accountId: id }), !!a.newAccount)}</Field>
          <div className="grid2">
            <Field label={_t('Importe')}><input inputMode="decimal" defaultValue={amountText(a.amount)} onChange={(e) => patch({ amount: amountFrom(e.target.value) })} /></Field>
            <Field label={_t('Fecha')}><input type="date" value={a.date} onChange={(e) => patch({ date: e.target.value })} /></Field>
          </div>
          <Field label={_t('Categoría')}>
            <select value={a.categoryId} onChange={(e) => patch({ categoryId: e.target.value })}>
              {data.categories.filter((c) => c.kind === a.kind).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label={_t('Concepto')}><input value={a.description} onChange={(e) => patch({ description: e.target.value })} /></Field>
        </>
      )}
      {a.type === 'exchange' && (
        <>
          <div className="grid2">
            <Field label={_t('Sale de')}>{accountSelect(a.fromAccountId, (id) => patch({ fromAccountId: id }), !!a.fromNew)}</Field>
            <Field label={_t('Entra en')}>{accountSelect(a.toAccountId, (id) => patch({ toAccountId: id }), !!a.toNew)}</Field>
          </div>
          <div className="grid2">
            <Field label={_t('Sale')}><input inputMode="decimal" defaultValue={amountText(a.fromAmount)} onChange={(e) => patch({ fromAmount: amountFrom(e.target.value) })} /></Field>
            <Field label={_t('Entra')}><input inputMode="decimal" defaultValue={amountText(a.toAmount)} onChange={(e) => patch({ toAmount: amountFrom(e.target.value) })} /></Field>
          </div>
          <Field label={_t('Fecha')}><input type="date" value={a.date} onChange={(e) => patch({ date: e.target.value })} /></Field>
        </>
      )}
      {a.type === 'debt' && (
        <>
          <Field label={_t('Persona')}><input value={a.person} onChange={(e) => patch({ person: e.target.value, title: e.target.value })} /></Field>
          <Field label={_t('Importe')}><input inputMode="decimal" defaultValue={amountText(a.amount)} onChange={(e) => patch({ amount: amountFrom(e.target.value) })} /></Field>
        </>
      )}
    </div>
  );

  return (
    <div className="card glass" style={{ alignSelf: 'stretch', marginBottom: 0 }}>
      <h2>{head}</h2>
      {body}
      {editing && form}
      {issues.length > 0 && !done && <p className="small" style={{ color: 'var(--warn)' }}>{issues.map((i) => _t(i)).join(' · ')}</p>}
      {done ? (
        <div className="small mt"><b className="pos">{_t('Registrado')}</b></div>
      ) : (
        <div className="grid2 mt">
          <button className="btn glass block" onClick={() => setEditing((v) => !v)}>{editing ? _t('Listo') : _t('Editar')}</button>
          <button className="btn primary block" onClick={confirm}>{_t('Confirmar')}</button>
        </div>
      )}
    </div>
  );
}
