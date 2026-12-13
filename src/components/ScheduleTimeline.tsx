import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ZapOff,
} from 'lucide-react';
import {
  DayQueueSchedule,
  DtekScheduleData,
  HalfHourPowerState,
  QUEUE_IDS,
  QueueId,
} from '../types/outage.ts';
import {
  computePowerSnapshot,
  expandDayQueueTo48Slots,
  extractOutageReasonLabel,
  extractOutageWindows,
  extractPowerOnWindows,
  formatMinutesUk,
  formatQueueLabel,
  getKyivNowParts,
  slotIndexToTimeLabel,
  summarizeDayHours,
} from '../utils/scheduleMath.ts';

interface ScheduleTimelineProps {
  schedule: DtekScheduleData | null;
  selectedQueue: QueueId;
  activeAddressTitle: string | null;
  activeAddressDetails: string | null;
  onSelectQueue: (queue: QueueId) => void;
  nowTick: Date;
}

type IntervalViewMode = 'off' | 'on';

function getStripSlotClass(state: HalfHourPowerState, isCurrent: boolean): string {
  if (state === 'off') {
    return isCurrent
      ? 'bg-red-600 dark:bg-red-500 ring-2 ring-slate-950 dark:ring-white z-10'
      : 'bg-red-600 dark:bg-red-500';
  }
  if (state === 'maybe') {
    return isCurrent
      ? 'bg-amber-400 dark:bg-amber-400 ring-2 ring-slate-950 dark:ring-white z-10'
      : 'bg-amber-400 dark:bg-amber-400';
  }
  return isCurrent
    ? 'bg-emerald-500/45 dark:bg-emerald-500/50 ring-2 ring-slate-950 dark:ring-white z-10'
    : 'bg-emerald-500/20 dark:bg-emerald-500/25';
}

function getSlotLabel(state: HalfHourPowerState): string {
  if (state === 'off') return 'Світло відсутнє';
  if (state === 'maybe') return 'Можливе відключення';
  return 'Світло є';
}

