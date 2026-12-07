import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  Info,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import {
  DtekScheduleData,
  LeadMinutes,
  PollIntervalMinutes,
  SavedAddress,
  TelegramConfigPublic,
} from '../types/outage.ts';
import { computePowerSnapshot } from '../utils/scheduleMath.ts';

interface TelegramSettingsProps {
  telegram: TelegramConfigPublic;
  addresses: SavedAddress[];
  schedule?: DtekScheduleData | null;
  activeAddress?: SavedAddress | null;
  onRefreshState: () => Promise<void>;
}

export function TelegramSettings({
  telegram,
  addresses,
  schedule,
  activeAddress,
  onRefreshState,
}: TelegramSettingsProps) {
  const [enabled, setEnabled] = useState(telegram.enabled);
  const [botTokenInput, setBotTokenInput] = useState('');
  const [manualChatId, setManualChatId] = useState('');
  const [manualChatTitle, setManualChatTitle] = useState('');
  const [leadMinutes, setLeadMinutes] = useState<LeadMinutes>(telegram.leadMinutes);
  const [restoreLeadMinutes, setRestoreLeadMinutes] = useState<LeadMinutes>(
    telegram.restoreLeadMinutes ?? 30
  );
  const [notifyOnScheduleChange, setNotifyOnScheduleChange] = useState(
    telegram.notifyOnScheduleChange
  );
  const [notifyOnPowerRestore, setNotifyOnPowerRestore] = useState(
    telegram.notifyOnPowerRestore
  );
  const [pollIntervalMinutes, setPollIntervalMinutes] = useState<PollIntervalMinutes>(
    telegram.pollIntervalMinutes
  );

  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [testing, setTesting] = useState(false);
  const [addingRecipient, setAddingRecipient] = useState(false);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    setEnabled(telegram.enabled);
    setLeadMinutes(telegram.leadMinutes);
    setRestoreLeadMinutes(telegram.restoreLeadMinutes ?? 30);
    setNotifyOnScheduleChange(telegram.notifyOnScheduleChange);
    setNotifyOnPowerRestore(telegram.notifyOnPowerRestore);
    setPollIntervalMinutes(telegram.pollIntervalMinutes);
  }, [telegram]);

  const allRecipients = telegram.recipients ?? [];
  const recipientsCount = allRecipients.length;

  async function handleVerifyBot() {
    setVerifying(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/telegram/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botToken: botTokenInput }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        username?: string;
        error?: string;
      };
      if (data.ok) {
        setFeedback({
          ok: true,
          message: `Бот @${data.username ?? 'bot'} успішно перевірений і готовий до надсилання.`,
        });
        await onRefreshState();
      } else {
        setFeedback({ ok: false, message: data.error ?? 'Помилка перевірки токена.' });
      }
    } catch {
      setFeedback({ ok: false, message: 'Не вдалося перевірити токен бота.' });
    } finally {
      setVerifying(false);
    }
  }

  async function handleDiscoverChats() {
    setDiscovering(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/telegram/discover-chats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botToken: botTokenInput }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        chats: Array<{ id: string; title: string }>;
        recipients?: Array<{ id: string; title: string }>;
        error?: string;
      };
      if (!data.ok) {
        setFeedback({ ok: false, message: data.error ?? 'Не вдалося знайти користувачів.' });
        return;
      }
      await onRefreshState();
      const count = data.recipients?.length ?? data.chats?.length ?? 0;
      if (count === 0) {
        setFeedback({
          ok: false,
          message:
            'Користувачів ще не знайдено. Будь ласка, відкрийте вашого бота в Telegram, натисніть /start (або надішліть будь-яке повідомлення), потім натисніть цю кнопку знову.',
        });
      } else {
        setFeedback({
          ok: true,
          message: `Знайдено та додано отримувачів: ${count}. Вони всі отримуватимуть сповіщення.`,
        });
      }
    } catch {
      setFeedback({ ok: false, message: 'Помилка пошуку користувачів бота.' });
    } finally {
      setDiscovering(false);
    }
  }

  async function handleAddManualRecipient(e: FormEvent) {
    e.preventDefault();
    if (!manualChatId.trim()) return;
    setAddingRecipient(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/telegram/recipients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatId: manualChatId.trim(),
          title: manualChatTitle.trim(),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setFeedback({ ok: false, message: data.error ?? 'Помилка додавання чату.' });
        return;
      }
      setManualChatId('');
      setManualChatTitle('');
      await onRefreshState();
      setFeedback({ ok: true, message: 'Отримувача успішно додано до списку.' });
    } catch {
      setFeedback({ ok: false, message: 'Помилка збереження отримувача.' });
    } finally {
      setAddingRecipient(false);
    }
  }

  async function handleRemoveRecipient(chatId: string) {
    setFeedback(null);
    try {
      await fetch(`/api/telegram/recipients/${encodeURIComponent(chatId)}`, {
        method: 'DELETE',
      });
      await onRefreshState();
      setFeedback({ ok: true, message: `Отримувача ${chatId} видалено зі списку.` });
    } catch {
      setFeedback({ ok: false, message: 'Помилка видалення отримувача.' });
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/telegram/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          botToken: botTokenInput,
          chatId: telegram.chatId,
          leadMinutes,
          restoreLeadMinutes,
          notifyOnScheduleChange,
          notifyOnPowerRestore,
          pollIntervalMinutes,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setFeedback({ ok: false, message: data.error ?? 'Не вдалося зберегти налаштування.' });
        return;
      }
      setBotTokenInput('');
      setFeedback({ ok: true, message: 'Налаштування Telegram-сповіщень збережено.' });
      await onRefreshState();
    } catch {
      setFeedback({ ok: false, message: 'Помилка мережі при збереженні налаштувань.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleSendTest() {
    setTesting(true);
    setFeedback(null);
    try {
      const primary = addresses.find((a) => a.isPrimary) ?? addresses[0];
      const res = await fetch('/api/telegram/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botToken: botTokenInput,
          addressId: primary?.id ?? '',
        }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        recipientsCount?: number;
        successCount?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setFeedback({
          ok: false,
          message: data.error ?? 'Не вдалося надіслати тестове повідомлення.',
        });
      } else {
        const count = data.successCount ?? 1;
        setFeedback({
          ok: true,
          message: `Тестове повідомлення успішно доставлено всім користувачам (отримали: ${count})!`,
        });
      }
      await onRefreshState();
    } catch {
      setFeedback({ ok: false, message: 'Помилка при надсиланні тесту в Telegram.' });
    } finally {
      setTesting(false);
    }
  }

  async function handleClearToken() {
    setSaving(true);
    setFeedback(null);
    try {
      await fetch('/api/telegram/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: false,
          clearToken: true,
          chatId: '',
          leadMinutes,
          restoreLeadMinutes,
          notifyOnScheduleChange,
          notifyOnPowerRestore,
          pollIntervalMinutes,
        }),
      });
      setBotTokenInput('');
      await onRefreshState();
      setFeedback({ ok: true, message: 'Токен бота видалено із сервера.' });
    } finally {
      setSaving(false);
    }
  }

  const targetAddr =
    activeAddress ??
    addresses.find((a) => a.isPrimary) ??
    addresses[0] ??
    null;
  const powerSnap =
    schedule && targetAddr
      ? computePowerSnapshot(schedule.days, targetAddr.queue)
      : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
      <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Автоматичні сповіщення у Telegram
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Сервер завчасно надсилає повідомлення перед кожним відключенням та включенням усім підключеним користувачам.
          </p>
        </div>

        {/* Advance Alert Transparency Banner */}
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-950 dark:text-amber-200">
            <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>Логіка сповіщень: строго за вказаний час до події</span>
          </div>
          <p className="text-xs text-amber-900/85 dark:text-amber-300/85 leading-relaxed">
            Повідомлення <strong>НЕ надсилаються періодично кожні 30 хвилин</strong>. Бот надсилає сповіщення <strong>лише один раз</strong> перед кожною подією — рівно за обраний час до вимкнення чи увімкнення світла.
          </p>
          {powerSnap && powerSnap.nextTransitionAtTime && powerSnap.nextTransitionInMinutes !== null && (
            <div className="pt-2 border-t border-amber-200/70 dark:border-amber-900/40 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-amber-950 dark:text-amber-200 font-mono-tabular">
              <div>
                <span className="text-amber-700 dark:text-amber-400">Поточний стан: </span>
                <span className="font-semibold">
                  {powerSnap.currentState === 'on'
                    ? 'Світло є'
                    : powerSnap.currentState === 'off'
                      ? 'Світла немає'
                      : 'Можливе відключення'}
                </span>
              </div>
              <span className="text-amber-300 dark:text-amber-700">•</span>
              <div>
                <span className="text-amber-700 dark:text-amber-400">Наступна зміна: </span>
                <span className="font-semibold">
                  {powerSnap.nextTransitionKind === 'to_off' ? 'Вимкнення' : 'Увімкнення'}{' '}
                  {powerSnap.nextTransitionIsTomorrow ? 'завтра ' : ''}о {powerSnap.nextTransitionAtTime}
                </span>
              </div>
              <span className="text-amber-300 dark:text-amber-700">•</span>
              <div>
                <span className="text-amber-700 dark:text-amber-400">Сповіщення прийде: </span>
                <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                  {powerSnap.nextTransitionKind === 'to_off'
                    ? (leadMinutes > 0 ? `рівно за ${leadMinutes} хв до вимкнення` : 'завчасно вимкнено')
                    : (restoreLeadMinutes > 0 ? `рівно за ${restoreLeadMinutes} хв до увімкнення` : 'завчасно вимкнено')}
                </span>
              </div>
            </div>
          )}
        </div>

        <form onSubmit={handleSave} className="space-y-5">
          {/* Enable toggle */}
          <label className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 dark:border-slate-800 p-4 cursor-pointer">
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Увімкнути автоматичні сповіщення в Telegram
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Надсилати сповіщення всім підключеним користувачам у мінімалістичному форматі
              </div>
            </div>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-5 w-5 rounded border-slate-300 text-amber-600 focus:ring-amber-500 shrink-0"
            />
          </label>

          {/* Bot Token */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="tg-token"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Telegram Bot Token
              </label>
              {telegram.hasBotToken && (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400 font-mono-tabular">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Збережено: {telegram.botTokenMasked}
                  {telegram.botUsername ? ` (@${telegram.botUsername})` : ''}
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="tg-token"
                type="password"
                value={botTokenInput}
                onChange={(e) => setBotTokenInput(e.target.value)}
                placeholder={
                  telegram.hasBotToken
                    ? 'Залиште порожнім, щоб зберегти поточний токен'
                    : '1234567890:AAH...'
                }
                autoComplete="off"
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-tabular text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <button
                type="button"
                disabled={verifying || (!botTokenInput.trim() && !telegram.hasBotToken)}
                onClick={handleVerifyBot}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {verifying ? 'Перевіряємо...' : 'Перевірити бота'}
              </button>
              {telegram.hasBotToken && (
                <button
                  type="button"
                  onClick={handleClearToken}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap shrink-0"
                >
                  Очистити
                </button>
              )}
            </div>
          </div>

          {/* ALL RECIPIENTS SECTION */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4 bg-slate-50/50 dark:bg-slate-950/50">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Усі користувачі бота (отримувачі)
                </h3>
                <span className="text-xs font-mono-tabular font-medium text-slate-500 dark:text-slate-400">
                  ({recipientsCount})
                </span>
              </div>

              <button
                type="button"
                disabled={discovering || (!botTokenInput.trim() && !telegram.hasBotToken)}
                onClick={handleDiscoverChats}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
                {discovering ? 'Оновлюємо...' : 'Оновити список користувачів'}
              </button>
            </div>

            {/* List of active recipients */}
            {allRecipients.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Користувачів ще не підключено. Відкрийте вашого бота в Telegram і надішліть
                йому команду /start, або додайте Chat ID вручну нижче.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {allRecipients.map((r) => (
                  <div
                    key={r.id}
                    className="py-2.5 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {r.title || `Чат ${r.id}`}
                        </span>
                        {r.username && (
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            @{r.username}
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
                        ID: {r.id}
                      </div>
                    </div>

                    <button
                      type="button"
                      title="Видалити отримувача"
                      onClick={() => handleRemoveRecipient(r.id)}
                      className="p-1.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Add manual Chat ID form */}
            <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                Додати додатковий Chat ID вручну:
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={manualChatId}
                  onChange={(e) => setManualChatId(e.target.value)}
                  placeholder="Chat ID (напр. 123456789 або -100...)"
                  className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono-tabular text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
                <input
                  type="text"
                  value={manualChatTitle}
                  onChange={(e) => setManualChatTitle(e.target.value)}
                  placeholder="Назва/ім'я (необов'язково)"
                  className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
                <button
                  type="button"
                  disabled={addingRecipient || !manualChatId.trim()}
                  onClick={handleAddManualRecipient}
                  className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Додати
                </button>
              </div>
            </div>
          </div>

          {/* Timing and rules */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="space-y-1.5">
              <label
                htmlFor="tg-lead"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Попереджати перед вимкненням
              </label>
              <select
                id="tg-lead"
                value={leadMinutes}
                onChange={(e) => setLeadMinutes(Number(e.target.value) as LeadMinutes)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                <option value={0}>Не попереджати завчасно</option>
                <option value={15}>Рівно за 15 хвилин до вимкнення</option>
                <option value={30}>Рівно за 30 хвилин до вимкнення (рекомендовано)</option>
                <option value={60}>Рівно за 60 хвилин до вимкнення</option>
              </select>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Надсилається рівно один раз перед початком відключення світла.
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="tg-restore-lead"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Попереджати перед увімкненням
              </label>
              <select
                id="tg-restore-lead"
                value={restoreLeadMinutes}
                onChange={(e) => setRestoreLeadMinutes(Number(e.target.value) as LeadMinutes)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                <option value={0}>Не попереджати завчасно</option>
                <option value={15}>Рівно за 15 хвилин до увімкнення</option>
                <option value={30}>Рівно за 30 хвилин до увімкнення (рекомендовано)</option>
                <option value={60}>Рівно за 60 хвилин до увімкнення</option>
              </select>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Надсилається рівно один раз перед відновленням електропостачання.
              </p>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-slate-200 dark:border-slate-800 pt-3">
            <label
              htmlFor="tg-poll"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Фонова синхронізація з сайтом ДТЕК
            </label>
            <select
              id="tg-poll"
              value={pollIntervalMinutes}
              onChange={(e) =>
                setPollIntervalMinutes(Number(e.target.value) as PollIntervalMinutes)
              }
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              <option value={5}>Кожні 5 хвилин (рекомендовано)</option>
              <option value={10}>Кожні 10 хвилин</option>
              <option value={15}>Кожні 15 хвилин</option>
              <option value={30}>Кожні 30 хвилин</option>
            </select>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Як часто сервер перевіряє розклад на сайті. Це <strong>НЕ надсилає</strong> повідомлень у Telegram.
            </p>
          </div>

          <div className="space-y-1">
            <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyOnScheduleChange}
                onChange={(e) => setNotifyOnScheduleChange(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <div>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  Повідомляти при публікації або коригуванні графіка ДТЕК
                </span>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Якщо вимкнено, бот надсилатиме повідомлення лише за 30 хв до вимкнення чи увімкнення (без зайвих сповіщень серед дня).
                </p>
              </div>
            </label>
          </div>

          {feedback && (
            <div
              className={`flex items-start gap-2 text-sm ${
                feedback.ok
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {feedback.ok && <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />}
              <span>{feedback.message}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-lg bg-slate-900 dark:bg-amber-500 text-sm font-semibold text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {saving ? 'Зберігаємо...' : 'Зберегти налаштування'}
            </button>

            <button
              type="button"
              disabled={testing || (!botTokenInput.trim() && !telegram.hasBotToken)}
              onClick={handleSendTest}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Send className="w-4 h-4" />
              {testing
                ? 'Надсилаємо всім...'
                : `Надіслати тестове повідомлення всім (${recipientsCount})`}
            </button>
          </div>
        </form>
      </section>

      {/* Right: Setup Instructions */}
      <aside className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Як підключити користувачів до бота
        </h3>
        <ol className="space-y-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed list-decimal list-inside">
          <li>
            Створіть бота через{' '}
            <span className="font-mono-tabular font-medium text-slate-900 dark:text-slate-100">
              @BotFather
            </span>{' '}
            та вставте його токен ліворуч.
          </li>
          <li>
            Поділіться посиланням на створеного бота зі всіма членами родини чи сусідами.
          </li>
          <li>
            Кожен користувач відкриває бота в Telegram і натискає{' '}
            <span className="font-medium text-slate-900 dark:text-slate-100">
              Start (/start)
            </span>
            .
          </li>
          <li>
            Натисніть{' '}
            <span className="font-medium text-slate-900 dark:text-slate-100">
              «Оновити список користувачів»
            </span>{' '}
            — усі, хто натиснув /start, автоматично з'являться в списку отримувачів.
          </li>
          <li>
            Кнопка{' '}
            <span className="font-medium text-slate-900 dark:text-slate-100">
              «Надіслати тестове повідомлення всім»
            </span>{' '}
            миттєво надішле повідомлення всім користувачам одночасно!
          </li>
        </ol>

        <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          <div className="font-semibold text-slate-700 dark:text-slate-300">
            Формат сповіщення (строго 5 рядків):
          </div>
          <div className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-[11px] font-mono-tabular leading-relaxed text-slate-800 dark:text-slate-200 space-y-0.5">
            <div>1. Поточний стан (Світло є / Світла немає)</div>
            <div>2. увімкнення (вимкнення) о ...</div>
            <div>3. наступне вимкнення (увімкнення) о ... - ...</div>
            <div>4. графік на сьогодні</div>
            <div>5. причина відключення</div>
          </div>
        </div>

        <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Автономний запуск у GitHub (приватний репозиторій)
          </div>
          <p className="text-slate-500 dark:text-slate-400">
            У репозиторії налаштовано workflow{' '}
            <span className="font-mono-tabular text-slate-800 dark:text-slate-200">
              .github/workflows/outage-alerts.yml
            </span>{' '}
            (перевірка щопівгодини о :02 та :32 в межах безкоштовного ліміту GitHub Actions).
          </p>
          <p className="text-slate-500 dark:text-slate-400">
            Додайте у{' '}
            <span className="font-medium text-slate-800 dark:text-slate-200">
              Settings → Secrets and variables → Actions
            </span>{' '}
            такі секрети:
          </p>
          <div className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-[11px] font-mono-tabular space-y-1 text-slate-800 dark:text-slate-200">
            <div>
              <span className="font-semibold">TELEGRAM_BOT_TOKEN</span> = токен від @BotFather
            </div>
            <div>
              <span className="font-semibold">TELEGRAM_CHAT_IDS</span> ={' '}
              {allRecipients.length > 0
                ? allRecipients.map((r) => r.id).join(',')
                : 'ID чатів через кому'}
            </div>
            <div>
              <span className="font-semibold">DTEK_QUEUE</span> ={' '}
              {targetAddr ? targetAddr.queue.replace('GPV', '') : 'напр. 6.2'}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
