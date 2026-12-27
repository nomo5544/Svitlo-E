import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  History,
  Moon,
  Sun,
  X,
} from 'lucide-react';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { ScheduleTimeline } from './components/ScheduleTimeline.tsx';
import {
  AppStateResponse,
  DayViewMode,
  DtekScheduleData,
  QUEUE_IDS,
  QueueId,
  ScheduleRegion,
} from './types/outage.ts';
import {
  fetchDirectBrowserSchedule,
  loadCachedSchedule,
  loadHistoricalDay,
  loadPreferredQueue,
  loadPreferredRegion,
  saveCachedSchedule,
  savePreferredQueue,
  savePreferredRegion,
} from './utils/clientScheduleFeed.ts';
import {
  computePowerSnapshot,
  formatMinutesUk,
  formatQueueLabel,
  formatQueueNumber,
  getKyivNowParts,
  getOffsetKyivDateKey,
} from './utils/scheduleMath.ts';

function detectStaticHosting(): boolean {
  if (import.meta.env.VITE_STATIC_PWA === 'true') return true;
  if (typeof window === 'undefined') return false;
  return (
    window.location.hostname.endsWith('.github.io') ||
    window.location.hostname.endsWith('.pages.dev')
  );
}

function resolveQueueForSchedule(
  preferred: QueueId,
  nextSchedule: DtekScheduleData | null
): QueueId {
  const available = nextSchedule?.availableQueues;
  if (available && available.length > 0) {
    if (available.includes(preferred)) return preferred;
    return available[0];
  }
  return preferred;
}