function DayCompactSchedule({
  day,
  queue,
  kyivDateKey,
  kyivSlotIndex,
  kyivTimeLabel,
  intervalMode,
  onChangeIntervalMode,
}: {
  day: DayQueueSchedule;
  queue: QueueId;
  kyivDateKey: string;
  kyivSlotIndex: number;
  kyivTimeLabel: string;
  intervalMode: IntervalViewMode;
  onChangeIntervalMode: (mode: IntervalViewMode) => void;
}) {
  const slots = useMemo(
    () => expandDayQueueTo48Slots(day.queues?.[queue]),
    [day.queues, queue]
  );
  const offWindows = useMemo(() => extractOutageWindows(day, queue), [day, queue]);
  const onWindows = useMemo(() => extractPowerOnWindows(day, queue), [day, queue]);
  const summary = useMemo(() => summarizeDayHours(day, queue), [day, queue]);
  const isCurrentDay = day.dateKey === kyivDateKey;

  const [inspectedHour, setInspectedHour] = useState<number | null>(null);

  const activeHour =
    inspectedHour !== null
      ? inspectedHour
      : isCurrentDay
        ? Math.floor(kyivSlotIndex / 2)
        : null;

  const inspectedS1 = activeHour !== null ? slots[activeHour * 2] : null;
  const inspectedS2 = activeHour !== null ? slots[activeHour * 2 + 1] : null;

  const visibleIntervals =
    intervalMode === 'off'
      ? offWindows.map((w) => ({
          startSlot: w.startSlot,
          endSlot: w.endSlot,
          startTime: w.startTime,
          endTime: w.endTime,
          durationMinutes: w.durationMinutes,
          kind: w.kind as 'off' | 'maybe',
        }))
      : onWindows.map((w) => ({
          startSlot: w.startSlot,
          endSlot: w.endSlot,
          startTime: w.startTime,
          endTime: w.endTime,
          durationMinutes: w.durationMinutes,
          kind: 'on' as const,
        }));

  const currentHourIndex = Math.floor(kyivSlotIndex / 2);

  return (
    <div className="space-y-5">
      {/* Summary Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {day.isToday ? 'Сьогодні' : day.isTomorrow ? 'Завтра' : day.dateLabel}
          <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
            {day.dateLabel}
          </span>
        </div>
        <div className="flex items-center gap-2.5 text-xs font-mono-tabular text-slate-600 dark:text-slate-400">
          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
            Є: {summary.onHours} год
          </span>
          <span aria-hidden="true">·</span>
          <span className="text-red-700 dark:text-red-400 font-medium">
            Немає: {summary.offHours} год
          </span>
          {summary.maybeHours > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 dark:text-amber-400">
                Можл.: {summary.maybeHours} год
              </span>
            </>
          )}
        </div>
      </div>

      {/* Visual 24-Hour Strip with Hourly Divisions & Active Time Marker */}
      <div className="space-y-2">
        {/* Top marker indicator row aligned to 24 hours */}
        <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] items-end h-5">
          {Array.from({ length: 24 }, (_, hour) => {
            const isCurHour = isCurrentDay && currentHourIndex === hour;
            const isSecondHalf = isCurHour && kyivSlotIndex % 2 === 1;
            return (
              <div
                key={hour}
                className="relative flex flex-col items-center justify-end h-full"
              >
                {isCurHour && (
                  <div
                    className={`flex flex-col items-center ${
                      isSecondHalf ? 'translate-x-1/4' : '-translate-x-1/4'
                    }`}
                  >
                    <span className="text-[10px] font-mono-tabular font-bold text-slate-950 dark:text-white leading-none whitespace-nowrap">
                      {kyivTimeLabel}
                    </span>
                    <span
                      aria-hidden="true"
                      className="mt-0.5 w-0 h-0 border-l-[4px] border-r-[4px] border-t-[5px] border-l-transparent border-r-transparent border-t-slate-950 dark:border-t-white"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 24-hour segmented bar (48 half-hour slots with crisp hourly dividers) */}
        <div
          className="grid grid-cols-[repeat(24,minmax(0,1fr))] rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-950"
          role="group"
          aria-label="Візуальна смужка графіка по годинах"
        >
          {Array.from({ length: 24 }, (_, hour) => {
            const s1Idx = hour * 2;
            const s2Idx = hour * 2 + 1;
            const s1 = slots[s1Idx];
            const s2 = slots[s2Idx];
            const isCur1 = isCurrentDay && kyivSlotIndex === s1Idx;
            const isCur2 = isCurrentDay && kyivSlotIndex === s2Idx;
            const isInspected = activeHour === hour;
            const hLabel = String(hour).padStart(2, '0');

            return (
              <button
                key={hour}
                type="button"
                onClick={() =>
                  setInspectedHour((prev) => (prev === hour ? null : hour))
                }
                aria-label={`${hLabel}:00–${String(hour + 1).padStart(2, '0')}:00`}
                className={`relative h-12 flex border-r last:border-r-0 border-slate-300/80 dark:border-slate-700/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  isInspected
                    ? 'ring-2 ring-inset ring-slate-900/70 dark:ring-white/80'
                    : ''
                }`}
              >
                <span
                  className={`relative flex-1 h-full transition-colors ${getStripSlotClass(
                    s1,
                    isCur1
                  )}`}
                >
                  {isCur1 && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-0.5 bg-slate-950 dark:bg-white"
                    />
                  )}
                </span>
                <span
                  className={`relative flex-1 h-full border-l border-slate-900/10 dark:border-white/10 transition-colors ${getStripSlotClass(
                    s2,
                    isCur2
                  )}`}
                >
                  {isCur2 && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-0.5 bg-slate-950 dark:bg-white"
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {/* Hour scale ticks */}
        <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400 px-0.5">
          <span>00</span>
          <span>03</span>
          <span>06</span>
          <span>09</span>
          <span>12</span>
          <span>15</span>
          <span>18</span>
          <span>21</span>
          <span>24</span>
        </div>

        {/* Active / Tapped Hour Readout */}
        {activeHour !== null && inspectedS1 && inspectedS2 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-600 dark:text-slate-300">
            <div className="font-mono-tabular font-medium text-slate-900 dark:text-slate-100">
              {String(activeHour).padStart(2, '0')}:00–
              {String(activeHour + 1).padStart(2, '0')}:00
              {isCurrentDay && activeHour === currentHourIndex && (
                <span className="ml-2 text-amber-700 dark:text-amber-400">
                  · Поточна година
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
              {inspectedS1 === inspectedS2 ? (
                <span
                  className={
                    inspectedS1 === 'off'
                      ? 'text-red-700 dark:text-red-400 font-medium'
                      : inspectedS1 === 'maybe'
                        ? 'text-amber-700 dark:text-amber-400 font-medium'
                        : 'text-emerald-700 dark:text-emerald-400 font-medium'
                  }
                >
                  {getSlotLabel(inspectedS1)}
                </span>
              ) : (
                <>
                  <span>
                    :00–:30 {inspectedS1 === 'off' ? 'немає' : inspectedS1 === 'maybe' ? 'можл.' : 'є'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    :30–:00 {inspectedS2 === 'off' ? 'немає' : inspectedS2 === 'maybe' ? 'можл.' : 'є'}
                  </span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Short Intervals Section with Two Views: Outage Hours OR Power-On Hours */}
      <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Короткий список проміжків
          </div>

          {/* Two-view segmented control */}
          <div
            role="tablist"
            aria-label="Режим відображення інтервалів"
            className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
          >
            <button
              type="button"
              role="tab"
              aria-selected={intervalMode === 'off'}
              onClick={() => onChangeIntervalMode('off')}
              className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                intervalMode === 'off'
                  ? 'bg-white dark:bg-slate-800 text-red-700 dark:text-red-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Години відключень
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={intervalMode === 'on'}
              onClick={() => onChangeIntervalMode('on')}
              className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                intervalMode === 'on'
                  ? 'bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Години включень
            </button>
          </div>
        </div>

        {visibleIntervals.length === 0 ? (
          <div className="py-4 text-sm text-slate-600 dark:text-slate-400">
            {intervalMode === 'off'
              ? 'Відключень на цю добу не заплановано.'
              : 'Годин зі світлом на цю добу не заплановано.'}
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {visibleIntervals.map((item) => {
              const isActive =
                isCurrentDay &&
                item.startSlot <= kyivSlotIndex &&
                item.endSlot > kyivSlotIndex;
              const isPast = isCurrentDay && item.endSlot <= kyivSlotIndex;

              return (
                <li
                  key={`${item.startSlot}-${item.endSlot}-${item.kind}`}
                  className={`py-3 flex items-center justify-between gap-4 ${
                    isPast ? 'opacity-55' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      aria-hidden="true"
                      className={`w-2.5 h-2.5 rounded-xs shrink-0 ${
                        item.kind === 'on'
                          ? 'bg-emerald-600 dark:bg-emerald-500'
                          : item.kind === 'maybe'
                            ? 'bg-amber-500 dark:bg-amber-400'
                            : 'bg-red-600 dark:bg-red-500'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="font-mono-tabular text-base font-semibold text-slate-900 dark:text-slate-100">
                        {item.startTime} – {item.endTime}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {isActive
                          ? 'Триває зараз'
                          : isPast
                            ? 'Минуло'
                            : item.kind === 'maybe'
                              ? 'Можливе відключення'
                              : item.kind === 'on'
                                ? 'Світло є'
                                : 'Заплановане відключення'}
                      </div>
                    </div>
                  </div>

                  <div className="font-mono-tabular text-sm font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0">
                    {formatMinutesUk(item.durationMinutes)}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

export function ScheduleTimeline({
  schedule,
  selectedQueue,
  activeAddressTitle,
  activeAddressDetails,
  onSelectQueue,
  nowTick,
}: ScheduleTimelineProps) {
  const [intervalMode, setIntervalMode] = useState<IntervalViewMode>('off');
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(0);
  const [showAllQueues, setShowAllQueues] = useState(false);

  if (!schedule) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="h-6 w-48 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="h-12 w-full rounded-xl bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
        <div className="space-y-2 pt-2">
          <div className="h-12 w-full rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
          <div className="h-12 w-full rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
        </div>
      </div>
    );
  }

  const kyivNow = getKyivNowParts(nowTick);
  const kyivTimeLabel = `${String(kyivNow.hour).padStart(2, '0')}:${String(
    kyivNow.minute
  ).padStart(2, '0')}`;
  const snapshot = computePowerSnapshot(schedule.days, selectedQueue, nowTick);
  const reasonLabel = extractOutageReasonLabel(schedule.attentionText);

  const safeDayIdx =
    selectedDayIdx < schedule.days.length ? selectedDayIdx : 0;
  const activeDay = schedule.days[safeDayIdx] ?? schedule.days[0];

  // Compute subsequent window after the next transition for quick 1-screen clarity
  const nextSubsequentLine = (() => {
    const todayDay =
      schedule.days.find((d) => d.dateKey === kyivNow.dateKey) ?? schedule.days[0];
    if (!todayDay) return null;
    const todayIdx = schedule.days.indexOf(todayDay);
    const tomorrowDay = todayIdx >= 0 ? schedule.days[todayIdx + 1] : undefined;
    const combined = [
      ...expandDayQueueTo48Slots(todayDay.queues?.[selectedQueue]),
      ...(tomorrowDay ? expandDayQueueTo48Slots(tomorrowDay.queues?.[selectedQueue]) : []),
    ];
    let idx1: number | null = null;
    let s1: HalfHourPowerState | null = null;
    for (let i = kyivNow.slotIndex + 1; i < combined.length; i++) {
      if (combined[i] !== snapshot.currentState) {
        idx1 = i;
        s1 = combined[i];
        break;
      }
    }
    if (idx1 === null || s1 === null) return null;

    let idx2: number | null = null;
    let s2: HalfHourPowerState | null = null;
    for (let i = idx1 + 1; i < combined.length; i++) {
      if (combined[i] !== s1) {
        idx2 = i;
        s2 = combined[i];
        break;
      }
    }
    if (idx2 === null || s2 === null) {
      if (s1 === 'off' || s1 === 'maybe') {
        return 'Наступне ввімкнення: після 24:00';
      }
      return null;
    }

    let idx3: number | null = null;
    for (let i = idx2 + 1; i < combined.length; i++) {
      if (combined[i] !== s2) {
        idx3 = i;
        break;
      }
    }
    const prefix = s2 === 'on' ? 'Наступне ввімкнення' : 'Наступне вимкнення';
    const dayPrefix = idx2 >= 48 ? 'завтра ' : '';
    const startT = slotIndexToTimeLabel(idx2 % 48);
    const endT =
      idx3 === null
        ? '24:00'
        : idx2 < 48 && idx3 === 48
          ? '24:00'
          : slotIndexToTimeLabel(idx3 % 48);
    return `${prefix}: ${dayPrefix}${startT} – ${endT}`;
  })();

  const statusMeta =
    snapshot.currentState === 'on'
      ? {
          label: 'Світло є',
          colorClass: 'text-emerald-700 dark:text-emerald-400',
          Icon: CheckCircle2,
        }
      : snapshot.currentState === 'off'
        ? {
            label: 'Світло відсутнє',
            colorClass: 'text-red-700 dark:text-red-400',
            Icon: ZapOff,
          }
        : {
            label: 'Можливе відключення',
            colorClass: 'text-amber-700 dark:text-amber-400',
            Icon: AlertTriangle,
          };

  const StatusIcon = statusMeta.Icon;

  return (
    <div className="space-y-5">
      {/* Compact Primary Card: Current Status + 24h Strip + Interval Views */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5">
        {/* Status & Countdown */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {activeAddressTitle ?? formatQueueLabel(selectedQueue)}
              </span>
              {activeAddressDetails && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{activeAddressDetails}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{formatQueueLabel(selectedQueue)}</span>
              <span aria-hidden="true">·</span>
              <span>відключення {reasonLabel}</span>
            </div>

            <div className="flex items-center gap-2.5">
              <StatusIcon className={`w-7 h-7 shrink-0 ${statusMeta.colorClass}`} />
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {statusMeta.label}
              </h1>
            </div>
          </div>

          {/* Countdown & Next Window */}
          <div className="flex flex-wrap items-center justify-between lg:justify-end gap-4 sm:gap-6 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 pt-3.5 lg:pt-0 lg:pl-6">
            <div className="space-y-0.5">
              <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {snapshot.nextTransitionKind === 'to_off'
                    ? `Вимкнення ${snapshot.nextTransitionIsTomorrow ? 'завтра ' : ''}о ${snapshot.nextTransitionAtTime}`
                    : snapshot.nextTransitionKind === 'to_on'
                      ? `Ввімкнення ${snapshot.nextTransitionIsTomorrow ? 'завтра ' : ''}о ${snapshot.nextTransitionAtTime}`
                      : 'Змін до кінця доби немає'}
                </span>
              </div>
              <div className="text-xl sm:text-2xl font-bold font-mono-tabular text-slate-900 dark:text-slate-100">
                {snapshot.nextTransitionInMinutes !== null
                  ? `через ${formatMinutesUk(snapshot.nextTransitionInMinutes)}`
                  : '—'}
              </div>
              {nextSubsequentLine && (
                <div className="text-xs text-slate-600 dark:text-slate-400 font-mono-tabular">
                  {nextSubsequentLine}
                </div>
              )}
            </div>

            <div className="text-right">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Київ</div>
              <div className="text-lg font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                {kyivTimeLabel}
              </div>
            </div>
          </div>
        </div>

        {/* Day Switcher (Today / Tomorrow when available) */}
        {schedule.days.length > 1 && (
          <div className="flex items-center gap-2 border-t border-slate-200 dark:border-slate-800 pt-4">
            {schedule.days.map((d, idx) => (
              <button
                key={d.dateKey}
                type="button"
                onClick={() => setSelectedDayIdx(idx)}
                className={`min-h-[40px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  safeDayIdx === idx
                    ? 'bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {d.isToday ? 'Сьогодні' : d.isTomorrow ? 'Завтра' : d.dateLabel}
              </button>
            ))}
          </div>
        )}

        {/* Active Day Strip + Interval Views */}
        {activeDay && (
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
            <DayCompactSchedule
              day={activeDay}
              queue={selectedQueue}
              kyivDateKey={kyivNow.dateKey}
              kyivSlotIndex={kyivNow.slotIndex}
              kyivTimeLabel={kyivTimeLabel}
              intervalMode={intervalMode}
              onChangeIntervalMode={setIntervalMode}
            />
          </div>
        )}

        {/* Compact Legend & Feed Timestamp */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800 pt-3.5 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-xs bg-emerald-500/35 border border-emerald-600/40" />
              Світло є
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-xs bg-red-600 dark:bg-red-500" />
              Відключення
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-xs bg-amber-400" />
              Можливо
            </span>
          </div>
          {schedule.dtekUpdatedText && (
            <span className="font-mono-tabular">
              Оновлено: {schedule.dtekUpdatedText}
            </span>
          )}
        </div>
      </section>

      {/* Expandable All-Queues Quick Overview */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAllQueues((prev) => !prev)}
          className="w-full min-h-[48px] px-4 sm:px-6 py-3 flex items-center justify-between gap-4 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
        >
          <div>
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Усі 12 черг ДТЕК КРЕМ
            </span>
            <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">
              Обрано: {formatQueueLabel(selectedQueue)}
            </span>
          </div>
          {showAllQueues ? (
            <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
          )}
        </button>

        {showAllQueues && (
          <div className="border-t border-slate-200 dark:border-slate-800 px-4 sm:px-6 pb-4 pt-2 overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">Черга</th>
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">Стан</th>
                  <th className="py-2 pr-3 font-medium">Відключення сьогодні</th>
                  <th className="py-2 text-right font-medium whitespace-nowrap">Без світла</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {QUEUE_IDS.map((q) => {
                  const todayDay =
                    schedule.days.find((d) => d.dateKey === kyivNow.dateKey) ??
                    schedule.days[0];
                  const qSnap = computePowerSnapshot(schedule.days, q, nowTick);
                  const offWins = todayDay
                    ? extractOutageWindows(todayDay, q).filter((w) => w.kind === 'off')
                    : [];
                  const summary = todayDay
                    ? summarizeDayHours(todayDay, q)
                    : { offHours: 0, maybeHours: 0, onHours: 24 };
                  const isSelected = q === selectedQueue;

                  return (
                    <tr
                      key={q}
                      onClick={() => onSelectQueue(q)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-slate-100 dark:bg-slate-800/80'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {formatQueueLabel(q)}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <span
                          className={
                            qSnap.currentState === 'on'
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : qSnap.currentState === 'off'
                                ? 'text-red-700 dark:text-red-400 font-medium'
                                : 'text-amber-700 dark:text-amber-400 font-medium'
                          }
                        >
                          {qSnap.currentState === 'on'
                            ? 'Є'
                            : qSnap.currentState === 'off'
                              ? 'Немає'
                              : 'Можливо'}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 font-mono-tabular text-xs text-slate-700 dark:text-slate-300">
                        {offWins.length === 0
                          ? 'Не заплановано'
                          : offWins.map((w) => `${w.startTime}–${w.endTime}`).join(', ')}
                      </td>
                      <td className="py-2.5 text-right font-mono-tabular text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {summary.offHours} год
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
