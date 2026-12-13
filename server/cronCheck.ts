import fs from 'node:fs/promises';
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
import {
  discoverTelegramChats,
  sendTelegramMessage,
  verifyTelegramBot,
} from './telegramService.ts';

const ALLOWED_LEADS = new Set<LeadMinutes>([0, 15, 30, 60]);

function stripQuotes(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

function normalizeQueueId(raw: string): QueueId | null {
  const cleaned = stripQuotes(raw).replace(',', '.');
  if (!cleaned) return null;
  const match = cleaned.match(/(\d\.\d)/);
  if (match) {
    const candidate = `GPV${match[1]}`;
    return isValidQueueId(candidate) ? candidate : null;
  }
  const upper = cleaned.toUpperCase().replace(/\s+/g, '');
  const candidate = upper.startsWith('GPV') ? upper : `GPV${upper}`;
  return isValidQueueId(candidate) ? candidate : null;
}

function parseLeadMinutes(raw: string | undefined, fallback: LeadMinutes): LeadMinutes {
  const val = stripQuotes(raw);
  if (!val) return fallback;
  const num = Number(val) as LeadMinutes;
  return ALLOWED_LEADS.has(num) ? num : fallback;
}

function parseChatIds(raw: string | undefined): string[] {
  const val = stripQuotes(raw);
  if (!val) return [];
  return val
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^-?\d+$/.test(s));
}

async function writeStepSummary(lines: string[]): Promise<void> {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    await fs.appendFile(summaryPath, `${lines.join('\n')}\n`, 'utf8');
  } catch {
    // Ignore summary write errors outside GitHub Actions
  }
}

async function failWithDiagnostic(message: string, details?: string[]): Promise<never> {
  console.error(`::error::${message}`);
  console.error(`ERROR: ${message}`);
  await writeStepSummary([
    '### Помилка перевірки графіка та Telegram-сповіщень',
    '',
    `**Причина:** ${message}`,
    ...(details && details.length > 0 ? ['', ...details] : []),
  ]);
  process.exit(1);
}