export default function App() {
  const isStaticHosting = detectStaticHosting();
  const [region, setRegion] = useState<ScheduleRegion>(() =>
    loadPreferredRegion()
  );
  const [schedule, setSchedule] = useState<DtekScheduleData | null>(() =>
    loadCachedSchedule(loadPreferredRegion())
  );
  const [standaloneMode, setStandaloneMode] = useState(isStaticHosting);
  const [loading, setLoading] = useState(true);
  const [refreshingToday, setRefreshingToday] = useState(false);
  const [checkingTomorrow, setCheckingTomorrow] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [tomorrowNotice, setTomorrowNotice] = useState<string | null>(null);

  const [selectedQueue, setSelectedQueue] = useState<QueueId>(() => {
    const initialRegion = loadPreferredRegion();
    const cached = loadCachedSchedule(initialRegion);
    return resolveQueueForSchedule(loadPreferredQueue(initialRegion), cached);
  });
  const [dayViewMode, setDayViewMode] = useState<DayViewMode>('today');
  const [historyRevision, setHistoryRevision] = useState(0);
  const [nowTick, setNowTick] = useState<Date>(() => new Date());

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const saved = window.localStorage.getItem('svitlo_theme');
    if (saved === 'dark' || saved === 'light') return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  const activeRegionRef = useRef<ScheduleRegion>(region);
  activeRegionRef.current = region;
  const selectedQueueRef = useRef<QueueId>(selectedQueue);
  selectedQueueRef.current = selectedQueue;

  const lastBrowserAlertKeyRef = useRef<string | null>(null);
  const lastContentHashRef = useRef<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    window.localStorage.setItem('svitlo_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  const applyLoadedSchedule = useCallback(
    (nextSchedule: DtekScheduleData, targetRegion: ScheduleRegion) => {
      if (activeRegionRef.current !== targetRegion) return;
      saveCachedSchedule(nextSchedule, targetRegion);
      setHistoryRevision((prev) => prev + 1);
      setSchedule(nextSchedule);
      setErrorMessage(null);
      const savedForRegion = loadPreferredQueue(targetRegion);
      const resolved = resolveQueueForSchedule(savedForRegion, nextSchedule);
      setSelectedQueue(resolved);
      if (resolved !== savedForRegion) {
        savePreferredQueue(resolved, targetRegion);
      }
    },
    []
  );

  const fetchAppState = useCallback(
    async (
      targetRegion: ScheduleRegion = activeRegionRef.current,
      forceBypassCdn = false
    ) => {
      if (isStaticHosting) {
        setStandaloneMode(true);
        try {
          const directSchedule = await fetchDirectBrowserSchedule(
            targetRegion,
            forceBypassCdn
          );
          applyLoadedSchedule(directSchedule, targetRegion);
        } catch {
          const cached = loadCachedSchedule(targetRegion);
          if (cached) {
            applyLoadedSchedule(cached, targetRegion);
          } else if (activeRegionRef.current === targetRegion) {
            setErrorMessage(
              'Не вдалося завантажити графік. Перевірте з’єднання з мережею.'
            );
          }
        } finally {
          if (activeRegionRef.current === targetRegion) {
            setLoading(false);
          }
        }
        return;
      }

      try {
        const res = await fetch(
          `/api/state?region=${encodeURIComponent(targetRegion)}`,
          { cache: 'no-store', signal: AbortSignal.timeout(12000) }
        );
        const contentType = res.headers.get('content-type') ?? '';
        if (!res.ok || !contentType.includes('application/json')) {
          throw new Error('Backend unavailable');
        }
        const data = (await res.json()) as AppStateResponse;
        setStandaloneMode(false);
        if (activeRegionRef.current !== targetRegion) return;
        if (data.schedule) {
          applyLoadedSchedule(data.schedule, targetRegion);
        }
        setErrorMessage(data.scheduleError);
      } catch {
        setStandaloneMode(true);
        try {
          const directSchedule = await fetchDirectBrowserSchedule(
            targetRegion,
            forceBypassCdn
          );
          applyLoadedSchedule(directSchedule, targetRegion);
        } catch {
          const cached = loadCachedSchedule(targetRegion);
          if (cached) {
            applyLoadedSchedule(cached, targetRegion);
          } else if (activeRegionRef.current === targetRegion) {
            setErrorMessage(
              'Не вдалося завантажити графік. Перевірте з’єднання з мережею.'
            );
          }
        }
      } finally {
        if (activeRegionRef.current === targetRegion) {
          setLoading(false);
        }
      }
    },
    [applyLoadedSchedule, isStaticHosting]
  );

  useEffect(() => {
    void fetchAppState(region, true);
    const stateTimer = setInterval(() => {
      void fetchAppState(activeRegionRef.current, false);
    }, 30_000);
    const clockTimer = setInterval(() => {
      setNowTick(new Date());
    }, 15_000);

    let lastResumeSyncMs = Date.now();
    const syncOnResume = () => {
      if (document.visibilityState === 'hidden') return;
      setNowTick(new Date());
      const now = Date.now();
      if (now - lastResumeSyncMs < 5_000) return;
      lastResumeSyncMs = now;
      void fetchAppState(activeRegionRef.current, true);
    };

    document.addEventListener('visibilitychange', syncOnResume);
    window.addEventListener('focus', syncOnResume);
    window.addEventListener('pageshow', syncOnResume);
    window.addEventListener('online', syncOnResume);

    return () => {
      clearInterval(stateTimer);
      clearInterval(clockTimer);
      document.removeEventListener('visibilitychange', syncOnResume);
      window.removeEventListener('focus', syncOnResume);
      window.removeEventListener('pageshow', syncOnResume);
      window.removeEventListener('online', syncOnResume);
    };
  }, [fetchAppState, region]);

  function handleSelectQueue(queue: QueueId) {
    savePreferredQueue(queue, region);
    setSelectedQueue(queue);
  }

  function handleToggleRegion() {
    const nextRegion: ScheduleRegion =
      region === 'kyiv-city' ? 'kyiv-region' : 'kyiv-city';
    savePreferredRegion(nextRegion);
    activeRegionRef.current = nextRegion;
    setRegion(nextRegion);
    setTomorrowNotice(null);
    setErrorMessage(null);
    if (
      dayViewMode === 'yesterday' &&
      !loadHistoricalDay(nextRegion, getOffsetKyivDateKey(-1, nowTick))
    ) {
      setDayViewMode('today');
    }

    const savedForNext = loadPreferredQueue(nextRegion);
    const cached = loadCachedSchedule(nextRegion);
    if (cached) {
      setSchedule(cached);
      const nextQ = resolveQueueForSchedule(savedForNext, cached);
      setSelectedQueue(nextQ);
      if (nextQ !== savedForNext) {
        savePreferredQueue(nextQ, nextRegion);
      }
      setLoading(false);
    } else {
      setSelectedQueue(savedForNext);
      setSchedule(null);
      setLoading(true);
    }
  }

  // Browser Web Notifications when permission is already granted
  useEffect(() => {
    if (!schedule || typeof window === 'undefined') return;
    if (
      !('Notification' in window) ||
      Notification.permission !== 'granted' ||
      window.localStorage.getItem('svitlo_browser_alerts') === 'off'
    ) {
      return;
    }

    const lead = 30;
    const snap = computePowerSnapshot(schedule.days, selectedQueue, nowTick);
    const kyiv = getKyivNowParts(nowTick);

    if (
      snap.nextTransitionKind === 'to_off' &&
      snap.nextTransitionAtTime &&
      snap.nextTransitionInMinutes !== null &&
      snap.nextTransitionInMinutes <= lead
    ) {
      const key = `browser-warn:${region}:${selectedQueue}:${kyiv.dateKey}:${snap.nextTransitionAtTime}`;
      if (lastBrowserAlertKeyRef.current !== key) {
        lastBrowserAlertKeyRef.current = key;
        new Notification(
          `Вимкнення світла через ${formatMinutesUk(snap.nextTransitionInMinutes)}`,
          {
            body: `За графіком (${formatQueueLabel(selectedQueue)}) вимкнення о ${snap.nextTransitionAtTime}.`,
          }
        );
      }
    }

    if (
      lastContentHashRef.current &&
      schedule.contentHash !== lastContentHashRef.current
    ) {
      new Notification('Оновлено графік відключень', {
        body: `Перевірте актуальний розклад для ${formatQueueLabel(selectedQueue)}.`,
      });
    }
    lastContentHashRef.current = schedule.contentHash;
  }, [schedule, region, selectedQueue, nowTick]);

  async function fetchFreshScheduleData(
    targetRegion: ScheduleRegion = region
  ): Promise<DtekScheduleData | null> {
    if (standaloneMode) {
      const directSchedule = await fetchDirectBrowserSchedule(targetRegion, true);
      applyLoadedSchedule(directSchedule, targetRegion);
      return directSchedule;
    }

    try {
      const res = await fetch(
        `/api/schedule/refresh?region=${encodeURIComponent(targetRegion)}`,
        {
          method: 'POST',
          cache: 'no-store',
          signal: AbortSignal.timeout(10000),
        }
      );
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        throw new Error('Backend unavailable');
      }
      const data = (await res.json()) as {
        schedule: DtekScheduleData | null;
        scheduleError: string | null;
      };
      if (data.schedule) {
        applyLoadedSchedule(data.schedule, targetRegion);
      }
      if (activeRegionRef.current === targetRegion) {
        setErrorMessage(data.scheduleError);
      }
      return data.schedule ?? schedule;
    } catch {
      const directSchedule = await fetchDirectBrowserSchedule(targetRegion, true);
      setStandaloneMode(true);
      applyLoadedSchedule(directSchedule, targetRegion);
      return directSchedule;
    }
  }

  function hasPublishedTomorrow(
    nextSchedule: DtekScheduleData | null,
    queue: QueueId
  ): boolean {
    if (!nextSchedule?.days?.length) return false;
    const kyivTodayKey = getKyivNowParts().dateKey;
    const tomorrowDay = nextSchedule.days.find(
      (d) => d.dateKey > kyivTodayKey || d.isTomorrow
    );
    if (!tomorrowDay) return false;
    const resolvedQ = resolveQueueForSchedule(queue, nextSchedule);
    return Object.keys(tomorrowDay.queues?.[resolvedQ] ?? {}).length > 0;
  }

  const yesterdayDateKey = useMemo(
    () => getOffsetKyivDateKey(-1, nowTick),
    [nowTick]
  );

  const yesterdayDay = useMemo(() => {
    const fromSchedule = schedule?.days.find((d) => d.dateKey === yesterdayDateKey);
    if (
      fromSchedule &&
      Object.values(fromSchedule.queues ?? {}).some(
        (hoursMap) => hoursMap && Object.keys(hoursMap).length > 0
      )
    ) {
      return { ...fromSchedule, isToday: false, isTomorrow: false };
    }
    return loadHistoricalDay(region, yesterdayDateKey);
    // historyRevision refreshes memo immediately after saveCachedSchedule archives days
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedule, region, yesterdayDateKey, historyRevision]);

  function handleSelectYesterday() {
    if (yesterdayDay) {
      setDayViewMode('yesterday');
      setTomorrowNotice(null);
    } else {
      setDayViewMode('today');
      setTomorrowNotice('Графік за вчора ще не збережено.');
    }
  }

  async function handleSelectToday() {
    setDayViewMode('today');
    setTomorrowNotice(null);
    setRefreshingToday(true);
    try {
      await fetchFreshScheduleData(region);
    } catch {
      if (!schedule) {
        setErrorMessage('Помилка під час оновлення графіка.');
      }
    } finally {
      setRefreshingToday(false);
    }
  }

  async function handleSelectTomorrow() {
    setCheckingTomorrow(true);
    setTomorrowNotice(null);
    const targetRegion = region;
    try {
      const fresh = await fetchFreshScheduleData(targetRegion);
      if (activeRegionRef.current !== targetRegion) return;
      if (hasPublishedTomorrow(fresh, selectedQueueRef.current)) {
        setDayViewMode('tomorrow');
        setTomorrowNotice(null);
      } else {
        setDayViewMode('today');
        setTomorrowNotice('Графік на завтра ще не опубліковано.');
      }
    } catch {
      if (activeRegionRef.current !== targetRegion) return;
      if (hasPublishedTomorrow(schedule, selectedQueueRef.current)) {
        setDayViewMode('tomorrow');
      } else {
        setDayViewMode('today');
        setTomorrowNotice('Не вдалося перевірити графік на завтра.');
      }
    } finally {
      setCheckingTomorrow(false);
    }
  }

  const queueOptions: QueueId[] = useMemo(() => {
    if (schedule?.availableQueues && schedule.availableQueues.length > 0) {
      return schedule.availableQueues;
    }
    return [...QUEUE_IDS];
  }, [schedule?.availableQueues]);

  return (
    <div className="min-h-screen flex flex-col">
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-3 sm:px-6 py-2.5 sm:py-5 space-y-2.5 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 empty:hidden">
          <OfflineIndicator />
          <PWAInstallButton />
        </div>

        {/* Single-row top controls: Fixed-width Region + Shared Compact Queue + Yesterday + Today + Tomorrow + Theme icon */}
        <div className="flex items-center justify-between gap-1 sm:gap-2 h-[34px] sm:h-[38px]">
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleRegion}
              title="Перемкнути Київ / Київська область"
              className="inline-grid place-items-center h-[34px] sm:h-[38px] px-1.5 sm:px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] sm:text-xs font-semibold text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 transition-colors"
            >
              <span aria-hidden="true" className="col-start-1 row-start-1 invisible">
                Область
              </span>
              <span className="col-start-1 row-start-1">
                {region === 'kyiv-city' ? 'Київ' : 'Область'}
              </span>
            </button>

            <select
              aria-label="Черга"
              value={
                queueOptions.includes(selectedQueue)
                  ? selectedQueue
                  : queueOptions[0]
              }
              onChange={(e) => handleSelectQueue(e.target.value)}
              className="w-[52px] sm:w-[64px] shrink-0 h-[34px] sm:h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1 sm:px-2 text-[11px] sm:text-xs font-semibold text-slate-900 dark:text-slate-100 font-mono-tabular focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              {queueOptions.map((q) => (
                <option key={q} value={q}>
                  {formatQueueNumber(q)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleSelectYesterday}
              aria-pressed={dayViewMode === 'yesterday'}
              title="Показати збережений графік за вчора"
              className={`inline-flex items-center gap-1 sm:gap-1.5 min-h-[34px] sm:min-h-[38px] px-1.5 sm:px-3 py-1 rounded-xl border text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                dayViewMode === 'yesterday'
                  ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:border-amber-400 dark:bg-amber-400/20 dark:text-amber-300'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <History className="hidden sm:block w-3.5 h-3.5 shrink-0" />
              <span>Вчора</span>
            </button>

            <button
              type="button"
              disabled={refreshingToday}
              onClick={handleSelectToday}
              aria-pressed={dayViewMode === 'today'}
              title="Показати та оновити графік на сьогодні"
              className={`inline-flex items-center gap-1 sm:gap-1.5 min-h-[34px] sm:min-h-[38px] px-1.5 sm:px-3 py-1 rounded-xl border text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                dayViewMode === 'today'
                  ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:border-amber-400 dark:bg-amber-400/20 dark:text-amber-300'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Calendar
                className={`hidden sm:block w-3.5 h-3.5 shrink-0 ${refreshingToday ? 'animate-pulse' : ''}`}
              />
              <span>Сьогодні</span>
            </button>

            <button
              type="button"
              disabled={checkingTomorrow}
              onClick={handleSelectTomorrow}
              aria-pressed={dayViewMode === 'tomorrow'}
              title="Перевірити та показати графік на завтра"
              className={`inline-flex items-center gap-1 sm:gap-1.5 min-h-[34px] sm:min-h-[38px] px-1.5 sm:px-3 py-1 rounded-xl border text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                dayViewMode === 'tomorrow'
                  ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:border-amber-400 dark:bg-amber-400/20 dark:text-amber-300'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <CalendarDays
                className={`hidden sm:block w-3.5 h-3.5 shrink-0 ${checkingTomorrow ? 'animate-pulse' : ''}`}
              />
              <span>Завтра</span>
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Світла тема' : 'Темна тема'}
              title={darkMode ? 'Світла тема' : 'Темна тема'}
              className="inline-flex items-center justify-center w-[32px] h-[34px] sm:w-[38px] sm:h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0 transition-colors"
            >
              {darkMode ? (
                <Sun className="w-4 h-4 shrink-0" />
              ) : (
                <Moon className="w-4 h-4 shrink-0" />
              )}
            </button>
          </div>
        </div>

        {tomorrowNotice && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/90 dark:bg-amber-950/30 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-300">
            <span>{tomorrowNotice}</span>
            <button
              type="button"
              aria-label="Закрити повідомлення"
              onClick={() => setTomorrowNotice(null)}
              className="p-0.5 rounded hover:bg-amber-200/60 dark:hover:bg-amber-900/40 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Error notice if schedule fetch failed */}
        {errorMessage && (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 p-3 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-red-800 dark:text-red-300">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={handleSelectToday}
              className="min-h-[34px] px-3 py-1 rounded-lg border border-red-300 dark:border-red-800 text-xs font-medium hover:bg-red-100 dark:hover:bg-red-900/40 whitespace-nowrap"
            >
              Спробувати ще раз
            </button>
          </div>
        )}

        {/* Single-Page Compact Schedule */}
        <ScheduleTimeline
          schedule={loading && !schedule ? null : schedule}
          yesterdayDay={yesterdayDay}
          region={region}
          selectedQueue={selectedQueue}
          dayViewMode={dayViewMode}
          onSelectQueue={handleSelectQueue}
          nowTick={nowTick}
        />
      </main>
    </div>
  );
}
