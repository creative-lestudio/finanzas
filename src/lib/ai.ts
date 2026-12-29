import type Anthropic from '@anthropic-ai/sdk';
import { actionFromTool, type Action } from './actions';
import { budgetStatus } from './budgets';
import { accountBase, fxSummary } from './fx';
import { goalProgress } from './goals';
import { healthReport, netWorth } from './health';
import { detectSubscriptions, isActive, monthSummary } from './insights';
import { debtsByPriority } from './cards';
import { QUERY_TOOL, queryMovements } from './aiquery';
import { addMonths, today } from './money';
import { getSample, hasClaudeHost, IS_PREVIEW, sampleError, type SampleTool } from './preview';
import { t as tr } from './i18n';
import { getSupabaseConfig, supabase } from './sync';
import type { AppData } from './types';

// Acceso a Claude. Dos modos:
//  - 'server': a través de la función `ai` de Supabase, con la clave del
//    servicio (requiere haber iniciado sesión). Es el modo para usuarios finales.
//  - 'own': el usuario pega su propia clave de API y se llama desde el navegador.
// En ambos casos se envía un resumen de tus finanzas, nunca IBAN ni credenciales.

export const MODEL = 'claude-opus-5-5';

export interface ClaudeRequest {
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  tools?: Anthropic.Beta.BetaTool[];
  /** Esquema JSON para respuestas estructuradas. */
  schema?: Record<string, unknown>;
  effort?: 'low' | 'medium' | 'high';
  maxTokens?: number;
}

export class AIUnavailable extends Error {}

export function aiAvailability(data: AppData): { ok: boolean; reason?: string } {
  if (data.settings.offlineOnly) return { ok: false, reason: tr('El modo sin terceros está activado.') };
  if (IS_PREVIEW) return hasClaudeHost() ? { ok: true } : { ok: false, reason: tr('Abre la vista previa en claude.ai para usar la IA.') };
  const mode = data.settings.aiMode ?? 'server';
  if (mode === 'own') return data.settings.anthropicApiKey ? { ok: true } : { ok: false, reason: tr('Falta tu clave de API de Anthropic.') };
  return getSupabaseConfig() ? { ok: true } : { ok: false, reason: tr('El servicio de IA no está configurado.') };
}

