import { useRef, useState } from 'react';
import { ALL_CURRENCIES } from '../lib/fx';
import { formatMoney, parseAmount, today, uid } from '../lib/money';
import { initialCharged } from '../lib/cards';
import type { Account, AccountKind, CardTerms } from '../lib/types';
import { AccountLogo, fileToLogo, KIND_LABEL } from './AccountLogo';
import { IconPicker } from './CategorySheet';
import { Field, toast } from './ui';
import { t as _t } from '../lib/i18n';

/** Crear o editar una cuenta: tipo, nombre, saldo, moneda y logo (imagen del banco o un icono). */
export function AccountForm({ value, onSave, onDelete, onRegisterMovement }: { value: Partial<Account>; onSave: (a: Account) => void; onDelete?: () => void; onRegisterMovement?: () => void }) {
  // En una cuenta que ya existe el saldo está protegido: hay que pasar por un aviso antes de poder tocarlo.
  const existing = Boolean(value.id);
  const [warn, setWarn] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [name, setName] = useState(value.name ?? '');
  const [kind, setKind] = useState<AccountKind>(value.kind ?? 'checking');
  const [currency, setCurrency] = useState(value.currency ?? 'EUR');
  const isDebtKind = (k: AccountKind) => k === 'loan' || k === 'card';
  // Cuentas normales: el saldo conserva su signo (puede ser negativo: descubierto, efectivo prestado…).
  // Tarjetas y préstamos: se escribe lo que se debe, en positivo.
  const [balance, setBalance] = useState(value.balance !== undefined ? String((isDebtKind(value.kind ?? 'checking') ? Math.abs(value.balance) : value.balance) / 100).replace('.', ',') : '');
  const [image, setImage] = useState<string | undefined>(value.image);
  const [icon, setIcon] = useState<string | undefined>(value.icon);
  const [picking, setPicking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const debt = kind === 'loan' || kind === 'card';
  const [priority, setPriority] = useState<NonNullable<CardTerms['priority']>>(value.card?.priority ?? 'medium');
  const [apr, setApr] = useState(value.card?.apr ? String(value.card.apr).replace('.', ',') : '');
  const [fee, setFee] = useState(value.card?.monthlyFee ? String(value.card.monthlyFee / 100).replace('.', ',') : '');
  const [limit, setLimit] = useState(value.card?.limit ? String(value.card.limit / 100).replace('.', ',') : '');
  const [dueDay, setDueDay] = useState(value.card?.dueDay ? String(value.card.dueDay) : '');
  const terms = (): CardTerms | undefined => {
    if (!debt) return value.card;
    const t: CardTerms = { ...value.card, priority };
    const a = Number(apr.replace(',', '.'));
    t.apr = a > 0 ? a : undefined;
    const f = Math.abs(parseAmount(fee) ?? 0);
    t.monthlyFee = f > 0 ? f : undefined;
    const l = Math.abs(parseAmount(limit) ?? 0);
    t.limit = l > 0 ? l : undefined;
    const d = Math.round(Number(dueDay));
    t.dueDay = d >= 1 && d <= 31 ? d : undefined;
    if ((t.apr || t.monthlyFee) && !t.chargedThrough) t.chargedThrough = initialCharged(t);
    return t;
  };
  const cents = parseAmount(balance) ?? 0;
  const overdrawn = !debt && cents < 0;

  const upload = async (f?: File) => {
    if (!f) return;
    try {
      setImage(await fileToLogo(f));
      setIcon(undefined);
    } catch {
      toast(_t("No se pudo leer esa imagen. Prueba con un PNG o JPG."));
    }
  };

  return (
    <>
      <div className="row" style={{ gap: 14, marginBottom: 14 }}>
        <AccountLogo account={{ image, icon, kind }} size={64} />
        <div className="grow">
          <div className="small muted" style={{ marginBottom: 6 }}>{_t("Logo de la cuenta")}</div>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn tinted sm" onClick={() => file.current?.click()}>{_t("Subir imagen")}</button>
            <button type="button" className="btn sm" onClick={() => setPicking(!picking)}>{_t("Elegir icono")}</button>
            {(image || icon) && <button type="button" className="btn ghost sm" onClick={() => { setImage(undefined); setIcon(undefined); }}>{_t("Quitar")}</button>}
          </div>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void upload(e.target.files?.[0])} />
        </div>
      </div>
      {picking && <div className="mb"><IconPicker value={icon ?? ''} onChange={(v) => { setIcon(v || undefined); setImage(undefined); }} /></div>}
      <Field label={_t("Tipo")}>
        <select value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>
          {(Object.keys(KIND_LABEL) as AccountKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
      </Field>
      <Field label={_t("Nombre")}><input value={name} placeholder={_t("BBVA, Banesco, Wise USD, Binance, Hipoteca…")} onChange={(e) => setName(e.target.value)} aria-label={_t("Nombre de la cuenta")} /></Field>
      <div className="grid2">
        {existing && !unlocked ? (
          <Field label={debt ? _t('Deuda pendiente') : _t('Saldo actual')}>
            <div style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
              <b className="num" style={{ fontSize: 20 }}>{formatMoney(value.balance ?? 0, currency)}</b>
              <button type="button" className="link" onClick={(e) => { e.preventDefault(); setWarn(true); }}>{_t('Corregir saldo')}</button>
            </div>
          </Field>
        ) : (
          <Field label={debt ? _t('Deuda pendiente') : _t('Saldo / valor actual')}><input inputMode="decimal" value={balance} placeholder={debt ? '0' : _t('0 (admite negativo: -150)')} onChange={(e) => setBalance(e.target.value)} aria-label={_t('Saldo')} /></Field>
        )}
        <Field label={_t("Moneda")}>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={Boolean(value.id && value.source !== 'manual')}>
            {ALL_CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.flag} {c.code}{c.flag === '💱' ? ` · ${c.name}` : ''}</option>)}
          </select>
        </Field>
      </div>
      {warn && !unlocked && (
        <div className="callout" role="alertdialog" style={{ borderColor: 'var(--bad)' }}>
          <b style={{ color: 'var(--bad)' }}>{_t('¡Cuidado! Esto puede descontrolar tu posición')}</b>
          <p className="small" style={{ margin: '6px 0' }}>{_t('Cambiar el saldo a mano puede descuadrar tu posición global y hacerte perder la ruta de tus gastos, ingresos y cambios. Si cobraste, pagaste o cambiaste dinero, regístralo como movimiento: la cuenta se actualiza sola. Corrige el saldo solo si hay un error.')}</p>
          <div className="grid2">
            {onRegisterMovement && <button type="button" className="btn primary" onClick={onRegisterMovement}>{_t('Registrar un movimiento')}</button>}
            <button type="button" className="btn danger" onClick={() => { setUnlocked(true); setWarn(false); }}>{_t('Corregir de todos modos')}</button>
          </div>
        </div>
      )}
      {existing && unlocked && <p className="small muted" style={{ marginTop: 0 }}>{_t('Se anotará un «Ajuste de saldo» por la diferencia para que el historial siga cuadrando.')}</p>}
      {debt && (
        <div className="card glass" style={{ padding: 12, margin: '4px 0 10px' }}>
          <div className="small"><b>{kind === 'card' ? _t("Condiciones de la tarjeta") : _t("Condiciones del préstamo")}</b> <span className="muted">· {_t("opcional")}</span></div>
          <p className="tiny muted" style={{ margin: '4px 0 8px' }}>{_t("Con interés o comisión, la app los apunta sola cada mes como gasto de la cuenta, para que la deuda no cambie sin que quede registrado. Puedes gastar desde esta cuenta con «+» y pagarla con «Pagar deuda».")}</p>
          <div className="grid2">
            <Field label={_t("Prioridad")}>
              <select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
                <option value="high">{_t("Alta")}</option><option value="medium">{_t("Media")}</option><option value="low">{_t("Baja")}</option>
              </select>
            </Field>
            <Field label={_t("Interés anual (%)")}><input inputMode="decimal" value={apr} placeholder="0" onChange={(e) => setApr(e.target.value)} /></Field>
            <Field label={_t("Comisión mensual")}><input inputMode="decimal" value={fee} placeholder="0" onChange={(e) => setFee(e.target.value)} /></Field>
            <Field label={_t("Día de cargo")}><input inputMode="numeric" value={dueDay} placeholder={_t("fin de mes")} onChange={(e) => setDueDay(e.target.value)} /></Field>
          </div>
          {kind === 'card' && <Field label={_t("Límite de crédito")}><input inputMode="decimal" value={limit} placeholder="0" onChange={(e) => setLimit(e.target.value)} /></Field>}
        </div>
      )}
      {overdrawn && <p className="small muted" style={{ marginTop: 0 }}>{_t("Saldo negativo: la cuenta está en descubierto. Cuenta como deuda en tu patrimonio.")}</p>}
      {value.source && value.source !== 'manual' && value.source !== 'import' && <p className="small muted">{_t("El saldo de esta cuenta lo actualiza el banco al sincronizar.")}</p>}
      <button
        className="btn primary block mt"
        disabled={!name}
        onClick={() => onSave({ id: value.id ?? uid(), name, kind, balance: debt ? -Math.abs(cents) : cents, currency, source: value.source ?? 'manual', externalId: value.externalId, lastSync: value.source === 'manual' || !value.source ? today() : value.lastSync, image, icon, card: terms() })}
      >
        {_t("Guardar")}
      </button>
      {onDelete && <button className="btn danger block mt" onClick={onDelete}>{_t("Eliminar cuenta")}</button>}
    </>
  );
}
