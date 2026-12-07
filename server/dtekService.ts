import crypto from 'node:crypto';
import { QUEUE_IDS } from '../src/types/outage.ts';
import type {
  DayQueueSchedule,
  DtekScheduleData,
  HourSlotState,
  QueueId,
} from '../src/types/outage.ts';
import {
  formatKyivDateKeyFromTimestamp,
  formatKyivDateLabel,
  getKyivNowParts,
} from '../src/utils/scheduleMath.ts';

const DIRECT_DTEK_URL = 'https://www.dtek-krem.com.ua/ua/shutdowns';
const DIRECT_DTEK_AJAX_URL = 'https://www.dtek-krem.com.ua/ua/ajax';
const MIRROR_DTEK_URL =
  'https://raw.githubusercontent.com/uapowerguardkit/outage-data-ua/main/data/kyiv-region.json';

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

let cachedSchedule: { data: DtekScheduleData; fetchedAtMs: number } | null = null;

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
  source: 'dtek-direct' | 'dtek-mirror'
): DtekScheduleData {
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

  const contentHash =
    raw.meta?.contentHash ??
    crypto.createHash('sha256').update(JSON.stringify(factData)).digest('hex');

  return {
    source,
    sourceLabel:
      source === 'dtek-direct'
        ? 'Пряме підключення до dtek-krem.com.ua'
        : 'Синхронізований фід ДТЕК КРЕМ (dtek-krem.com.ua)',
    lastFetchedAt: raw.lastUpdated ?? new Date().toISOString(),
    dtekUpdatedText: raw.fact?.update ?? '',
    attentionText: raw.attention?.text?.trim() ?? '',
    contentHash,
    todayTimestamp: raw.fact?.today ?? timestamps[0] ?? 0,
    days,
    queueNames,
  };
}

async function tryFetchDirectDtek(): Promise<DtekScheduleData | null> {
  try {
    const res = await fetch(DIRECT_DTEK_URL, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(5500),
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
      'dtek-direct'
    );
  } catch {
    return null;
  }
}

async function fetchMirrorDtek(): Promise<DtekScheduleData> {
  const res = await fetch(MIRROR_DTEK_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`Помилка отримання даних ДТЕК КРЕМ (HTTP ${res.status})`);
  }
  const json = (await res.json()) as RawDtekPayload;
  if (!json.fact?.data) {
    throw new Error('Отримано некоректний формат графіка ДТЕК КРЕМ');
  }
  return normalizeDtekPayload(json, 'dtek-mirror');
}

export async function getDtekKremSchedule(force = false): Promise<DtekScheduleData> {
  const now = Date.now();
  if (!force && cachedSchedule && now - cachedSchedule.fetchedAtMs < 60_000) {
    return cachedSchedule.data;
  }

  const direct = await tryFetchDirectDtek();
  const data = direct ?? (await fetchMirrorDtek());
  cachedSchedule = { data, fetchedAtMs: now };
  return data;
}

export interface DtekAddressLookupResult {
  ok: boolean;
  wafBlocked?: boolean;
  queue?: QueueId;
  subType?: string;
  startDate?: string;
  endDate?: string;
  message: string;
}

export async function lookupAddressOnDtek(
  city: string,
  street: string,
  house: string
): Promise<DtekAddressLookupResult> {
  const cleanCity = city.trim();
  const cleanStreet = street.trim();
  const cleanHouse = house.trim();

  if (!cleanCity || !cleanStreet || !cleanHouse) {
    return {
      ok: false,
      message: 'Вкажіть населений пункт, вулицю та номер будинку для перевірки.',
    };
  }

  try {
    const pageRes = await fetch(DIRECT_DTEK_URL, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(6000),
    });
    const html = await pageRes.text();

    if (html.includes('_Incapsula_Resource') || !html.includes('csrf-token')) {
      return {
        ok: false,
        wafBlocked: true,
        message:
          'Сайт dtek-krem.com.ua обмежив автоматичний пошук адреси із серверної IP-адреси (захист Imperva). Оберіть чергу ГПВ вручну нижче — після цього моніторинг графіка й сповіщення працюватимуть автоматично.',
      };
    }

    const csrfMatch = html.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
    const csrfToken = csrfMatch?.[1] ?? '';
    const setCookies = pageRes.headers.getSetCookie?.() ?? [];
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');

    const body = new URLSearchParams();
    body.append('method', 'getHomeNum');
    body.append('data[0][name]', 'city');
    body.append('data[0][value]', cleanCity);
    body.append('data[1][name]', 'street');
    body.append('data[1][value]', cleanStreet);

    const ajaxRes = await fetch(DIRECT_DTEK_AJAX_URL, {
      method: 'POST',
      headers: {
        ...BROWSER_HEADERS,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': csrfToken,
        Cookie: cookieHeader,
        Referer: DIRECT_DTEK_URL,
      },
      body: body.toString(),
      signal: AbortSignal.timeout(6000),
    });

    if (!ajaxRes.ok) {
      return {
        ok: false,
        message: `ДТЕК КРЕМ повернув помилку HTTP ${ajaxRes.status} під час пошуку будинку.`,
      };
    }

    const payload = (await ajaxRes.json()) as {
      result?: boolean;
      data?: Record<
        string,
        {
          sub_type?: string;
          start_date?: string;
          end_date?: string;
          sub_type_reason?: string[];
        }
      >;
    };

    const houseRecord =
      payload.data?.[cleanHouse] ??
      Object.entries(payload.data ?? {}).find(
        ([key]) => key.toLowerCase() === cleanHouse.toLowerCase()
      )?.[1];

    if (!houseRecord) {
      return {
        ok: false,
        message:
          'Будинок не знайдено у відповіді ДТЕК КРЕМ. Перевірте написання населеного пункту/вулиці або оберіть чергу вручну.',
      };
    }

    const foundQueue = houseRecord.sub_type_reason?.find((reason) =>
      (QUEUE_IDS as readonly string[]).includes(reason)
    ) as QueueId | undefined;

    return {
      ok: true,
      queue: foundQueue,
      subType: houseRecord.sub_type,
      startDate: houseRecord.start_date,
      endDate: houseRecord.end_date,
      message: foundQueue
        ? `Знайдено чергу на dtek-krem.com.ua: ${foundQueue.replace('GPV', 'Черга ')}`
        : 'Адресу знайдено, але черга ГПВ не вказана у відповіді.',
    };
  } catch {
    return {
      ok: false,
      wafBlocked: true,
      message:
        'Не вдалося підключитися до пошуку адрес dtek-krem.com.ua. Оберіть чергу ГПВ вручну зі списку.',
    };
  }
}
