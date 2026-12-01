import { useEffect, useMemo, useRef, useState } from 'react';
import { accountCurrency, addRate, analyzeExchange, deleteExchange, displayPair, PLATFORMS, rateFor, recordExchange, referenceTypesFor, RATE_TYPES, updateExchange } from '../lib/fx';
import { parseNumber, solveExchange, toInternalRate, toShownRate, type CalcField } from '../lib/exchangecalc';
import { t as _t } from '../lib/i18n';
import { formatMoney, formatRate, parseAmount, today } from '../lib/money';
import type { AppData, Exchange } from '../lib/types';
import { useStore } from '../store';
import { Icon } from './icons';
import { toast } from './ui';

const cents = (c: number | null) => (c === null ? '' : (c / 100).toFixed(2).replace('.', ','));
const shownText = (r: number | null) => (r && Number.isFinite(r) ? String(Number(r.toPrecision(7))).replace('.', ',') : '');

/**
 * Cambio de divisa en una sola pantalla. Eliges de dónde sale el dinero, adónde llega y por qué intermediario.
 * Rellenas dos de tres (envías · recibes · tasa) y la app calcula la tercera; la comisión es opcional.
 * Al guardar sale de una cuenta, entra en la otra y queda en Movimientos como «Cambio» (editable).
 */
