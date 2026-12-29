import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createSession, decryptJSON, encryptJSON, unlock, type EncryptedBlob, type Session } from './lib/crypto';
import { migrate } from './lib/defaults';
import { registerCategories } from './lib/categories';
import { setDefaultCurrency, today } from './lib/money';
import { applyCardCharges } from './lib/cards';
import { applyOfficialSeries, fetchOfficialSeries, ratesNeeded } from './lib/officialrates';
import { applyLiveRates, applyMarketRates, fetchLiveRates, fetchMarketRates, needsMarketRates } from './lib/liverates';
import { isVenezuelan } from './lib/region';
import { processRecurring } from './lib/recurring';
import { bioAvailable, bioDisable, bioEnabled, bioEnroll, bioVerify } from './lib/biometric';
import { clearDeviceKey, clearMeta, listBackupStamps, loadDeviceKey, saveDeviceKey, loadBackup, loadBase, loadMeta, loadVault, saveBase, saveMeta, saveRescue, saveVault, wipeVault } from './lib/storage';
import { backupIfDue, backupOnOpen, countTx, requestPersistence, VaultWriter, type SaveState } from './lib/vault';
import { deleteMyAccount, fetchRemote, PassphraseMismatch, remoteInfo, supabase, syncOnce, watchRemote } from './lib/sync';
import { applyTheme } from './lib/theme';
import type { AppData } from './lib/types';

type Status = 'loading' | 'new' | 'locked' | 'ready' | 'error';
export type SyncStatus = 'off' | 'idle' | 'syncing' | 'error';

interface Store {
  status: Status;
  data: AppData;
  update: (fn: (d: AppData) => AppData) => void;
  create: (passphrase: string, initial: AppData) => Promise<void>;
  open: (passphrase: string) => Promise<boolean>;
  lock: () => void;
  changePassphrase: (next: string) => Promise<void>;
  exportBackup: () => Promise<EncryptedBlob>;
  importBackup: (blob: EncryptedBlob, passphrase: string) => Promise<boolean>;
  wipe: () => Promise<void>;
  sync: { status: SyncStatus; lastSync?: string; error?: string; userEmail?: string };
  syncNow: () => Promise<void>;
  /** Vincula este dispositivo a la nube (ya con sesión iniciada en Supabase). */
  linkCloud: (passphrase: string) => Promise<'linked' | 'wrong-passphrase'>;
  /** Primer arranque en un dispositivo nuevo: descarga y descifra tus datos de la nube. */
  restoreFromCloud: (passphrase: string) => Promise<'ok' | 'empty' | 'wrong-passphrase'>;
  unlinkCloud: () => Promise<void>;
  /** Estado del guardado en este dispositivo. */
  save: SaveState;
  /** Copias automáticas locales (la más reciente primero). */
  listBackups: () => Promise<{ stamp: string; movements: number }[]>;
  /** Correo con el que se inició sesión (null si no hay sesión). */
  account: string | null;
  /** Desbloqueo con Face ID / huella: disponible en este dispositivo y activado. */
  biometrics: { available: boolean; enabled: boolean };
  enableBiometrics: () => Promise<boolean>;
  disableBiometrics: () => Promise<void>;
  openWithBiometrics: () => Promise<boolean>;
  /** Elimina la cuenta y la copia en la nube. null = hecho; si no, el motivo. */
  deleteAccount: () => Promise<string | null>;
  cloudInfo: () => Promise<{ version: number; updatedAt: string } | null>;
  restoreBackup: (stamp: string) => Promise<boolean>;
}

const Ctx = createContext<Store | null>(null);

export const useStore = (): Store => {
  const s = useContext(Ctx);
  if (!s) throw new Error('Store fuera de contexto');
  return s;
};

/** Bloqueo automático tras 5 minutos sin actividad o al ocultar la app más de 1 minuto. */
const IDLE_MS = 5 * 60_000;
const HIDDEN_MS = 60_000;

