import { accountBase, toBase } from './fx';
import { addMonths, today } from './money';
import { budgetStatus } from './budgets';
import { debtTotals } from './debts';
import { detectAntExpenses, detectFees, detectSubscriptions, isActive, monthSummary } from './insights';
import type { Account, AppData } from './types';
import { t as tr } from './i18n';

export interface NetWorth {
  assets: number;
  liabilities: number;
  net: number;
  byKind: Record<Account['kind'], number>;
  /** Liquidez inmediata: cuentas, ahorro y efectivo. */
  liquid: number;
  goals: number;
}

export function netWorth(data: AppData): NetWorth {
  const byKind = { checking: 0, savings: 0, card: 0, cash: 0, investment: 0, crypto: 0, loan: 0 } as NetWorth['byKind'];
  let assets = 0;
  let liabilities = 0;
  const date = today();
  for (const a of data.accounts) {
    const v = accountBase(data, a, date);
    byKind[a.kind] += v;
    if (v >= 0) assets += v;
    else liabilities -= v;
  }
  // Lo que te deben y lo que debes a personas (sección Deudas) también cuenta en tu patrimonio.
  const dt = debtTotals(data, date);
  assets += dt.owed;
  liabilities += dt.owe;
  const liquid = byKind.checking + byKind.savings + byKind.cash;
  const goals = data.goals.filter((g) => !g.accountIds?.length).reduce((s, g) => s + toBase(data, g.saved, g.currency ?? data.settings.currency, date), 0);
  return { assets, liabilities, net: assets - liabilities, byKind, liquid, goals };
}

export interface HealthFactor {
  id: string;
  label: string;
  /** Puntuación del factor 0-100. */
  score: number;
  weight: number;
  value: string;
  tip?: string;
}

export interface HealthReport {
  score: number;
  grade: 'Excelente' | 'Buena' | 'Mejorable' | 'Frágil';
  factors: HealthFactor[];
  tips: string[];
  monthsOfData: number;
}

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const pct = (n: number) => `${Math.round(n * 100)} %`;

/**
 * Diagnóstico de salud financiera basado en reglas habituales de finanzas
 * personales: tasa de ahorro, colchón de emergencia, endeudamiento,
 * cumplimiento de presupuestos, peso de suscripciones y fugas.
 */
