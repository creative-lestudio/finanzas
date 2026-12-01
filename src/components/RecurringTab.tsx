import { useMemo, useState } from 'react';
import { detectFixed, fixedTotals, FIXED_LABEL, type FixedItem } from '../lib/fixed';
import { formatMoney, parseAmount, prettyDescription, today, uid } from '../lib/money';
import { FREQ_LABEL } from '../lib/recurring';
import type { Recurring } from '../lib/types';
import { useStore } from '../store';
import { CategoryPicker } from './CategoryPicker';
import { CatBadge, Icon } from './icons';
import { Empty, Sheet, toast } from './ui';
import { t as _t, LOCALE } from '../lib/i18n';

const FREQS: Recurring['freq'][] = ['weekly', 'monthly', 'yearly'];

/** Movimientos que se repiten solos: alquiler, nómina, gimnasio… */
export function RecurringTab() {
  const { data, update } = useStore();
  const [edit, setEdit] = useState<Partial<Recurring> | null>(null);
  const [fix, setFix] = useState<FixedItem | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const base = data.settings.currency;
  const rules = [...(data.recurring ?? [])].sort((a, b) => a.next.localeCompare(b.next));
  const cur = (id: string) => data.accounts.find((a) => a.id === id)?.currency ?? base;
  const detected = useMemo(() => detectFixed(data), [data]);
  const totals = useMemo(() => fixedTotals(data, detected), [data, detected]);
  const live = detected.filter((i) => !i.ignored && !i.covered);
  const hidden = detected.filter((i) => i.ignored);
  const setOverride = (key: string, v: { amount?: number; ignore?: boolean } | null) =>
    update((d) => {
      const o = { ...(d.settings.fixedOverrides ?? {}) };
      if (v && (v.amount || v.ignore)) o[key] = v; else delete o[key];
      return { ...d, settings: { ...d.settings, fixedOverrides: o } };
    });

  return (
    <>
      <div className="card glass">
        <h2>{_t("Tus fijos estimados cada mes")}</h2>
        <div className="grid2">
          <div><div className="tiny muted">{_t("Ingresos fijos")}</div><div className="mid pos">{formatMoney(totals.income, base)}</div></div>
          <div><div className="tiny muted">{_t("Gastos fijos")}</div><div className="mid neg">{formatMoney(-totals.expenses, base)}</div></div>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
          <span className="small muted">{_t("Te quedaría libre")}</span>
          <b className={`num ${totals.net >= 0 ? 'pos' : 'neg'}`}>{totals.net >= 0 ? '+' : ''}{formatMoney(totals.net, base)}</b>
        </div>
        <p className="tiny muted" style={{ marginBottom: 0 }}>{_t("Predicción a partir de lo que ya se repite en tus movimientos. Toca cualquier fila para poner el importe exacto.")}</p>
      </div>

      {live.length > 0 && (
        <>
          <div className="day">{_t("Detectados en tu historial")}</div>
          <div className="card glass flush">
            <ul className="list">
              {live.map((i) => (
                <li key={i.key} className="tap" onClick={() => setFix(i)} style={{ opacity: i.stopped ? 0.55 : 1 }}>
                  <CatBadge id={i.categoryId} />
                  <div className="grow">
                    <div className="ellipsis">{prettyDescription(i.name)}</div>
                    <div className="small muted">
                      {_t(FIXED_LABEL[i.freq])} · {i.count} {_t("veces")}{i.max - i.min > i.typical * 0.05 ? ` · ${formatMoney(i.min, i.currency)}–${formatMoney(i.max, i.currency)}` : ''}{i.stopped ? ` · ${_t("parece que paró")}` : ''}{i.edited ? ` · ${_t("corregido")}` : ''}
                    </div>
                  </div>
                  <b className={`num ${i.sign < 0 ? 'neg' : 'pos'}`}>{i.sign < 0 ? '−' : '+'}{formatMoney(i.amount, i.currency)}</b>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
      {hidden.length > 0 && (
        <button className="btn ghost block small muted" onClick={() => setShowHidden((v) => !v)}>{showHidden ? _t("Ocultar descartados") : `${_t("Ver descartados")} (${hidden.length})`}</button>
      )}
      {showHidden && hidden.map((i) => (
        <div key={i.key} className="card glass row" style={{ padding: 12 }}>
          <div className="grow small ellipsis">{i.name}</div>
          <button className="btn sm tinted" onClick={() => setOverride(i.key, i.edited ? { amount: i.amount } : null)}>{_t("Volver a contar")}</button>
        </div>
      ))}

      {rules.length > 0 && <div className="day">{_t("Se anotan solos")}</div>}
      {rules.length === 0 ? (
        live.length === 0 && <Empty>{_t("Cuando un gasto o ingreso se repita 2 o 3 meses, lo detecto aquí solo. También puedes anotar una vez el alquiler o tu sueldo y que se repita solo.")}</Empty>
      ) : (
        <div className="card glass flush">
          <ul className="list">
            {rules.map((r) => (
              <li key={r.id} className="tap" onClick={() => setEdit(r)} style={{ opacity: r.active ? 1 : 0.55 }}>
                <CatBadge id={r.categoryId} />
                <div className="grow">
                  <div className="ellipsis">{r.description}</div>
                  <div className="small muted">{FREQ_LABEL[r.freq]} · {r.active ? `próximo ${new Date(`${r.next}T12:00:00`).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })}` : _t("en pausa")} · {data.accounts.find((a) => a.id === r.accountId)?.name}</div>
                </div>
                <b className={`num ${r.amount < 0 ? 'neg' : 'pos'}`}>{formatMoney(r.amount, cur(r.accountId))}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
      <button className="btn block glass" onClick={() => setEdit({ freq: 'monthly', active: true, next: today() })}><Icon name="plus" size={18} /> {_t("Nuevo recurrente")}</button>

      {fix && <FixedSheet item={fix} onClose={() => setFix(null)} setOverride={setOverride} onAuto={(i) => {
        update((d) => ({ ...d, recurring: [...(d.recurring ?? []), { id: uid(), accountId: i.accountId, amount: i.sign * i.amount, description: i.name, categoryId: i.categoryId, freq: i.freq === 'weekly' ? 'weekly' : 'monthly', next: i.nextDate, day: Number(i.lastDate.slice(8)), active: true }] }));
        toast(_t("Listo: se anotará solo desde la próxima fecha."));
        setFix(null);
      }} />}
      {edit && (
        <Sheet title={edit.id ? _t("Editar recurrente") : _t("Nuevo recurrente")} onClose={() => setEdit(null)}>
          <RecurringForm
            value={edit}
            onSave={(r) => {
              update((d) => ({ ...d, recurring: r.id && (d.recurring ?? []).some((x) => x.id === r.id) ? (d.recurring ?? []).map((x) => (x.id === r.id ? r : x)) : [...(d.recurring ?? []), { ...r, id: uid() }] }));
              toast(r.next <= today() ? _t("Guardado: se crean ahora los movimientos pendientes.") : _t("Recurrente guardado."));
              setEdit(null);
            }}
            onDelete={edit.id ? () => { update((d) => ({ ...d, recurring: (d.recurring ?? []).filter((x) => x.id !== edit.id) })); toast(_t("Eliminado. Los movimientos ya creados se conservan.")); setEdit(null); } : undefined}
          />
        </Sheet>
      )}
    </>
  );
}

function RecurringForm({ value, onSave, onDelete }: { value: Partial<Recurring>; onSave: (r: Recurring) => void; onDelete?: () => void }) {
  const { data } = useStore();
  const usable = data.accounts.filter((a) => a.kind !== 'investment' && a.kind !== 'crypto' && a.kind !== 'loan');
  const [kind, setKind] = useState<'expense' | 'income'>((value.amount ?? -1) >= 0 && value.amount !== undefined ? 'income' : 'expense');
  const [amount, setAmount] = useState(value.amount ? String(Math.abs(value.amount) / 100).replace('.', ',') : '');
  const [description, setDescription] = useState(value.description ?? '');
  const [categoryId, setCategoryId] = useState<string | null>(value.categoryId ?? null);
  const [accountId, setAccountId] = useState(value.accountId ?? usable[0]?.id ?? '');
  const [freq, setFreq] = useState<Recurring['freq']>(value.freq ?? 'monthly');
  const [next, setNext] = useState(value.next ?? today());
  const [end, setEnd] = useState(value.end ?? '');
  const [active, setActive] = useState(value.active ?? true);
  const cents = parseAmount(amount);
  const currency = data.accounts.find((a) => a.id === accountId)?.currency ?? data.settings.currency;
  const ok = !!cents && cents > 0 && !!categoryId && !!accountId && description.trim().length > 0;

  return (
    <>
      <div className="seg">
        <button className={kind === 'expense' ? 'on' : ''} onClick={() => { setKind('expense'); setCategoryId(null); }}>{_t("Gasto")}</button>
        <button className={kind === 'income' ? 'on' : ''} onClick={() => { setKind('income'); setCategoryId(null); }}>{_t("Ingreso")}</button>
      </div>
      <div className="field"><input placeholder={_t("Nombre: alquiler, Netflix, nómina…")} value={description} onChange={(e) => setDescription(e.target.value)} aria-label={_t("Nombre")} /></div>
      <div className="amount-wrap">
        <input className="amount-input" inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={_t("Importe")} style={{ width: `${Math.max(2, amount.length + 1)}ch`, maxWidth: '80%' }} />
        <span className="cur">{currency}</span>
      </div>
      <CategoryPicker kind={kind} value={categoryId} onChange={setCategoryId} />
      <div className="field">
        <label>{_t("Cuenta")}
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {usable.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
          </select>
        </label>
      </div>
      <div className="seg" role="group" aria-label={_t("Frecuencia")}>
        {FREQS.map((f) => <button key={f} className={freq === f ? 'on' : ''} onClick={() => setFreq(f)}>{FREQ_LABEL[f]}</button>)}
      </div>
      <div className="grid2">
        <div className="field"><label>{value.id ? _t("Próxima fecha") : _t("Primera fecha")}<input type="date" value={next} onChange={(e) => setNext(e.target.value)} /></label></div>
        <div className="field"><label>{_t("Hasta (opcional)")}<input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label></div>
      </div>
      {value.id && (
        <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> {_t("Activo (desmárcalo para pausarlo)")}</label>
      )}
      {next < today() && !value.id && <p className="tiny muted">{_t("La fecha ya pasó: se crearán los movimientos pendientes desde esa fecha hasta hoy.")}</p>}
      <button className="btn primary block mt" disabled={!ok} onClick={() => onSave({ id: value.id ?? '', accountId, amount: kind === 'expense' ? -Math.abs(cents!) : Math.abs(cents!), description: description.trim(), categoryId: categoryId!, freq, next, day: Number(next.slice(8)), end: end || undefined, active })}>{_t("Guardar")}</button>
      {onDelete && <button className="btn danger block mt" onClick={onDelete}>{_t("Eliminar")}</button>}
    </>
  );
}

/** Corregir un fijo detectado: importe exacto, descartarlo o hacer que se anote solo. */
function FixedSheet({ item, onClose, setOverride, onAuto }: { item: FixedItem; onClose: () => void; setOverride: (key: string, v: { amount?: number; ignore?: boolean } | null) => void; onAuto: (i: FixedItem) => void }) {
  const [amount, setAmount] = useState(String(item.amount / 100).replace('.', ','));
  const cents = parseAmount(amount);
  return (
    <Sheet title={prettyDescription(item.name)} onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>{_t(FIXED_LABEL[item.freq])} · {item.count} {_t("veces")} · {_t("último")} {item.lastDate} · {_t("próximo")} {item.nextDate}</p>
      <div className="amount-wrap">
        <input className="amount-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={_t("Importe exacto")} style={{ width: `${Math.max(2, amount.length + 1)}ch`, maxWidth: '80%' }} />
        <span className="cur">{item.currency}</span>
      </div>
      <p className="tiny muted" style={{ textAlign: 'center' }}>{_t("Detectado")}: {formatMoney(item.typical, item.currency)}</p>
      <button className="btn primary block" disabled={!cents || cents <= 0} onClick={() => { setOverride(item.key, cents === item.typical ? null : { amount: cents! }); onClose(); }}>{_t("Guardar importe exacto")}</button>
      <button className="btn glass block mt" onClick={() => onAuto(item)}>{_t("Que se anote solo")}</button>
      <button className="btn ghost block mt small muted" onClick={() => { setOverride(item.key, { ignore: true, amount: item.edited ? item.amount : undefined }); onClose(); }}>{_t("No es fijo: no contarlo")}</button>
    </Sheet>
  );
}