export function StoreProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<AppData>(null as unknown as AppData);
  const [sync, setSync] = useState<Store['sync']>({ status: 'off' });
  const session = useRef<Session | null>(null);
  const dataRef = useRef<AppData | null>(null);
  const baseRef = useRef<AppData | null>(null);
  const versionRef = useRef(0);
  const syncTimer = useRef<number>(undefined);
  const syncing = useRef<Promise<void> | null>(null);
  const [save, setSave] = useState<SaveState>({ status: 'saved' });
  const [writer] = useState(() => new VaultWriter(() => session.current, setSave));
  const [account, setAccount] = useState<string | null>(null);
  const [bio, setBio] = useState({ available: false, enabled: bioEnabled() });

  useEffect(() => {
    const sb = supabase();
    if (!sb) return;
    void sb.auth.getSession().then(({ data }) => setAccount(data.session?.user.email ?? null));
    const { data } = sb.auth.onAuthStateChange((_e, sess) => setAccount(sess?.user.email ?? null));
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    void bioAvailable().then((available) => setBio((b) => ({ ...b, available })));
  }, []);

  // Si el desbloqueo biométrico está activo, la clave del dispositivo se mantiene al día cuando cambia la sesión.
  const rememberDevice = () => {
    const sess = session.current;
    if (sess && bioEnabled()) void saveDeviceKey({ key: sess.key, salt: sess.salt, iterations: sess.iterations }).catch(() => undefined);
  };

  useEffect(() => {
    // Un fallo al leer NO significa "no hay datos": se reintenta y nunca se ofrece crear una bóveda
    // nueva encima de la existente.
    void (async () => {
      for (let i = 0; i < 4; i++) {
        try {
          const b = await loadVault();
          return setStatus(b ? 'locked' : 'new');
        } catch {
          await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        }
      }
      setStatus('error');
    })();
  }, []);

  const adopt = useCallback((d: AppData) => {
    dataRef.current = d;
    registerCategories(d.categories);
    setDefaultCurrency(d.settings.currency);
    applyTheme(d.settings.theme);
    setData(d);
  }, []);

  const lock = useCallback(() => {
    // Primero se termina de guardar lo pendiente; la clave se suelta después.
    const s = session.current;
    void writer.flush().finally(() => {
      if (session.current === s) session.current = null;
      writer.reset();
    });
    dataRef.current = null;
    baseRef.current = null;
    setData(null as unknown as AppData);
    setStatus('locked');
  }, [writer]);

  const runSync = useCallback(async () => {
    if (syncing.current) return syncing.current;
    const sb = supabase();
    const s = session.current;
    const local = dataRef.current;
    if (!sb || !s || !local) return;
    const meta = await loadMeta();
    if (!meta) return; // este dispositivo no está vinculado
    const { data: auth } = await sb.auth.getSession();
    if (!auth.session) {
      setSync({ status: 'error', error: 'Inicia sesión de nuevo para sincronizar.' });
      return;
    }
    setSync((x) => ({ ...x, status: 'syncing', userEmail: auth.session!.user.email }));
    syncing.current = (async () => {
      try {
        await writer.flush(); // lo local queda a salvo en disco antes de tocar nada
        const r = await syncOnce(sb, s, local, { version: versionRef.current, base: baseRef.current });
        // Si mientras tanto hubo cambios locales, se conservan y se suben en el siguiente ciclo.
        const changedMeanwhile = dataRef.current !== local;
        if (!changedMeanwhile && r.data !== local) {
          // Antes de reemplazar lo local por lo fusionado, copia de seguridad.
          await backupIfDue(await encryptJSON(s, local), true).catch(() => undefined);
          adopt(r.data);
          writer.set(r.data);
        }
        baseRef.current = r.data;
        versionRef.current = r.version;
        const now = new Date().toISOString();
        await saveBase(await encryptJSON(s, r.data));
        await saveMeta({ version: r.version, userId: meta.userId, lastSync: now });
        setSync({ status: 'idle', lastSync: now, userEmail: auth.session!.user.email });
        if (changedMeanwhile) syncTimer.current = window.setTimeout(() => void runSync(), 1500);
      } catch (e) {
        if (e instanceof PassphraseMismatch) {
          // La nube está cifrada con otra clave. Se conserva lo local intacto (y una copia de lo remoto)
          // en lugar de sobrescribir nada.
          await saveRescue(e.blob, 'nube-otra-clave').catch(() => undefined);
          setSync({ status: 'error', error: 'La copia de la nube está cifrada con otra contraseña. Tus datos locales están intactos; revisa Ajustes → Sincronización.' });
        } else setSync((x) => ({ ...x, status: 'error', error: (e as Error).message }));
      } finally {
        syncing.current = null;
      }
    })();
    return syncing.current;
  }, [adopt, lock, writer]);

  const persist = useCallback(
    (d: AppData) => {
      writer.set(d);
      window.clearTimeout(syncTimer.current);
      syncTimer.current = window.setTimeout(() => void runSync(), 2500);
    },
    [runSync, writer],
  );

  const update = useCallback(
    (fn: (d: AppData) => AppData) => {
      const prev = dataRef.current;
      if (!prev) return;
      const next = { ...fn(prev), updatedAt: new Date().toISOString() };
      adopt(next);
      persist(next);
    },
    [adopt, persist],
  );

  // Cargar estado de sincronización al desbloquear.
  const afterUnlock = useCallback(async (s: Session) => {
    const meta = await loadMeta();
    if (!meta) {
      setSync({ status: 'off' });
      return;
    }
    versionRef.current = meta.version;
    const baseBlob = await loadBase();
    const base = baseBlob ? await decryptJSON<AppData>(s, baseBlob).catch(() => null) : null;
    baseRef.current = base ? migrate(base) : null;
    setSync({ status: 'idle', lastSync: meta.lastSync });
    void runSync();
  }, [runSync]);

  // Sincronizar al volver a la app y cuando otro dispositivo sube cambios.
  const linked = sync.status !== 'off';
  useEffect(() => {
    if (status !== 'ready' || !linked) return;
    const sb = supabase();
    let stop = () => {};
    void sb?.auth.getUser().then(({ data: u }) => {
      if (u.user) stop = watchRemote(sb, u.user.id, () => void runSync());
    });
    const onVis = () => !document.hidden && void runSync();
    document.addEventListener('visibilitychange', onVis);
    const poll = window.setInterval(() => void runSync(), 60_000);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(poll);
    };
  }, [status, linked, runSync]);

  // Movimientos recurrentes: al abrir y al volver a la app se crean los que ya tocan.
  useEffect(() => {
    if (status !== 'ready') return;
    const run = () => {
      const cur = dataRef.current;
      if (!cur) return;
      if (processRecurring(cur, today()).created === 0 && !(cur.recurring ?? []).some((r) => r.active && r.next <= today())) return;
      update((d) => processRecurring(d, today()).data);
    };
    run();
    const onVis = () => !document.hidden && run();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [status, update, data?.recurring]);

  // Tasas del día: las oficiales de Venezuela (solo si las usas) y las de mercado para el resto de monedas.
  // Nunca pisan las que escribas tú ese día.
  useEffect(() => {
    if (status !== 'ready' || !navigator.onLine || dataRef.current?.settings.offlineOnly) return;
    const cur = dataRef.current;
    if (cur && isVenezuelan(cur)) {
      void fetchLiveRates(today()).then((live) => {
        const c = dataRef.current;
        if (!live || !c || !applyLiveRates(c, live)) return;
        update((d) => applyLiveRates(d, live) ?? d);
      });
    }
    if (cur && needsMarketRates(cur)) {
      void fetchMarketRates().then((rates) => {
        const c = dataRef.current;
        if (!rates || !c || !applyMarketRates(c, rates, today())) return;
        update((d) => applyMarketRates(d, rates, today()) ?? d);
      });
    }
  }, [status, update]);

  // Tasa oficial del día de cada gasto/ingreso en otra moneda (BCE): así un gasto en dólares
  // se convierte a la moneda principal con la tasa de su fecha y cuenta en presupuestos y categorías.
  const txSig = data ? `${data.transactions.length}|${data.accounts.length}|${data.settings.currency}` : '';
  const ratesBusy = useRef(false);
  const [ratesTick, setRatesTick] = useState(0);
  const ratesDirty = useRef(false);
  useEffect(() => {
    if (status !== 'ready') return;
    const cur = dataRef.current;
    if (!cur || cur.settings.offlineOnly || !navigator.onLine) return;
    if (ratesBusy.current) { ratesDirty.current = true; return; }
    const need = ratesNeeded(cur);
    if (!need) return;
    ratesBusy.current = true;
    const start = Object.values(need.byCurrency).map((d) => d[0]).sort()[0];
    const from = new Date(Date.parse(`${start}T12:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    void fetchOfficialSeries(need.base, Object.keys(need.byCurrency), from)
      .then((series) => {
        if (!series) return;
        const n = ratesNeeded(dataRef.current ?? cur);
        if (n && applyOfficialSeries(dataRef.current ?? cur, n, series)) update((d) => { const nn = ratesNeeded(d); return (nn && applyOfficialSeries(d, nn, series)) || d; });
      })
      .finally(() => { ratesBusy.current = false; if (ratesDirty.current) { ratesDirty.current = false; setRatesTick((x) => x + 1); } });
  }, [status, txSig, ratesTick, update]);

  // Intereses y comisiones mensuales de tarjetas y préstamos: se apuntan solos al llegar su día.
  useEffect(() => {
    if (status !== 'ready') return;
    const cur = dataRef.current;
    if (cur && applyCardCharges(cur)) update((d) => applyCardCharges(d) ?? d);
  }, [status, update]);

  // Al salir o ocultar la app se fuerza el guardado inmediato.
  useEffect(() => {
    const flush = () => void writer.flush();
    const vis = () => document.hidden && flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [writer]);

  useEffect(() => {
    if (status !== 'ready') return;
    let idle = window.setTimeout(lock, IDLE_MS);
    let hiddenAt = 0;
    const bump = () => {
      window.clearTimeout(idle);
      idle = window.setTimeout(lock, IDLE_MS);
    };
    const vis = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > HIDDEN_MS) lock();
    };
    const evs = ['pointerdown', 'keydown', 'scroll'];
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.clearTimeout(idle);
      evs.forEach((e) => window.removeEventListener(e, bump));
      document.removeEventListener('visibilitychange', vis);
    };
  }, [status, lock]);

  const linkCloud = async (passphrase: string): Promise<'linked' | 'wrong-passphrase'> => {
    const sb = supabase();
    const { data: u } = (await sb?.auth.getUser()) ?? { data: { user: null } };
    if (!sb || !u.user) throw new Error('Inicia sesión primero.');
    const remote = await fetchRemote(sb);
    if (remote) {
      // Todos los dispositivos comparten la misma sal: así una sola contraseña abre los datos en todos.
      try {
        const r = await unlock<AppData>(passphrase, remote.blob);
        session.current = r.session;
      } catch {
        setSync({ status: 'error', error: 'Tu cuenta ya tiene datos cifrados con otra clave. Escribe la clave de tus otros dispositivos.' });
        return 'wrong-passphrase';
      }
    } else {
      try {
        await unlock(passphrase, (await loadVault())!);
      } catch {
        return 'wrong-passphrase';
      }
    }
    versionRef.current = 0;
    baseRef.current = null;
    await saveVault(await encryptJSON(session.current!, dataRef.current));
    rememberDevice();
    await saveMeta({ version: 0, userId: u.user.id, lastSync: '' });
    setSync({ status: 'idle', userEmail: u.user.email });
    await runSync();
    return 'linked';
  };

  const store: Store = {
    status,
    data,
    update,
    lock,
    sync,
    syncNow: runSync,
    async create(passphrase, initial) {
      // Nunca se pisa una bóveda existente: si la hay, se conserva una copia sin tocar.
      const existing = await loadVault().catch(() => { throw new Error('No se puede leer el almacenamiento del dispositivo.'); });
      if (existing) await saveRescue(existing, 'antes-de-crear').catch(() => undefined);
      session.current = await createSession(passphrase);
      rememberDevice();
      const d = migrate(initial);
      await saveVault(await encryptJSON(session.current, d));
      void requestPersistence();
      adopt(d);
      setStatus('ready');
    },
    async open(passphrase) {
      const blob = await loadVault();
      if (!blob) return false;
      try {
        const r = await unlock<AppData>(passphrase, blob);
        session.current = r.session;
        void backupOnOpen(blob).catch(() => undefined);
        void requestPersistence();
        adopt(migrate(r.value));
        setStatus('ready');
        void afterUnlock(r.session);
        // Con sesión iniciada, este dispositivo se vincula solo a la nube (sin pasos extra).
        void (async () => {
          if (await loadMeta()) return;
          const { data: auth } = (await supabase()?.auth.getSession()) ?? { data: { session: null } };
          if (auth.session) await linkCloud(passphrase).catch(() => undefined);
        })();
        return true;
      } catch {
        return false;
      }
    },
    async changePassphrase(next) {
      await writer.flush();
      await backupIfDue(await encryptJSON(session.current!, data), true).catch(() => undefined);
      session.current = await createSession(next);
      rememberDevice();
      await saveVault(await encryptJSON(session.current, data));
      if (baseRef.current) await saveBase(await encryptJSON(session.current, baseRef.current));
      // Fuerza a subir la copia con la nueva clave.
      if (baseRef.current) baseRef.current = { ...baseRef.current, updatedAt: 'cambio-de-clave' };
      void runSync();
    },
    async exportBackup() {
      if (!session.current) throw new Error('Bloqueado');
      return encryptJSON(session.current, data);
    },
    async importBackup(blob, passphrase) {
      try {
        const r = await unlock<AppData>(passphrase, blob);
        session.current = r.session;
        rememberDevice();
        await saveVault(blob);
        adopt(migrate(r.value));
        setStatus('ready');
        return true;
      } catch {
        return false;
      }
    },
    async wipe() {
      writer.reset();
      await wipeVault();
      await supabase()?.auth.signOut();
      session.current = null;
      dataRef.current = null;
      bioDisable();
      await clearDeviceKey().catch(() => undefined);
      setBio((b) => ({ ...b, enabled: false }));
      setData(null as unknown as AppData);
      setSync({ status: 'off' });
      setStatus('new');
    },
    linkCloud,
    async restoreFromCloud(passphrase) {
      const sb = supabase();
      const { data: u } = (await sb?.auth.getUser()) ?? { data: { user: null } };
      if (!sb || !u.user) throw new Error('Inicia sesión primero.');
      const remote = await fetchRemote(sb);
      if (!remote) return 'empty';
      try {
        const r = await unlock<AppData>(passphrase, remote.blob);
        // Antes de reemplazar lo de este dispositivo, queda una copia local.
        if (dataRef.current && session.current) await backupIfDue(await encryptJSON(session.current, dataRef.current), true).catch(() => undefined);
        session.current = r.session;
        rememberDevice();
        const d = migrate(r.value);
        await saveVault(remote.blob);
        await saveBase(remote.blob);
        await saveMeta({ version: remote.version, userId: u.user.id, lastSync: new Date().toISOString() });
        versionRef.current = remote.version;
        baseRef.current = d;
        adopt(d);
        setSync({ status: 'idle', lastSync: new Date().toISOString(), userEmail: u.user.email });
        setStatus('ready');
        return 'ok';
      } catch {
        return 'wrong-passphrase';
      }
    },
    save,
    account,
    biometrics: bio,
    async enableBiometrics() {
      const sess = session.current;
      if (!sess) return false;
      if (!(await bioEnroll(account ?? 'Finanzas'))) return false;
      await saveDeviceKey({ key: sess.key, salt: sess.salt, iterations: sess.iterations });
      setBio((b) => ({ ...b, enabled: true }));
      return true;
    },
    async disableBiometrics() {
      bioDisable();
      await clearDeviceKey().catch(() => undefined);
      setBio((b) => ({ ...b, enabled: false }));
    },
    async openWithBiometrics() {
      if (!bioEnabled()) return false;
      const [dk, blob] = await Promise.all([loadDeviceKey().catch(() => undefined), loadVault().catch(() => undefined)]);
      if (!dk || !blob) return false;
      if (!(await bioVerify('Desbloquear Finanzas'))) return false;
      const sess: Session = { key: dk.key, salt: dk.salt as Uint8Array<ArrayBuffer>, iterations: dk.iterations };
      try {
        const value = await decryptJSON<AppData>(sess, blob);
        session.current = sess;
        void backupOnOpen(blob).catch(() => undefined);
        adopt(migrate(value));
        setStatus('ready');
        void afterUnlock(sess);
        return true;
      } catch {
        return false; // la clave guardada ya no abre esta copia (cambió la clave): se pedirá la contraseña
      }
    },
    async deleteAccount() {
      const sb = supabase();
      if (!sb) return 'La sincronización no está configurada en esta instalación.';
      const err = await deleteMyAccount(sb);
      if (err) return err;
      await clearMeta();
      await sb.auth.signOut().catch(() => undefined);
      setSync({ status: 'off' });
      setAccount(null);
      return null;
    },
    async cloudInfo() {
      const sb = supabase();
      return sb ? remoteInfo(sb) : null;
    },
    async listBackups() {
      const s = session.current;
      if (!s) return [];
      const out: { stamp: string; movements: number }[] = [];
      for (const stamp of await listBackupStamps()) {
        const blob = await loadBackup(stamp);
        if (!blob) continue;
        try {
          out.push({ stamp, movements: countTx(migrate(await decryptJSON<AppData>(s, blob))) });
        } catch {
          /* copia con otra clave: no se puede leer desde aquí */
        }
      }
      return out;
    },
    async restoreBackup(stamp) {
      const s = session.current;
      const blob = await loadBackup(stamp);
      if (!s || !blob || !dataRef.current) return false;
      try {
        const d = migrate(await decryptJSON<AppData>(s, blob));
        await backupIfDue(await encryptJSON(s, dataRef.current), true).catch(() => undefined);
        const next = { ...d, updatedAt: new Date().toISOString() };
        adopt(next);
        persist(next);
        return true;
      } catch {
        return false;
      }
    },
    async unlinkCloud() {
      await clearMeta();
      await supabase()?.auth.signOut();
      setSync({ status: 'off' });
    },
  };

  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}
