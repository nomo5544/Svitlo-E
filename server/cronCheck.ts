import type { LeadMinutes, QueueId, SavedAddress } from '../src/types/outage.ts';
import {
  computePowerSnapshot,
  getKyivNowParts,
  isValidQueueId,
} from '../src/utils/scheduleMath.ts';
import {
  buildMinimalistTelegramMessage,
  syncAndEvaluateAlerts,
} from './scheduler.ts';
import {
  getAllRecipientChatIds,
  getEffectiveBotToken,
  loadStore,
  mergeDiscoveredRecipients,
  saveStore,
} from './store.ts';
import { discoverTelegramChats, sendTelegramMessage } from './telegramService.ts';

const ALLOWED_LEADS = new Set<LeadMinutes>([0, 15, 30, 60]);

function normalizeQueueId(raw: string): QueueId | null {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (!cleaned) return null;
  const candidate = cleaned.startsWith('GPV') ? cleaned : `GPV${cleaned}`;
  return isValidQueueId(candidate) ? candidate : null;
}

function parseLeadMinutes(raw: string | undefined, fallback: LeadMinutes): LeadMinutes {
  if (!raw || !raw.trim()) return fallback;
  const num = Number(raw.trim()) as LeadMinutes;
  return ALLOWED_LEADS.has(num) ? num : fallback;
}

function parseChatIds(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^-?\d+$/.test(s));
}

async function main() {
  const store = await loadStore();
  const envToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const effectiveToken = envToken || getEffectiveBotToken(store);

  if (!effectiveToken) {
    console.error(
      'ERROR: TELEGRAM_BOT_TOKEN is missing. Add TELEGRAM_BOT_TOKEN in GitHub Repository Settings -> Secrets and variables -> Actions.'
    );
    process.exit(1);
  }

  // Never persist an env-supplied bot token into cached store.json
  if (envToken) {
    store.telegram.botToken = '';
  }

  store.telegram.enabled = true;
  store.telegram.leadMinutes = parseLeadMinutes(
    process.env.LEAD_MINUTES,
    store.telegram.leadMinutes ?? 30
  );
  store.telegram.restoreLeadMinutes = parseLeadMinutes(
    process.env.RESTORE_LEAD_MINUTES,
    store.telegram.restoreLeadMinutes ?? 30
  );

  if (process.env.NOTIFY_ON_SCHEDULE_CHANGE !== undefined && process.env.NOTIFY_ON_SCHEDULE_CHANGE !== '') {
    const val = process.env.NOTIFY_ON_SCHEDULE_CHANGE.trim().toLowerCase();
    store.telegram.notifyOnScheduleChange = val === 'true' || val === '1' || val === 'yes';
  }

  // Merge configured Chat IDs from env
  const envChatIds = parseChatIds(process.env.TELEGRAM_CHAT_IDS);
  if (envChatIds.length > 0) {
    mergeDiscoveredRecipients(
      store,
      envChatIds.map((id) => ({
        id,
        title: `Чат ${id}`,
        type: 'manual',
      }))
    );
    if (!store.telegram.chatId) {
      store.telegram.chatId = envChatIds[0];
    }
  }

  // Ensure queues/addresses from DTEK_QUEUE env (if provided)
  const rawQueues = (process.env.DTEK_QUEUE ?? '').trim();
  if (rawQueues) {
    const parsedQueues = rawQueues
      .split(/[\s,;]+/)
      .map(normalizeQueueId)
      .filter((q): q is QueueId => q !== null);

    if (parsedQueues.length === 0) {
      console.error(
        `ERROR: Invalid DTEK_QUEUE="${rawQueues}". Expected values like 6.2 or GPV6.2.`
      );
      process.exit(1);
    }

    const labelEnv = (process.env.ADDRESS_LABEL ?? '').trim();
    const cityEnv = (process.env.ADDRESS_CITY ?? '').trim();
    const streetEnv = (process.env.ADDRESS_STREET ?? '').trim();
    const houseEnv = (process.env.ADDRESS_HOUSE ?? '').trim();

    const nextAddresses: SavedAddress[] = parsedQueues.map((queue, idx) => {
      const existing = store.addresses.find((a) => a.queue === queue);
      return {
        id: existing?.id ?? `gh-cron-${queue}`,
        label: labelEnv || existing?.label || `Черга ${queue.replace('GPV', '')}`,
        city: cityEnv || existing?.city || 'Київська область',
        street: streetEnv || existing?.street || '',
        house: houseEnv || existing?.house || '',
        queue,
        isPrimary: idx === 0,
        notificationsEnabled: true,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
    });
    store.addresses = nextAddresses;
  }

  if (store.addresses.length === 0) {
    console.error(
      'ERROR: DTEK_QUEUE is not set and no saved addresses exist. Add DTEK_QUEUE (e.g. 6.2) in GitHub Repository Secrets or Variables.'
    );
    process.exit(1);
  }

  await saveStore(store);

  // Discover any newly started bot chats and evaluate advance warnings
  const result = await syncAndEvaluateAlerts({ forceFetch: true, logSync: false });
  const updatedStore = await loadStore();

  // Also ensure discovery ran if env token was used
  if (getAllRecipientChatIds(updatedStore).length === 0) {
    const discovery = await discoverTelegramChats(effectiveToken);
    if (discovery.ok && discovery.chats.length > 0) {
      mergeDiscoveredRecipients(updatedStore, discovery.chats);
      await saveStore(updatedStore);
    }
  }

  const finalStore = await loadStore();
  const recipientIds = getAllRecipientChatIds(finalStore);
  const kyiv = getKyivNowParts();

  console.log(
    `[Kyiv ${kyiv.dateKey} ${String(kyiv.hour).padStart(2, '0')}:${String(kyiv.minute).padStart(2, '0')}] Recipients: ${recipientIds.length}, Addresses: ${finalStore.addresses.length}`
  );

  if (result.error && !result.schedule) {
    console.error(`ERROR fetching schedule: ${result.error}`);
    process.exit(1);
  }

  if (result.schedule) {
    for (const addr of finalStore.addresses) {
      const snap = computePowerSnapshot(result.schedule.days, addr.queue);
      console.log(
        `Queue ${addr.queue}: state=${snap.currentState}, next=${snap.nextTransitionKind ?? 'none'} at ${snap.nextTransitionAtTime ?? '-'} (in ${snap.nextTransitionInMinutes ?? '-'} min)`
      );
    }
  }

  // Optional manual test broadcast from workflow_dispatch
  if (process.env.FORCE_TEST_MESSAGE === 'true') {
    if (recipientIds.length === 0) {
      console.error('ERROR: No recipients found to send test message.');
      process.exit(1);
    }
    const targetAddr = finalStore.addresses.find((a) => a.isPrimary) ?? finalStore.addresses[0];
    const msg = buildMinimalistTelegramMessage(targetAddr, result.schedule);
    let okCount = 0;
    for (const chatId of recipientIds) {
      const sent = await sendTelegramMessage(effectiveToken, chatId, msg);
      if (sent.ok) {
        okCount += 1;
      } else {
        console.error(`Failed to send test to ${chatId}: ${sent.error}`);
      }
    }
    console.log(`Manual test broadcast complete: ${okCount}/${recipientIds.length} delivered.`);
    if (okCount === 0) process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal cron error:', err);
  process.exit(1);
});