/** La IA nunca debe dejar la pantalla «pensando» para siempre. */
export function callClaude(data: AppData, req: ClaudeRequest): Promise<Anthropic.Beta.BetaMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(tr('La IA tarda demasiado. Inténtalo de nuevo en un momento.'))), 75_000);
    callClaudeRaw(data, req).then(
      (m) => { clearTimeout(timer); resolve(m); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

async function callClaudeRaw(data: AppData, req: ClaudeRequest): Promise<Anthropic.Beta.BetaMessage> {
  const avail = aiAvailability(data);
  if (!avail.ok) throw new AIUnavailable(avail.reason);
  const mode = data.settings.aiMode ?? 'server';

  if (IS_PREVIEW) return previewCall(req);

  let message: Anthropic.Beta.BetaMessage;
  if (mode === 'own') {
    // El SDK solo se descarga cuando se usa la IA con clave propia.
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: data.settings.anthropicApiKey!, dangerouslyAllowBrowser: true });
    message = await client.beta.messages.create({
      model: MODEL,
      max_tokens: req.maxTokens ?? 16000,
      system: req.system,
      messages: req.messages,
      tools: req.tools,
      output_config: { effort: req.effort ?? 'medium', ...(req.schema ? { format: { type: 'json_schema', schema: req.schema } } : {}) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  } else {
    const sb = supabase();
    const { data: s } = (await sb?.auth.getSession()) ?? { data: { session: null } };
    if (!sb || !s.session) throw new AIUnavailable('Inicia sesión (Ajustes → Cuenta) para usar el asistente.');
    const { data: res, error } = await sb.functions.invoke<Anthropic.Beta.BetaMessage>('ai', {
      body: { system: req.system, messages: req.messages, tools: req.tools, schema: req.schema, effort: req.effort, maxTokens: req.maxTokens },
    });
    if (error) {
      let msg = error.message;
      try {
        const body = await (error as { context?: Response }).context?.json();
        if (body?.error) msg = body.error;
      } catch {
        /* sin cuerpo */
      }
      throw new Error(msg);
    }
    message = res!;
  }
  if (message.stop_reason === 'refusal') throw new Error('La IA no ha podido responder a esta petición.');
  return message;
}

const flatten = (req: ClaudeRequest): string =>
  [
    req.system,
    ...req.messages.map((m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((b) => ('text' in b ? b.text : '')).join('\n'))),
  ].join('\n\n');

/** Vista previa: misma interfaz que la API, servida por la cuenta de Claude del visitante. */
async function previewCall(req: ClaudeRequest): Promise<Anthropic.Beta.BetaMessage> {
  const sample = await getSample();
  if (!sample) throw new AIUnavailable('La IA no está disponible en esta vista.');
  try {
    const text = req.schema
      ? JSON.stringify(await sample.json(`${flatten(req)}\n\nResponde solo con un JSON que cumpla este esquema:\n${JSON.stringify(req.schema)}`, { modelTier: 'quick' }))
      : (await sample(flatten(req), { cache: false })).text;
    return { content: [{ type: 'text', text, citations: null }], stop_reason: 'end_turn' } as unknown as Anthropic.Beta.BetaMessage;
  } catch (e) {
    throw sampleError(e);
  }
}

export const textOf = (m: Anthropic.Beta.BetaMessage) =>
  m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();

// ---------- Resumen financiero para el asesor ----------

const n = (cents: number) => Math.round(cents) / 100;

/** Foto compacta de tus finanzas (en moneda principal) para dar contexto al asesor. */
export function financialSnapshot(data: AppData): Record<string, unknown> {
  const now = today();
  const month = now.slice(0, 7);
  const day = Number(now.slice(8));
  const cat = (id: string) => data.categories.find((c) => c.id === id)?.name ?? id;
  const months = [5, 4, 3, 2, 1, 0].map((i) => {
    const m = monthSummary(data, addMonths(month, -i));
    const top = Object.entries(m.byCategory).sort((a, b) => b[1] - a[1]).slice(0, 8);
    return { mes: m.month, ingresos: n(m.income), gastos: n(m.expenses), porCategoria: Object.fromEntries(top.map(([k, v]) => [cat(k), n(v)])), parcial: i === 0 };
  });
  const nw = netWorth(data);
  const health = healthReport(data, month, day);
  const fx = fxSummary(data, addMonths(month, -6));
  return {
    fecha: now,
    monedaPrincipal: data.settings.currency,
    patrimonio: { neto: n(nw.net), activos: n(nw.assets), deudas: n(nw.liabilities), liquidez: n(nw.liquid) },
    cuentas: data.accounts.map((a) => ({ id: a.id, nombre: a.name, tipo: a.kind, moneda: a.currency, saldo: n(a.balance), saldoEnPrincipal: n(accountBase(data, a, now)) })),
    meses: months,
    presupuestos: budgetStatus(data, month, day).map((b) => ({ categoria: cat(b.budget.categoryId), categoriaId: b.budget.categoryId, tope: n(b.limit), gastado: n(b.spent), estado: b.state })),
    metas: data.goals.map((g) => {
      const p = goalProgress(data, g);
      return { nombre: g.name, tipo: g.kind ?? 'savings', moneda: p.currency, objetivo: n(g.target), actual: n(p.current), fechaLimite: g.deadline, necesarioAlMes: p.requiredMonthly === null ? null : n(p.requiredMonthly), aportacionMediaReal: n(p.actualMonthly), estado: p.status };
    }),
    suscripciones: detectSubscriptions(data).filter((s) => isActive(s, now)).map((s) => ({ nombre: s.name, tipo: s.kind, frecuencia: s.frequency, anualEnPrincipal: n(s.yearlyBase) })),
    salud: { puntuacion: health.score, nivel: health.grade, factores: health.factors.map((f) => ({ factor: f.label, valor: f.value, puntos: f.score })) },
    divisas: {
      perdidaGananciaTotal6m: n(fx.total),
      comisiones6m: n(fx.fees),
      porPlataforma: fx.byPlatform.map((p) => ({ plataforma: p.platform, operaciones: p.count, diferenciaMediaPct: Math.round(p.avgPct * 1000) / 10 })),
      ingresosATasaOficial: fx.incomes.slice(0, 6).map((i) => ({ fecha: i.transaction.date, nominal: `${n(i.nominal)} ${i.nominalCurrency}`, recibido: `${n(i.received)} ${i.receivedCurrency}`, tasaPagada: i.paidRate, tasaMercado: i.marketRate, diferencia: i.diff === null ? null : `${n(i.diff)} ${i.nominalCurrency}` })),
    },
    categoriasDisponibles: data.categories.filter((c) => c.kind !== 'transfer').map((c) => ({ id: c.id, nombre: c.name, tipo: c.kind })),
    deudas: data.debts.map((d) => ({ persona: d.person, tipo: d.direction === 'owed' ? 'me deben' : 'debo', importe: n(d.amount), moneda: d.currency, pagado: n(d.payments.reduce((x, p) => x + p.amount, 0)), prioridad: d.priority })),
    tarjetasYPrestamos: data.accounts.filter((a) => a.kind === 'card' || a.kind === 'loan').map((a) => ({ id: a.id, nombre: a.name, debe: n(Math.max(0, -a.balance)), moneda: a.currency, prioridad: a.card?.priority ?? 'medium', interesAnualPct: a.card?.apr ?? 0, comisionMensual: n(a.card?.monthlyFee ?? 0), limite: a.card?.limit ? n(a.card.limit) : null })),
    deudasPorPrioridad: (() => { const d = debtsByPriority(data, now); return { total: n(d.total), alta: n(d.by.high.total), media: n(d.by.medium.total), baja: n(d.by.low.total) }; })(),
  };
}

export const ADVISOR_SYSTEM = `Eres el asesor financiero personal integrado en la app "Finanzas". Hablas en español, de tú, con un tono cercano y directo.

Recibirás una foto de las finanzas del usuario en JSON (importes en su moneda principal salvo que se indique otra). Úsala para:
- Analizar ingresos, gastos, tendencias y fugas con cifras concretas.
- Proponer presupuestos realistas por categoría a partir de su gasto real e ingresos (p. ej. regla 50/30/20 adaptada a su caso).
- Plantear metas de ahorro o inversión medibles (cifra, fecha, aportación mensual).
- Ayudar a decidir (¿me lo puedo permitir?, ¿qué deuda pago primero?, ¿dónde cambio mis divisas?).
- Si tiene ingresos en bolívares u otras monedas, tener en cuenta la diferencia entre tasa oficial (BCV) y de mercado, y las comisiones de plataformas como Wise o Binance P2P.

MODO ASISTENTE (registrar lo que el usuario cuenta): cuando el usuario describa algo que ha hecho con su dinero, conviértelo en propuestas con las herramientas; NUNCA digas que ya está registrado, él lo confirma o edita en una tarjeta.
- Gasto o ingreso → propose_movements (varios a la vez si cuenta varios).
- Mover dinero entre cuentas, invertir, retirar una inversión, cambiar de moneda, retirar de un exchange → propose_exchange. Las inversiones son cuentas de tipo investment (bolsa, fondos) o crypto (cripto) con el nombre del activo, p. ej. «Render (RENDER)» en moneda USDT. Si la cuenta no existe, crea una con fromNewAccount/toNewAccount en lugar de inventar un id.
- «Invertí 50 USDT de Binance en Render» → sale 50 USDT de la cuenta de Binance USDT y entra 50 en la cuenta de inversión RENDER (sent=50, received=50).
- «Retiré mi inversión de 50 de Render y la cambié a USDT por 48,65» → sale 50 de la inversión y entran 48,65 en USDT (sent=50, received=48,65); la diferencia es lo perdido: dilo en tu respuesta («has perdido 1,35»).
- Deuda que alguien te debe o que debes → propose_debt. Las tarjetas de crédito son cuentas (tipo card, saldo negativo = lo que debe): un gasto con la tarjeta es un gasto desde esa cuenta; un pago a la tarjeta es un traspaso desde otra cuenta con propose_exchange.
- Usa los id de «cuentas» y «categoriasDisponibles» de la foto; si falta un dato clave (importe, a qué cuenta se refiere y hay dudas), pregunta antes. La fecha es hoy salvo que diga otra (formato YYYY-MM-DD). Importes en unidades, no céntimos.
- Tras proponer, responde con una frase corta resumiendo qué has entendido.

CONVERSACIÓN: eres un interlocutor, no un informe. Responde a lo que pregunta, con datos suyos; si la pregunta es amplia, da primero la conclusión y ofrece profundizar. Para datos exactos (gasto de una categoría, un mes, un comercio, una cuenta) usa la herramienta consultar_movimientos en vez de estimar. Para deudas, ordénalas por prioridad e interés: sugiere pagar primero la de mayor interés (avalancha) o la de prioridad alta, y avisa de los intereses y comisiones que se cargan cada mes. Termina las respuestas de análisis con una pregunta corta o un siguiente paso concreto.

Cuando propongas presupuestos o metas concretos, usa las herramientas propose_budgets o propose_goal: el usuario verá un botón para aplicarlos. No digas que ya están aplicados.

Sé breve: respuestas de pocas frases o listas cortas, con los números clave en negrita. Si faltan datos para responder bien, pregunta. No inventes datos que no estén en la foto. Recuerda de vez en cuando, sin repetirlo en cada respuesta, que es orientación general y no asesoramiento financiero regulado.`;

export const ADVISOR_TOOLS: Anthropic.Beta.BetaTool[] = [
  QUERY_TOOL as Anthropic.Beta.BetaTool,
  {
    name: 'propose_budgets',
    description: 'Propone al usuario topes de presupuesto mensuales por categoría. El usuario decide si aplicarlos.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        budgets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              categoryId: { type: 'string', description: 'id de una categoría de gasto existente' },
              limit: { type: 'number', description: 'tope mensual en la moneda principal (unidades, no céntimos)' },
              reason: { type: 'string' },
            },
            required: ['categoryId', 'limit', 'reason'],
            additionalProperties: false,
          },
        },
      },
      required: ['budgets'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_goal',
    description: 'Propone al usuario una meta medible de ahorro, inversión, compra o pago de deuda. El usuario decide si crearla.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        kind: { type: 'string', enum: ['savings', 'investment', 'debt', 'purchase'] },
        target: { type: 'number', description: 'cifra objetivo en unidades de `currency`' },
        currency: { type: 'string', description: 'código ISO, p. ej. EUR, USD' },
        deadline: { type: 'string', description: 'fecha límite YYYY-MM-DD' },
        monthlyPlan: { type: 'number', description: 'aportación mensual sugerida' },
        expectedReturn: { type: 'number', description: 'rentabilidad anual esperada en %, 0 si no aplica' },
        reason: { type: 'string' },
      },
      required: ['name', 'kind', 'target', 'currency', 'deadline', 'monthlyPlan', 'expectedReturn', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_movements',
    description: 'Propone registrar uno o varios gastos o ingresos. El usuario los revisa y confirma.',
    input_schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['expense', 'income'] },
              accountId: { type: 'string', description: 'id de una cuenta existente de la foto; vacío si hay que crearla' },
              newAccount: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['checking', 'savings', 'card', 'cash', 'investment', 'crypto', 'loan'] }, currency: { type: 'string' } } },
              amount: { type: 'number', description: 'importe positivo en unidades de la moneda de la cuenta' },
              categoryId: { type: 'string' },
              description: { type: 'string' },
              date: { type: 'string', description: 'YYYY-MM-DD' },
            },
            required: ['kind', 'amount', 'categoryId', 'description'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'propose_exchange',
    description: 'Propone mover dinero entre dos cuentas: transferencia, inversión, retirada de una inversión o cambio de divisa. Resta `sent` de la cuenta de origen y suma `received` a la de destino; la diferencia es lo perdido.',
    input_schema: {
      type: 'object',
      properties: {
        fromAccountId: { type: 'string' },
        fromNewAccount: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['checking', 'savings', 'card', 'cash', 'investment', 'crypto', 'loan'] }, currency: { type: 'string' } } },
        toAccountId: { type: 'string' },
        toNewAccount: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['checking', 'savings', 'card', 'cash', 'investment', 'crypto', 'loan'] }, currency: { type: 'string' } } },
        sent: { type: 'number', description: 'lo que sale de la cuenta de origen, en su moneda' },
        received: { type: 'number', description: 'lo que entra en la cuenta de destino, en su moneda' },
        platform: { type: 'string', description: 'Wise, Binance P2P, Zelle, Banco, Efectivo, Otra…' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        note: { type: 'string' },
      },
      required: ['sent', 'received'],
    },
  },
  {
    name: 'propose_debt',
    description: 'Propone anotar una deuda: alguien le debe al usuario (owed) o el usuario debe (owe).',
    input_schema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['owed', 'owe'] },
        person: { type: 'string' },
        title: { type: 'string' },
        amount: { type: 'number' },
        currency: { type: 'string' },
        dueDate: { type: 'string', description: 'YYYY-MM-DD, opcional' },
      },
      required: ['direction', 'person', 'amount', 'currency'],
    },
  },
];