export function ExchangeEditor({ existing, onDone }: { existing?: Exchange; onDone: () => void }) {
  const { data, update } = useStore();
  const accounts = data.accounts.filter((a) => a.kind !== 'loan');
  const firstOther = (id?: string) => accounts.find((a) => a.id !== id && a.currency !== (id ? accountCurrency(data, id) : '')) ?? accounts.find((a) => a.id !== id);

  const [fromId, setFromId] = useState(existing?.fromAccountId ?? accounts.find((a) => a.balance > 0)?.id ?? accounts[0]?.id ?? '');
  const [toId, setToId] = useState(existing?.toAccountId ?? firstOther(existing?.fromAccountId ?? accounts.find((a) => a.balance > 0)?.id ?? accounts[0]?.id)?.id ?? '');
  const from = accountCurrency(data, fromId);
  const to = accountCurrency(data, toId);
  const [strong, weak] = displayPair(from, to);
  const [platform, setPlatformRaw] = useState(existing?.platform ?? (from === 'VES' || to === 'VES' ? 'Binance P2P' : 'Wise'));
  // La plataforma sugerida sigue a las monedas hasta que la eliges tú.
  const platformTouched = useRef(!!existing);
  const setPlatform = (p: string) => { platformTouched.current = true; setPlatformRaw(p); };
  useEffect(() => {
    if (!platformTouched.current) setPlatformRaw(from === 'VES' || to === 'VES' ? 'Binance P2P' : 'Wise');
  }, [from, to]);
  const [date, setDate] = useState(existing?.date ?? today());
  const [note, setNote] = useState(existing?.note ?? '');

  // Los tres números enlazados. `edited` = lo que la persona escribió (el último, al final).
  const [sendS, setSendS] = useState(existing ? cents(existing.fromAmount) : '');
  const [recvS, setRecvS] = useState(existing ? cents(existing.toAmount) : '');
  const [rateS, setRateS] = useState('');
  const [feeS, setFeeS] = useState(existing && existing.fee ? cents(existing.fee) : '');
  const [edited, setEdited] = useState<CalcField[]>(existing ? ['send', 'receive'] : []);

  const typed = (field: CalcField, v: string, set: (s: string) => void) => {
    set(v);
    setEdited((e) => (v.trim() ? [...e.filter((f) => f !== field), field].slice(-2) : e.filter((f) => f !== field)));
  };

  const feeC = Math.abs(parseAmount(feeS) ?? 0);
  const rateShown = parseNumber(rateS);
  const calc = useMemo(
    () =>
      solveExchange(
        { send: parseAmount(sendS) ? Math.abs(parseAmount(sendS)!) : null, receive: parseAmount(recvS) ? Math.abs(parseAmount(recvS)!) : null, rate: rateShown > 0 ? toInternalRate(rateShown, from, strong) : null, fee: feeC },
        edited,
      ),
    [sendS, recvS, rateShown, feeC, edited, from, strong],
  );
  // Lo calculado se muestra en el campo que corresponde; lo escrito se respeta tal cual.
  const sendV = calc.derived === 'send' ? cents(calc.send) : sendS;
  const recvV = calc.derived === 'receive' ? cents(calc.receive) : recvS;
  const rateV = calc.derived === 'rate' ? shownText(calc.rate ? toShownRate(calc.rate, from, strong) : null) : rateS;

  const fromAcc = data.accounts.find((a) => a.id === fromId);
  const available = fromAcc ? fromAcc.balance + (existing && existing.fromAccountId === fromId ? existing.fromAmount : 0) : 0;
  const reachesNegative = Boolean(fromAcc && calc.send && fromAcc.kind !== 'card' && available - calc.send < 0);

  // Referencia para medir lo que pierdes (tasa del día guardada, BCV, paralelo…).
  const refTypes = referenceTypesFor(from, to);
  const [refType, setRefType] = useState(refTypes[0]);
  const activeRef = refTypes.includes(refType) ? refType : refTypes[0];
  const stored = rateFor(data, strong, weak, date, activeRef === 'Personalizada' ? undefined : activeRef);
  const [refS, setRefS] = useState('');
  const refShown = refS ? parseNumber(refS) : stored;
  const refInternal = refShown && refShown > 0 ? toInternalRate(refShown, from, strong) : undefined;
  const preview =
    calc.ok && fromId !== toId
      ? analyzeExchange({ ...data, exchanges: [] } as AppData, { id: 'x', date, fromAccountId: fromId, toAccountId: toId, fromAmount: calc.send!, toAmount: calc.receive!, fee: calc.fee, platform, referenceRate: refInternal, referenceSource: refInternal ? activeRef : undefined })
      : null;

  const useRate = (r: number) => {
    setRateS(shownText(r));
    setEdited((e) => [...e.filter((f) => f !== 'rate'), 'rate' as CalcField].slice(-2));
  };
  const quick = refTypes
    .map((t) => ({ t, v: rateFor(data, strong, weak, date, t === 'Personalizada' ? undefined : t) }))
    .filter((q): q is { t: typeof q.t; v: number } => q.v !== null && q.v > 0);

  const saving = useRef(false);
  const save = () => {
    if (saving.current || !calc.ok || fromId === toId) return;
    saving.current = true;
    const ex: Omit<Exchange, 'id'> = { date, fromAccountId: fromId, toAccountId: toId, fromAmount: calc.send!, toAmount: calc.receive!, fee: calc.fee, platform, note: note.trim() || undefined, referenceRate: refInternal, referenceSource: refInternal ? activeRef : undefined };
    update((d) => {
      let next = existing ? updateExchange(d, existing.id, ex) : recordExchange(d, ex);
      if (refS && refShown) {
        const t = RATE_TYPES[activeRef];
        next = addRate(next, { date, base: t.base ?? strong, quote: t.quote ?? weak, rate: refShown, source: activeRef });
      }
      return next;
    });
    toast(preview?.diff != null && preview.diff < 0 ? _t('Cambio guardado. Pierdes {amount} frente a {ref}.', { amount: formatMoney(-preview.diff, to), ref: activeRef }) : _t('Cambio guardado'));
    onDone();
  };

  const remove = () => {
    if (!existing || !confirm(_t('¿Eliminar este cambio? El dinero vuelve a la cuenta de origen y sale de la de destino.'))) return;
    update((d) => deleteExchange(d, existing.id));
    onDone();
  };

  const acct = (a: { id: string; name: string; currency: string; balance: number }) => (
    <option key={a.id} value={a.id}>{a.name} · {a.currency} ({formatMoney(a.balance, a.currency)})</option>
  );
  const derivedTag = (f: CalcField) => (calc.derived === f ? <span className="tiny" style={{ color: 'var(--accent-ink)', marginLeft: 6 }}>{_t('calculado')}</span> : null);

  return (
    <>
      <div className="grid2">
        <div className="field"><label>{_t('Desde (envías)')}<select value={fromId} onChange={(e) => setFromId(e.target.value)} aria-label={_t('Cuenta de origen')}>{accounts.map(acct)}</select></label></div>
        <div className="field"><label>{_t('Hacia (recibes)')}<select value={toId} onChange={(e) => setToId(e.target.value)} aria-label={_t('Cuenta de destino')}>{accounts.map(acct)}</select></label></div>
      </div>
      {fromId === toId && <p className="small" style={{ color: 'var(--bad)' }}>{_t('Elige dos cuentas distintas.')}</p>}

      <div className="field">
        <label>{_t('Intermediario')}</label>
        <div className="chips" style={{ flexWrap: 'wrap', overflow: 'visible' }}>
          {PLATFORMS.map((p) => <button type="button" key={p} className={`chip ${platform === p ? 'on' : ''}`} onClick={() => setPlatform(p)}>{p}</button>)}
        </div>
      </div>

      <div className="card glass" style={{ padding: '6px 16px', marginBottom: 6 }}>
        <div className="rate-input">
          <span className="small">{_t('Envías')}{derivedTag('send')}</span>
          <input inputMode="decimal" value={sendV} onChange={(e) => typed('send', e.target.value, setSendS)} placeholder="0,00" aria-label={_t('Importe que envías')} />
          <span className="unit">{from}</span>
        </div>
        <div className="rate-input">
          <span className="small">{_t('Tasa')}{derivedTag('rate')}<div className="tiny muted">1 {strong} = ? {weak}</div></span>
          <input inputMode="decimal" value={rateV} onChange={(e) => typed('rate', e.target.value, setRateS)} placeholder="0,00" aria-label={_t('Tasa del cambio')} />
          <span className="unit">{weak}</span>
        </div>
        <div className="rate-input">
          <span className="small">{_t('Recibes')}{derivedTag('receive')}</span>
          <input inputMode="decimal" value={recvV} onChange={(e) => typed('receive', e.target.value, setRecvS)} placeholder="0,00" aria-label={_t('Importe que recibes')} />
          <span className="unit">{to}</span>
        </div>
        <div className="rate-input">
          <span className="small">{_t('Comisión')}<div className="tiny muted">{_t('opcional, en')} {from}</div></span>
          <input inputMode="decimal" value={feeS} onChange={(e) => setFeeS(e.target.value)} placeholder="0,00" aria-label={_t('Comisión')} />
          <span className="unit">{from}</span>
        </div>
      </div>
      <p className="tiny muted" style={{ margin: '4px 4px 10px' }}>{_t('Escribe dos de las tres (envías, tasa, recibes) y calculo la otra. La comisión sale de lo que envías.')}</p>

      {quick.length > 0 && (
        <div className="chips" style={{ flexWrap: 'wrap', overflow: 'visible', marginBottom: 8 }}>
          {quick.map((q) => <button type="button" key={q.t} className="chip" onClick={() => useRate(q.v)}>{_t('Usar')} {q.t === 'Personalizada' ? _t('tasa del día') : q.t}: {formatRate(q.v)}</button>)}
        </div>
      )}

      {calc.ok && calc.effectiveRate && (
        <div className="callout" aria-live="polite">
          {_t('Sale')} <b>{formatMoney(calc.send!, from)}</b> → {_t('llega')} <b>{formatMoney(calc.receive!, to)}</b> · {_t('tasa real')} 1 {strong} = {formatRate(toShownRate(calc.effectiveRate, from, strong))} {weak}
          {calc.fee > 0 && <> · {_t('comisión')} {formatMoney(calc.fee, from)}</>}
        </div>
      )}
      {reachesNegative && <div className="callout" role="alert" style={{ borderColor: 'var(--bad)' }}><b style={{ color: 'var(--bad)' }}>{_t('Ojo')}</b> {_t('Esto deja la cuenta de origen en negativo. Revisa el importe o la cuenta.')}</div>}

      <div className="field"><label>{_t('Fecha')}<input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label={_t('Fecha')} /></label></div>

      <details style={{ marginBottom: 10 }}>
        <summary className="small" style={{ cursor: 'pointer', fontWeight: 600 }}>{_t('Medir cuánto pierdes frente a una tasa de referencia')}</summary>
        <div style={{ marginTop: 8 }}>
          <div className="chips" style={{ flexWrap: 'wrap', overflow: 'visible' }}>
            {refTypes.map((t) => <button type="button" key={t} className={`chip ${activeRef === t ? 'on' : ''}`} onClick={() => { setRefType(t); setRefS(''); }}>{t === 'Personalizada' ? _t('Tasa del día') : t}</button>)}
          </div>
          <div className="rate-input">
            <span className="small">{activeRef === 'Personalizada' ? _t('Tasa del día') : activeRef}</span>
            <input inputMode="decimal" value={refS} onChange={(e) => setRefS(e.target.value)} placeholder={stored ? formatRate(stored) : '0,00'} aria-label={_t('Tasa de referencia')} />
            <span className="unit">{weak} {_t('por')} {strong}</span>
          </div>
          {preview && preview.expected !== null && (
            <div className={`alert ${preview.diff !== null && preview.diff < 0 ? 'warning' : 'good'}`}>
              <Icon name={preview.diff !== null && preview.diff < 0 ? 'alert' : 'check'} size={18} />
              <div className="small">
                {_t('A la tasa de referencia habrías recibido')} <b>{formatMoney(preview.expected, to)}</b>. {preview.diff! < 0 ? _t('Pierdes') : _t('Ganas')} <b>{formatMoney(Math.abs(preview.diff!), to)}</b> ({((preview.diffPct ?? 0) * 100).toFixed(2)} %).
              </div>
            </div>
          )}
        </div>
      </details>

      <div className="field"><label>{_t('Nota (opcional)')}<input value={note} onChange={(e) => setNote(e.target.value)} aria-label={_t('Nota')} /></label></div>

      <button className="btn primary block mt" disabled={!calc.ok || fromId === toId} onClick={save}>
        {existing ? _t('Guardar cambios') : _t('Registrar cambio')}{calc.ok ? ` · ${formatMoney(calc.send!, from)} → ${formatMoney(calc.receive!, to)}` : ''}
      </button>
      {existing && <button className="btn danger block mt" onClick={remove}><Icon name="trash" size={18} /> {_t('Eliminar')}</button>}
    </>
  );
}
