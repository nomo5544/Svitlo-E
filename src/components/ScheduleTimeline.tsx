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
  ScheduleRegion,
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
  region?: ScheduleRegion;
  selectedQueue: QueueId;
  dayViewMode?: 'today' | 'tomorrow';
  onSelectQueue: (queue: QueueId) => void;
  nowTick: Date;
}

type IntervalViewMode = 'off' | 'on';

function getStripSlotClass(state: HalfHourPowerState): string {
  if (state === 'off') {
    return 'bg-red-600 dark:bg-red-500';
  }
  if (state === 'maybe') {
    return 'bg-amber-400 dark:bg-amber-400';
  }
  return 'bg-emerald-500/20 dark:bg-emerald-500/25';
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
    <div className="space-y-2.5 sm:space-y-4">
      {/* Summary Header (fixed single-line height) */}
      <div className="flex items-center justify-between gap-2 h-5">
        <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate min-w-0">
          {day.isToday ? 'Сьогодні' : day.isTomorrow ? 'Завтра' : day.dateLabel}
          <span className="ml-1.5 text-[11px] sm:text-xs font-normal text-slate-500 dark:text-slate-400">
            {day.dateLabel}
          </span>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs font-mono-tabular text-slate-600 dark:text-slate-400 whitespace-nowrap shrink-0">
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

      {/* Visual 24-Hour Strip with Crisp Hourly Divisions & Single Active Time Marker */}
      <div className="space-y-1">
        {/* Top marker indicator row aligned to 48 half-hour slots so arrow sits directly over the single line */}
        <div className="grid grid-cols-[repeat(48,minmax(0,1fr))] items-end h-4">
          {Array.from({ length: 48 }, (_, slotIdx) => {
            const isCurSlot = isCurrentDay && kyivSlotIndex === slotIdx;
            const alignClass =
              slotIdx <= 1
                ? 'left-0'
                : slotIdx >= 46
                  ? 'right-0'
                  : 'left-1/2 -translate-x-1/2';
            return (
              <div key={slotIdx} className="relative h-full">
                {isCurSlot && (
                  <>
                    <span
                      className={`absolute bottom-[5px] text-[10px] font-mono-tabular font-bold text-slate-950 dark:text-white leading-none whitespace-nowrap ${alignClass}`}
                    >
                      {kyivTimeLabel}
                    </span>
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-1/2 -translate-x-1/2 w-0 h-0 border-l-[4px] border-r-[4px] border-t-[5px] border-l-transparent border-r-transparent border-t-slate-950 dark:border-t-white"
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>

        {/* 24-hour segmented bar (48 half-hour slots with crisp hourly divider lines) */}
        <div
          className="grid grid-cols-[repeat(24,minmax(0,1fr))] rounded-sm overflow-hidden border border-slate-400/80 dark:border-slate-500/80 bg-slate-100 dark:bg-slate-950"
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
            const isUserInspected = inspectedHour === hour;
            const hLabel = String(hour).padStart(2, '0');

            return (
              <button
                key={hour}
                type="button"
                onClick={() =>
                  setInspectedHour((prev) => (prev === hour ? null : hour))
                }
                aria-label={`${hLabel}:00–${String(hour + 1).padStart(2, '0')}:00`}
                className={`relative h-9 sm:h-11 flex border-r-[1.5px] last:border-r-0 border-slate-950/60 dark:border-white/55 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  isUserInspected
                    ? 'ring-2 ring-inset ring-slate-900/80 dark:ring-white/85'
                    : ''
                }`}
              >
                <span
                  className={`relative flex-1 h-full transition-colors ${getStripSlotClass(s1)}`}
                >
                  {isCur1 && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-0.5 bg-slate-950 dark:bg-white z-10"
                    />
                  )}
                </span>
                <span
                  className={`relative flex-1 h-full border-l border-slate-900/10 dark:border-white/10 transition-colors ${getStripSlotClass(s2)}`}
                >
                  {isCur2 && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-0.5 bg-slate-950 dark:bg-white z-10"
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {/* Hour scale ticks with crisp legible font */}
        <div className="flex items-center justify-between text-[9px] sm:text-[10px] font-display font-semibold tabular-nums text-slate-700 dark:text-slate-200 px-[1px] leading-none pt-0.5">
          <span>00</span>
          <span>02</span>
          <span>04</span>
          <span>06</span>
          <span>08</span>
          <span>10</span>
          <span>12</span>
          <span>14</span>
          <span>16</span>
          <span>18</span>
          <span>20</span>
          <span>22</span>
          <span>24</span>
        </div>

        {/* Active / Tapped Hour Readout (fixed single-line height across all days/queues) */}
        <div className="flex items-center justify-between gap-2 h-5 text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap overflow-hidden">
          {activeHour !== null && inspectedS1 && inspectedS2 ? (
            <>
              <div className="font-mono-tabular font-medium text-slate-900 dark:text-slate-100 truncate">
                {String(activeHour).padStart(2, '0')}:00–
                {String(activeHour + 1).padStart(2, '0')}:00
                {isCurrentDay && activeHour === currentHourIndex && (
                  <span className="ml-2 text-amber-700 dark:text-amber-400">
                    · Поточна година
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2 font-mono-tabular shrink-0">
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
            </>
          ) : (
            <span className="text-slate-400 dark:text-slate-500 truncate">
              Натисніть на годину, щоб переглянути деталі
            </span>
          )}
        </div>
      </div>

      {/* Compact Interval Mode Toggle + Intervals List (no heading, no colored squares/explanations) */}
      <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5 sm:pt-3 space-y-2">
        <div
          role="tablist"
          aria-label="Режим відображення інтервалів"
          className="grid grid-cols-2 p-0.5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 sm:max-w-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={intervalMode === 'off'}
            onClick={() => onChangeIntervalMode('off')}
            className={`min-h-[34px] sm:min-h-[38px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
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
            className={`min-h-[34px] sm:min-h-[38px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
              intervalMode === 'on'
                ? 'bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Години включень
          </button>
        </div>

        <div className="h-[152px] sm:h-[180px] overflow-y-auto pr-0.5">
          {visibleIntervals.length === 0 ? (
            <div className="py-2 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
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
                    className={`h-[36px] sm:h-[42px] flex items-center justify-between gap-3 ${
                      isPast ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="flex items-baseline gap-2 min-w-0">
                      <span className="font-mono-tabular text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100">
                        {item.startTime} – {item.endTime}
                      </span>
                      {isActive && (
                        <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
                          зараз
                        </span>
                      )}
                    </div>

                    <div className="font-mono-tabular text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                      {formatMinutesUk(item.durationMinutes)}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export function ScheduleTimeline({
  schedule,
  region = 'kyiv-city',
  selectedQueue,
  dayViewMode = 'today',
  onSelectQueue,
  nowTick,
}: ScheduleTimelineProps) {
  const [intervalMode, setIntervalMode] = useState<IntervalViewMode>('off');
  const [showAllQueues, setShowAllQueues] = useState(false);

  if (!schedule) {
    return (
      <div className="space-y-2.5 sm:space-y-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-5 h-[440px] sm:h-[526px] flex flex-col justify-between">
          <div className="space-y-3">
            <div className="h-6 w-48 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
            <div className="h-10 w-full rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
          </div>
          <div className="h-12 w-full rounded-sm bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
          <div className="space-y-2">
            <div className="h-9 w-full rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
            <div className="h-9 w-full rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
            <div className="h-9 w-full rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 h-[42px] sm:h-[46px] animate-pulse" />
      </div>
    );
  }

  const kyivNow = getKyivNowParts(nowTick);
  const kyivTimeLabel = `${String(kyivNow.hour).padStart(2, '0')}:${String(
    kyivNow.minute
  ).padStart(2, '0')}`;
  const snapshot = computePowerSnapshot(schedule.days, selectedQueue, nowTick);
  const reasonLabel = extractOutageReasonLabel(schedule.attentionText);

  const todayDay =
    schedule.days.find((d) => d.dateKey === kyivNow.dateKey) ??
    schedule.days.find((d) => d.isToday) ??
    schedule.days[0];
  const tomorrowDay =
    schedule.days.find((d) => d.dateKey > kyivNow.dateKey || d.isTomorrow) ?? null;
  const activeDay =
    dayViewMode === 'tomorrow' && tomorrowDay ? tomorrowDay : todayDay;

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
    <div className="space-y-2.5 sm:space-y-4">
      {/* Compact Primary Card: Current Status + 24h Strip + Interval Views */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-5 space-y-2.5 sm:space-y-4">
        {/* Status & Countdown (fixed height across queues/regions) */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 md:gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-x-1.5 h-4 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap overflow-hidden">
              <span className="font-medium text-slate-700 dark:text-slate-300 shrink-0">
                {(schedule.region ?? region) === 'kyiv-city' ? 'Київ' : 'Область'} · {formatQueueLabel(selectedQueue)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="truncate">відключення {reasonLabel}</span>
            </div>

            <div className="flex items-center justify-between gap-3 h-7 sm:h-9">
              <div className="flex items-center gap-2 min-w-0">
                <StatusIcon className={`w-6 h-6 sm:w-7 sm:h-7 shrink-0 ${statusMeta.colorClass}`} />
                <h1 className="text-xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                  {statusMeta.label}
                </h1>
              </div>

              {/* Compact Kyiv clock aligned on status row on mobile */}
              <div className="md:hidden text-right shrink-0 whitespace-nowrap">
                <span className="text-[10px] text-slate-500 dark:text-slate-400 mr-1">
                  Київ
                </span>
                <span className="text-sm font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                  {kyivTimeLabel}
                </span>
              </div>
            </div>
          </div>

          {/* Countdown & Next Window (fixed height even when no subsequent change) */}
          <div className="flex items-center justify-between md:justify-end gap-4 sm:gap-6 border-t md:border-t-0 md:border-l border-slate-200 dark:border-slate-800 pt-2 md:pt-0 md:pl-6 h-[50px] sm:h-[52px]">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-baseline gap-x-1.5 sm:gap-x-2 h-6 sm:h-7 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap overflow-hidden">
                <span className="inline-flex items-center gap-1 shrink-0">
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>
                    {snapshot.nextTransitionKind === 'to_off'
                      ? `Вимкнення ${snapshot.nextTransitionIsTomorrow ? 'завтра ' : ''}о ${snapshot.nextTransitionAtTime}`
                      : snapshot.nextTransitionKind === 'to_on'
                        ? `Ввімкнення ${snapshot.nextTransitionIsTomorrow ? 'завтра ' : ''}о ${snapshot.nextTransitionAtTime}`
                        : 'Змін до кінця доби немає'}
                  </span>
                </span>
                {snapshot.nextTransitionInMinutes !== null && (
                  <span className="text-sm sm:text-xl font-bold font-mono-tabular text-slate-900 dark:text-slate-100 truncate">
                    через {formatMinutesUk(snapshot.nextTransitionInMinutes)}
                  </span>
                )}
              </div>
              <div className="h-[16px] sm:h-[18px] text-[11px] sm:text-xs text-slate-600 dark:text-slate-400 font-mono-tabular truncate">
                {nextSubsequentLine ?? '\u00A0'}
              </div>
            </div>

            <div className="hidden md:block text-right shrink-0">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Київ</div>
              <div className="text-lg font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                {kyivTimeLabel}
              </div>
            </div>
          </div>
        </div>

        {/* Active Day Strip + Interval Views */}
        {activeDay && (
          <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5 sm:pt-3">
            <DayCompactSchedule
              key={activeDay.dateKey}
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
      </section>

      {/* Expandable All-Queues Quick Overview */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAllQueues((prev) => !prev)}
          className="w-full h-[42px] sm:h-[46px] px-3 sm:px-5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
        >
          <div className="flex items-baseline gap-x-2 min-w-0 whitespace-nowrap overflow-hidden">
            <span className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 shrink-0">
              Усі {(schedule.availableQueues ?? QUEUE_IDS).length} черг
            </span>
            <span className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 shrink-0">
              {formatQueueLabel(selectedQueue)}
            </span>
            {schedule.dtekUpdatedText && (
              <span className="text-[11px] font-mono-tabular text-slate-400 dark:text-slate-500 truncate">
                · {schedule.dtekUpdatedText}
              </span>
            )}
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
                  <th className="py-2 pr-3 font-medium">
                    Відключення {dayViewMode === 'tomorrow' && tomorrowDay ? 'завтра' : 'сьогодні'}
                  </th>
                  <th className="py-2 text-right font-medium whitespace-nowrap">Без світла</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {(schedule.availableQueues ?? QUEUE_IDS).map((q) => {
                  const targetDay = activeDay ?? schedule.days[0];
                  const qSnap = computePowerSnapshot(schedule.days, q, nowTick);
                  const offWins = targetDay
                    ? extractOutageWindows(targetDay, q).filter((w) => w.kind === 'off')
                    : [];
                  const summary = targetDay
                    ? summarizeDayHours(targetDay, q)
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