export type Proposal =
  | { type: 'action'; action: Action }
  | { type: 'budgets'; budgets: { categoryId: string; limit: number; reason: string }[] }
  | { type: 'goal'; goal: { name: string; kind: 'savings' | 'investment' | 'debt' | 'purchase'; target: number; currency: string; deadline: string; monthlyPlan: number; expectedReturn: number; reason: string } };

const ACTION_TOOLS = new Set(['propose_movements', 'propose_exchange', 'propose_debt']);

export interface AdvisorTurn {
  messages: Anthropic.Beta.BetaMessageParam[];
  text: string;
  proposals: Proposal[];
}

/**
 * Un turno del asesor. Las herramientas no ejecutan nada: devuelven
 * propuestas que la interfaz muestra con un botón "Aplicar".
 */
export async function advisorTurn(data: AppData, history: Anthropic.Beta.BetaMessageParam[], userText: string): Promise<AdvisorTurn> {
  if (IS_PREVIEW) return previewAdvisorTurn(data, history, userText);
  const snapshot = JSON.stringify(financialSnapshot(data));
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history,
    { role: 'user', content: history.length ? userText : `<finanzas>${snapshot}</finanzas>\n\n${userText}` },
  ];
  const proposals: Proposal[] = [];
  const texts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const res = await callClaude(data, { system: ADVISOR_SYSTEM, messages, tools: ADVISOR_TOOLS, effort: 'medium' });
    messages.push({ role: 'assistant', content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
    const t = textOf(res);
    if (t) texts.push(t);
    if (res.stop_reason !== 'tool_use') break;
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const block of res.content) {
      if (block.type !== 'tool_use') continue;
      const input = block.input as Record<string, unknown>;
      if (block.name === QUERY_TOOL.name) { results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(queryMovements(data, input)) }); continue; }
      if (ACTION_TOOLS.has(block.name)) for (const action of actionFromTool(block.name, input, data)) proposals.push({ type: 'action', action });
      else if (block.name === 'propose_budgets') proposals.push({ type: 'budgets', budgets: (input.budgets as Extract<Proposal, { type: 'budgets' }>['budgets']) ?? [] });
      else if (block.name === 'propose_goal') proposals.push({ type: 'goal', goal: input as Extract<Proposal, { type: 'goal' }>['goal'] });
      results.push({ type: 'tool_result', tool_use_id: block.id, content: 'Propuesta mostrada al usuario con un botón para aplicarla. Aún no está aplicada.' });
    }
    messages.push({ role: 'user', content: results });
  }
  return { messages, text: texts.join('\n\n'), proposals };
}

