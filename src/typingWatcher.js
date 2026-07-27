/**
 * Typing watcher — ловит статус "печатает..." через собственную MTProto-сессию
 * (Telegram Bot API такого события боту не присылает, даже через Business-подключение).
 *
 * Требует TG_API_ID / TG_API_HASH / TG_SESSION в .env — см. scripts/login.js.
 * Логиниться нужно ТЕМ ЖЕ аккаунтом, который подключён как Telegram Business.
 */
const { tg } = require("./http");

const TG_API_ID = parseInt(process.env.TG_API_ID || "", 10);
const TG_API_HASH = process.env.TG_API_HASH || "";
const TG_SESSION = process.env.TG_SESSION || "";
const NOTIFY_CHAT_ID = process.env.TYPING_NOTIFY_CHAT_ID || "";

// Сколько ждать тишины (без новых "печатает" и без сообщения), прежде чем считать,
// что человек передумал отправлять.
const GRACE_MS = parseInt(process.env.TYPING_GRACE_MS || "7000", 10);
// Не спамить уведомлениями об одном и том же собеседнике чаще, чем раз в столько мс.
const COOLDOWN_MS = parseInt(process.env.TYPING_COOLDOWN_MIN || "3", 10) * 60 * 1000;

// action-классы, которые считаем "готовит сообщение" (текст, голосовое, стикер, медиа...)
const COMPOSE_ACTION_LABELS = {
  SendMessageTypingAction: "печатал",
  SendMessageRecordAudioAction: "записывал голосовое",
  SendMessageUploadAudioAction: "отправлял аудио",
  SendMessageRecordVideoAction: "записывал видео",
  SendMessageUploadVideoAction: "отправлял видео",
  SendMessageRecordRoundAction: "записывал видео-кружок",
  SendMessageUploadRoundAction: "отправлял видео-кружок",
  SendMessageUploadPhotoAction: "отправлял фото",
  SendMessageUploadDocumentAction: "отправлял файл",
  SendMessageChooseStickerAction: "выбирал стикер",
};

const pending = new Map(); // userId -> { timer, sinceTs, actionType }
const lastNotified = new Map(); // userId -> ts

function isEnabled() {
  return Boolean(TG_API_ID && TG_API_HASH && TG_SESSION && NOTIFY_CHAT_ID);
}

async function notify(client, userId, actionType, sinceTs) {
  const now = Date.now();
  const last = lastNotified.get(userId) || 0;
  if (now - last < COOLDOWN_MS) return;
  lastNotified.set(userId, now);

  let who = `${userId}`;
  try {
    const entity = await client.getEntity(userId);
    who = entity.firstName || entity.username || `${userId}`;
  } catch (e) {
    // не удалось получить сущность — оставляем who по id
  }

  const what = COMPOSE_ACTION_LABELS[actionType] || "печатал";
  const seconds = Math.max(1, Math.round((now - sinceTs) / 1000));

  await tg("sendMessage", {
    chat_id: NOTIFY_CHAT_ID,
    text:
      `🚫 Передумал писать\n` +
      `Кто: ${who}\n` +
      `Что делал: ${what}\n` +
      `Сколько: ~${seconds} сек`,
  });
}

function clearPending(userId) {
  const entry = pending.get(userId);
  if (entry) {
    clearTimeout(entry.timer);
    pending.delete(userId);
  }
}

function scheduleCheck(client, userId, actionType) {
  const existing = pending.get(userId);
  if (existing) clearTimeout(existing.timer);

  const sinceTs = existing?.sinceTs || Date.now();

  const timer = setTimeout(() => {
    pending.delete(userId);
    notify(client, userId, actionType, sinceTs).catch((e) => console.error("[typing] notify error:", e.message));
  }, GRACE_MS);

  pending.set(userId, { timer, sinceTs, actionType });
}

async function startTypingWatcher() {
  if (!isEnabled()) {
    console.log("[typing] watcher выключен: заполните TG_API_ID, TG_API_HASH, TG_SESSION, TYPING_NOTIFY_CHAT_ID в .env, если нужна эта функция");
    return;
  }

  const { TelegramClient, Api } = require("telegram");
  const { StringSession } = require("telegram/sessions");
  const { NewMessage } = require("telegram/events");

  const client = new TelegramClient(new StringSession(TG_SESSION), TG_API_ID, TG_API_HASH, {
    connectionRetries: 5,
  });

  await client.connect();
  console.log("[typing] userbot-сессия подключена, слушаю статус \"печатает...\"");

  // Кто-то печатает / выбирает медиа в личном чате
  client.addEventHandler((update) => {
    if (!(update instanceof Api.UpdateUserTyping)) return;
    const userId = update.userId?.toString?.() ?? String(update.userId);
    const actionType = update.action?.className;

    if (actionType === "SendMessageCancelAction") {
      // Прекратил печатать — даём короткую отсрочку на случай, что просто сделал паузу
      const existing = pending.get(userId);
      if (existing) scheduleCheck(client, userId, existing.actionType);
      return;
    }

    if (COMPOSE_ACTION_LABELS[actionType]) {
      scheduleCheck(client, userId, actionType);
    }
  });

  // Сообщение всё-таки пришло — отменяем уведомление
  client.addEventHandler((event) => {
    const sender = event.message?.senderId;
    if (!sender) return;
    clearPending(sender.toString());
  }, new NewMessage({ incoming: true }));

}

module.exports = { startTypingWatcher };
