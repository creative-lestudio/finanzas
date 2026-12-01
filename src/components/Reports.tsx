import { useMemo, useState } from 'react';
import { childrenOf, rootOf } from '../lib/categories';
import { categoryColor } from '../lib/families';
import { txBase } from '../lib/fx';
import { netWorth } from '../lib/health';
import { addMonths, formatMoney, prettyDescription, today } from '../lib/money';
import { buildReport, monthsFor, ranking, type RangeKey } from '../lib/reports';
import { useStore } from '../store';
import { Donut, MonthBars } from './Charts';
import { CatBadge } from './icons';
import { Segmented } from './ui';
import { t as _t, LOCALE } from '../lib/i18n';

/** Resumen global: posición, ingresos y gastos totales y por mes, y su reparto por categoría. */
type Mode = 'month' | 'compare' | 'range';

const monthLabel = (m: string) => {
  const l = new Date(`${m}-15`).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' });
  return l.charAt(0).toUpperCase() + l.slice(1);
};

/** Selector de mes concreto: flechas y lista con todos los meses con datos. */
function MonthPicker({ value, onChange, label }: { value: string; onChange: (m: string) => void; label?: string }) {
  const { data } = useStore();
  const all = useMemo(() => [...monthsFor(data, 'all')].reverse(), [data]);
  const list = all.includes(value) ? all : [value, ...all];
  const i = list.indexOf(value);
  return (
    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
      <button className="icon-btn lg" disabled={i >= list.length - 1} onClick={() => onChange(list[i + 1])} aria-label={_t("Mes anterior")}>‹</button>
      <label className="grow" style={{ margin: 0 }}>
        {label && <span className="tiny muted">{label}</span>}
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label ?? _t("Mes")}>
          {list.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      </label>
      <button className="icon-btn lg" disabled={i <= 0} onClick={() => onChange(list[i - 1])} aria-label={_t("Mes siguiente")}>›</button>
    </div>
  );
}

/** Resumen global: un mes entero, dos meses comparados o un periodo (3, 12 meses, todo). */
export function Reports() {
  const { data } = useStore();
  const current = today().slice(0, 7);
  const [mode, setMode] = useState<Mode>('month');
  const [range, setRange] = useState<RangeKey>('3');
  const [a, setA] = useState(current);
  const [b, setB] = useState(addMonths(current, -1));
  return (
    <>
      <Segmented value={mode} onChange={(v) => setMode(v as Mode)} options={[['month', 'Un mes'], ['compare', 'Comparar'], ['range', 'Periodo']]} />
      {mode === 'month' && (
        <>
          <div className="mb"><MonthPicker value={a} onChange={setA} /></div>
          <ReportBody months={[a]} />
        </>
      )}
      {mode === 'compare' && (
        <>
          <div className="mb" style={{ display: 'grid', gap: 10 }}>
            <MonthPicker value={a} onChange={setA} label={_t("Mes")} />
            <MonthPicker value={b} onChange={setB} label={_t("Comparado con")} />
          </div>
          <Compare a={a} b={b} data={data} />
        </>
      )}
      {mode === 'range' && (
        <>
          <Segmented value={range} onChange={(v) => setRange(v as RangeKey)} options={[['3', '3 meses'], ['12', '12 meses'], ['all', 'Todo']]} />
          <ReportBody months={monthsFor(data, range)} />
        </>
      )}
    </>
  );
}

