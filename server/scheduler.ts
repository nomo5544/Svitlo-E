import crypto from 'node:crypto';
import type {
  DtekScheduleData,
  HalfHourPowerState,
  QueueId,
  SavedAddress,
} from '../src/types/outage.ts';
import {
  computePowerSnapshot,
  expandDayQueueTo48Slots,
  formatQueueLabel,
  getKyivNowParts,
  slotIndexToTimeLabel,
} from '../src/utils/scheduleMath.ts';
import { getDtekKremSchedule } from './dtekService.ts';
import {
  appendLog,
  getAllRecipientChatIds,
  getEffectiveBotToken,
  loadStore,
  mergeDiscoveredRecipients,
  rememberSentAlertKey,
  saveStore,
} from './store.ts';
import {
  discoverTelegramChats,
  escapeTelegramHtml,
  sendTelegramMessage,
} from './telegramService.ts';

let latestSchedule: DtekScheduleData | null = null;
let latestScheduleError: string | null = null;
let lastFetchTimestampMs = 0;
let nextPollAtIso: string | null = null;
let intervalHandle: ReturnType<typeof setInterval> | null = null;
let isTickRunning = false;

export function getSchedulerSnapshot(): {
  schedule: DtekScheduleData | null;
  scheduleError: string | null;
  nextPollAt: string | null;
} {
  return {
    schedule: latestSchedule,
    scheduleError: latestScheduleError,
    nextPollAt: nextPollAtIso,
  };
}

