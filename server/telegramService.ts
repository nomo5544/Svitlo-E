import type { DiscoveredChat } from '../src/types/outage.ts';

const TELEGRAM_TOKEN_REGEX = /^\d{5,15}:[A-Za-z0-9_-]{20,}$/;

export function isValidTelegramToken(token: string): boolean {
  return TELEGRAM_TOKEN_REGEX.test(token.trim());
}

export function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function verifyTelegramBot(token: string): Promise<{
  ok: boolean;
  username?: string;
  firstName?: string;
  error?: string;
}> {
  const cleanToken = token.trim();
  if (!isValidTelegramToken(cleanToken)) {
    return {
      ok: false,
      error: 'Некоректний формат токена бота. Отримайте токен у @BotFather.',
    };
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${cleanToken}/getMe`, {
      signal: AbortSignal.timeout(10000),
    });
    const data = (await res.json()) as {
      ok: boolean;
      description?: string;
      result?: { username?: string; first_name?: string };
    };

    if (!data.ok || !data.result) {
      return {
        ok: false,
        error: data.description ?? 'Не вдалося перевірити токен Telegram-бота.',
      };
    }

    return {
      ok: true,
      username: data.result.username,
      firstName: data.result.first_name,
    };
  } catch {
    return {
      ok: false,
      error: 'Помилка мережі при зверненні до Telegram Bot API.',
    };
  }
}

export async function discoverTelegramChats(token: string): Promise<{
  ok: boolean;
  chats: DiscoveredChat[];
  error?: string;
}> {
  const cleanToken = token.trim();
  if (!isValidTelegramToken(cleanToken)) {
    return {
      ok: false,
      chats: [],
      error: 'Спочатку введіть коректний Bot Token.',
    };
  }

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${cleanToken}/getUpdates?limit=25`,
      { signal: AbortSignal.timeout(10000) }
    );
    const data = (await res.json()) as {
      ok: boolean;
      description?: string;
      result?: Array<{
        message?: {
          chat?: {
            id: number;
            type: string;
            title?: string;
            username?: string;
            first_name?: string;
            last_name?: string;
          };
        };
        my_chat_member?: {
          chat?: {
            id: number;
            type: string;
            title?: string;
            username?: string;
            first_name?: string;
          };
        };
      }>;
    };

    if (!data.ok) {
      return {
        ok: false,
        chats: [],
        error: data.description ?? 'Telegram API повернув помилку.',
      };
    }

    const byId = new Map<string, DiscoveredChat>();
    for (const update of data.result ?? []) {
      const chat = update.message?.chat ?? update.my_chat_member?.chat;
      if (!chat) continue;
      const id = String(chat.id);
      if (byId.has(id)) continue;
      const title =
        chat.title ??
        ([chat.first_name, (chat as { last_name?: string }).last_name]
          .filter(Boolean)
          .join(' ') ||
          chat.username ||
          `Чат ${id}`);
      byId.set(id, {
        id,
        title,
        type: chat.type,
        username: chat.username,
      });
    }

    return { ok: true, chats: Array.from(byId.values()) };
  } catch {
    return {
      ok: false,
      chats: [],
      error: 'Не вдалося отримати оновлення від Telegram Bot API.',
    };
  }
}

export async function sendTelegramMessage(
  token: string,
  chatId: string,
  htmlText: string
): Promise<{ ok: boolean; error?: string }> {
  const cleanToken = token.trim();
  const cleanChatId = chatId.trim();

  if (!isValidTelegramToken(cleanToken)) {
    return { ok: false, error: 'Некоректний Telegram Bot Token.' };
  }
  if (!/^-?\d+$/.test(cleanChatId)) {
    return {
      ok: false,
      error: 'Chat ID має містити лише цифри (напр. 123456789 або -100...).',
    };
  }

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${cleanToken}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cleanChatId,
          text: htmlText,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(10000),
      }
    );

    const data = (await res.json()) as { ok: boolean; description?: string };
    if (!data.ok) {
      return {
        ok: false,
        error: data.description ?? 'Помилка надсилання повідомлення в Telegram.',
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: 'Не вдалося з’єднатися з Telegram Bot API.',
    };
  }
}
