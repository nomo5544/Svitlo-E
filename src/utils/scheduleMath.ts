import type {
  DayQueueSchedule,
  HalfHourPowerState,
  HourSlotState,
  QueueId,
} from '../types/outage.ts';

export const KYIV_TIME_ZONE = 'Europe/Kyiv';

export function isValidQueueId(val: unknown): val is QueueId {
  return typeof val === 'string' && /^GPV\d+\.\d+$/.test(val);
}

export function formatQueueLabel(queue: QueueId): string {
  return `Черга ${queue.replace('GPV', '')}`;
}

export function formatQueueNumber(queue: QueueId): string {
  return queue.replace('GPV', '');
}

export function sortQueueIds(ids: Iterable<string>): QueueId[] {
  return Array.from(new Set(ids)).sort((a, b) => {
    const [aMaj = 0, aMin = 0] = a.replace('GPV', '').split('.').map(Number);
    const [bMaj = 0, bMin = 0] = b.replace('GPV', '').split('.').map(Number);
    if (aMaj !== bMaj) return aMaj - bMaj;
    return aMin - bMin;
  });
}

export function getKyivNowParts(now = new Date()): {
  dateKey: string;
  hour: number;
  minute: number;
  slotIndex: number;
  minutesSinceMidnight: number;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: KYIV_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  let hour = Number.parseInt(get('hour'), 10);
  if (hour === 24) hour = 0;
  const minute = Number.parseInt(get('minute'), 10);

  return {
    dateKey: `${year}-${month}-${day}`,
    hour,
    minute,
    slotIndex: hour * 2 + (minute >= 30 ? 1 : 0),
    minutesSinceMidnight: hour * 60 + minute,
  };
}

export function formatKyivDateKeyFromTimestamp(unixSeconds: number): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: KYIV_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date(unixSeconds * 1000));
}

export function getOffsetKyivDateKey(offsetDays: number, now = new Date()): string {
  const todayKey = getKyivNowParts(now).dateKey;
  const [y, m, d] = todayKey.split('-').map((part) => Number.parseInt(part, 10));
  const shifted = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + offsetDays, 12, 0, 0));
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatKyivDateLabel(unixSeconds: number): string {
  return new Intl.DateTimeFormat('uk-UA', {
    timeZone: KYIV_TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'long',
  }).format(new Date(unixSeconds * 1000));
}

export function expandHourToHalfHours(state: HourSlotState | undefined): [HalfHourPowerState, HalfHourPowerState] {
  switch (state) {
    case 'no':
      return ['off', 'off'];
    case 'maybe':
      return ['maybe', 'maybe'];
    case 'first':
      return ['off', 'on'];
    case 'second':
      return ['on', 'off'];
    case 'mfirst':
      return ['maybe', 'on'];
    case 'msecond':
      return ['on', 'maybe'];
    case 'yes':
    default:
      return ['on', 'on'];
  }
}

export function expandDayQueueTo48Slots(
  hoursMap: Record<string, HourSlotState> | undefined
): HalfHourPowerState[] {
  const slots: HalfHourPowerState[] = [];
  for (let h = 1; h <= 24; h += 1) {
    const [first, second] = expandHourToHalfHours(hoursMap?.[String(h)]);
    slots.push(first, second);
  }
  return slots;
}

