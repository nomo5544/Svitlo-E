import { AlertTriangle, CheckCircle2, Clock, ZapOff } from 'lucide-react';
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
  extractOutageWindows,
  formatMinutesUk,
  formatQueueLabel,
  getKyivNowParts,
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

function getSlotVisualClasses(state: HalfHourPowerState, isCurrent: boolean): string {
  const ring = isCurrent ? 'ring-2 ring-slate-900 dark:ring-white ring-offset-1 dark:ring-offset-slate-950' : '';
  if (state === 'off') {
    return `bg-red-600 dark:bg-red-500 text-white ${ring}`;
  }
  if (state === 'maybe') {
    return `bg-amber-500 dark:bg-amber-400 text-slate-950 ${ring}`;
  }
  return `bg-emerald-600/15 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 border border-emerald-600/25 dark:border-emerald-500/30 ${ring}`;
}

function DayGrid({
  day,
  queue,
  kyivDateKey,
  kyivSlotIndex,
}: {
  day: DayQueueSchedule;
  queue: QueueId;
  kyivDateKey: string;
  kyivSlotIndex: number;
}) {
  const slots = expandDayQueueTo48Slots(day.queues[queue]);
  const windows = extractOutageWindows(day, queue);
  const offWindows = windows.filter((w) => w.kind === 'off');
  const summary = summarizeDayHours(day, queue);
  const isCurrentDay = day.dateKey === kyivDateKey;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {day.isToday ? 'Сьогодні' : day.isTomorrow ? 'Завтра' : day.dateLabel}
            <span className="ml-2 text-sm font-normal text-slate-500 dark:text-slate-400">
              {day.dateLabel}
            </span>
          </h3>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-400 font-mono-tabular">
          <span>Зі світлом: {summary.onHours} год</span>
          <span aria-hidden="true">·</span>
          <span className="text-red-700 dark:text-red-400 font-medium">
            Без світла: {summary.offHours} год
          </span>
          {summary.maybeHours > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 dark:text-amber-400">
                Можливо: {summary.maybeHours} год
              </span>
            </>
          )}
        </div>
      </div>

      {/* 24 hourly cells, each split into 2 half-hour segments */}
      <div className="grid grid-cols-6 sm:grid-cols-8 lg:grid-cols-12 gap-2">
        {Array.from({ length: 24 }, (_, hour) => {
          const s1 = slots[hour * 2];
          const s2 = slots[hour * 2 + 1];
          const isCur1 = isCurrentDay && kyivSlotIndex === hour * 2;
          const isCur2 = isCurrentDay && kyivSlotIndex === hour * 2 + 1;
          const isCurHour = isCur1 || isCur2;

          return (
            <div
              key={hour}
              className={`rounded-lg border p-2 transition-colors ${
                isCurHour
                  ? 'border-slate-900 dark:border-slate-100 bg-slate-100/80 dark:bg-slate-800/80'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-mono-tabular text-slate-600 dark:text-slate-400 mb-1.5">
                <span>{String(hour).padStart(2, '0')}:00</span>
                {isCurHour && (
                  <span className="text-[10px] font-semibold text-slate-900 dark:text-slate-100">
                    Зараз
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1 h-6">
                <div
                  title={`${String(hour).padStart(2, '0')}:00–${String(hour).padStart(
                    2,
                    '0'
                  )}:30 · ${
                    s1 === 'off'
                      ? 'Світла немає'
                      : s1 === 'maybe'
                        ? 'Можливе відключення'
                        : 'Світло є'
                  }`}
                  className={`rounded-sm flex items-center justify-center text-[10px] font-mono-tabular ${getSlotVisualClasses(
                    s1,
                    isCur1
                  )}`}
                >
                  {s1 === 'off' ? '✕' : s1 === 'maybe' ? '?' : '✓'}
                </div>
                <div
                  title={`${String(hour).padStart(2, '0')}:30–${String(hour + 1).padStart(
                    2,
                    '0'
                  )}:00 · ${
                    s2 === 'off'
                      ? 'Світла немає'
                      : s2 === 'maybe'
                        ? 'Можливе відключення'
                        : 'Світло є'
                  }`}
                  className={`rounded-sm flex items-center justify-center text-[10px] font-mono-tabular ${getSlotVisualClasses(
                    s2,
                    isCur2
                  )}`}
                >
                  {s2 === 'off' ? '✕' : s2 === 'maybe' ? '?' : '✓'}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Contiguous outage intervals summary */}
      <div className="text-sm text-slate-700 dark:text-slate-300">
        {offWindows.length === 0 ? (
          <p className="text-emerald-700 dark:text-emerald-400">
            За даними ДТЕК КРЕМ планових відключень на цю добу не зафіксовано.
          </p>
        ) : (
          <p>
            <span className="font-medium text-slate-900 dark:text-slate-100">
              Інтервали без світла:{' '}
            </span>
            <span className="font-mono-tabular">
              {offWindows
                .map(
                  (w) =>
                    `${w.startTime}–${w.endTime} (${formatMinutesUk(w.durationMinutes)})`
                )
                .join(' · ')}
            </span>
          </p>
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
  if (!schedule) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="h-6 w-64 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="h-4 w-96 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
        <div className="grid grid-cols-6 sm:grid-cols-12 gap-2 pt-2">
          {Array.from({ length: 24 }, (_, idx) => (
            <div
              key={idx}
              className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse"
            />
          ))}
        </div>
      </div>
    );
  }

  const kyivNow = getKyivNowParts(nowTick);
  const snapshot = computePowerSnapshot(schedule.days, selectedQueue, nowTick);

  const statusMeta =
    snapshot.currentState === 'on'
      ? {
          label: 'Світло зараз є',
          colorClass: 'text-emerald-700 dark:text-emerald-400',
          Icon: CheckCircle2,
        }
      : snapshot.currentState === 'off'
        ? {
            label: 'Світла зараз немає',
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
    <div className="space-y-8">
      {/* Primary Focal Anchor: Current Power Status + Countdown */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>{activeAddressTitle ?? formatQueueLabel(selectedQueue)}</span>
              {activeAddressDetails && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{activeAddressDetails}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{formatQueueLabel(selectedQueue)}</span>
              {schedule.dtekUpdatedText && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    Оновлено ДТЕК: {schedule.dtekUpdatedText}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-3">
              <StatusIcon className={`w-7 h-7 shrink-0 ${statusMeta.colorClass}`} />
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {statusMeta.label}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 pt-4 lg:pt-0 lg:pl-8">
            <div className="space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                <span>
                  {snapshot.nextTransitionKind === 'to_off'
                    ? 'До наступного вимкнення'
                    : snapshot.nextTransitionKind === 'to_on'
                      ? 'До увімкнення світла'
                      : 'Наступна зміна за графіком'}
                </span>
              </div>
              <div className="text-xl sm:text-2xl font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                {snapshot.nextTransitionInMinutes !== null ? (
                  <>
                    {formatMinutesUk(snapshot.nextTransitionInMinutes)}
                    <span className="ml-2 text-sm font-normal text-slate-500 dark:text-slate-400">
                      ({snapshot.nextTransitionIsTomorrow ? 'завтра о ' : 'о '}
                      {snapshot.nextTransitionAtTime})
                    </span>
                  </>
                ) : (
                  <span className="text-base font-normal text-slate-500 dark:text-slate-400">
                    Змін до кінця доби немає
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Час у Києві
              </div>
              <div className="text-xl sm:text-2xl font-semibold font-mono-tabular text-slate-900 dark:text-slate-100">
                {String(kyivNow.hour).padStart(2, '0')}:
                {String(kyivNow.minute).padStart(2, '0')}
              </div>
            </div>
          </div>
        </div>

        {schedule.attentionText && (
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Повідомлення ДТЕК КРЕМ:{' '}
            </span>
            {schedule.attentionText}
          </div>
        )}

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-6 border-t border-slate-200 dark:border-slate-800 pt-4 text-xs text-slate-600 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <span className="inline-block w-3.5 h-3.5 rounded-sm bg-emerald-600/20 border border-emerald-600/40" />
            <span>✓ Світло є</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block w-3.5 h-3.5 rounded-sm bg-red-600 dark:bg-red-500" />
            <span>✕ Світла немає (вимкнення)</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block w-3.5 h-3.5 rounded-sm bg-amber-500 dark:bg-amber-400" />
            <span>? Можливе відключення</span>
          </div>
          <span className="text-slate-500 dark:text-slate-400">
            Кожна година поділена на два 30-хвилинні слоти (00–30 та 30–60 хв)
          </span>
        </div>

        {/* Daily 24-hour grids */}
        <div className="space-y-8 pt-2">
          {schedule.days.map((day) => (
            <DayGrid
              key={day.dateKey}
              day={day}
              queue={selectedQueue}
              kyivDateKey={kyivNow.dateKey}
              kyivSlotIndex={kyivNow.slotIndex}
            />
          ))}
        </div>
      </section>

      {/* All 12 DTEK KREM Queues Overview Table */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Усі черги ДТЕК КРЕМ на сьогодні
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Натисніть на будь-яку чергу, щоб переглянути її детальний графік вище.
            </p>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {schedule.sourceLabel}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">Черга</th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">Стан зараз</th>
                <th className="py-2.5 pr-4 font-medium">Заплановані відключення</th>
                <th className="py-2.5 text-right font-medium whitespace-nowrap">
                  Без світла
                </th>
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
                    <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {formatQueueLabel(q)}
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap">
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
                          ? 'Світло є'
                          : qSnap.currentState === 'off'
                            ? 'Світла немає'
                            : 'Можливо'}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono-tabular text-xs text-slate-700 dark:text-slate-300">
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
      </section>
    </div>
  );
}
