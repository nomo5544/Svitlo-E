import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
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

type AppSection = 'schedule' | 'addresses' | 'telegram' | 'logs';

function parseSectionFromLocation(): AppSection {
  if (typeof window === 'undefined') return 'schedule';
  const hash = window.location.hash.replace(/^#/, '').toLowerCase();
  const params = new URLSearchParams(window.location.search);
  const manageParam = params.get('manage')?.toLowerCase();

  const target = hash || manageParam || '';
  if (target === 'addresses') return 'addresses';
  if (target === 'telegram' || target === 'manage' || target === '1') {
    return 'telegram';
  }
  if (target === 'logs') return 'logs';
  return 'schedule';
}

function detectStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as { standalone?: boolean }).standalone
  );
}

function detectStaticHosting(): boolean {
  if (import.meta.env.VITE_STATIC_PWA === 'true') return true;
  if (typeof window === 'undefined') return false;
  return (
    window.location.hostname.endsWith('.github.io') ||
    window.location.hostname.endsWith('.pages.dev')
  );
}

export default function App() {
  const isStaticHosting = detectStaticHosting();
  const [activeSection, setActiveSection] = useState<AppSection>(() =>
    parseSectionFromLocation()
  );
  const [isInstalledPwa, setIsInstalledPwa] = useState<boolean>(() =>
    detectStandalonePwa()
  );
  const [state, setState] = useState<AppStateResponse | null>(null);
  const [standaloneMode, setStandaloneMode] = useState(isStaticHosting);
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

  const lastBrowserAlertKeyRef = useRef<string | null>(null);
  const lastContentHashRef = useRef<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    window.localStorage.setItem('svitlo_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia?.('(display-mode: standalone)');
    const onDisplayChange = () => setIsInstalledPwa(detectStandalonePwa());
    const onHashChange = () => setActiveSection(parseSectionFromLocation());

    mq?.addEventListener?.('change', onDisplayChange);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      mq?.removeEventListener?.('change', onDisplayChange);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  const navigateSection = useCallback((section: AppSection) => {
    setActiveSection(section);
    if (typeof window !== 'undefined') {
      const nextHash = section === 'schedule' ? '' : `#${section}`;
      if (window.location.hash !== nextHash) {
        window.history.replaceState(
          null,
          '',
          nextHash || `${window.location.pathname}${window.location.search}`
        );
      }
    }
  }, []);

  const fetchAppState = useCallback(async () => {
    if (isStaticHosting) {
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
      } finally {
        setLoading(false);
      }
      return;
    }

    try {
      const res = await fetch('/api/state', { signal: AbortSignal.timeout(12000) });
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
      // Static / GitHub Pages / Offline fallback: fetch direct feed or use cached schedule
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
  }, [isStaticHosting]);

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

  // Browser Web Notifications when permission is already granted
  useEffect(() => {
    if (!state?.schedule || typeof window === 'undefined') return;
    if (
      !('Notification' in window) ||
      Notification.permission !== 'granted' ||
      window.localStorage.getItem('svitlo_browser_alerts') === 'off'
    ) {
      return;
    }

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
            body: `За графіком (${formatQueueLabel(effectiveQueue)}) вимкнення о ${snap.nextTransitionAtTime}.`,
          }
        );
      }
    }

    if (
      lastContentHashRef.current &&
      state.schedule.contentHash !== lastContentHashRef.current
    ) {
      new Notification('Оновлено графік відключень', {
        body: `Перевірте актуальний розклад для ${
          activeAddress?.label ?? formatQueueLabel(effectiveQueue)
        }.`,
      });
    }
    lastContentHashRef.current = state.schedule.contentHash;
  }, [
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
        setErrorMessage('Помилка під час оновлення графіка.');
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function handleClearLogs() {
    if (standaloneMode) return;
    await fetch('/api/logs', { method: 'DELETE' });
    await fetchAppState();
  }

  // Show management entry points in regular browser view; automatically hidden inside installed PWA
  const showManagementLinks = !isInstalledPwa;

  const managementTabs: Array<{
    id: Exclude<AppSection, 'schedule'>;
    label: string;
    Icon: typeof MapPin;
  }> = [
    { id: 'addresses', label: 'Мої адреси', Icon: MapPin },
    { id: 'telegram', label: 'Telegram', Icon: Send },
    { id: 'logs', label: 'Журнал', Icon: ListChecks },
  ];

  return (
    <div className="min-h-screen flex flex-col">
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-3 sm:px-6 py-2.5 sm:py-5 space-y-2.5 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 empty:hidden">
          <OfflineIndicator />
          {activeSection === 'schedule' && <PWAInstallButton />}
        </div>

        {activeSection === 'schedule' ? (
          <>
            {/* Single-row top controls: Queue + Refresh + Theme */}
            <div className="flex items-center justify-between gap-2">
              {state && state.addresses.length > 0 ? (
                <>
                  {/* Mobile: queue only (no Дім / address) */}
                  <select
                    aria-label="Черга"
                    value={effectiveQueue}
                    onChange={(e) => handleSelectQueue(e.target.value as QueueId)}
                    className="md:hidden min-w-0 flex-1 min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    {QUEUE_IDS.map((q) => (
                      <option key={q} value={q}>
                        {formatQueueLabel(q)}
                      </option>
                    ))}
                  </select>

                  {/* Desktop: saved addresses + queue */}
                  <select
                    aria-label="Черга або адреса"
                    value={activeAddress?.id ?? ''}
                    onChange={(e) => setSelectedAddressId(e.target.value)}
                    className="hidden md:block min-w-0 min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500 truncate"
                  >
                    {state.addresses.map((addr) => (
                      <option key={addr.id} value={addr.id}>
                        {addr.label} ({formatQueueLabel(addr.queue)})
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <select
                  aria-label="Черга"
                  value={effectiveQueue}
                  onChange={(e) => handleSelectQueue(e.target.value as QueueId)}
                  className="min-w-0 flex-1 md:flex-initial min-h-[38px] sm:min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs sm:text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  {QUEUE_IDS.map((q) => (
                    <option key={q} value={q}>
                      {formatQueueLabel(q)}
                    </option>
                  ))}
                </select>
              )}

              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={handleManualRefresh}
                  className="inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-xl bg-slate-900 dark:bg-amber-500 text-xs font-semibold text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 shrink-0 ${refreshing ? 'animate-spin' : ''}`}
                  />
                  <span>{refreshing ? 'Оновлення...' : 'Оновити'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setDarkMode((prev) => !prev)}
                  aria-label="Перемкнути тему"
                  className="inline-flex items-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  {darkMode ? (
                    <Sun className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="hidden min-[360px]:inline">
                    {darkMode ? 'Світла' : 'Темна'}
                  </span>
                </button>
              </div>
            </div>

            {/* Browser-only Management Access (hidden in installed PWA) */}
            {showManagementLinks && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 px-3 py-1.5">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Керування:
                </span>
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  {managementTabs.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => navigateSection(id)}
                      className="inline-flex items-center gap-1.5 min-h-[32px] sm:min-h-[36px] px-2.5 sm:px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Error notice if schedule fetch failed */}
            {errorMessage && (
              <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 p-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-red-800 dark:text-red-300">
                <span>{errorMessage}</span>
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  className="min-h-[34px] px-3 py-1 rounded-lg border border-red-300 dark:border-red-800 text-xs font-medium hover:bg-red-100 dark:hover:bg-red-900/40 whitespace-nowrap"
                >
                  Спробувати ще раз
                </button>
              </div>
            )}

            {/* Single-Page Compact Schedule */}
            <ScheduleTimeline
              schedule={loading && !state ? null : (state?.schedule ?? null)}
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
          </>
        ) : (
          /* Management View (Addresses, Telegram, Logs) */
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigateSection('schedule')}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                  <span>До графіка</span>
                </button>

                <div className="flex items-center gap-1.5">
                  {managementTabs.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => navigateSection(id)}
                      className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                        activeSection === id
                          ? 'bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950'
                          : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setDarkMode((prev) => !prev)}
                aria-label="Перемкнути тему"
                className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                {darkMode ? (
                  <Sun className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Moon className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{darkMode ? 'Світла' : 'Темна'}</span>
              </button>
            </div>

            {activeSection === 'addresses' && state && (
              <AddressManager
                addresses={state.addresses}
                standaloneMode={standaloneMode}
                onRefreshState={fetchAppState}
                onSelectAddressForView={(addr) => {
                  setSelectedAddressId(addr.id);
                  navigateSection('schedule');
                }}
              />
            )}

            {activeSection === 'telegram' && (
              standaloneMode || !state ? (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Налаштування Telegram-бота
                  </h2>
                  <p>
                    На статичному хостингу (GitHub Pages) немає серверного API для збереження токена бота. Для налаштування Telegram у вебпанелі відкрийте вебверсію AI Studio або задайте змінні у GitHub Repository Settings → Secrets and variables → Actions (<code className="font-mono-tabular text-xs">TELEGRAM_BOT_TOKEN</code>, <code className="font-mono-tabular text-xs">TELEGRAM_CHAT_IDS</code>, <code className="font-mono-tabular text-xs">DTEK_QUEUE</code>).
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

            {activeSection === 'logs' && (
              standaloneMode || !state ? (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Журнал доступний у серверній версії
                  </h2>
                  <p>
                    Журнал синхронізації та надісланих повідомлень ведеться сервером і доступний у вебверсії AI Studio або в розділі GitHub Actions → DTEK Outage Telegram Alerts.
                  </p>
                </div>
              ) : (
                <EventLogPanel logs={state.logs} onClearLogs={handleClearLogs} />
              )
            )}
          </div>
        )}
      </main>
    </div>
  );
}
