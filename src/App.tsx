import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  CalendarClock,
  ListChecks,
  MapPin,
  Moon,
  RefreshCw,
  Send,
  Sun,
} from 'lucide-react';
import { AddressManager } from './components/AddressManager.tsx';
import { EventLogPanel } from './components/EventLogPanel.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { ScheduleTimeline } from './components/ScheduleTimeline.tsx';
import { TelegramSettings } from './components/TelegramSettings.tsx';
import {
  AppStateResponse,
  QUEUE_IDS,
  QueueId,
  SavedAddress,
} from './types/outage.ts';
import {
  buildStandaloneFallbackState,
  fetchDirectBrowserSchedule,
  loadCachedSchedule,
  loadPreferredQueue,
  saveCachedSchedule,
  savePreferredQueue,
} from './utils/clientScheduleFeed.ts';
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
  const [standaloneMode, setStandaloneMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [manualQueue, setManualQueue] = useState<QueueId>(() => loadPreferredQueue());
  const [nowTick, setNowTick] = useState<Date>(() => new Date());

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const saved = window.localStorage.getItem('svitlo_theme');
    if (saved === 'dark' || saved === 'light') return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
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
      const res = await fetch('/api/state', { signal: AbortSignal.timeout(4500) });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        throw new Error('Backend unavailable');
      }
      const data = (await res.json()) as AppStateResponse;
      setStandaloneMode(false);
      setState(data);
      setErrorMessage(data.scheduleError);

      if (data.schedule) {
        saveCachedSchedule(data.schedule);
      }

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
      // Static / GitHub Pages / Offline fallback: fetch direct DTEK feed or use cached schedule
      setStandaloneMode(true);
      try {
        const directSchedule = await fetchDirectBrowserSchedule();
        setState(buildStandaloneFallbackState(directSchedule, null));
        setErrorMessage(null);
      } catch {
        const cached = loadCachedSchedule();
        if (cached) {
          setState(buildStandaloneFallbackState(cached, null));
          setErrorMessage(null);
        } else {
          setState(buildStandaloneFallbackState(null, 'Не вдалося завантажити графік.'));
          setErrorMessage('Не вдалося завантажити графік. Перевірте з’єднання з мережею.');
        }
      }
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
    }, 15_000);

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

  function handleSelectQueue(queue: QueueId) {
    savePreferredQueue(queue);
    if (activeAddress && activeAddress.queue !== queue) {
      setSelectedAddressId(null);
    }
    setManualQueue(queue);
  }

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
        new Notification(
          `${titlePrefix}Вимкнення світла через ${formatMinutesUk(snap.nextTransitionInMinutes)}`,
          {
            body: `За графіком ДТЕК КРЕМ (${formatQueueLabel(effectiveQueue)}) вимкнення о ${snap.nextTransitionAtTime}.`,
          }
        );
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
      if (standaloneMode) {
        const directSchedule = await fetchDirectBrowserSchedule();
        setState((prev) =>
          prev
            ? { ...prev, schedule: directSchedule, scheduleError: null }
            : buildStandaloneFallbackState(directSchedule, null)
        );
        setErrorMessage(null);
      } else {
        const res = await fetch('/api/schedule/refresh', {
          method: 'POST',
          signal: AbortSignal.timeout(8000),
        });
        const contentType = res.headers.get('content-type') ?? '';
        if (!res.ok || !contentType.includes('application/json')) {
          throw new Error('Backend unavailable');
        }
        const data = (await res.json()) as {
          schedule: AppStateResponse['schedule'];
          scheduleError: string | null;
          logs: AppStateResponse['logs'];
          nextPollAt: string | null;
        };
        if (data.schedule) {
          saveCachedSchedule(data.schedule);
        }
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
      }
    } catch {
      try {
        const directSchedule = await fetchDirectBrowserSchedule();
        setStandaloneMode(true);
        setState((prev) =>
          prev
            ? { ...prev, schedule: directSchedule, scheduleError: null }
            : buildStandaloneFallbackState(directSchedule, null)
        );
        setErrorMessage(null);
      } catch {
        setErrorMessage('Помилка під час оновлення графіка ДТЕК КРЕМ.');
      }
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
    if (standaloneMode) return;
    await fetch('/api/logs', { method: 'DELETE' });
    await fetchAppState();
  }

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    shortLabel: string;
    Icon: typeof CalendarClock;
  }> = [
    { id: 'schedule', label: 'Графік', shortLabel: 'Графік', Icon: CalendarClock },
    { id: 'addresses', label: 'Мої адреси', shortLabel: 'Адреси', Icon: MapPin },
    { id: 'telegram', label: 'Telegram', shortLabel: 'Telegram', Icon: Send },
    { id: 'logs', label: 'Журнал', shortLabel: 'Журнал', Icon: ListChecks },
  ];

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Bar Contract: Zone 1 (Wordmark) — Zone 2 (4 nav links on desktop) — Zone 3 (Install + Refresh) */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="#schedule"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('schedule');
            }}
            className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 font-display"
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

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              disabled={refreshing}
              onClick={handleManualRefresh}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 sm:px-4 py-2 rounded-lg bg-slate-900 dark:bg-amber-500 text-xs font-semibold text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Оновлення...' : 'Оновити'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-3.5 sm:px-6 pt-4 pb-24 md:py-7 space-y-4 sm:space-y-5">
        <OfflineIndicator />

        {/* Compact Workspace Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {!standaloneMode && state && state.addresses.length > 0 ? (
              <select
                aria-label="Активна адреса"
                value={activeAddress?.id ?? ''}
                onChange={(e) => {
                  setSelectedAddressId(e.target.value);
                  setActiveTab('schedule');
                }}
                className="min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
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
            ) : (
              <select
                aria-label="Черга ДТЕК КРЕМ"
                value={effectiveQueue}
                onChange={(e) => handleSelectQueue(e.target.value as QueueId)}
                className="min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                {QUEUE_IDS.map((q) => (
                  <option key={q} value={q}>
                    {formatQueueLabel(q)} (ДТЕК КРЕМ)
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-2">
            {'Notification' in (typeof window !== 'undefined' ? window : {}) && (
              <button
                type="button"
                onClick={handleToggleBrowserAlerts}
                aria-label="Сповіщення в браузері"
                className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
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
                <span className="hidden sm:inline">
                  {browserAlertsEnabled ? 'Сповіщення увімк.' : 'Сповіщення'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label="Перемкнути тему"
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkMode ? 'Світла' : 'Темна'}</span>
            </button>
          </div>
        </div>

        {/* Error notice if schedule fetch failed */}
        {errorMessage && (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3 text-sm text-red-800 dark:text-red-300">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={handleManualRefresh}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-xs font-medium hover:bg-red-100 dark:hover:bg-red-900/40 whitespace-nowrap"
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
            onSelectQueue={handleSelectQueue}
            nowTick={nowTick}
          />
        ) : (
          <>
            {activeTab === 'schedule' && (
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
                onSelectQueue={handleSelectQueue}
                nowTick={nowTick}
              />
            )}

            {activeTab === 'addresses' && state && (
              standaloneMode ? (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Автономний режим PWA
                  </h2>
                  <p>
                    У статичному режимі (наприклад, на GitHub Pages) зміна серверного списку адрес недоступна — обирайте потрібну чергу ДТЕК у перемикачі над графіком, і застосунок запам’ятає її на цьому пристрої.
                  </p>
                </div>
              ) : (
                <AddressManager
                  addresses={state.addresses}
                  onRefreshState={fetchAppState}
                  onSelectAddressForView={(addr) => {
                    setSelectedAddressId(addr.id);
                    setActiveTab('schedule');
                  }}
                />
              )
            )}

            {activeTab === 'telegram' && state && (
              standaloneMode ? (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Telegram-сповіщення працюють через GitHub Actions
                  </h2>
                  <p>
                    У статичному PWA-режимі налаштування токена та секретів керуються у GitHub Repository Settings → Secrets and variables → Actions.
                  </p>
                </div>
              ) : (
                <TelegramSettings
                  telegram={state.telegram}
                  addresses={state.addresses}
                  schedule={state.schedule}
                  activeAddress={activeAddress}
                  onRefreshState={fetchAppState}
                />
              )
            )}

            {activeTab === 'logs' && state && (
              <EventLogPanel logs={state.logs} onClearLogs={handleClearLogs} />
            )}
          </>
        )}
      </main>

      {/* Fixed Bottom Mobile Tab Bar (<10% mobile viewport height, thumb zone) */}
      <nav
        aria-label="Мобільна навігація"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md"
      >
        <div className="grid grid-cols-4 h-16 items-center">
          {navItems.map((item) => {
            const TabIcon = item.Icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <TabIcon className="w-5 h-5" />
                <span className="text-[11px] font-medium tracking-tight whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Quiet footer (hidden on small mobile to preserve screen real estate) */}
      <footer className="hidden md:block border-t border-slate-200 dark:border-slate-800 py-5 mt-8">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>Дані графіків: ДТЕК Київські регіональні електромережі</span>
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
