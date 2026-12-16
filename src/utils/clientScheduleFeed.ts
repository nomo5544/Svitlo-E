import { QUEUE_IDS } from '../types/outage.ts';
import type {
  AppStateResponse,
  DayQueueSchedule,
  DtekScheduleData,
  HourSlotState,
  QueueId,
  ScheduleRegion,
} from '../types/outage.ts';
import {
  formatKyivDateKeyFromTimestamp,
  formatKyivDateLabel,
  getKyivNowParts,
  isValidQueueId,
  sortQueueIds,
} from './scheduleMath.ts';

const MIRROR_URLS: Record<ScheduleRegion, string> = {
  'kyiv-region':
    'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data/kyiv-region.json',
  'kyiv-city':
    'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data/kyiv.json',
};

const CACHED_SCHEDULE_PREFIX = 'svitlo_cached_schedule_v2_';
const CACHED_QUEUE_KEY = 'svitlo_selected_queue_v1';
const CACHED_REGION_QUEUE_PREFIX = 'svitlo_selected_queue_region_v1_';
const CACHED_REGION_KEY = 'svitlo_selected_region_v1';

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

function normalizeMirrorPayload(
  raw: RawMirrorPayload,
  region: ScheduleRegion
): DtekScheduleData {
  const kyivTodayKey = getKyivNowParts().dateKey;
  const factData = raw.fact?.data ?? {};
  const timestamps = Object.keys(factData)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);

  const discoveredQueues = new Set<string>(
    region === 'kyiv-region' ? QUEUE_IDS : []
  );
  for (const ts of timestamps) {
    const dayQueues = factData[String(ts)] ?? {};
    for (const key of Object.keys(dayQueues)) {
      if (/^GPV\d+\.\d+$/.test(key)) {
        discoveredQueues.add(key);
      }
    }
  }
  const availableQueues = sortQueueIds(
    discoveredQueues.size > 0 ? discoveredQueues : QUEUE_IDS
  );

  const days: DayQueueSchedule[] = timestamps.map((ts, index) => {
    const dateKey = formatKyivDateKeyFromTimestamp(ts);
    const rawQueues = factData[String(ts)] ?? {};
    const queues = {} as Record<QueueId, Record<string, HourSlotState>>;

    for (const q of availableQueues) {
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
  for (const q of availableQueues) {
    queueNames[q] = raw.preset?.sch_names?.[q] ?? `Черга ${q.replace('GPV', '')}`;
  }

  return {
    region,
    source: 'dtek-mirror',
    sourceLabel: region === 'kyiv-city' ? 'м. Київ' : 'Київська область',
    lastFetchedAt: raw.lastUpdated ?? new Date().toISOString(),
    dtekUpdatedText: raw.fact?.update ?? '',
    attentionText: raw.attention?.text?.trim() ?? '',
    contentHash: raw.meta?.contentHash ?? String(raw.fact?.update ?? raw.lastUpdated ?? ''),
    todayTimestamp: raw.fact?.today ?? timestamps[0] ?? 0,
    days,
    availableQueues,
    queueNames,
  };
}

export function saveCachedSchedule(
  schedule: DtekScheduleData,
  region: ScheduleRegion = schedule.region ?? 'kyiv-region'
): void {
  try {
    window.localStorage.setItem(
      `${CACHED_SCHEDULE_PREFIX}${region}`,
      JSON.stringify(schedule)
    );
  } catch {
    // ignore storage quota errors
  }
}

export function loadCachedSchedule(
  region: ScheduleRegion = loadPreferredRegion()
): DtekScheduleData | null {
  try {
    const raw = window.localStorage.getItem(`${CACHED_SCHEDULE_PREFIX}${region}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DtekScheduleData;
    if (!parsed || !Array.isArray(parsed.days)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePreferredRegion(region: ScheduleRegion): void {
  try {
    window.localStorage.setItem(CACHED_REGION_KEY, region);
  } catch {
    // ignore
  }
}

export function loadPreferredRegion(): ScheduleRegion {
  try {
    const raw = window.localStorage.getItem(CACHED_REGION_KEY);
    if (raw === 'kyiv-city' || raw === 'kyiv-region') {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'kyiv-city';
}

export function savePreferredQueue(
  queue: QueueId,
  region?: ScheduleRegion
): void {
  try {
    window.localStorage.setItem(CACHED_QUEUE_KEY, queue);
    if (region) {
      window.localStorage.setItem(`${CACHED_REGION_QUEUE_PREFIX}${region}`, queue);
    }
  } catch {
    // ignore
  }
}

export function loadPreferredQueue(region?: ScheduleRegion): QueueId {
  try {
    if (region) {
      const regionSpecific = window.localStorage.getItem(
        `${CACHED_REGION_QUEUE_PREFIX}${region}`
      );
      if (isValidQueueId(regionSpecific)) {
        return regionSpecific;
      }
    }
    const raw = window.localStorage.getItem(CACHED_QUEUE_KEY);
    if (isValidQueueId(raw)) {
      return raw;
    }
  } catch {
    // ignore
  }
  return region === 'kyiv-city' ? 'GPV1.1' : 'GPV6.2';
}

export async function fetchDirectBrowserSchedule(
  region: ScheduleRegion = 'kyiv-city'
): Promise<DtekScheduleData> {
  const res = await fetch(MIRROR_URLS[region], {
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
  const normalized = normalizeMirrorPayload(json, region);
  saveCachedSchedule(normalized, region);
  return normalized;
}

export function buildStandaloneFallbackState(
  schedule: DtekScheduleData | null,
  error: string | null
): AppStateResponse {
  return {
    schedule,
    scheduleError: error,
    addresses: [],
    telegram: {
      enabled: false,
      hasBotToken: false,
      botTokenMasked: '',
      botUsername: null,
      chatId: '',
      recipients: [],
      leadMinutes: 30,
      restoreLeadMinutes: 30,
      notifyOnScheduleChange: false,
      notifyOnPowerRestore: false,
      pollIntervalMinutes: 5,
    },
    logs: [],
    nextPollAt: null,
  };
}
