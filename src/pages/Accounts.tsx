import { useState } from 'react';
import { AccountForm } from '../components/AccountForm';
import { AccountLogo, KIND_LABEL } from '../components/AccountLogo';
import { GuideTip } from '../components/GuideCard';
import { Icon } from '../components/icons';
import { Bars, Money, Sheet } from '../components/ui';
import { saveAccount } from '../lib/accounts';
import { applyCardCharges } from '../lib/cards';
import { accountBase, accountStatus } from '../lib/fx';
import { netWorth } from '../lib/health';
import { daysBetween, formatMoney, today } from '../lib/money';
import type { Account, AccountKind } from '../lib/types';
import { useStore } from '../store';
import { t as _t, LOCALE } from '../lib/i18n';

const GROUPS: { title: string; kinds: AccountKind[] }[] = [
  { title: _t("Dinero disponible"), kinds: ['checking', 'savings', 'cash'] },
  { title: _t("Inversiones"), kinds: ['investment', 'crypto'] },
  { title: _t("Deudas"), kinds: ['card', 'loan'] },
];

const DATE_FMT = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short' });

/** «Hoy», «ayer», «hace 5 días» o la fecha, con un tono según lo reciente que sea. */
function freshness(date?: string): { text: string; tone: 'good' | 'warn' | 'muted' } {
  if (!date) return { text: _t('Sin movimientos'), tone: 'muted' };
  const days = daysBetween(date, today());
  if (days <= 0) return { text: _t("Actualizada hoy"), tone: 'good' };
  if (days === 1) return { text: _t("Actualizada ayer"), tone: 'good' };
  if (days <= 7) return { text: `Actualizada hace ${days} días`, tone: 'good' };
  if (days <= 30) return { text: _t('Actualizada el {date}', { date: DATE_FMT.format(new Date(`${date}T12:00:00`)) }), tone: 'warn' };
  return { text: `Sin actividad desde el ${DATE_FMT.format(new Date(`${date}T12:00:00`))}`, tone: 'muted' };
}

/** Estado de todas tus cuentas, con su logo, saldo, equivalente y cuándo se movieron por última vez. */
export function Accounts({ onView, onAdd, onExchange }: { onView: (accountId: string) => void; onAdd: () => void; onExchange: () => void }) {
  const { data, update } = useStore();
  const [edit, setEdit] = useState<Partial<Account> | null>(null);
  const base = data.settings.currency;
  const now = today();
  const nw = netWorth(data);

  const card = (a: Account) => {
    const st = accountStatus(data, a);
    const fr = freshness(st.lastActivity);
    const eq = a.currency !== base ? accountBase(data, a, now) : null;
    return (
      <div key={a.id} className="card glass acc-card">
        <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
          <AccountLogo account={a} size={48} />
          <div className="grow">
            <div className="ellipsis"><b>{a.name}</b></div>
            <div className="small muted ellipsis">{KIND_LABEL[a.kind]} · {a.currency}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className={`mid num ${a.balance < 0 && a.kind !== 'card' && a.kind !== 'loan' ? 'neg' : ''}`} style={{ fontSize: 19 }}>{formatMoney(a.balance, a.currency)}</div>
            {eq !== null && <div className="tiny muted">≈ {formatMoney(eq, base)}</div>}
          </div>
        </div>
        <div className="row small" style={{ marginTop: 10, gap: 8 }}>
          <span className={`acc-dot ${fr.tone}`} />
          <span className={fr.tone === 'good' ? '' : 'muted'}>{fr.text}</span>
          <span className="muted">· {st.movements} {_t("mov.")}</span>
          {a.balance < 0 && a.kind !== 'card' && a.kind !== 'loan' && <span className="pill" style={{ marginLeft: 'auto', color: 'var(--bad)' }}>{_t("En descubierto")}</span>}
        </div>
        <div className="grid2 mt" style={{ gap: 8 }}>
          <button className="btn sm" onClick={() => onView(a.id)}>{_t("Ver movimientos")}</button>
          <button className="btn sm tinted" onClick={() => setEdit(a)}>{_t("Editar")}</button>
        </div>
      </div>
    );
  };

  return (
    <>
      <GuideTip task="accounts" />
      <div className="hero glass">
        <div className="small secondary">{_t("Patrimonio neto ·")} {base}</div>
        <div className="big" style={{ fontSize: 40 }}>{formatMoney(nw.net, base)}</div>
        <div className="row small secondary wrap" style={{ gap: 14 }}>
          <span>{_t("Activos")} <Money cents={nw.assets} /></span>
          <span>{_t("Deudas")} <Money cents={-nw.liabilities} /></span>
          <span>{_t("Liquidez")} <Money cents={nw.liquid} /></span>
        </div>
      </div>
      {Object.values(nw.byKind).some((v) => v > 0) && (
        <div className="card glass">
          <h2>{_t("Composición de tus activos")}</h2>
          <Bars rows={(Object.keys(KIND_LABEL) as AccountKind[]).filter((k) => nw.byKind[k] > 0).map((k) => ({ label: KIND_LABEL[k], value: nw.byKind[k] }))} />
        </div>
      )}

      {GROUPS.map((g) => {
        const accs = data.accounts.filter((a) => g.kinds.includes(a.kind));
        if (!accs.length) return null;
        const sub = accs.reduce((s, a) => s + accountBase(data, a, now), 0);
        return (
          <div key={g.title}>
            <div className="section-title row between"><span>{g.title}</span><span className="num">{formatMoney(sub, base)}</span></div>
            {accs.map(card)}
          </div>
        );
      })}

      <button className="btn primary block mb" onClick={onExchange}><Icon name="swap" size={18} /> {_t("Registrar un cambio de divisa")}</button>
      <div className="grid2">
        <button className="btn glass block" onClick={() => setEdit({ kind: 'checking', currency: base, source: 'manual' })}><Icon name="plus" size={18} /> {_t("Nueva cuenta")}</button>
        <button className="btn glass block" onClick={onAdd}><Icon name="plus" size={18} /> {_t("Movimiento")}</button>
      </div>
      <p className="tiny muted center">{_t("El saldo se mueve solo con tus gastos, ingresos y cambios. Toca «Editar» para cambiar el nombre o el logo; corregir el saldo a mano pide confirmación.")}</p>

      {edit && (
        <Sheet title={edit.id ? _t("Editar cuenta") : _t("Nueva cuenta")} onClose={() => setEdit(null)}>
          <AccountForm
            value={edit}
            onSave={(a) => {
              update((d) => { const n = saveAccount(d, a, today()); return applyCardCharges(n) ?? n; });
              setEdit(null);
            }}
            onRegisterMovement={() => { setEdit(null); onAdd(); }}
            onDelete={edit.id ? () => {
              if (!confirm('¿Eliminar la cuenta y todos sus movimientos?')) return;
              update((d) => ({ ...d, accounts: d.accounts.filter((x) => x.id !== edit.id), transactions: d.transactions.filter((t) => t.accountId !== edit.id) }));
              setEdit(null);
            } : undefined}
          />
        </Sheet>
      )}
    </>
  );
}
