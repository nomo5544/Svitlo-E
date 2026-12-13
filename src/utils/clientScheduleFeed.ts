import { QUEUE_IDS } from '../types/outage.ts';
import type {
  AppStateResponse,
  DayQueueSchedule,
  DtekScheduleData,
  HourSlotState,
  QueueId,
  SavedAddress,
} from '../types/outage.ts';
import {
  formatKyivDateKeyFromTimestamp,
  formatKyivDateLabel,
  getKyivNowParts,
} from './scheduleMath.ts';

const MIRROR_DTEK_URL =
  'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data/kyiv-region.json';

const CACHED_SCHEDULE_KEY = 'svitlo_cached_schedule_v1';
const CACHED_QUEUE_KEY = 'svitlo_selected_queue_v1';

interface RawMirrorPayload {
  fact?: {
    data?: Record<string, Record<string, Record<string, HourSlotState>>>;
    update?: string;
    today?: number;
  };
  preset?: {
    sch_names?: Record<string, string>;
  };
  attention?: {
    text?: string;
  };
  lastUpdated?: string;
  meta?: {
    contentHash?: string;
  };
}

function normalizeMirrorPayload(raw: RawMirrorPayload): DtekScheduleData {
  const kyivTodayKey = getKyivNowParts().dateKey;
  const factData = raw.fact?.data ?? {};
  const timestamps = Object.keys(factData)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);

  const days: DayQueueSchedule[] = timestamps.map((ts, index) => {
    const dateKey = formatKyivDateKeyFromTimestamp(ts);
    const rawQueues = factData[String(ts)] ?? {};
    const queues = {} as Record<QueueId, Record<string, HourSlotState>>;

    for (const q of QUEUE_IDS) {
      queues[q] = rawQueues[q] ?? {};
    }

    const isToday = dateKey === kyivTodayKey || (timestamps.length === 1 && index === 0);
    const isTomorrow = !isToday && dateKey > kyivTodayKey;

    return {
      timestamp: ts,
      dateKey,
      dateLabel: formatKyivDateLabel(ts),
      isToday,
      isTomorrow,
      queues,
    };
  });

  const queueNames = {} as Record<QueueId, string>;
  for (const q of QUEUE_IDS) {
    queueNames[q] = raw.preset?.sch_names?.[q] ?? `Черга ${q.replace('GPV', '')}`;
  }

  return {
    source: 'dtek-mirror',
    sourceLabel: 'Актуальний графік',
    lastFetchedAt: raw.lastUpdated ?? new Date().toISOString(),
    dtekUpdatedText: raw.fact?.update ?? '',
    attentionText: raw.attention?.text?.trim() ?? '',
    contentHash: raw.meta?.contentHash ?? String(raw.fact?.update ?? raw.lastUpdated ?? ''),
    todayTimestamp: raw.fact?.today ?? timestamps[0] ?? 0,
    days,
    queueNames,
  };
}

export function saveCachedSchedule(schedule: DtekScheduleData): void {
  try {
    window.localStorage.setItem(CACHED_SCHEDULE_KEY, JSON.stringify(schedule));
  } catch {
    // ignore storage quota errors
  }
}

export function loadCachedSchedule(): DtekScheduleData | null {
  try {
    const raw = window.localStorage.getItem(CACHED_SCHEDULE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DtekScheduleData;
    if (!parsed || !Array.isArray(parsed.days)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePreferredQueue(queue: QueueId): void {
  try {
    window.localStorage.setItem(CACHED_QUEUE_KEY, queue);
  } catch {
    // ignore
  }
}

export function loadPreferredQueue(): QueueId {
  try {
    const raw = window.localStorage.getItem(CACHED_QUEUE_KEY);
    if (raw && (QUEUE_IDS as readonly string[]).includes(raw)) {
      return raw as QueueId;
    }
  } catch {
    // ignore
  }
  return 'GPV6.2';
}

export function saveFallbackAddresses(addresses: SavedAddress[]): void {
  try {
    window.localStorage.setItem('svitlo_backup_addresses', JSON.stringify(addresses));
  } catch {
    // ignore storage quota errors
  }
}

export function getFallbackAddresses(): SavedAddress[] {
  try {
    const raw = window.localStorage.getItem('svitlo_backup_addresses');
    if (raw) {
      const parsed = JSON.parse(raw) as SavedAddress[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [
    {
      id: 'addr-rozhivka-parkova-21',
      label: 'Дім',
      city: 'Рожівка',
      street: 'вул. Паркова',
      house: '21',
      queue: loadPreferredQueue(),
      isPrimary: true,
      notificationsEnabled: true,
      createdAt: '2026-12-11T12:00:00.000Z',
    },
  ];
}

export async function fetchDirectBrowserSchedule(): Promise<DtekScheduleData> {
  const res = await fetch(MIRROR_DTEK_URL, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const json = (await res.json()) as RawMirrorPayload;
  if (!json.fact?.data) {
    throw new Error('Некоректний формат графіка');
  }
  const normalized = normalizeMirrorPayload(json);
  saveCachedSchedule(normalized);
  return normalized;
}

export function buildStandaloneFallbackState(
  schedule: DtekScheduleData | null,
  error: string | null
): AppStateResponse {
  return {
    schedule,
    scheduleError: error,
    addresses: getFallbackAddresses(),
    telegram: {
      enabled: false,
      hasBotToken: false,
      botTokenMasked: '',
      botUsername: 'nomo55_bot',
      chatId: '',
      recipients: [],
      leadMinutes: 30,
      restoreLeadMinutes: 30,
      notifyOnScheduleChange: true,
      notifyOnPowerRestore: true,
      pollIntervalMinutes: 5,
    },
    logs: [],
    nextPollAt: null,
  };
}
