import { useState } from 'react';
import { Reports } from '../components/Reports';
import { Segmented } from '../components/ui';
import type { Page } from '../App';
import { Accounts } from './Accounts';
import { Debts } from './Debts';
import { Plan } from './Plan';
import { Transactions } from './Transactions';

/** «Cuentas»: saldos y movimientos en la misma pestaña. */
export function AccountsHub({ page, go, account, onView, onAdd, onExchange }: { page: Page; go: (p: Page) => void; account?: string; onView: (id: string) => void; onAdd: () => void; onExchange: () => void }) {
  const v = page === 'transactions' ? 'transactions' : 'accounts';
  return (
    <>
      <Segmented value={v} onChange={(x) => go(x)} options={[['accounts', 'Saldos'], ['transactions', 'Movimientos']]} />
      {v === 'accounts' ? <Accounts onView={onView} onAdd={onAdd} onExchange={onExchange} /> : <Transactions account={account} />}
    </>
  );
}

type Sec = 'budgets' | 'goals' | 'debts' | 'recurring' | 'compare';

/** «Presupuestos»: presupuestos, metas, deudas, fijos (ingresos y gastos recurrentes) y comparativa. */
export function PlanHub({ initial, onPay }: { initial: Sec; onPay?: (t: { accountId?: string; debtId?: string }) => void }) {
  const [sec, setSec] = useState<Sec>(initial);
  return (
    <>
      <div className="seg scroll" role="tablist">
        {([['budgets', 'Presupuestos'], ['goals', 'Metas'], ['debts', 'Deudas'], ['recurring', 'Fijos'], ['compare', 'Comparar']] as [Sec, string][]).map(([v, l]) => (
          <button key={v} role="tab" aria-selected={sec === v} className={sec === v ? 'on' : ''} onClick={() => setSec(v)}>{l}</button>
        ))}
      </div>
      {sec === 'debts' ? <Debts onPay={onPay} /> : sec === 'compare' ? <Reports /> : <Plan tab={sec} />}
    </>
  );
}