/** Dos meses frente a frente: totales y categorías con su diferencia. */
function Compare({ a, b, data }: { a: string; b: string; data: ReturnType<typeof useStore>['data'] }) {
  const base = data.settings.currency;
  const ra = useMemo(() => buildReport(data, [a]), [data, a]);
  const rb = useMemo(() => buildReport(data, [b]), [data, b]);
  const name = (id: string) => data.categories.find((c) => c.id === id)?.name ?? id;
  const pct = (x: number, y: number) => (y ? Math.round(((x - y) / y) * 100) : null);
  const row = (label: string, x: number, y: number, goodWhenUp: boolean) => {
    const d = x - y;
    const p = pct(x, y);
    const good = d === 0 ? null : goodWhenUp ? d > 0 : d < 0;
    return (
      <div key={label} className="cmp-row">
        <span className="grow ellipsis">{label}</span>
        <span className="num">{formatMoney(x, base)}</span>
        <span className="num muted">{formatMoney(y, base)}</span>
        <b className={`num ${good === null ? '' : good ? 'pos' : 'neg'}`}>{d > 0 ? '+' : ''}{formatMoney(d, base)}{p !== null && <span className="tiny" style={{ display: 'block', fontWeight: 600 }}>{d > 0 ? '+' : ''}{p} %</span>}</b>
      </div>
    );
  };
  const ids = (x: Record<string, number>, y: Record<string, number>) => [...new Set([...Object.keys(x), ...Object.keys(y)])].sort((m, n) => Math.max(y[n] ?? 0, x[n] ?? 0) - Math.max(y[m] ?? 0, x[m] ?? 0));
  const expIds = ids(ra.expenseByRoot, rb.expenseByRoot).filter((id) => (ra.expenseByRoot[id] ?? 0) > 0 || (rb.expenseByRoot[id] ?? 0) > 0);
  const incIds = ids(ra.incomeByRoot, rb.incomeByRoot).filter((id) => (ra.incomeByRoot[id] ?? 0) > 0 || (rb.incomeByRoot[id] ?? 0) > 0);
  const head = (
    <div className="cmp-row tiny muted" style={{ fontWeight: 600 }}>
      <span className="grow" /><span className="num">{monthLabel(a).split(' ')[0]}</span><span className="num">{monthLabel(b).split(' ')[0]}</span><span className="num">{_t("Diferencia")}</span>
    </div>
  );
  return (
    <>
      <div className="card glass">
        <h2>{monthLabel(a)} {_t("frente a")} {monthLabel(b)}</h2>
        {head}
        {row(_t("Ingresos"), ra.income, rb.income, true)}
        {row(_t("Gastos"), ra.expenses, rb.expenses, false)}
        {row(_t("Balance"), ra.net, rb.net, true)}
      </div>
      <div className="card glass">
        <h2>{_t("Gastos por categoría")}</h2>
        {expIds.length === 0 ? <p className="small muted" style={{ margin: 0 }}>{_t("Sin gastos en estos meses.")}</p> : <>{head}{expIds.map((id) => row(name(id), ra.expenseByRoot[id] ?? 0, rb.expenseByRoot[id] ?? 0, false))}</>}
      </div>
      {incIds.length > 0 && (
        <div className="card glass">
          <h2>{_t("Ingresos por categoría")}</h2>
          {head}{incIds.map((id) => row(name(id), ra.incomeByRoot[id] ?? 0, rb.incomeByRoot[id] ?? 0, true))}
        </div>
      )}
    </>
  );
}