export function healthReport(data: AppData, month: string, day: number): HealthReport {
  const hist = [1, 2, 3].map((i) => monthSummary(data, addMonths(month, -i))).filter((m) => m.income || m.expenses);
  const monthsOfData = hist.length;
  const ref = hist.length ? hist : [monthSummary(data, month)];
  const income = ref.reduce((s, m) => s + m.income, 0) / ref.length;
  const expenses = ref.reduce((s, m) => s + m.expenses, 0) / ref.length;
  const nw = netWorth(data);
  const factors: HealthFactor[] = [];

  // 1. Tasa de ahorro (objetivo ≥ 20 %).
  const savingsRate = income > 0 ? (income - expenses) / income : 0;
  factors.push({
    id: 'savings',
    label: tr('Tasa de ahorro'),
    score: clamp((savingsRate / 0.2) * 100),
    weight: 30,
    value: income > 0 ? pct(savingsRate) : tr('sin ingresos'),
    tip:
      savingsRate < 0.2
        ? savingsRate < 0
          ? tr('Gastas más de lo que ingresas. Empieza por fijar topes en tus 3 categorías con más gasto.')
          : tr('Ahorras el {pct} de tus ingresos. Intenta llegar al 20 % (regla 50/30/20) activando el ahorro automático.', { pct: pct(savingsRate) })
        : undefined,
  });

  // 2. Fondo de emergencia (objetivo 6 meses de gastos, mínimo 3).
  // Las huchas son dinero dentro de tus cuentas: el colchón es la liquidez total.
  const cushion = nw.liquid;
  const months = expenses > 0 ? cushion / expenses : cushion > 0 ? 6 : 0;
  factors.push({
    id: 'emergency',
    label: tr('Fondo de emergencia'),
    score: clamp((months / 6) * 100),
    weight: 25,
    value: tr('{n} meses', { n: months.toFixed(1) }),
    tip: months < 3 ? tr('Tu colchón cubre menos de 3 meses de gastos. Crea una hucha "Fondo de emergencia" y dale prioridad 1.') : months < 6 ? tr('Vas bien: completa tu fondo hasta 6 meses de gastos.') : undefined,
  });

  // 3. Endeudamiento (deuda / ingresos anuales; ideal < 35 %).
  const yearlyIncome = income * 12;
  const debtRatio = yearlyIncome > 0 ? nw.liabilities / yearlyIncome : nw.liabilities > 0 ? 1 : 0;
  factors.push({
    id: 'debt',
    label: tr('Endeudamiento'),
    score: clamp(100 - (debtRatio / 0.35) * 50),
    weight: 20,
    value: tr('{pct} de ingresos anuales', { pct: pct(debtRatio) }),
    tip: debtRatio > 0.35 ? tr('Tu deuda es alta respecto a tus ingresos. Prioriza amortizar la de mayor interés (método avalancha).') : undefined,
  });

  // 4. Presupuestos.
  const budgets = budgetStatus(data, month, day);
  const overCount = budgets.filter((b) => b.state === 'over').length;
  factors.push({
    id: 'budgets',
    label: tr('Cumplimiento de presupuestos'),
    score: budgets.length ? clamp(100 - (overCount / budgets.length) * 100) : 50,
    weight: 10,
    value: budgets.length ? tr('{ok}/{total} en orden', { ok: budgets.length - overCount, total: budgets.length }) : tr('sin presupuestos'),
    tip: !budgets.length ? tr('Crea presupuestos por categoría: la app te propone topes a partir de tu gasto real.') : overCount ? tr('Te has pasado en {n} presupuesto(s) este mes.', { n: overCount }) : undefined,
  });

  // 5. Suscripciones (ideal < 5 % de ingresos).
  const asOf = `${month}-${String(day).padStart(2, '0')}`;
  const subs = detectSubscriptions(data).filter((s) => s.kind === 'subscription' && isActive(s, asOf));
  const subsMonthly = subs.reduce((s, x) => s + x.yearlyBase, 0) / 12;
  const subsRatio = income > 0 ? subsMonthly / income : 0;
  factors.push({
    id: 'subscriptions',
    label: tr('Peso de las suscripciones'),
    score: clamp(100 - Math.max(0, subsRatio - 0.05) * 1000),
    weight: 8,
    value: tr('{pct} de ingresos', { pct: pct(subsRatio) }),
    tip: subsRatio > 0.05 ? tr('Tus {n} suscripciones suman más del 5 % de tus ingresos. Revisa cuáles no usas.', { n: subs.length }) : undefined,
  });

  // 6. Fugas: gastos hormiga y comisiones.
  const ants = detectAntExpenses(data, asOf);
  const fees = detectFees(data).filter((f) => f.date >= addMonths(month, -3));
  const leakRatio = income > 0 ? (ants.total + fees.reduce((s, f) => s + f.amountBase, 0) / 3) / income : 0;
  factors.push({
    id: 'leaks',
    label: tr('Fugas de dinero'),
    score: clamp(100 - leakRatio * 1000),
    weight: 7,
    value: tr('{pct} de ingresos', { pct: pct(leakRatio) }),
    tip: fees.length ? tr('Pagas comisiones bancarias evitables. Mira la sección de comisiones.') : leakRatio > 0.05 ? tr('Los gastos pequeños y repetidos se comen una parte importante de tu sueldo.') : undefined,
  });

  const totalW = factors.reduce((s, f) => s + f.weight, 0);
  const score = Math.round(factors.reduce((s, f) => s + f.score * f.weight, 0) / totalW);
  const grade = score >= 80 ? 'Excelente' : score >= 60 ? 'Buena' : score >= 40 ? 'Mejorable' : 'Frágil';
  const tips = [...factors].sort((a, b) => a.score * a.weight - b.score * b.weight).flatMap((f) => (f.tip ? [f.tip] : []));
  return { score, grade, factors, tips, monthsOfData };
}
