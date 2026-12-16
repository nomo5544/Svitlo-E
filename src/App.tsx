import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  Moon,
  Sun,
  X,
} from 'lucide-react';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { ScheduleTimeline } from './components/ScheduleTimeline.tsx';
import {
  AppStateResponse,
  DtekScheduleData,
  QUEUE_IDS,
  QueueId,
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
  const [schedule, setSchedule] = useState<DtekScheduleData | null>(() =>
    loadCachedSchedule()
  );
  const [standaloneMode, setStandaloneMode] = useState(isStaticHosting);
  const [loading, setLoading] = useState(true);
  const [refreshingToday, setRefreshingToday] = useState(false);
  const [checkingTomorrow, setCheckingTomorrow] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [tomorrowNotice, setTomorrowNotice] = useState<string | null>(null);

  const [selectedQueue, setSelectedQueue] = useState<QueueId>(() =>
    loadPreferredQueue()
  );
  const [dayViewMode, setDayViewMode] = useState<'today' | 'tomorrow'>('today');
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

  const fetchAppState = useCallback(async () => {
    if (isStaticHosting) {
      setStandaloneMode(true);
      try {
        const directSchedule = await fetchDirectBrowserSchedule();
        setSchedule(directSchedule);
        setErrorMessage(null);
      } catch {
        const cached = loadCachedSchedule();
        if (cached) {
          setSchedule(cached);
          setErrorMessage(null);
        } else {
          setErrorMessage(
            'Не вдалося завантажити графік. Перевірте з’єднання з мережею.'
          );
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
      if (data.schedule) {
        setSchedule(data.schedule);
        saveCachedSchedule(data.schedule);
      }
      setErrorMessage(data.scheduleError);
    } catch {
      setStandaloneMode(true);
      try {
        const directSchedule = await fetchDirectBrowserSchedule();
        setSchedule(directSchedule);
        setErrorMessage(null);
      } catch {
        const cached = loadCachedSchedule();
        if (cached) {
          setSchedule(cached);
          setErrorMessage(null);
        } else {
          const fallback = buildStandaloneFallbackState(
            null,
            'Не вдалося завантажити графік.'
          );
          setSchedule(fallback.schedule);
          setErrorMessage(
            'Не вдалося завантажити графік. Перевірте з’єднання з мережею.'
          );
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

  function handleSelectQueue(queue: QueueId) {
    savePreferredQueue(queue);
    setSelectedQueue(queue);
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
      const key = `browser-warn:${selectedQueue}:${kyiv.dateKey}:${snap.nextTransitionAtTime}`;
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
  }, [schedule, selectedQueue, nowTick]);

  async function fetchFreshScheduleData(): Promise<DtekScheduleData | null> {
    if (standaloneMode) {
      const directSchedule = await fetchDirectBrowserSchedule();
      setSchedule(directSchedule);
      setErrorMessage(null);
      return directSchedule;
    }

    try {
      const res = await fetch('/api/schedule/refresh', {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
      });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        throw new Error('Backend unavailable');
      }
      const data = (await res.json()) as {
        schedule: DtekScheduleData | null;
        scheduleError: string | null;
      };
      if (data.schedule) {
        saveCachedSchedule(data.schedule);
        setSchedule(data.schedule);
      }
      setErrorMessage(data.scheduleError);
      return data.schedule ?? schedule;
    } catch {
      const directSchedule = await fetchDirectBrowserSchedule();
      setStandaloneMode(true);
      setSchedule(directSchedule);
      setErrorMessage(null);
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
    return Object.keys(tomorrowDay.queues?.[queue] ?? {}).length > 0;
  }

  async function handleSelectToday() {
    setDayViewMode('today');
    setTomorrowNotice(null);
    setRefreshingToday(true);
    try {
      await fetchFreshScheduleData();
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
    try {
      const fresh = await fetchFreshScheduleData();
      if (hasPublishedTomorrow(fresh, selectedQueue)) {
        setDayViewMode('tomorrow');
        setTomorrowNotice(null);
      } else {
        setDayViewMode('today');
        setTomorrowNotice('Графік на завтра ще не опубліковано.');
      }
    } catch {
      if (hasPublishedTomorrow(schedule, selectedQueue)) {
        setDayViewMode('tomorrow');
      } else {
        setDayViewMode('today');
        setTomorrowNotice('Не вдалося перевірити графік на завтра.');
      }
    } finally {
      setCheckingTomorrow(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-3 sm:px-6 py-2.5 sm:py-5 space-y-2.5 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 empty:hidden">
          <OfflineIndicator />
          <PWAInstallButton />
        </div>

        {/* Single-row top controls: Compact Queue + Today + Tomorrow + Theme */}
        <div className="flex items-center justify-between gap-1.5 sm:gap-2">
          <select
            aria-label="Черга"
            value={selectedQueue}
            onChange={(e) => handleSelectQueue(e.target.value as QueueId)}
            className="w-auto shrink-0 min-h-[34px] sm:min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 sm:px-2.5 py-1 text-[11px] sm:text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
          >
            {QUEUE_IDS.map((q) => (
              <option key={q} value={q}>
                {formatQueueLabel(q)}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <button
              type="button"
              disabled={refreshingToday}
              onClick={handleSelectToday}
              aria-pressed={dayViewMode === 'today'}
              title="Показати та оновити графік на сьогодні"
              className={`inline-flex items-center gap-1 sm:gap-1.5 min-h-[34px] sm:min-h-[38px] px-2 sm:px-3 py-1 rounded-xl border text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                dayViewMode === 'today'
                  ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:border-amber-400 dark:bg-amber-400/20 dark:text-amber-300'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Calendar
                className={`w-3.5 h-3.5 shrink-0 ${refreshingToday ? 'animate-pulse' : ''}`}
              />
              <span>Сьогодні</span>
            </button>

            <button
              type="button"
              disabled={checkingTomorrow}
              onClick={handleSelectTomorrow}
              aria-pressed={dayViewMode === 'tomorrow'}
              title="Перевірити та показати графік на завтра"
              className={`inline-flex items-center gap-1 sm:gap-1.5 min-h-[34px] sm:min-h-[38px] px-2 sm:px-3 py-1 rounded-xl border text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                dayViewMode === 'tomorrow'
                  ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:border-amber-400 dark:bg-amber-400/20 dark:text-amber-300'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <CalendarDays
                className={`w-3.5 h-3.5 shrink-0 ${checkingTomorrow ? 'animate-pulse' : ''}`}
              />
              <span>{checkingTomorrow ? 'Перевірка...' : 'Завтра'}</span>
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label="Перемкнути тему"
              className="inline-flex items-center gap-1 sm:gap-1.5 min-h-[34px] sm:min-h-[38px] px-2 sm:px-3 py-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] sm:text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              {darkMode ? (
                <Sun className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Moon className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{darkMode ? 'Світла' : 'Темна'}</span>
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
          selectedQueue={selectedQueue}
          dayViewMode={dayViewMode}
          onSelectQueue={handleSelectQueue}
          nowTick={nowTick}
        />
      </main>
    </div>
  );
}