function hashQueueSchedule(schedule: DtekScheduleData, queue: QueueId): string {
  const payload = schedule.days.map((d) => ({
    dateKey: d.dateKey,
    slots: d.queues[queue] ?? {},
  }));
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function buildMinimalistTelegramMessage(
  address: SavedAddress | null,
  schedule: DtekScheduleData | null,
  now = new Date()
): string {
  let line1 = 'Світло є - відключень не заплановано';
  let line2 = 'наступне вимкнення: не заплановано';
  let reasonStr = 'стабілізаційні';

  if (schedule && address) {
    const queue = address.queue;
    const kyiv = getKyivNowParts(now);
    const todayDay = schedule.days.find((d) => d.dateKey === kyiv.dateKey) ?? schedule.days[0];
    const todayIdx = todayDay ? schedule.days.indexOf(todayDay) : 0;
    const tomorrowDay = todayIdx >= 0 ? schedule.days[todayIdx + 1] : undefined;

    const todaySlots = todayDay ? expandDayQueueTo48Slots(todayDay.queues?.[queue]) : [];
    const tomorrowSlots = tomorrowDay ? expandDayQueueTo48Slots(tomorrowDay.queues?.[queue]) : [];
    const combinedSlots = [...todaySlots, ...tomorrowSlots];

    const curIdx = kyiv.slotIndex;
    const currentState = combinedSlots[curIdx] ?? 'on';

    const stateLabel =
      currentState === 'on'
        ? 'Світло є'
        : currentState === 'off'
          ? 'Світло відсутнє'
          : 'Можливе відключення';

    // Transition 1 (Immediate next change: off -> on OR on -> off)
    let idx1: number | null = null;
    let state1: HalfHourPowerState | null = null;
    for (let i = curIdx + 1; i < combinedSlots.length; i++) {
      if (combinedSlots[i] !== currentState) {
        idx1 = i;
        state1 = combinedSlots[i];
        break;
      }
    }

    // Transition 2 (Subsequent change after state1 ends)
    let idx2: number | null = null;
    let state2: HalfHourPowerState | null = null;
    if (idx1 !== null && state1 !== null) {
      for (let i = idx1 + 1; i < combinedSlots.length; i++) {
        if (combinedSlots[i] !== state1) {
          idx2 = i;
          state2 = combinedSlots[i];
          break;
        }
      }
    }

    // Transition 3 (When state2 ends)
    let idx3: number | null = null;
    if (idx2 !== null && state2 !== null) {
      for (let i = idx2 + 1; i < combinedSlots.length; i++) {
        if (combinedSlots[i] !== state2) {
          idx3 = i;
          break;
        }
      }
    }

    // 1. Поточний стан - найближча зміна о ...
    if (idx1 !== null && state1 !== null) {
      const isTomorrow1 = idx1 >= 48;
      const when1 = isTomorrow1 ? 'завтра о ' : 'о ';
      const t1 = slotIndexToTimeLabel(idx1 % 48);
      const action1 = state1 === 'on' ? 'ввімкнення' : 'вимкнення';
      line1 = `${stateLabel} - ${action1} ${when1}${t1}`;
    } else {
      line1 =
        currentState === 'on'
          ? `${stateLabel} - відключень не заплановано`
          : `${stateLabel} - час ввімкнення невідомий`;
    }

    // 2. наступне ввімкнення / вимкнення: ЧЧ:ХХ - ЧЧ:ХХ
    if (idx2 !== null && state2 !== null) {
      const isTomorrow2 = idx2 >= 48;
      const when2 = isTomorrow2 ? 'завтра ' : '';
      const t2Start = slotIndexToTimeLabel(idx2 % 48);
      let t2End = '24:00';
      if (idx3 !== null) {
        t2End = idx2 < 48 && idx3 === 48 ? '24:00' : slotIndexToTimeLabel(idx3 % 48);
      }
      const action2 = state2 === 'on' ? 'наступне ввімкнення' : 'наступне вимкнення';
      line2 = `${action2}: ${when2}${t2Start} - ${t2End}`;
    } else if (idx1 !== null && state1 !== null) {
      if (state1 === 'off' || state1 === 'maybe') {
        line2 = 'наступне ввімкнення: після 24:00 (графік на завтра не опубліковано)';
      } else {
        line2 = 'наступне вимкнення: не заплановано';
      }
    } else {
      line2 =
        currentState === 'on'
          ? 'наступне вимкнення: не заплановано'
          : 'наступне ввімкнення: невідомо';
    }

    // 3. Причина відключення
    if (schedule.attentionText) {
      const low = schedule.attentionText
        .toLowerCase()
        .replace(/уникнути\s+екстрених\s+відключень/g, '');
      if (low.includes('стабілізацій')) {
        reasonStr = 'стабілізаційні';
      } else if (low.includes('екстрен') || low.includes('аварійн')) {
        reasonStr = 'екстрені';
      } else if (low.includes('планов')) {
        reasonStr = 'планові';
      }
    }
  }

  const lines = [
    line1,
    line2,
    `відключення ${reasonStr}.`,
  ];

  return lines.map((l) => escapeTelegramHtml(l)).join('\n');
}

export async function syncAndEvaluateAlerts(options?: {
  forceFetch?: boolean;
  logSync?: boolean;
}): Promise<{
  schedule: DtekScheduleData | null;
  error: string | null;
  sentCount: number;
  sendErrors: string[];
}> {
  const store = await loadStore();
  const pollMs = store.telegram.pollIntervalMinutes * 60_000;
  const nowMs = Date.now();
  let sentCount = 0;
  const sendErrors: string[] = [];

  const shouldFetch =
    options?.forceFetch === true ||
    latestSchedule === null ||
    nowMs - lastFetchTimestampMs >= pollMs;

  if (shouldFetch) {
    try {
      const fresh = await getDtekKremSchedule(options?.forceFetch === true);
      latestSchedule = fresh;
      latestScheduleError = null;
      lastFetchTimestampMs = nowMs;
      nextPollAtIso = new Date(nowMs + pollMs).toISOString();

      if (options?.logSync) {
        await appendLog({
          type: 'sync',
          title: 'Оновлено графік',
          message: `Успішна синхронізація розкладу.`,
          status: 'ok',
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Помилка синхронізації.';
      latestScheduleError = msg;
      nextPollAtIso = new Date(nowMs + pollMs).toISOString();
      await appendLog({
        type: 'sync',
        title: 'Помилка синхронізації',
        message: msg,
        status: 'error',
      });
      return { schedule: latestSchedule, error: msg, sentCount, sendErrors };
    }
  }

  const schedule = latestSchedule;
  if (!schedule) {
    return { schedule: null, error: latestScheduleError, sentCount, sendErrors };
  }

  const botToken = getEffectiveBotToken(store);
  if (botToken) {
    try {
      const discovery = await discoverTelegramChats(botToken);
      if (discovery.ok && discovery.chats.length > 0) {
        mergeDiscoveredRecipients(store, discovery.chats);
      }
    } catch {
      // Ignore discovery errors during background check
    }
  }

  const recipientChatIds = getAllRecipientChatIds(store);
  const canSendTelegram =
    store.telegram.enabled && botToken.length > 0 && recipientChatIds.length > 0;

  const monitoredAddresses = store.addresses.filter((a) => a.notificationsEnabled);

  // 1. Schedule change alert
  const checkedQueues = new Set<QueueId>();
  for (const addr of monitoredAddresses) {
    if (checkedQueues.has(addr.queue)) continue;
    checkedQueues.add(addr.queue);

    const newHash = hashQueueSchedule(schedule, addr.queue);
    const prevHash = store.lastQueueSnapshots[addr.queue];
    store.lastQueueSnapshots[addr.queue] = newHash;

    if (prevHash && prevHash !== newHash) {
      const affected = monitoredAddresses.filter((a) => a.queue === addr.queue);
      for (const target of affected) {
        await appendLog({
          type: 'schedule_change',
          title: `Змінено графік (${formatQueueLabel(target.queue)})`,
          message: `Оновився розклад для адреси «${target.label}».`,
          addressLabel: target.label,
          status: 'warn',
        });

        if (canSendTelegram && store.telegram.notifyOnScheduleChange) {
          const text = buildMinimalistTelegramMessage(target, schedule);
          for (const targetChatId of recipientChatIds) {
            const sent = await sendTelegramMessage(botToken, targetChatId, text);
            if (sent.ok) sentCount += 1;
            else sendErrors.push(`${targetChatId}: ${sent.error ?? 'Помилка'}`);
            await appendLog({
              type: sent.ok ? 'telegram_sent' : 'telegram_error',
              title: sent.ok ? 'Повідомлення про зміну графіка (усім)' : 'Помилка Telegram',
              message: sent.ok ? `Надіслано в чат ${targetChatId}.` : sent.error ?? 'Помилка',
              addressLabel: target.label,
              status: sent.ok ? 'ok' : 'error',
            });
          }
        }
      }
    }
  }

  // 2. Advance warning before outage AND advance warning before power restoration (on-warning)
  // These alerts trigger STRICTLY ONCE per event, exactly within the configured lead window before the transition.
  if (canSendTelegram && monitoredAddresses.length > 0) {
    const kyiv = getKyivNowParts();

    for (const addr of monitoredAddresses) {
      const snap = computePowerSnapshot(schedule.days, addr.queue);
      const eventDate = snap.nextTransitionDateKey || kyiv.dateKey;

      const leadTolerance = 5; // 5-min buffer so runs slightly before :30 don't miss the window

      // Single advance warning before outage (off)
      if (
        store.telegram.leadMinutes > 0 &&
        snap.nextTransitionKind === 'to_off' &&
        snap.nextTransitionAtTime &&
        snap.nextTransitionInMinutes !== null &&
        snap.nextTransitionInMinutes > 0 &&
        snap.nextTransitionInMinutes <= store.telegram.leadMinutes + leadTolerance
      ) {
        const dedupeKey = `warn-off:${addr.id}:${eventDate}:${snap.nextTransitionAtTime}:${store.telegram.leadMinutes}`;
        if (!store.sentAlertKeys.includes(dedupeKey)) {
          const text = buildMinimalistTelegramMessage(addr, schedule);
          let delivered = 0;
          for (const targetChatId of recipientChatIds) {
            const sent = await sendTelegramMessage(botToken, targetChatId, text);
            if (sent.ok) {
              delivered += 1;
              sentCount += 1;
            } else {
              sendErrors.push(`${targetChatId}: ${sent.error ?? 'Помилка надсилання'}`);
            }
            await appendLog({
              type: sent.ok ? 'outage_warning' : 'telegram_error',
              title: sent.ok
                ? `Попередження за ~${snap.nextTransitionInMinutes} хв до вимкнення (о ${snap.nextTransitionAtTime})`
                : 'Помилка Telegram',
              message: sent.ok
                ? `Надіслано в чат ${targetChatId}. Наступне сповіщення буде лише перед новою подією.`
                : sent.error ?? 'Помилка надсилання',
              addressLabel: addr.label,
              status: sent.ok ? 'warn' : 'error',
            });
          }
          if (delivered > 0) {
            rememberSentAlertKey(store, dedupeKey);
          }
        }
      }

      // Single advance warning before restoration (on)
      if (
        store.telegram.restoreLeadMinutes > 0 &&
        snap.nextTransitionKind === 'to_on' &&
        snap.nextTransitionAtTime &&
        snap.nextTransitionInMinutes !== null &&
        snap.nextTransitionInMinutes > 0 &&
        snap.nextTransitionInMinutes <= store.telegram.restoreLeadMinutes + leadTolerance
      ) {
        const dedupeKey = `warn-on:${addr.id}:${eventDate}:${snap.nextTransitionAtTime}:${store.telegram.restoreLeadMinutes}`;
        if (!store.sentAlertKeys.includes(dedupeKey)) {
          const text = buildMinimalistTelegramMessage(addr, schedule);
          let delivered = 0;
          for (const targetChatId of recipientChatIds) {
            const sent = await sendTelegramMessage(botToken, targetChatId, text);
            if (sent.ok) {
              delivered += 1;
              sentCount += 1;
            } else {
              sendErrors.push(`${targetChatId}: ${sent.error ?? 'Помилка надсилання'}`);
            }
            await appendLog({
              type: sent.ok ? 'power_restore' : 'telegram_error',
              title: sent.ok
                ? `Попередження за ~${snap.nextTransitionInMinutes} хв до увімкнення (о ${snap.nextTransitionAtTime})`
                : 'Помилка Telegram',
              message: sent.ok
                ? `Надіслано в чат ${targetChatId}. Наступне сповіщення буде лише перед новою подією.`
                : sent.error ?? 'Помилка надсилання',
              addressLabel: addr.label,
              status: sent.ok ? 'ok' : 'error',
            });
          }
          if (delivered > 0) {
            rememberSentAlertKey(store, dedupeKey);
          }
        }
      }

      // Fallback catch-up: if power state changed according to schedule but advance warning was missed (e.g. runner delayed)
      if (!store.lastPowerStates) {
        store.lastPowerStates = {};
      }
      const prevPowerState = store.lastPowerStates[addr.queue];
      const curPowerState = snap.currentState;
      store.lastPowerStates[addr.queue] = curPowerState;

      if (prevPowerState && prevPowerState !== curPowerState) {
        const todayDay =
          schedule.days.find((d) => d.dateKey === kyiv.dateKey) ?? schedule.days[0];
        const todaySlots = todayDay
          ? expandDayQueueTo48Slots(todayDay.queues?.[addr.queue])
          : [];
        let transitionStartSlot = kyiv.slotIndex;
        while (
          transitionStartSlot > 0 &&
          todaySlots[transitionStartSlot - 1] === curPowerState
        ) {
          transitionStartSlot -= 1;
        }
        const transitionStartTime = slotIndexToTimeLabel(transitionStartSlot);

        const transitionDedupeKey = `state-change:${addr.id}:${kyiv.dateKey}:${transitionStartSlot}:${curPowerState}`;
        if (!store.sentAlertKeys.includes(transitionDedupeKey)) {
          const hadWarnOff = store.sentAlertKeys.some((k) =>
            k.startsWith(`warn-off:${addr.id}:${kyiv.dateKey}:${transitionStartTime}`)
          );
          const hadWarnOn = store.sentAlertKeys.some((k) =>
            k.startsWith(`warn-on:${addr.id}:${kyiv.dateKey}:${transitionStartTime}`)
          );

          // Only send if the advance warning was missed
          if (!hadWarnOff && !hadWarnOn) {
            const text = buildMinimalistTelegramMessage(addr, schedule);
            let delivered = 0;
            for (const targetChatId of recipientChatIds) {
              const sent = await sendTelegramMessage(botToken, targetChatId, text);
              if (sent.ok) {
                delivered += 1;
                sentCount += 1;
              } else {
                sendErrors.push(`${targetChatId}: ${sent.error ?? 'Помилка надсилання'}`);
              }
              await appendLog({
                type: curPowerState === 'on' ? 'power_restore' : 'outage_warning',
                title: sent.ok
                  ? `Зміна стану за графіком: ${curPowerState === 'on' ? 'Світло є' : 'Світла немає'}`
                  : 'Помилка Telegram',
                message: sent.ok
                  ? `Надіслано в чат ${targetChatId} (попередження за ${store.telegram.leadMinutes} хв було пропущено через затримку запуску).`
                  : sent.error ?? 'Помилка надсилання',
                addressLabel: addr.label,
                status: sent.ok ? 'ok' : 'error',
              });
            }
            if (delivered > 0) {
              rememberSentAlertKey(store, transitionDedupeKey);
            }
          } else {
            rememberSentAlertKey(store, transitionDedupeKey);
          }
        }
      }
    }
  }

  await saveStore(store);
  return {
    schedule: latestSchedule,
    error: latestScheduleError,
    sentCount,
    sendErrors,
  };
}

export function startScheduler(): void {
  if (intervalHandle) return;

  void syncAndEvaluateAlerts({ forceFetch: true, logSync: true });

  intervalHandle = setInterval(() => {
    if (isTickRunning) return;
    isTickRunning = true;
    void syncAndEvaluateAlerts({ forceFetch: false, logSync: false }).finally(() => {
      isTickRunning = false;
    });
  }, 60_000);
}