export function slotIndexToTimeLabel(slotIndex: number): string {
  const totalMinutes = slotIndex * 30;
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export interface OutageWindow {
  startSlot: number;
  endSlot: number;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  kind: 'off' | 'maybe';
  dayDateKey: string;
  isTomorrow: boolean;
}

export function extractOutageWindows(day: DayQueueSchedule, queue: QueueId): OutageWindow[] {
  const slots = expandDayQueueTo48Slots(day.queues?.[queue]);
  const windows: OutageWindow[] = [];

  let i = 0;
  while (i < slots.length) {
    const state = slots[i];
    if (state === 'off' || state === 'maybe') {
      const start = i;
      while (i < slots.length && slots[i] === state) {
        i += 1;
      }
      windows.push({
        startSlot: start,
        endSlot: i,
        startTime: slotIndexToTimeLabel(start),
        endTime: slotIndexToTimeLabel(i),
        durationMinutes: (i - start) * 30,
        kind: state,
        dayDateKey: day.dateKey,
        isTomorrow: day.isTomorrow,
      });
    } else {
      i += 1;
    }
  }

  return windows;
}

export interface PowerOnWindow {
  startSlot: number;
  endSlot: number;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  dayDateKey: string;
  isTomorrow: boolean;
}

export function extractPowerOnWindows(day: DayQueueSchedule, queue: QueueId): PowerOnWindow[] {
  const slots = expandDayQueueTo48Slots(day.queues?.[queue]);
  const windows: PowerOnWindow[] = [];

  let i = 0;
  while (i < slots.length) {
    if (slots[i] === 'on') {
      const start = i;
      while (i < slots.length && slots[i] === 'on') {
        i += 1;
      }
      windows.push({
        startSlot: start,
        endSlot: i,
        startTime: slotIndexToTimeLabel(start),
        endTime: slotIndexToTimeLabel(i),
        durationMinutes: (i - start) * 30,
        dayDateKey: day.dateKey,
        isTomorrow: day.isTomorrow,
      });
    } else {
      i += 1;
    }
  }

  return windows;
}

export function extractOutageReasonLabel(attentionText?: string): string {
  if (!attentionText) return 'стабілізаційні';
  const low = attentionText
    .toLowerCase()
    .replace(/уникнути\s+екстрених\s+відключень/g, '');
  if (low.includes('стабілізацій')) return 'стабілізаційні';
  if (low.includes('екстрен') || low.includes('аварійн')) return 'екстрені';
  if (low.includes('планов')) return 'планові';
  return 'стабілізаційні';
}

export function summarizeDayHours(
  day: DayQueueSchedule,
  queue: QueueId
): { offHours: number; maybeHours: number; onHours: number } {
  const slots = expandDayQueueTo48Slots(day.queues?.[queue]);
  let off = 0;
  let maybe = 0;
  let on = 0;
  for (const s of slots) {
    if (s === 'off') off += 0.5;
    else if (s === 'maybe') maybe += 0.5;
    else on += 0.5;
  }
  return { offHours: off, maybeHours: maybe, onHours: on };
}

export interface CurrentPowerSnapshot {
  currentState: HalfHourPowerState;
  nextTransitionKind: 'to_off' | 'to_on' | 'to_maybe' | null;
  nextTransitionAtTime: string | null;
  nextTransitionInMinutes: number | null;
  nextTransitionIsTomorrow: boolean;
  nextTransitionDateKey: string | null;
  nextOutageWindow: OutageWindow | null;
  currentWindowEndTime: string | null;
}

export function computePowerSnapshot(
  days: DayQueueSchedule[],
  queue: QueueId,
  now = new Date()
): CurrentPowerSnapshot {
  const kyiv = getKyivNowParts(now);
  const todayDay = days.find((d) => d.dateKey === kyiv.dateKey) ?? days[0];
  if (!todayDay) {
    return {
      currentState: 'on',
      nextTransitionKind: null,
      nextTransitionAtTime: null,
      nextTransitionInMinutes: null,
      nextTransitionIsTomorrow: false,
      nextTransitionDateKey: null,
      nextOutageWindow: null,
      currentWindowEndTime: null,
    };
  }

  const todayIdx = days.indexOf(todayDay);
  const tomorrowDay = todayIdx >= 0 ? days[todayIdx + 1] : undefined;

  const todaySlots = expandDayQueueTo48Slots(todayDay.queues?.[queue]);
  const tomorrowSlots = tomorrowDay
    ? expandDayQueueTo48Slots(tomorrowDay.queues?.[queue])
    : [];

  const combinedSlots = [...todaySlots, ...tomorrowSlots];
  const curIdx = kyiv.slotIndex;
  const currentState = combinedSlots[curIdx] ?? 'on';

  let nextIdx: number | null = null;
  let nextState: HalfHourPowerState | null = null;
  for (let i = curIdx + 1; i < combinedSlots.length; i += 1) {
    if (combinedSlots[i] !== currentState) {
      nextIdx = i;
      nextState = combinedSlots[i];
      break;
    }
  }

  let nextTransitionInMinutes: number | null = null;
  let nextTransitionAtTime: string | null = null;
  let nextTransitionIsTomorrow = false;
  let nextTransitionDateKey: string | null = null;
  let nextTransitionKind: CurrentPowerSnapshot['nextTransitionKind'] = null;

  if (nextIdx !== null && nextState !== null) {
    const targetMinutes = nextIdx * 30;
    nextTransitionInMinutes = Math.max(1, targetMinutes - kyiv.minutesSinceMidnight);
    nextTransitionIsTomorrow = nextIdx >= 48;
    nextTransitionDateKey = nextTransitionIsTomorrow
      ? (tomorrowDay?.dateKey ?? null)
      : todayDay.dateKey;
    nextTransitionAtTime = slotIndexToTimeLabel(nextIdx % 48);
    if (nextState === 'off') nextTransitionKind = 'to_off';
    else if (nextState === 'on') nextTransitionKind = 'to_on';
    else nextTransitionKind = 'to_maybe';
  }

  const todayWindows = extractOutageWindows(todayDay, queue).filter(
    (w) => w.kind === 'off' && w.endSlot > curIdx
  );
  const tomorrowWindows = tomorrowDay
    ? extractOutageWindows(tomorrowDay, queue).filter((w) => w.kind === 'off')
    : [];

  const futureOffWindows = [
    ...todayWindows.filter((w) => w.startSlot > curIdx),
    ...tomorrowWindows,
  ];

  const activeOffWindow = todayWindows.find(
    (w) => w.startSlot <= curIdx && w.endSlot > curIdx
  );

  return {
    currentState,
    nextTransitionKind,
    nextTransitionAtTime,
    nextTransitionInMinutes,
    nextTransitionIsTomorrow,
    nextTransitionDateKey,
    nextOutageWindow: futureOffWindows[0] ?? null,
    currentWindowEndTime: activeOffWindow ? activeOffWindow.endTime : null,
  };
}

export function formatMinutesUk(totalMinutes: number): string {
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hrs === 0) return `${mins} хв`;
  if (mins === 0) return `${hrs} год`;
  return `${hrs} год ${mins} хв`;
}
