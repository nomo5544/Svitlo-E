import { Trash2 } from 'lucide-react';
import { EventLogItem } from '../types/outage.ts';

interface EventLogPanelProps {
  logs: EventLogItem[];
  onClearLogs: () => Promise<void>;
}

function formatLogTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('uk-UA', {
      timeZone: 'Europe/Kyiv',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function EventLogPanel({ logs, onClearLogs }: EventLogPanelProps) {
  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Журнал синхронізації та сповіщень
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Історія оновлень із сайту ДТЕК КРЕМ, змін графіків та надісланих повідомлень.
          </p>
        </div>

        {logs.length > 0 && (
          <button
            type="button"
            onClick={onClearLogs}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Очистити журнал
          </button>
        )}
      </div>

      {logs.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
          Подій ще немає. Вони з’являться після оновлення графіка або надсилання сповіщення.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">Час (Київ)</th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">Подія</th>
                <th className="py-2.5 pr-4 font-medium">Деталі</th>
                <th className="py-2.5 text-right font-medium whitespace-nowrap">Статус</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {logs.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <td className="py-2.5 pr-4 font-mono-tabular text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {formatLogTime(item.timestamp)}
                  </td>
                  <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {item.title}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-300">
                    {item.message}
                  </td>
                  <td className="py-2.5 text-right whitespace-nowrap text-xs font-medium">
                    <span
                      className={
                        item.status === 'ok'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : item.status === 'warn'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-red-700 dark:text-red-400'
                      }
                    >
                      {item.status === 'ok'
                        ? 'Виконано'
                        : item.status === 'warn'
                          ? 'Увага'
                          : 'Помилка'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