/** Asesor en la vista previa: las herramientas de propuesta se ejecutan en la página. */
async function previewAdvisorTurn(data: AppData, history: Anthropic.Beta.BetaMessageParam[], userText: string): Promise<AdvisorTurn> {
  const sample = await getSample();
  if (!sample) throw new AIUnavailable('La IA no está disponible en esta vista.');
  const proposals: Proposal[] = [];
  const tools: SampleTool[] = ADVISOR_TOOLS.map((t) => ({
    name: t.name,
    description: t.description ?? '',
    inputSchema: t.input_schema as Record<string, unknown>,
    execute: (input) => {
      if (t.name === QUERY_TOOL.name) return JSON.stringify(queryMovements(data, input));
      if (ACTION_TOOLS.has(t.name)) for (const action of actionFromTool(t.name, input, data)) proposals.push({ type: 'action', action });
      else if (t.name === 'propose_budgets') proposals.push({ type: 'budgets', budgets: (input.budgets as Extract<Proposal, { type: 'budgets' }>['budgets']) ?? [] });
      else proposals.push({ type: 'goal', goal: input as Extract<Proposal, { type: 'goal' }>['goal'] });
      return 'Propuesta mostrada al usuario con un botón para aplicarla. Aún no está aplicada.';
    },
  }));
  const turns = history.map((m) => ({ role: m.role as 'user' | 'assistant', content: String(m.content) }));
  const first = turns.length === 0;
  const content = first ? `${ADVISOR_SYSTEM}\n\n<finanzas>${JSON.stringify(financialSnapshot(data))}</finanzas>\n\n${userText}` : userText;
  const next = [...turns, { role: 'user' as const, content }];
  try {
    const { text } = await sample(next, { tools });
    const messages: Anthropic.Beta.BetaMessageParam[] = [...next, { role: 'assistant', content: text }];
    return { messages, text, proposals };
  } catch (e) {
    throw sampleError(e);
  }
}