function ReportBody({ months }: { months: string[] }) {
  const { data } = useStore();
  const base = data.settings.currency;
  const [open, setOpen] = useState<string | null>(null);
  const r = useMemo(() => buildReport(data, months), [data, months]);
  const nw = useMemo(() => netWorth(data), [data]);
  const name = (id: string) => data.categories.find((c) => c.id === id)?.name ?? id;
  const exp = ranking(r.expenseByRoot);
  const inc = ranking(r.incomeByRoot);
  const saving = r.income > 0 ? Math.round((r.net / r.income) * 100) : null;

  return (
    <>
      <div className="grid2 mb">
        <div className="card glass"><h2>{_t("Patrimonio neto")}</h2><div className="mid">{formatMoney(nw.net, base)}</div><div className="tiny muted">{_t("Hoy")}</div></div>
        <div className="card glass"><h2>{_t("Disponible")}</h2><div className="mid">{formatMoney(nw.liquid, base)}</div><div className="tiny muted">{_t("Cuentas y efectivo")}</div></div>
      </div>

      <div className="card glass">
        <div className="grid2" style={{ gap: 18 }}>
          <div><div className="small muted">{_t("Ingresos")}</div><div className="mid pos">{formatMoney(r.income, base)}</div></div>
          <div><div className="small muted">{_t("Gastos")}</div><div className="mid neg">{formatMoney(r.expenses, base)}</div></div>
          <div><div className="small muted">{_t("Balance")}</div><div className={`mid ${r.net >= 0 ? 'pos' : 'neg'}`}>{r.net >= 0 ? '+' : ''}{formatMoney(r.net, base)}</div></div>
          <div><div className="small muted">{_t("Ahorro")}</div><div className={`mid ${saving !== null && saving >= 0 ? 'pos' : 'neg'}`}>{saving === null ? '—' : `${saving} %`}</div></div>
        </div>
        {r.missingRates.size > 0 && <p className="tiny" style={{ color: 'var(--warn)', marginBottom: 0 }}>{_t("Faltan tasas de")} {[...r.missingRates].join(', ')}{_t(": esos importes no se han podido sumar. Anótalas en Divisas.")}</p>}
      </div>

      {r.perMonth.length > 1 && (
        <div className="card glass">
          <div className="card-head"><h2>{_t("Por mes")}</h2><span className="tiny muted"><b style={{ color: 'var(--good)' }}>■</b> {_t("Ingresos")} <b style={{ color: 'var(--bad)' }}>■</b> {_t("Gastos")}</span></div>
          <MonthBars rows={r.perMonth} base={base} />
          <div className="mtable">
            {[...r.perMonth].reverse().slice(0, 12).map((m) => (
              <div key={m.month} className="mrow">
                <span className="mname">{new Date(`${m.month}-15`).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' })}</span>
                <span className="pos num">+{formatMoney(m.income, base)}</span>
                <span className="neg num">−{formatMoney(m.expenses, base)}</span>
                <b className={`num ${m.income - m.expenses >= 0 ? 'pos' : 'neg'}`}>{formatMoney(m.income - m.expenses, base)}</b>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card glass">
        <h2>{_t("Gastos por categoría")}</h2>
        {exp.length === 0 ? <p className="small muted" style={{ margin: 0 }}>{_t("Sin gastos en este periodo.")}</p> : (
          <>
            <div className="row" style={{ justifyContent: 'center', margin: '4px 0 10px' }}>
              <Donut parts={exp.map((e) => ({ id: e.id, value: e.value, color: categoryColor(e.id) }))} center={formatMoney(r.expenses, base)} />
            </div>
            <ul className="list plain" >
              {exp.map((e) => {
                const subs = childrenOf(data.categories, e.id).map((c) => ({ id: c.id, value: r.expenseByCategory[c.id] ?? 0 })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
                const own = r.expenseByCategory[e.id] ?? 0;
                const isOpen = open === e.id;
                return (
                  <li key={e.id} style={{ display: 'block', padding: 0 }}>
                    <div className="row tap" style={{ padding: '10px 18px' }} onClick={() => subs.length && setOpen(isOpen ? null : e.id)}>
                      <CatBadge id={e.id} />
                      <div className="grow"><div className="ellipsis">{name(e.id)}</div><div className="tiny muted">{Math.round(e.pct * 100)} %{subs.length ? ` · ${subs.length} subcategorías` : ''}</div></div>
                      <b className="num">{formatMoney(e.value, base)}</b>
                    </div>
                    {isOpen && (
                      <div style={{ padding: '0 18px 10px 70px' }}>
                        {subs.map((s) => <div key={s.id} className="row small" style={{ justifyContent: 'space-between', padding: '4px 0' }}><span>{name(s.id)}</span><span className="num">{formatMoney(s.value, base)}</span></div>)}
                        {own > 0 && <div className="row small muted" style={{ justifyContent: 'space-between', padding: '4px 0' }}><span>{_t("General")}</span><span className="num">{formatMoney(own, base)}</span></div>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      {inc.length > 0 && (
        <div className="card glass">
          <h2>{_t("Ingresos por categoría")}</h2>
          <ul className="list plain" >
            {inc.map((e) => (
              <li key={e.id}><CatBadge id={e.id} /><div className="grow"><div className="ellipsis">{name(e.id)}</div><div className="tiny muted">{Math.round(e.pct * 100)} %</div></div><b className="num pos">{formatMoney(e.value, base)}</b></li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** Movimientos del mes agrupados por categoría madre, con subcategorías y detalle desplegable. */
export function ByCategory({ month, kind }: { month: string; kind: 'expense' | 'income' }) {
  const { data } = useStore();
  const base = data.settings.currency;
  const [open, setOpen] = useState<string | null>(null);
  const kinds = new Map(data.categories.map((c) => [c.id, c.kind]));
  const rows = useMemo(() => {
    const m = new Map<string, { root: string; total: number; count: number; txs: typeof data.transactions }>();
    for (const t of data.transactions) {
      if (!t.date.startsWith(month) || t.exchangeId) continue;
      const k = kinds.get(t.categoryId);
      if (k === 'transfer') continue;
      const isIncome = t.amount >= 0 && k !== 'expense';
      if ((kind === 'income') !== isIncome) continue;
      const root = rootOf(t.categoryId);
      const e = m.get(root) ?? { root, total: 0, count: 0, txs: [] };
      e.total += kind === 'income' ? txBase(data, t) : -txBase(data, t);
      e.count++;
      e.txs.push(t);
      m.set(root, e);
    }
    return [...m.values()].sort((a, b) => b.total - a.total);
  }, [data, month, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = rows.reduce((s, r) => s + r.total, 0);
  const name = (id: string) => data.categories.find((c) => c.id === id)?.name ?? id;
  if (!rows.length) return <p className="small muted center">{_t("No hay")} {kind === 'income' ? 'ingresos' : 'gastos'} {_t("este mes.")}</p>;
  return (
    <div className="card glass flush">
      <ul className="list plain">
        {rows.map((r) => {
          const isOpen = open === r.root;
          const subs = new Map<string, number>();
          for (const t of r.txs) subs.set(t.categoryId, (subs.get(t.categoryId) ?? 0) + (kind === 'income' ? txBase(data, t) : -txBase(data, t)));
          return (
            <li key={r.root} style={{ display: 'block', padding: 0 }}>
              <div className="row tap" style={{ padding: '12px 18px' }} onClick={() => setOpen(isOpen ? null : r.root)}>
                <CatBadge id={r.root} />
                <div className="grow">
                  <div className="ellipsis">{name(r.root)}</div>
                  <div className="track" style={{ height: 6, margin: '6px 0 2px', borderRadius: 9, background: 'var(--fill-2)', overflow: 'hidden' }}><i style={{ display: 'block', height: '100%', width: `${total ? (r.total / total) * 100 : 0}%`, background: categoryColorOf(r.root) }} /></div>
                  <div className="tiny muted">{r.count} {_t("movimientos ·")} {total ? Math.round((r.total / total) * 100) : 0} %</div>
                </div>
                <b className={`num ${kind === 'income' ? 'pos' : ''}`}>{formatMoney(r.total, base)}</b>
              </div>
              {isOpen && (
                <div style={{ padding: '0 18px 12px 18px', display: 'grid', gap: 10 }}>
                  {[...subs].sort((a, b) => b[1] - a[1]).map(([id, v]) => (
                    <div key={id}>
                      <div className="row small" style={{ justifyContent: 'space-between' }}><b>{id === r.root ? _t("General") : name(id)}</b><span className="num">{formatMoney(v, base)}</span></div>
                      {r.txs.filter((t) => t.categoryId === id).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8).map((t) => (
                        <div key={t.id} className="row tiny muted" style={{ justifyContent: 'space-between', padding: '2px 0' }}><span className="ellipsis">{t.date.slice(8)}/{t.date.slice(5, 7)} · {prettyDescription(t.description)}</span><span className="num">{formatMoney(Math.abs(t.fx && t.fx.amount > 0 ? t.fx.amount : t.amount), t.fx && t.fx.amount > 0 ? t.fx.currency : data.accounts.find((a) => a.id === t.accountId)?.currency)}</span></div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const categoryColorOf = (id: string) => categoryColor(id);
