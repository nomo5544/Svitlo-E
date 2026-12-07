import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DiscoveredChat,
  EventLogItem,
  LeadMinutes,
  PollIntervalMinutes,
  QueueId,
  SavedAddress,
  TelegramConfigPublic,
} from '../src/types/outage.ts';

export interface TelegramConfigInternal {
  enabled: boolean;
  botToken: string;
  botUsername: string | null;
  chatId: string;
  recipients: DiscoveredChat[];
  leadMinutes: LeadMinutes;
  restoreLeadMinutes: LeadMinutes;
  notifyOnScheduleChange: boolean;
  notifyOnPowerRestore: boolean;
  pollIntervalMinutes: PollIntervalMinutes;
}

export interface PersistedStore {
  addresses: SavedAddress[];
  telegram: TelegramConfigInternal;
  lastContentHash: string | null;
  lastQueueSnapshots: Partial<Record<QueueId, string>>;
  sentAlertKeys: string[];
  logs: EventLogItem[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');

const DEFAULT_STORE: PersistedStore = {
  addresses: [],
  telegram: {
    enabled: false,
    botToken: '',
    botUsername: null,
    chatId: '',
    recipients: [],
    leadMinutes: 30,
    restoreLeadMinutes: 30,
    notifyOnScheduleChange: false,
    notifyOnPowerRestore: true,
    pollIntervalMinutes: 5,
  },
  lastContentHash: null,
  lastQueueSnapshots: {},
  sentAlertKeys: [],
  logs: [],
};

let storeCache: PersistedStore | null = null;
let writeQueue: Promise<void> = Promise.resolve();

export async function loadStore(): Promise<PersistedStore> {
  if (storeCache) return storeCache;

  try {
    const raw = await fs.readFile(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedStore>;
    const rawRecipients: DiscoveredChat[] = Array.isArray(parsed.telegram?.recipients)
      ? parsed.telegram.recipients
      : [];

    // Fallback if older config had single chatId or discoveredChatIds
    if (parsed.telegram?.chatId && !rawRecipients.some((r) => r.id === parsed.telegram?.chatId)) {
      rawRecipients.push({
        id: parsed.telegram.chatId,
        title: `Чат ${parsed.telegram.chatId}`,
        type: 'private',
      });
    }

    storeCache = {
      addresses: Array.isArray(parsed.addresses) ? parsed.addresses : [],
      telegram: {
        ...DEFAULT_STORE.telegram,
        ...(parsed.telegram ?? {}),
        recipients: rawRecipients,
      },
      lastContentHash: parsed.lastContentHash ?? null,
      lastQueueSnapshots: parsed.lastQueueSnapshots ?? {},
      sentAlertKeys: Array.isArray(parsed.sentAlertKeys)
        ? parsed.sentAlertKeys.slice(-500)
        : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, 100) : [],
    };
  } catch {
    storeCache = structuredClone(DEFAULT_STORE);
  }

  return storeCache;
}

export async function saveStore(store: PersistedStore): Promise<void> {
  storeCache = store;
  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmpPath = `${STORE_PATH}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(store, null, 2), 'utf8');
    await fs.rename(tmpPath, STORE_PATH);
  });
  await writeQueue;
}

export function getEffectiveBotToken(store: PersistedStore): string {
  const userToken = store.telegram.botToken.trim();
  if (userToken) return userToken;
  return (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
}

export function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 12) return '***';
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}

export function toPublicTelegramConfig(store: PersistedStore): TelegramConfigPublic {
  const effectiveToken = getEffectiveBotToken(store);
  return {
    enabled: store.telegram.enabled,
    hasBotToken: effectiveToken.length > 0,
    botTokenMasked: maskToken(effectiveToken),
    botUsername: store.telegram.botUsername,
    chatId: store.telegram.chatId,
    recipients: store.telegram.recipients ?? [],
    leadMinutes: store.telegram.leadMinutes,
    restoreLeadMinutes: store.telegram.restoreLeadMinutes,
    notifyOnScheduleChange: store.telegram.notifyOnScheduleChange,
    notifyOnPowerRestore: store.telegram.notifyOnPowerRestore,
    pollIntervalMinutes: store.telegram.pollIntervalMinutes,
  };
}

export function getAllRecipientChatIds(store: PersistedStore): string[] {
  const set = new Set<string>();
  if (store.telegram.chatId && store.telegram.chatId.trim()) {
    set.add(store.telegram.chatId.trim());
  }
  for (const r of store.telegram.recipients ?? []) {
    if (r.id && r.id.trim()) {
      set.add(r.id.trim());
    }
  }
  return Array.from(set);
}

export function mergeDiscoveredRecipients(
  store: PersistedStore,
  newChats: DiscoveredChat[]
): boolean {
  if (!Array.isArray(store.telegram.recipients)) {
    store.telegram.recipients = [];
  }
  let modified = false;
  for (const c of newChats) {
    if (!c.id) continue;
    const existing = store.telegram.recipients.find((r) => r.id === c.id);
    if (!existing) {
      store.telegram.recipients.push(c);
      modified = true;
    } else {
      if (c.title && c.title !== existing.title) {
        existing.title = c.title;
        modified = true;
      }
      if (c.username && c.username !== existing.username) {
        existing.username = c.username;
        modified = true;
      }
    }
  }
  return modified;
}

export async function appendLog(
  entry: Omit<EventLogItem, 'id' | 'timestamp'>
): Promise<EventLogItem> {
  const store = await loadStore();
  const item: EventLogItem = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
  };
  store.logs = [item, ...store.logs].slice(0, 100);
  await saveStore(store);
  return item;
}

export function rememberSentAlertKey(store: PersistedStore, key: string): void {
  if (!store.sentAlertKeys.includes(key)) {
    store.sentAlertKeys.push(key);
    if (store.sentAlertKeys.length > 500) {
      store.sentAlertKeys = store.sentAlertKeys.slice(-500);
    }
  }
}