async function main() {
  const store = await loadStore();
  const envToken = stripQuotes(process.env.TELEGRAM_BOT_TOKEN);
  const effectiveToken = envToken || getEffectiveBotToken(store);

  if (!effectiveToken) {
    await failWithDiagnostic(
      'Не задано секрет TELEGRAM_BOT_TOKEN у GitHub Repository Settings -> Secrets and variables -> Actions.',
      [
        'Додайте **Repository secret** з назвою `TELEGRAM_BOT_TOKEN` (токен від `@BotFather`).',
      ]
    );
  }

  // Verify bot token first so invalid tokens give an immediate clear error
  const botCheck = await verifyTelegramBot(effectiveToken);
  if (!botCheck.ok) {
    await failWithDiagnostic(
      `Некоректний або неробочий TELEGRAM_BOT_TOKEN: ${botCheck.error ?? 'помилка перевірки токена'}.`,
      ['Перевірте значення секрету `TELEGRAM_BOT_TOKEN` у **Settings → Secrets and variables → Actions**.']
    );
  }

  // Never persist an env-supplied bot token into cached store.json
  if (envToken) {
    store.telegram.botToken = '';
  }

  store.telegram.enabled = true;
  store.telegram.botUsername = botCheck.username ?? store.telegram.botUsername;
  store.telegram.leadMinutes = parseLeadMinutes(
    process.env.LEAD_MINUTES,
    store.telegram.leadMinutes ?? 30
  );
  store.telegram.restoreLeadMinutes = parseLeadMinutes(
    process.env.RESTORE_LEAD_MINUTES,
    store.telegram.restoreLeadMinutes ?? 30
  );

  const notifyChangeRaw = stripQuotes(process.env.NOTIFY_ON_SCHEDULE_CHANGE);
  if (notifyChangeRaw) {
    const val = notifyChangeRaw.toLowerCase();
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
  const rawQueues = stripQuotes(process.env.DTEK_QUEUE);
  if (rawQueues) {
    const parsedQueues = rawQueues
      .split(/[;\n]+|(?<!\d)[,\s]+(?!\d)/)
      .map(normalizeQueueId)
      .filter((q): q is QueueId => q !== null);

    // Fallback: extract all X.Y matches directly (handles "6.2", "6,2", "6.2, 3.1")
    const queueList: QueueId[] =
      parsedQueues.length > 0
        ? parsedQueues
        : Array.from(rawQueues.matchAll(/(\d)[.,](\d)/g))
            .map((m) => normalizeQueueId(`${m[1]}.${m[2]}`))
            .filter((q): q is QueueId => q !== null);

    if (queueList.length === 0) {
      await failWithDiagnostic(
        `Некоректне значення DTEK_QUEUE="${rawQueues}". Вкажіть номер черги, наприклад 6.2.`,
        ['Допустимі черги: `1.1`, `1.2`, `2.1`, `2.2`, `3.1`, `3.2`, `4.1`, `4.2`, `5.1`, `5.2`, `6.1`, `6.2`.']
      );
    }

    const labelEnv = stripQuotes(process.env.ADDRESS_LABEL);
    const cityEnv = stripQuotes(process.env.ADDRESS_CITY);
    const streetEnv = stripQuotes(process.env.ADDRESS_STREET);
    const houseEnv = stripQuotes(process.env.ADDRESS_HOUSE);

    const nextAddresses: SavedAddress[] = queueList.map((queue, idx) => {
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
    await failWithDiagnostic(
      'Не задано DTEK_QUEUE у GitHub Secrets/Variables (наприклад, 6.2).',
      ['Додайте секрет або змінну `DTEK_QUEUE` зі значенням вашої черги (напр. `6.2`).']
    );
  }

  await saveStore(store);

  // Discover any newly started bot chats and evaluate advance warnings
  const result = await syncAndEvaluateAlerts({ forceFetch: true, logSync: false });
  const updatedStore = await loadStore();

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
  const timeStr = `${kyiv.dateKey} ${String(kyiv.hour).padStart(2, '0')}:${String(kyiv.minute).padStart(2, '0')}`;

  console.log(
    `[Kyiv ${timeStr}] Bot: @${botCheck.username ?? 'unknown'}, Recipients: ${recipientIds.length}, Addresses: ${finalStore.addresses.length}`
  );

  if (result.error && !result.schedule) {
    await failWithDiagnostic(`Не вдалося отримати графік: ${result.error}`);
  }

  const summaryLines: string[] = [
    '### Перевірка графіка та Telegram-сповіщень',
    '',
    `- **Час (Київ):** ${timeStr}`,
    `- **Бот:** @${botCheck.username ?? 'bot'}`,
    `- **Отримувачів:** ${recipientIds.length}${recipientIds.length > 0 ? ` (${recipientIds.join(', ')})` : ''}`,
    `- **Попередження:** за ${finalStore.telegram.leadMinutes} хв до вимкнення / за ${finalStore.telegram.restoreLeadMinutes} хв до увімкнення`,
  ];

  if (result.schedule) {
    for (const addr of finalStore.addresses) {
      const snap = computePowerSnapshot(result.schedule.days, addr.queue);
      const statusText = `Queue ${addr.queue}: state=${snap.currentState}, next=${snap.nextTransitionKind ?? 'none'} at ${snap.nextTransitionAtTime ?? '-'} (in ${snap.nextTransitionInMinutes ?? '-'} min)`;
      console.log(statusText);
      summaryLines.push(`- **${statusText}**`);

      if (result.sentCount > 0) {
        console.log(`Alerts delivered in this run: ${result.sentCount}`);
        summaryLines.push(`- *Результат:* надіслано сповіщень: **${result.sentCount}**`);
      } else if (result.sendErrors.length > 0) {
        console.error(`Telegram send errors: ${result.sendErrors.join('; ')}`);
        summaryLines.push(`- *Помилка надсилання Telegram:* ${result.sendErrors.join('; ')}`);
      } else {
        const lead =
          snap.nextTransitionKind === 'to_off'
            ? finalStore.telegram.leadMinutes
            : finalStore.telegram.restoreLeadMinutes;
        if (snap.nextTransitionInMinutes !== null && snap.nextTransitionInMinutes > lead + 5) {
          summaryLines.push(
            `- *Результат:* сповіщення не надсилалося, оскільки найближча зміна (${snap.nextTransitionKind === 'to_off' ? 'вимкнення' : 'увімкнення'} о ${snap.nextTransitionAtTime}) більше ніж за ${lead} хв.`
          );
        } else if (snap.nextTransitionKind === null) {
          summaryLines.push(`- *Результат:* на найближчі години змін у графіку не заплановано.`);
        } else {
          summaryLines.push(`- *Результат:* сповіщення для цієї події вже було надіслано раніше.`);
        }
      }
    }
  }

  if (result.sendErrors.length > 0 && result.sentCount === 0) {
    await writeStepSummary(summaryLines);
    await failWithDiagnostic(
      `Помилка надсилання сповіщення в Telegram: ${result.sendErrors.join('; ')}`
    );
  }

  if (recipientIds.length === 0) {
    console.warn(
      '::warning::Не знайдено жодного отримувача (TELEGRAM_CHAT_IDS порожній і немає активних /start чатів).'
    );
    summaryLines.push(
      '',
      '> **Увага:** список отримувачів порожній. Додайте `TELEGRAM_CHAT_IDS` у GitHub Secrets або надішліть `/start` боту в Telegram.'
    );
  }

  // Optional manual test broadcast from workflow_dispatch
  if (stripQuotes(process.env.FORCE_TEST_MESSAGE).toLowerCase() === 'true') {
    if (recipientIds.length === 0) {
      await failWithDiagnostic(
        'Не знайдено отримувачів для тестового повідомлення. Додайте TELEGRAM_CHAT_IDS у GitHub Secrets або надішліть боту /start.'
      );
    }
    const targetAddr = finalStore.addresses.find((a) => a.isPrimary) ?? finalStore.addresses[0];
    const msg = buildMinimalistTelegramMessage(targetAddr, result.schedule);
    let okCount = 0;
    const errors: string[] = [];
    for (const chatId of recipientIds) {
      const sent = await sendTelegramMessage(effectiveToken, chatId, msg);
      if (sent.ok) {
        okCount += 1;
      } else {
        const errText = `${chatId}: ${sent.error ?? 'error'}`;
        errors.push(errText);
        console.error(`Failed to send test to ${errText}`);
      }
    }
    console.log(`Manual test broadcast complete: ${okCount}/${recipientIds.length} delivered.`);
    summaryLines.push(
      `- **Тестова розсилка:** доставлено ${okCount} із ${recipientIds.length}`
    );
    if (okCount === 0) {
      await failWithDiagnostic(
        `Тестове повідомлення не доставлено жодному отримувачу (${errors.join('; ') || 'помилка Telegram API'}).`
      );
    }
  }

  await writeStepSummary(summaryLines);
}

main().catch(async (err) => {
  const msg = err instanceof Error ? err.message : String(err);
  await failWithDiagnostic(`Критична помилка скрипта: ${msg}`);
});
