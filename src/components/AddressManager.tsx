import { useState, type FormEvent } from 'react';
import { ExternalLink, MapPin, Pencil, Plus, Search, Star, Trash2 } from 'lucide-react';
import { QUEUE_IDS, QueueId, SavedAddress } from '../types/outage.ts';
import { saveFallbackAddresses } from '../utils/clientScheduleFeed.ts';
import { formatQueueLabel } from '../utils/scheduleMath.ts';

interface AddressManagerProps {
  addresses: SavedAddress[];
  standaloneMode?: boolean;
  onRefreshState: () => Promise<void>;
  onSelectAddressForView: (address: SavedAddress) => void;
}

export function AddressManager({
  addresses,
  standaloneMode = false,
  onRefreshState,
  onSelectAddressForView,
}: AddressManagerProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [city, setCity] = useState('');
  const [street, setStreet] = useState('');
  const [house, setHouse] = useState('');
  const [queue, setQueue] = useState<QueueId>('GPV1.1');
  const [isPrimary, setIsPrimary] = useState(addresses.length === 0);
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupFeedback, setLookupFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setLabel('');
    setCity('');
    setStreet('');
    setHouse('');
    setQueue('GPV1.1');
    setIsPrimary(addresses.length === 0);
    setNotificationsEnabled(true);
    setLookupFeedback(null);
    setFormError(null);
  }

  function startEdit(addr: SavedAddress) {
    setEditingId(addr.id);
    setLabel(addr.label);
    setCity(addr.city);
    setStreet(addr.street);
    setHouse(addr.house);
    setQueue(addr.queue);
    setIsPrimary(addr.isPrimary);
    setNotificationsEnabled(addr.notificationsEnabled);
    setLookupFeedback(null);
    setFormError(null);
  }

  async function handleDtekLookup() {
    setLookingUp(true);
    setLookupFeedback(null);
    try {
      const res = await fetch('/api/dtek/lookup-address', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ city, street, house }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        queue?: QueueId;
        message: string;
      };
      if (data.ok && data.queue) {
        setQueue(data.queue);
      }
      setLookupFeedback({ ok: data.ok, message: data.message });
    } catch {
      setLookupFeedback({
        ok: false,
        message: 'Не вдалося виконати запит до сервера перевірки адреси.',
      });
    } finally {
      setLookingUp(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);

    try {
      if (standaloneMode) {
        if (!city.trim()) {
          setFormError('Вкажіть населений пункт (місто, смт або село).');
          return;
        }
        const cleanLabel = label.trim() || city.trim();
        let nextList: SavedAddress[];
        if (editingId) {
          nextList = addresses.map((a) => {
            if (a.id === editingId) {
              return {
                ...a,
                label: cleanLabel,
                city: city.trim(),
                street: street.trim(),
                house: house.trim(),
                queue,
                isPrimary,
                notificationsEnabled,
              };
            }
            return isPrimary ? { ...a, isPrimary: false } : a;
          });
        } else {
          const base = isPrimary
            ? addresses.map((a) => ({ ...a, isPrimary: false }))
            : addresses;
          const created: SavedAddress = {
            id: `local-${Date.now()}`,
            label: cleanLabel,
            city: city.trim(),
            street: street.trim(),
            house: house.trim(),
            queue,
            isPrimary: isPrimary || addresses.length === 0,
            notificationsEnabled,
            createdAt: new Date().toISOString(),
          };
          nextList = [...base, created];
        }
        saveFallbackAddresses(nextList);
        await onRefreshState();
        resetForm();
        return;
      }

      const url = editingId ? `/api/addresses/${editingId}` : '/api/addresses';
      const method = editingId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label,
          city,
          street,
          house,
          queue,
          isPrimary,
          notificationsEnabled,
        }),
      });

      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setFormError(data.error ?? 'Помилка збереження адреси.');
        return;
      }

      await onRefreshState();
      resetForm();
    } catch {
      setFormError('Помилка мережі при збереженні адреси.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleNotify(addr: SavedAddress) {
    if (standaloneMode) {
      saveFallbackAddresses(
        addresses.map((a) =>
          a.id === addr.id
            ? { ...a, notificationsEnabled: !a.notificationsEnabled }
            : a
        )
      );
      await onRefreshState();
      return;
    }
    await fetch(`/api/addresses/${addr.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        notificationsEnabled: !addr.notificationsEnabled,
      }),
    });
    await onRefreshState();
  }

  async function handleSetPrimary(addr: SavedAddress) {
    if (standaloneMode) {
      saveFallbackAddresses(
        addresses.map((a) => ({ ...a, isPrimary: a.id === addr.id }))
      );
      await onRefreshState();
      return;
    }
    await fetch(`/api/addresses/${addr.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isPrimary: true }),
    });
    await onRefreshState();
  }

  async function handleDelete(id: string) {
    if (standaloneMode) {
      const remaining = addresses.filter((a) => a.id !== id);
      if (remaining.length > 0 && !remaining.some((a) => a.isPrimary)) {
        remaining[0] = { ...remaining[0], isPrimary: true };
      }
      saveFallbackAddresses(remaining);
      if (editingId === id) resetForm();
      await onRefreshState();
      return;
    }
    await fetch(`/api/addresses/${id}`, { method: 'DELETE' });
    if (editingId === id) resetForm();
    await onRefreshState();
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
      {/* Left: Address Form */}
      <section className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {editingId ? 'Редагувати адресу' : 'Додати адресу'}
          </h2>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            >
              Скасувати
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="addr-label"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Назва локації <span className="text-xs font-normal text-slate-400">(необов’язково)</span>
            </label>
            <input
              id="addr-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Наприклад: Дім, Офіс, Дача"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="addr-city"
              className="block text-sm font-medium text-slate-700 dark:text-slate-300"
            >
              Населений пункт
            </label>
            <input
              id="addr-city"
              type="text"
              required
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="Введіть будь-яке місто, смт або село (напр. с. Гатне)"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Можна ввести будь-який населений пункт вручну — обмежень списку немає.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2 space-y-1.5">
              <label
                htmlFor="addr-street"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Вулиця <span className="text-xs font-normal text-slate-400">(за наявності)</span>
              </label>
              <input
                id="addr-street"
                type="text"
                value={street}
                onChange={(e) => setStreet(e.target.value)}
                placeholder="вул. Соборна"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="addr-house"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Будинок
              </label>
              <input
                id="addr-house"
                type="text"
                value={house}
                onChange={(e) => setHouse(e.target.value)}
                placeholder="118"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="addr-queue"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Черга ГПВ
              </label>
              <a
                href="https://www.dtek-krem.com.ua/ua/shutdowns"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap"
              >
                Перевірити чергу за адресою
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <select
              id="addr-queue"
              value={queue}
              onChange={(e) => setQueue(e.target.value as QueueId)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              {QUEUE_IDS.map((q) => (
                <option key={q} value={q}>
                  {formatQueueLabel(q)} (група {q.replace('GPV', '')})
                </option>
              ))}
            </select>
          </div>

          {/* Optional Direct DTEK Lookup Action */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={lookingUp || !city.trim() || !street.trim() || !house.trim()}
                onClick={handleDtekLookup}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Search className="w-3.5 h-3.5" />
                {lookingUp ? 'Перевіряємо...' : 'Спробувати автовизначення черги'}
              </button>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Потрібні місто, вулиця і будинок
              </span>
            </div>

            {lookupFeedback && (
              <p
                className={`text-xs leading-relaxed ${
                  lookupFeedback.ok
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {lookupFeedback.message}
              </p>
            )}
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={notificationsEnabled}
                onChange={(e) => setNotificationsEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <span>Надсилати сповіщення для цієї адреси</span>
            </label>

            <label className="flex items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isPrimary}
                onChange={(e) => setIsPrimary(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <span>Основна адреса для головного екрана</span>
            </label>
          </div>

          {formError && (
            <p className="text-sm text-red-700 dark:text-red-400">{formError}</p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-amber-500 px-4 py-2.5 text-sm font-semibold text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400 disabled:opacity-50 transition-colors"
          >
            <Plus className="w-4 h-4" />
            {submitting
              ? 'Зберігаємо...'
              : editingId
                ? 'Зберегти зміни'
                : 'Додати адресу'}
          </button>
        </form>
      </section>

      {/* Right: Saved Addresses Table */}
      <section className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-baseline justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Збережені адреси
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Кожна активна адреса відстежується автоматично та отримує сповіщення.
            </p>
          </div>
          <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400">
            Усього: {addresses.length}
          </span>
        </div>

        {addresses.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            <MapPin className="w-8 h-8 mx-auto text-slate-400" />
            <h3 className="text-base font-medium text-slate-900 dark:text-slate-100">
              Ще немає збережених адрес
            </h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Введіть будь-який населений пункт ліворуч та оберіть свою чергу ГПВ, щоб
              отримувати точні відліки часу й сповіщення у Telegram.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {addresses.map((addr) => (
              <div
                key={addr.id}
                className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectAddressForView(addr)}
                      className="text-base font-semibold text-slate-900 dark:text-slate-100 hover:underline text-left"
                    >
                      {addr.label}
                    </button>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      · {formatQueueLabel(addr.queue)}
                    </span>
                    {addr.isPrimary && (
                      <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                        · Основна
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-400 truncate">
                    {[addr.city, addr.street, addr.house].filter(Boolean).join(', ')}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleNotify(addr)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                      addr.notificationsEnabled
                        ? 'border-emerald-600/30 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400'
                        : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {addr.notificationsEnabled ? 'Сповіщення увімк.' : 'Вимкнено'}
                  </button>

                  {!addr.isPrimary && (
                    <button
                      type="button"
                      title="Зробити основною"
                      onClick={() => handleSetPrimary(addr)}
                      className="p-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <Star className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    title="Редагувати"
                    onClick={() => startEdit(addr)}
                    className="p-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    title="Видалити"
                    onClick={() => handleDelete(addr.id)}
                    className="p-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
