import crypto from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  LeadMinutes,
  PollIntervalMinutes,
  SavedAddress,
  ScheduleRegion,
} from './src/types/outage.ts';
import { isValidQueueId } from './src/utils/scheduleMath.ts';
import { getDtekSchedule, lookupAddressOnDtek } from './server/dtekService.ts';
import {
  buildMinimalistTelegramMessage,
  getSchedulerSnapshot,
  startScheduler,
  syncAndEvaluateAlerts,
} from './server/scheduler.ts';
import {
  appendLog,
  getAllRecipientChatIds,
  getEffectiveBotToken,
  loadStore,
  mergeDiscoveredRecipients,
  saveStore,
  toPublicTelegramConfig,
} from './server/store.ts';
import {
  discoverTelegramChats,
  isValidTelegramToken,
  sendTelegramMessage,
  verifyTelegramBot,
} from './server/telegramService.ts';

dotenv.config();

const PORT = 3000;
const ALLOWED_LEAD_MINUTES = new Set<LeadMinutes>([0, 15, 30, 60]);
const ALLOWED_POLL_MINUTES = new Set<PollIntervalMinutes>([5, 10, 15, 30]);

function cleanString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Current application state (schedule + addresses + masked telegram config + logs)
  app.get('/api/state', async (req, res) => {
    const region: ScheduleRegion =
      req.query.region === 'kyiv-city' ? 'kyiv-city' : 'kyiv-region';
    const store = await loadStore();

    if (region === 'kyiv-city') {
      try {
        const citySchedule = await getDtekSchedule('kyiv-city', false);
        const snap = getSchedulerSnapshot();
        res.json({
          schedule: citySchedule,
          scheduleError: null,
          addresses: store.addresses,
          telegram: toPublicTelegramConfig(store),
          logs: store.logs,
          nextPollAt: snap.nextPollAt,
        });
      } catch (err) {
        const snap = getSchedulerSnapshot();
        res.json({
          schedule: null,
          scheduleError:
            err instanceof Error
              ? err.message
              : 'Не вдалося завантажити графік м. Києва.',
          addresses: store.addresses,
          telegram: toPublicTelegramConfig(store),
          logs: store.logs,
          nextPollAt: snap.nextPollAt,
        });
      }
      return;
    }

    const snap = getSchedulerSnapshot();

    if (!snap.schedule && !snap.scheduleError) {
      await syncAndEvaluateAlerts({ forceFetch: true, logSync: true });
    }

    const updatedSnap = getSchedulerSnapshot();
    res.json({
      schedule: updatedSnap.schedule,
      scheduleError: updatedSnap.scheduleError,
      addresses: store.addresses,
      telegram: toPublicTelegramConfig(store),
      logs: store.logs,
      nextPollAt: updatedSnap.nextPollAt,
    });
  });

  // Manual force refresh from DTEK
  app.post('/api/schedule/refresh', async (req, res) => {
    const region: ScheduleRegion =
      req.query.region === 'kyiv-city' || req.body?.region === 'kyiv-city'
        ? 'kyiv-city'
        : 'kyiv-region';

    if (region === 'kyiv-city') {
      try {
        const citySchedule = await getDtekSchedule('kyiv-city', true);
        const store = await loadStore();
        const snap = getSchedulerSnapshot();
        res.json({
          ok: true,
          schedule: citySchedule,
          scheduleError: null,
          logs: store.logs,
          nextPollAt: snap.nextPollAt,
        });
      } catch (err) {
        const store = await loadStore();
        const snap = getSchedulerSnapshot();
        res.json({
          ok: false,
          schedule: null,
          scheduleError:
            err instanceof Error
              ? err.message
              : 'Не вдалося оновити графік м. Києва.',
          logs: store.logs,
          nextPollAt: snap.nextPollAt,
        });
      }
      return;
    }

    const result = await syncAndEvaluateAlerts({ forceFetch: true, logSync: true });
    const store = await loadStore();
    const snap = getSchedulerSnapshot();
    res.json({
      ok: result.error === null,
      schedule: snap.schedule,
      scheduleError: result.error,
      logs: store.logs,
      nextPollAt: snap.nextPollAt,
    });
  });

  // Direct DTEK KREM address-to-queue lookup attempt
  app.post('/api/dtek/lookup-address', async (req, res) => {
    const city = cleanString(req.body?.city, 120);
    const street = cleanString(req.body?.street, 150);
    const house = cleanString(req.body?.house, 30);

    const lookup = await lookupAddressOnDtek(city, street, house);
    res.json(lookup);
  });

  // Add a saved address
  app.post('/api/addresses', async (req, res) => {
    const rawLabel = cleanString(req.body?.label, 60);
    const city = cleanString(req.body?.city, 120);
    const street = cleanString(req.body?.street, 150);
    const house = cleanString(req.body?.house, 30);
    const queue = req.body?.queue;
    const isPrimary = Boolean(req.body?.isPrimary);
    const notificationsEnabled = req.body?.notificationsEnabled !== false;

    if (!city) {
      res.status(400).json({
        error: 'Вкажіть населений пункт (місто, смт або село).',
      });
      return;
    }
    if (!isValidQueueId(queue)) {
      res.status(400).json({ error: 'Оберіть коректну чергу ГПВ (1.1 – 6.2).' });
      return;
    }

    const label = rawLabel || city;
    const store = await loadStore();
    const shouldBePrimary = isPrimary || store.addresses.length === 0;
    if (shouldBePrimary) {
      store.addresses = store.addresses.map((a) => ({ ...a, isPrimary: false }));
    }

    const created: SavedAddress = {
      id: crypto.randomUUID(),
      label,
      city,
      street,
      house,
      queue,
      isPrimary: shouldBePrimary,
      notificationsEnabled,
      createdAt: new Date().toISOString(),
    };

    store.addresses.push(created);
    await saveStore(store);

    const detailsText = [created.city, created.street, created.house]
      .filter(Boolean)
      .join(', ');

    await appendLog({
      type: 'address',
      title: `Додано адресу «${created.label}»`,
      message: `${detailsText} (Черга ${created.queue.replace('GPV', '')})`,
      addressLabel: created.label,
      status: 'ok',
    });

    const latestStore = await loadStore();
    res.status(201).json({ address: created, addresses: latestStore.addresses, logs: latestStore.logs });
  });

  // Update a saved address
  app.put('/api/addresses/:id', async (req, res) => {
    const id = cleanString(req.params.id, 80);
    const store = await loadStore();
    const existing = store.addresses.find((a) => a.id === id);

    if (!existing) {
      res.status(404).json({ error: 'Адресу не знайдено.' });
      return;
    }

    const city = req.body?.city !== undefined ? cleanString(req.body.city, 120) : existing.city;
    const street = req.body?.street !== undefined ? cleanString(req.body.street, 150) : existing.street;
    const house = req.body?.house !== undefined ? cleanString(req.body.house, 30) : existing.house;
    const rawLabel = req.body?.label !== undefined ? cleanString(req.body.label, 60) : existing.label;
    const label = rawLabel || city;
    const queue = req.body?.queue !== undefined ? req.body.queue : existing.queue;
    const notificationsEnabled =
      req.body?.notificationsEnabled !== undefined
        ? Boolean(req.body.notificationsEnabled)
        : existing.notificationsEnabled;
    const isPrimary =
      req.body?.isPrimary !== undefined ? Boolean(req.body.isPrimary) : existing.isPrimary;

    if (!city) {
      res.status(400).json({ error: 'Вкажіть населений пункт.' });
      return;
    }
    if (!isValidQueueId(queue)) {
      res.status(400).json({ error: 'Некоректна черга ГПВ.' });
      return;
    }

    if (isPrimary) {
      store.addresses = store.addresses.map((a) => ({ ...a, isPrimary: a.id === id }));
    }

    store.addresses = store.addresses.map((a) =>
      a.id === id
        ? {
            ...a,
            label,
            city,
            street,
            house,
            queue,
            isPrimary,
            notificationsEnabled,
          }
        : a
    );

    await saveStore(store);
    res.json({ addresses: store.addresses });
  });

  // Delete a saved address
  app.delete('/api/addresses/:id', async (req, res) => {
    const id = cleanString(req.params.id, 80);
    const store = await loadStore();
    const target = store.addresses.find((a) => a.id === id);
    if (!target) {
      res.status(404).json({ error: 'Адресу не знайдено.' });
      return;
    }

    store.addresses = store.addresses.filter((a) => a.id !== id);
    if (target.isPrimary && store.addresses.length > 0) {
      store.addresses[0] = { ...store.addresses[0], isPrimary: true };
    }

    await saveStore(store);
    await appendLog({
      type: 'address',
      title: `Видалено адресу «${target.label}»`,
      message: `${target.city}, ${target.street}, ${target.house}`,
      addressLabel: target.label,
      status: 'warn',
    });

    const latestStore = await loadStore();
    res.json({ addresses: latestStore.addresses, logs: latestStore.logs });
  });

  // Save Telegram configuration
  app.post('/api/telegram/config', async (req, res) => {
    const store = await loadStore();
    const incomingToken = cleanString(req.body?.botToken, 120);
    const clearToken = Boolean(req.body?.clearToken);
    const chatId = cleanString(req.body?.chatId, 40);
    const enabled = Boolean(req.body?.enabled);
    const leadMinutes = Number(req.body?.leadMinutes) as LeadMinutes;
    const restoreLeadMinutes = Number(req.body?.restoreLeadMinutes) as LeadMinutes;
    const pollIntervalMinutes = Number(req.body?.pollIntervalMinutes) as PollIntervalMinutes;
    const notifyOnScheduleChange = Boolean(req.body?.notifyOnScheduleChange);
    const notifyOnPowerRestore = Boolean(req.body?.notifyOnPowerRestore);

    if (chatId && !/^-?\d+$/.test(chatId)) {
      res.status(400).json({
        error: 'Chat ID має містити лише цифри (напр. 123456789 або -100123456789).',
      });
      return;
    }

    if (!ALLOWED_LEAD_MINUTES.has(leadMinutes) || !ALLOWED_LEAD_MINUTES.has(restoreLeadMinutes)) {
      res.status(400).json({ error: 'Некоректний час попередження.' });
      return;
    }

    if (!ALLOWED_POLL_MINUTES.has(pollIntervalMinutes)) {
      res.status(400).json({ error: 'Некоректний інтервал перевірки.' });
      return;
    }

    if (clearToken) {
      store.telegram.botToken = '';
      store.telegram.botUsername = null;
    } else if (incomingToken) {
      if (!isValidTelegramToken(incomingToken)) {
        res.status(400).json({
          error: 'Некоректний формат Telegram Bot Token. Перевірте токен з @BotFather.',
        });
        return;
      }
      const check = await verifyTelegramBot(incomingToken);
      if (!check.ok) {
        res.status(400).json({ error: check.error ?? 'Токен не пройшов перевірку.' });
        return;
      }
      store.telegram.botToken = incomingToken;
      store.telegram.botUsername = check.username ?? null;
    }

    store.telegram.chatId = chatId;
    store.telegram.enabled = enabled;
    store.telegram.leadMinutes = leadMinutes;
    store.telegram.restoreLeadMinutes = restoreLeadMinutes;
    store.telegram.pollIntervalMinutes = pollIntervalMinutes;
    store.telegram.notifyOnScheduleChange = notifyOnScheduleChange;
    store.telegram.notifyOnPowerRestore = notifyOnPowerRestore;

    await saveStore(store);

    await appendLog({
      type: 'telegram_sent',
      title: 'Збережено налаштування Telegram',
      message: store.telegram.enabled
        ? `Автосповіщення увімкнено (одноразові попередження за ${store.telegram.leadMinutes} хв до вимкнення та за ${store.telegram.restoreLeadMinutes} хв до увімкнення).`
        : 'Автосповіщення вимкнено.',
      status: 'ok',
    });

    const latestStore = await loadStore();
    res.json({
      telegram: toPublicTelegramConfig(latestStore),
      logs: latestStore.logs,
    });
  });

  // Verify Bot Token via Telegram getMe
  app.post('/api/telegram/verify', async (req, res) => {
    const store = await loadStore();
    const rawToken = cleanString(req.body?.botToken, 120) || getEffectiveBotToken(store);
    if (!rawToken) {
      res.status(400).json({ ok: false, error: 'Введіть Telegram Bot Token.' });
      return;
    }
    const result = await verifyTelegramBot(rawToken);
    if (result.ok && result.username) {
      store.telegram.botUsername = result.username;
      await saveStore(store);
    }
    res.json(result);
  });

  // Discover Chat IDs from recent messages sent to the bot
  app.post('/api/telegram/discover-chats', async (req, res) => {
    const store = await loadStore();
    const rawToken = cleanString(req.body?.botToken, 120) || getEffectiveBotToken(store);
    if (!rawToken) {
      res.status(400).json({
        ok: false,
        chats: [],
        error: 'Спочатку введіть або збережіть Telegram Bot Token.',
      });
      return;
    }
    const result = await discoverTelegramChats(rawToken);
    if (result.ok && result.chats.length > 0) {
      mergeDiscoveredRecipients(store, result.chats);
      await saveStore(store);
    }
    const updated = await loadStore();
    res.json({
      ok: result.ok,
      chats: result.chats,
      recipients: updated.telegram.recipients,
      error: result.error,
    });
  });

  // Manually add a recipient chat ID
  app.post('/api/telegram/recipients', async (req, res) => {
    const store = await loadStore();
    const id = cleanString(req.body?.chatId, 40);
    const title = cleanString(req.body?.title, 60) || `Чат ${id}`;
    if (!id || !/^-?\d+$/.test(id)) {
      res.status(400).json({ error: 'Вкажіть коректний числовий Chat ID.' });
      return;
    }
    mergeDiscoveredRecipients(store, [{ id, title, type: 'manual' }]);
    if (!store.telegram.chatId) {
      store.telegram.chatId = id;
    }
    await saveStore(store);
    const updated = await loadStore();
    res.json({ recipients: updated.telegram.recipients });
  });

  // Remove a recipient chat ID
  app.delete('/api/telegram/recipients/:id', async (req, res) => {
    const store = await loadStore();
    const id = cleanString(req.params.id, 40);
    store.telegram.recipients = (store.telegram.recipients ?? []).filter((r) => r.id !== id);
    if (store.telegram.chatId === id) {
      store.telegram.chatId = store.telegram.recipients[0]?.id ?? '';
    }
    await saveStore(store);
    const updated = await loadStore();
    res.json({ recipients: updated.telegram.recipients });
  });

  // Send a real test notification to ALL connected users in Telegram
  app.post('/api/telegram/test', async (req, res) => {
    const store = await loadStore();
    const token = cleanString(req.body?.botToken, 120) || getEffectiveBotToken(store);
    const incomingChatId = cleanString(req.body?.chatId, 40);
    const addressId = cleanString(req.body?.addressId, 80);

    if (!token) {
      res.status(400).json({
        ok: false,
        error: 'Вкажіть або збережіть Telegram Bot Token.',
      });
      return;
    }

    // Auto-discover anyone who just pressed /start
    try {
      const discovery = await discoverTelegramChats(token);
      if (discovery.ok && discovery.chats.length > 0) {
        mergeDiscoveredRecipients(store, discovery.chats);
        await saveStore(store);
      }
    } catch {
      // ignore
    }

    if (incomingChatId && /^-?\d+$/.test(incomingChatId)) {
      mergeDiscoveredRecipients(store, [{ id: incomingChatId, title: `Чат ${incomingChatId}`, type: 'manual' }]);
      await saveStore(store);
    }

    const allChatIds = getAllRecipientChatIds(store);

    if (allChatIds.length === 0) {
      res.status(400).json({
        ok: false,
        error: 'Не знайдено жодного отримувача. Відкрийте вашого бота в Telegram і надішліть йому команду /start або введіть Chat ID.',
      });
      return;
    }

    const snap = getSchedulerSnapshot();
    const targetAddr =
      store.addresses.find((a) => a.id === addressId) ??
      store.addresses.find((a) => a.isPrimary) ??
      store.addresses[0] ??
      null;

    const text = buildMinimalistTelegramMessage(targetAddr, snap.schedule);

    let sentSuccess = 0;
    const errors: string[] = [];

    for (const targetChatId of allChatIds) {
      const sent = await sendTelegramMessage(token, targetChatId, text);
      if (sent.ok) {
        sentSuccess += 1;
      } else if (sent.error) {
        errors.push(`${targetChatId}: ${sent.error}`);
      }
    }

    const isOk = sentSuccess > 0;
    await appendLog({
      type: isOk ? 'telegram_sent' : 'telegram_error',
      title: isOk
        ? `Надіслано тестове повідомлення усім (${sentSuccess} із ${allChatIds.length})`
        : 'Помилка надсилання тестового повідомлення',
      message: isOk
        ? `Успішно доставлено до ${sentSuccess} чатів (${allChatIds.join(', ')}).`
        : errors.join('; ') || 'Помилка доставки',
      addressLabel: targetAddr?.label,
      status: isOk ? 'ok' : 'error',
    });

    const latestStore = await loadStore();
    if (!isOk) {
      res.status(400).json({
        ok: false,
        error: errors[0] ?? 'Не вдалося надіслати жодному отримувачу.',
        logs: latestStore.logs,
      });
      return;
    }

    res.json({
      ok: true,
      recipientsCount: allChatIds.length,
      successCount: sentSuccess,
      logs: latestStore.logs,
    });
  });

  // Clear event logs
  app.delete('/api/logs', async (_req, res) => {
    const store = await loadStore();
    store.logs = [];
    await saveStore(store);
    res.json({ logs: [] });
  });

  // Vite dev middleware or production static assets
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (isProd && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
    startScheduler();
  });
}

void createApp();
