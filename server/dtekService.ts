import crypto from 'node:crypto';
import { QUEUE_IDS } from '../src/types/outage.ts';
import type {
  DayQueueSchedule,
  DtekScheduleData,
  HourSlotState,
  QueueId,
  ScheduleRegion,
} from '../src/types/outage.ts';
import {
  formatKyivDateKeyFromTimestamp,
  formatKyivDateLabel,
  getKyivNowParts,
  sortQueueIds,
} from '../src/utils/scheduleMath.ts';

const REGION_ENDPOINTS: Record<
  ScheduleRegion,
  { directUrl: string; filePath: string; title: string }
> = {
  'kyiv-region': {
    directUrl: 'https://www.dtek-krem.com.ua/ua/shutdowns',
    filePath: 'data/kyiv-region.json',
    title: 'Київська область',
  },
  'kyiv-city': {
    directUrl: 'https://www.dtek-kem.com.ua/ua/shutdowns',
    filePath: 'data/kyiv.json',
    title: 'м. Київ',
  },
};

const MIRROR_REPOS = [
  'uapowerguardkit/outage-data-ua',
  'Baskerville42/outage-data-ua',
] as const;

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'uk-UA,uk;q=0.9,en-US;q=0.8,en;q=0.7',
};

interface RawDtekPayload {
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

const cachedSchedules: Partial<
  Record<ScheduleRegion, { data: DtekScheduleData; fetchedAtMs: number }>
> = {};

function getScheduleTimestampMs(schedule: DtekScheduleData | null | undefined): number {
  if (!schedule?.lastFetchedAt) return 0;
  const ms = Date.parse(schedule.lastFetchedAt);
  return Number.isFinite(ms) ? ms : 0;
}

function extractJsAssignmentJson(html: string, variableName: string): unknown | null {
  const marker = `${variableName} = `;
  const idx = html.indexOf(marker);
  if (idx === -1) return null;

  const start = html.indexOf('{', idx + marker.length);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\') {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const jsonSlice = html.slice(start, i + 1);
          try {
            return JSON.parse(jsonSlice);
          } catch {
            return null;
          }
        }
      }
    }
  }

  return null;
}

function normalizeDtekPayload(
  raw: RawDtekPayload,
  source: 'dtek-direct' | 'dtek-mirror',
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

  const contentHash =
    raw.meta?.contentHash ??
    crypto.createHash('sha256').update(JSON.stringify(factData)).digest('hex');

  return {
    region,
    source,
    sourceLabel: REGION_ENDPOINTS[region].title,
    lastFetchedAt: raw.lastUpdated ?? new Date().toISOString(),
    dtekUpdatedText: raw.fact?.update ?? '',
    attentionText: raw.attention?.text?.trim() ?? '',
    contentHash,
    todayTimestamp: raw.fact?.today ?? timestamps[0] ?? 0,
    days,
    availableQueues,
    queueNames,
  };
}

async function tryFetchDirectDtek(
  region: ScheduleRegion
): Promise<DtekScheduleData | null> {
  try {
    const res = await fetch(REGION_ENDPOINTS[region].directUrl, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    if (
      html.includes('_Incapsula_Resource') ||
      !html.includes('DisconSchedule.fact')
    ) {
      return null;
    }

    const fact = extractJsAssignmentJson(html, 'DisconSchedule.fact') as RawDtekPayload['fact'] | null;
    const preset = extractJsAssignmentJson(html, 'DisconSchedule.preset') as RawDtekPayload['preset'] | null;
    if (!fact?.data) return null;

    const attentionMatch = html.match(/class="[^"]*discon-attention[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const attentionText = attentionMatch
      ? attentionMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      : '';

    return normalizeDtekPayload(
      {
        fact,
        preset: preset ?? undefined,
        attention: attentionText ? { text: attentionText } : undefined,
        lastUpdated: new Date().toISOString(),
      },
      'dtek-direct',
      region
    );
  } catch {
    return null;
  }
}

async function fetchMirrorUrl(
  url: string,
  region: ScheduleRegion
): Promise<DtekScheduleData> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const json = (await res.json()) as RawDtekPayload;
  if (!json.fact?.data) {
    throw new Error('Некоректний формат графіка');
  }
  return normalizeDtekPayload(json, 'dtek-mirror', region);
}

async function fetchCommitShaMirror(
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
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!shaRes.ok) return null;
    const sha = (await shaRes.text()).trim();
    if (!/^[a-f0-9]{40}$/i.test(sha)) return null;
    return await fetchMirrorUrl(
      `https://raw.githubusercontent.com/${repo}/${sha}/${filePath}`,
      region
    );
  } catch {
    return null;
  }
}

async function fetchMirrorDtek(
  region: ScheduleRegion,
  forceBypassCdn = false
): Promise<DtekScheduleData> {
  const { filePath, title } = REGION_ENDPOINTS[region];
  const tasks: Array<Promise<DtekScheduleData | null>> = MIRROR_REPOS.map((repo) =>
    fetchMirrorUrl(`https://raw.githubusercontent.com/${repo}/main/${filePath}`, region)
  );
  if (forceBypassCdn) {
    tasks.push(fetchCommitShaMirror(MIRROR_REPOS[0], filePath, region));
  }

  const settled = await Promise.allSettled(tasks);
  const candidates = settled
    .filter(
      (r): r is PromiseFulfilledResult<DtekScheduleData | null> =>
        r.status === 'fulfilled' && r.value !== null
    )
    .map((r) => r.value as DtekScheduleData);

  if (candidates.length === 0) {
    throw new Error(`Помилка отримання даних ${title}`);
  }

  candidates.sort((a, b) => getScheduleTimestampMs(b) - getScheduleTimestampMs(a));
  let best = candidates[0];

  if (!forceBypassCdn && Date.now() - getScheduleTimestampMs(best) > 120_000) {
    const shaFresh = await fetchCommitShaMirror(MIRROR_REPOS[0], filePath, region);
    if (shaFresh && getScheduleTimestampMs(shaFresh) > getScheduleTimestampMs(best)) {
      best = shaFresh;
    }
  }

  return best;
}

export async function getDtekSchedule(
  region: ScheduleRegion = 'kyiv-region',
  force = false
): Promise<DtekScheduleData> {
  const now = Date.now();
  const cached = cachedSchedules[region];
  if (!force && cached && now - cached.fetchedAtMs < 15_000) {
    return cached.data;
  }

  const [directRes, mirrorRes] = await Promise.allSettled([
    tryFetchDirectDtek(region),
    fetchMirrorDtek(region, force),
  ]);

  const direct = directRes.status === 'fulfilled' ? directRes.value : null;
  const mirror = mirrorRes.status === 'fulfilled' ? mirrorRes.value : null;

  let chosen = direct ?? mirror;
  if (!chosen) {
    if (cached) return cached.data;
    throw new Error(`Помилка отримання даних ${REGION_ENDPOINTS[region].title}`);
  }

  if (
    cached &&
    chosen.source !== 'dtek-direct' &&
    getScheduleTimestampMs(cached.data) > getScheduleTimestampMs(chosen)
  ) {
    chosen = cached.data;
  }

  cachedSchedules[region] = { data: chosen, fetchedAtMs: now };
  return chosen;
}

export async function getDtekKremSchedule(force = false): Promise<DtekScheduleData> {
  return getDtekSchedule('kyiv-region', force);
}
