import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff, MapPin, Moon, RefreshCw, Sun } from 'lucide-react';
import { AddressManager } from './components/AddressManager.tsx';
import { EventLogPanel } from './components/EventLogPanel.tsx';
import { ScheduleTimeline } from './components/ScheduleTimeline.tsx';
import { TelegramSettings } from './components/TelegramSettings.tsx';
import {
  AppStateResponse,
  QUEUE_IDS,
  QueueId,
  SavedAddress,
} from './types/outage.ts';
import {
  computePowerSnapshot,
  formatMinutesUk,
  formatQueueLabel,
  getKyivNowParts,
} from './utils/scheduleMath.ts';

type ActiveTab = 'schedule' | 'addresses' | 'telegram' | 'logs';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('schedule');
  const [state, setState] = useState<AppStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [manualQueue, setManualQueue] = useState<QueueId>('GPV1.1');
  const [nowTick, setNowTick] = useState<Date>(() => new Date());

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('svitlo_theme') === 'dark';
  });

  const [browserAlertsEnabled, setBrowserAlertsEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return false;
    return (
      Notification.permission === 'granted' &&
      window.localStorage.getItem('svitlo_browser_alerts') !== 'off'
    );
  });

  const lastBrowserAlertKeyRef = useRef<string | null>(null);
  const lastContentHashRef = useRef<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    window.localStorage.setItem('svitlo_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  const fetchAppState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as AppStateResponse;
      setState(data);
      setErrorMessage(data.scheduleError);

      if (data.addresses && data.addresses.length > 0) {
        try {
          window.localStorage.setItem('svitlo_backup_addresses', JSON.stringify(data.addresses));
        } catch {
          // ignore quota error
        }
      }

      setSelectedAddressId((prev) => {
        if (prev && data.addresses.some((a) => a.id === prev)) return prev;
        const primary = data.addresses.find((a) => a.isPrimary) ?? data.addresses[0];
        return primary?.id ?? null;
      });
    } catch {
      setErrorMessage('Не вдалося завантажити дані з сервера.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAppState();
    const stateTimer = setInterval(() => {
      void fetchAppState();
    }, 60_000);
    const clockTimer = setInterval(() => {
      setNowTick(new Date());
    }, 30_000);

    return () => {
      clearInterval(stateTimer);
      clearInterval(clockTimer);
    };
  }, [fetchAppState]);

  const activeAddress: SavedAddress | null = useMemo(() => {
    if (!state?.addresses.length) return null;
    return (
      state.addresses.find((a) => a.id === selectedAddressId) ??
      state.addresses.find((a) => a.isPrimary) ??
      state.addresses[0] ??
      null
    );
  }, [state?.addresses, selectedAddressId]);

  const effectiveQueue: QueueId = activeAddress?.queue ?? manualQueue;

  // Browser Web Notifications for open tab
  useEffect(() => {
    if (!browserAlertsEnabled || !state?.schedule || typeof window === 'undefined') return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;

    const lead = state.telegram.leadMinutes > 0 ? state.telegram.leadMinutes : 30;
    const snap = computePowerSnapshot(state.schedule.days, effectiveQueue, nowTick);
    const kyiv = getKyivNowParts(nowTick);

    if (
      snap.nextTransitionKind === 'to_off' &&
      snap.nextTransitionAtTime &&
      snap.nextTransitionInMinutes !== null &&
      snap.nextTransitionInMinutes <= lead
    ) {
      const key = `browser-warn:${effectiveQueue}:${kyiv.dateKey}:${snap.nextTransitionAtTime}`;
      if (lastBrowserAlertKeyRef.current !== key) {
        lastBrowserAlertKeyRef.current = key;
        const titlePrefix = activeAddress ? `${activeAddress.label}: ` : '';
        new Notification(`${titlePrefix}Вимкнення світла через ${formatMinutesUk(snap.nextTransitionInMinutes)}`, {
          body: `За графіком ДТЕК КРЕМ (${formatQueueLabel(effectiveQueue)}) вимкнення о ${snap.nextTransitionAtTime}.`,
        });
      }
    }

    if (
      lastContentHashRef.current &&
      state.schedule.contentHash !== lastContentHashRef.current
    ) {
      new Notification('Оновлено графік ДТЕК КРЕМ', {
        body: `Перевірте актуальний розклад для ${
          activeAddress?.label ?? formatQueueLabel(effectiveQueue)
        }.`,
      });
    }
    lastContentHashRef.current = state.schedule.contentHash;
  }, [
    browserAlertsEnabled,
    state?.schedule,
    state?.telegram.leadMinutes,
    effectiveQueue,
    activeAddress,
    nowTick,
  ]);

  async function handleManualRefresh() {
    setRefreshing(true);
    try {
      const res = await fetch('/api/schedule/refresh', { method: 'POST' });
      const data = (await res.json()) as {
        schedule: AppStateResponse['schedule'];
        scheduleError: string | null;
        logs: AppStateResponse['logs'];
        nextPollAt: string | null;
      };
      setState((prev) =>
        prev
          ? {
              ...prev,
              schedule: data.schedule ?? prev.schedule,
              scheduleError: data.scheduleError,
              logs: data.logs ?? prev.logs,
              nextPollAt: data.nextPollAt,
            }
          : prev
      );
      setErrorMessage(data.scheduleError);
    } catch {
      setErrorMessage('Помилка під час оновлення графіка ДТЕК КРЕМ.');
    } finally {
      setRefreshing(false);
    }
  }

  async function handleToggleBrowserAlerts() {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (browserAlertsEnabled) {
      setBrowserAlertsEnabled(false);
      window.localStorage.setItem('svitlo_browser_alerts', 'off');
      return;
    }

    if (Notification.permission === 'granted') {
      setBrowserAlertsEnabled(true);
      window.localStorage.setItem('svitlo_browser_alerts', 'on');
      return;
    }

    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      setBrowserAlertsEnabled(true);
      window.localStorage.setItem('svitlo_browser_alerts', 'on');
    }
  }

  async function handleClearLogs() {
    await fetch('/api/logs', { method: 'DELETE' });
    await fetchAppState();
  }

  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'schedule', label: 'Графік' },
    { id: 'addresses', label: 'Мої адреси' },
    { id: 'telegram', label: 'Telegram' },
    { id: 'logs', label: 'Журнал' },
  ];

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Bar Contract: Zone 1 (Wordmark) — Zone 2 (4 nav links) — Zone 3 (1 primary CTA) */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#schedule"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('schedule');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 font-display"
          >
            СвітлоМонітор
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {navItems.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  setActiveTab(item.id);
                }}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.id
                    ? 'border-amber-500 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              disabled={refreshing}
              onClick={handleManualRefresh}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-amber-500 text-xs font-semibold text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Оновлюємо...' : 'Оновити дані'}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile navigation strip */}
      <div className="md:hidden border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4">
        <div className="flex items-center gap-4 overflow-x-auto py-2.5 text-sm font-medium">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`whitespace-nowrap shrink-0 pb-1 border-b-2 ${
                activeTab === item.id
                  ? 'border-amber-500 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-600 dark:text-slate-400'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* Workspace Toolbar (below header) */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            {state && state.addresses.length > 0 ? (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="active-addr-select"
                  className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap"
                >
                  Активна адреса:
                </label>
                <select
                  id="active-addr-select"
                  value={activeAddress?.id ?? ''}
                  onChange={(e) => {
                    setSelectedAddressId(e.target.value);
                    setActiveTab('schedule');
                  }}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  {state.addresses.map((addr) => {
                    const details = [addr.city, addr.street, addr.house]
                      .filter(Boolean)
                      .join(', ');
                    return (
                      <option key={addr.id} value={addr.id}>
                        {addr.label} — {details} ({formatQueueLabel(addr.queue)})
                      </option>
                    );
                  })}
                </select>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="manual-queue-select"
                    className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap"
                  >
                    Черга ДТЕК КРЕМ:
                  </label>
                  <select
                    id="manual-queue-select"
                    value={manualQueue}
                    onChange={(e) => setManualQueue(e.target.value as QueueId)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    {QUEUE_IDS.map((q) => (
                      <option key={q} value={q}>
                        {formatQueueLabel(q)}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('addresses')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Додати свою адресу
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {'Notification' in (typeof window !== 'undefined' ? window : {}) && (
              <button
                type="button"
                onClick={handleToggleBrowserAlerts}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                  browserAlertsEnabled
                    ? 'border-emerald-600/30 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {browserAlertsEnabled ? (
                  <Bell className="w-3.5 h-3.5" />
                ) : (
                  <BellOff className="w-3.5 h-3.5" />
                )}
                {browserAlertsEnabled ? 'Браузер-сповіщення увімк.' : 'Сповіщення в браузері'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label="Перемкнути тему"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {darkMode ? 'Світла' : 'Темна'}
            </button>
          </div>
        </div>

        {/* Error notice if schedule fetch failed */}
        {errorMessage && (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 p-4 flex flex-wrap items-center justify-between gap-4 text-sm text-red-800 dark:text-red-300">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={handleManualRefresh}
              className="px-3 py-1.5 rounded-md border border-red-300 dark:border-red-800 text-xs font-medium hover:bg-red-100 dark:hover:bg-red-900/40 whitespace-nowrap"
            >
              Спробувати ще раз
            </button>
          </div>
        )}

        {/* Active View */}
        {loading && !state ? (
          <ScheduleTimeline
            schedule={null}
            selectedQueue={effectiveQueue}
            activeAddressTitle={null}
            activeAddressDetails={null}
            onSelectQueue={setManualQueue}
            nowTick={nowTick}
          />
        ) : (
          <>
            {activeTab === 'schedule' && (
              <div className="space-y-6">
                {state && state.addresses.length === 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Налаштуйте свою адресу та Telegram-сповіщення
                      </h2>
                      <p className="text-sm text-slate-600 dark:text-slate-400">
                        Додайте вулицю й будинок у Київській області та підключіть бота,
                        щоб отримувати автоматичні попередження про відключення.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setActiveTab('addresses')}
                        className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-amber-500 text-xs font-semibold text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 whitespace-nowrap"
                      >
                        Додати адресу
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab('telegram')}
                        className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        Налаштувати Telegram
                      </button>
                    </div>
                  </div>
                )}

                <ScheduleTimeline
                  schedule={state?.schedule ?? null}
                  selectedQueue={effectiveQueue}
                  activeAddressTitle={activeAddress?.label ?? null}
                  activeAddressDetails={
                    activeAddress
                      ? [activeAddress.city, activeAddress.street, activeAddress.house]
                          .filter(Boolean)
                          .join(', ')
                      : null
                  }
                  onSelectQueue={(q) => {
                    if (activeAddress && activeAddress.queue !== q) {
                      setSelectedAddressId(null);
                    }
                    setManualQueue(q);
                  }}
                  nowTick={nowTick}
                />
              </div>
            )}

            {activeTab === 'addresses' && state && (
              <AddressManager
                addresses={state.addresses}
                onRefreshState={fetchAppState}
                onSelectAddressForView={(addr) => {
                  setSelectedAddressId(addr.id);
                  setActiveTab('schedule');
                }}
              />
            )}

            {activeTab === 'telegram' && state && (
              <TelegramSettings
                telegram={state.telegram}
                addresses={state.addresses}
                schedule={state.schedule}
                activeAddress={activeAddress}
                onRefreshState={fetchAppState}
              />
            )}

            {activeTab === 'logs' && state && (
              <EventLogPanel logs={state.logs} onClearLogs={handleClearLogs} />
            )}
          </>
        )}
      </main>

      {/* Quiet footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 py-5 mt-8">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>
            Дані графіків: ДТЕК Київські регіональні електромережі
          </span>
          <a
            href="https://www.dtek-krem.com.ua/ua/shutdowns"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-slate-900 dark:hover:text-slate-200 hover:underline"
          >
            dtek-krem.com.ua/ua/shutdowns
          </a>
        </div>
      </footer>
    </div>
  );
}
