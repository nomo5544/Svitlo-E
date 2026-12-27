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

const MIRROR_REPOS = [
  'uapowerguardkit/outage-data-ua',
  'Baskerville42/outage-data-ua',
] as const;

const REGION_FILES: Record<ScheduleRegion, string> = {
  'kyiv-region': 'data/kyiv-region.json',
  'kyiv-city': 'data/kyiv.json',
};

const CACHED_SCHEDULE_PREFIX = 'svitlo_cached_schedule_v2_';
const CACHED_HISTORY_PREFIX = 'svitlo_day_history_v1_';
const MAX_HISTORY_DAYS = 5;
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

function getScheduleTimestampMs(schedule: DtekScheduleData | null | undefined): number {
  if (!schedule?.lastFetchedAt) return 0;
  const ms = Date.parse(schedule.lastFetchedAt);
  return Number.isFinite(ms) ? ms : 0;
}

function hasAnyDayQueueData(day: DayQueueSchedule | null | undefined): boolean {
  if (!day?.queues) return false;
  return Object.values(day.queues).some(
    (hoursMap) => hoursMap && Object.keys(hoursMap).length > 0
  );
}

function loadDayHistoryMap(region: ScheduleRegion): Record<string, DayQueueSchedule> {
  try {
    const raw = window.localStorage.getItem(`${CACHED_HISTORY_PREFIX}${region}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, DayQueueSchedule>;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed;
  } catch {
    return {};
  }
}

function archiveDaysToHistory(
  days: DayQueueSchedule[],
  region: ScheduleRegion
): void {
  if (!Array.isArray(days) || days.length === 0) return;
  try {
    const existing = loadDayHistoryMap(region);
    let changed = false;

    for (const day of days) {
      if (!day?.dateKey || !hasAnyDayQueueData(day)) continue;
      existing[day.dateKey] = {
        ...day,
        isToday: false,
        isTomorrow: false,
      };
      changed = true;
    }

    if (!changed) return;

    const sortedKeys = Object.keys(existing).sort();
    const keysToKeep =
      sortedKeys.length > MAX_HISTORY_DAYS
        ? sortedKeys.slice(sortedKeys.length - MAX_HISTORY_DAYS)
        : sortedKeys;
    const trimmed: Record<string, DayQueueSchedule> = {};
    for (const key of keysToKeep) {
      trimmed[key] = existing[key];
    }

    window.localStorage.setItem(
      `${CACHED_HISTORY_PREFIX}${region}`,
      JSON.stringify(trimmed)
    );
  } catch {
    // ignore storage quota errors
  }
}

export function loadHistoricalDay(
  region: ScheduleRegion,
  dateKey: string
): DayQueueSchedule | null {
  if (!dateKey) return null;
  const history = loadDayHistoryMap(region);
  const fromHistory = history[dateKey];
  if (fromHistory && hasAnyDayQueueData(fromHistory)) {
    return {
      ...fromHistory,
      isToday: false,
      isTomorrow: false,
    };
  }
  const cached = loadCachedSchedule(region);
  const fromCached = cached?.days.find(
    (d) => d.dateKey === dateKey && hasAnyDayQueueData(d)
  );
  if (fromCached) {
    return {
      ...fromCached,
      isToday: false,
      isTomorrow: false,
    };
  }
  return null;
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
  archiveDaysToHistory(schedule.days, region);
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
  region: ScheduleRegion
): void {
  try {
    window.localStorage.setItem(`${CACHED_REGION_QUEUE_PREFIX}${region}`, queue);
  } catch {
    // ignore
  }
}

export function loadPreferredQueue(region: ScheduleRegion): QueueId {
  try {
    const regionSpecific = window.localStorage.getItem(
      `${CACHED_REGION_QUEUE_PREFIX}${region}`
    );
    if (isValidQueueId(regionSpecific)) {
      return regionSpecific;
    }
    if (region === 'kyiv-region') {
      const legacy = window.localStorage.getItem(CACHED_QUEUE_KEY);
      if (isValidQueueId(legacy) && /^GPV[1-6]\.[12]$/.test(legacy)) {
        return legacy;
      }
    }
  } catch {
    // ignore
  }
  return region === 'kyiv-city' ? 'GPV1.1' : 'GPV6.2';
}

async function fetchJsonFromRawUrl(
  url: string,
  region: ScheduleRegion,
  timeoutMs = 15000
): Promise<DtekScheduleData> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const json = (await res.json()) as RawMirrorPayload;
  if (!json.fact?.data) {
    throw new Error('Некоректний формат графіка');
  }
  return normalizeMirrorPayload(json, region);
}

async function fetchLatestViaCommitSha(
  repo: string,
  filePath: string,
  region: ScheduleRegion
): Promise<DtekScheduleData | null> {
  try {
    const shaRes = await fetch(
      `https://api.github.com/repos/${repo}/commits/main`,
      {
        headers: { Accept: 'application/vnd.github.sha' },
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!shaRes.ok) return null;
    const sha = (await shaRes.text()).trim();
    if (!/^[a-f0-9]{40}$/i.test(sha)) return null;
    return await fetchJsonFromRawUrl(
      `https://raw.githubusercontent.com/${repo}/${sha}/${filePath}`,
      region,
      12000
    );
  } catch {
    return null;
  }
}

export async function fetchDirectBrowserSchedule(
  region: ScheduleRegion = 'kyiv-city',
  forceBypassCdn = false
): Promise<DtekScheduleData> {
  const filePath = REGION_FILES[region];
  const rawPromises = MIRROR_REPOS.map((repo) =>
    fetchJsonFromRawUrl(
      `https://raw.githubusercontent.com/${repo}/main/${filePath}`,
      region,
      15000
    )
  );

  // When manually checking or when raw may be CDN-delayed, also check commit SHA in parallel
  const allPromises: Array<Promise<DtekScheduleData | null>> = [...rawPromises];
  if (forceBypassCdn) {
    allPromises.push(fetchLatestViaCommitSha(MIRROR_REPOS[0], filePath, region));
  }

  const settled = await Promise.allSettled(allPromises);
  const candidates = settled
    .filter(
      (r): r is PromiseFulfilledResult<DtekScheduleData | null> =>
        r.status === 'fulfilled' && r.value !== null
    )
    .map((r) => r.value as DtekScheduleData);

  if (candidates.length === 0) {
    throw new Error('Не вдалося завантажити графік');
  }

  candidates.sort(
    (a, b) => getScheduleTimestampMs(b) - getScheduleTimestampMs(a)
  );
  let best = candidates[0];

  // If the freshest mirror response is still > 3 min old, do a quick commit-SHA bypass check
  const ageMs = Date.now() - getScheduleTimestampMs(best);
  if (!forceBypassCdn && ageMs > 180_000) {
    const shaFresh = await fetchLatestViaCommitSha(
      MIRROR_REPOS[0],
      filePath,
      region
    );
    if (
      shaFresh &&
      getScheduleTimestampMs(shaFresh) > getScheduleTimestampMs(best)
    ) {
      best = shaFresh;
    }
  }

  // Never overwrite a newer cached schedule with an older CDN copy
  const existingCached = loadCachedSchedule(region);
  if (
    existingCached &&
    getScheduleTimestampMs(existingCached) > getScheduleTimestampMs(best)
  ) {
    return existingCached;
  }

  saveCachedSchedule(best, region);
  return best;
}

export function buildStandaloneFallbackState(
  schedule: DtekScheduleData | null,
  error: string | null
): AppStateResponse {
  return {
    schedule,
    scheduleError: error,
  };
}
