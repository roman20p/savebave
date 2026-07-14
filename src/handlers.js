const { tg } = require("./http");
const { PATHS } = require("./config");
const { saveJsonMap } = require("./storage");
const { connections, cache, games, cacheMessage, getBalance, rememberLastIncoming, scheduleSave, resendCachedMedia } = require("./state");
const { getLang, setLang, t, SUPPORTED_LANGS } = require("./i18n");
const {
  bcid, getOrCreateChatConn, isGroupAdmin, sendAsBusiness,
  beginCommandResponse, editCommandResponse, updateCommandResponse,
} = require("./telegram");
const { evalMathExpression, fmtDate, extractMedia, fmtUser } = require("./utils");
const {
  cmdSpam, cmdStop, cmdLove, cmdKub, cmdOx, processOxMove,
  processRpsMove, cmdDuel, processDuelAccept, cmdSwitch, cmdKurs,
  cmdTroll, trollReply, checkMirrorReply, cmdGpt,
} = require("./commands");
async function handleBusinessConnection(conn) {
  const existing = connections.get(conn.id);
  const data = {
    id: conn.id,
    userChatId: conn.user_chat_id,
    ownerUserId: conn.user.id,
    isEnabled: conn.is_enabled,
    lang: existing?.lang || "ru",
    trollChats: existing?.trollChats || {},
    trollQueues: existing?.trollQueues || {},
  };
  connections.set(conn.id, data);
  saveJsonMap(PATHS.CONNECTIONS, connections);
}

async function handleCommand(conn, msg) {
  const chatId = msg.chat.id;
  const userId = msg.from?.id;
  if (!userId) return false;
  const [cmdRaw, ...args] = msg.text.trim().split(/\s+/);
  const cmd = cmdRaw.split("@")[0].toLowerCase();

  switch (cmd) {
    case ".help":
      await editCommandResponse(conn, chatId, msg.message_id, `${t(conn, "helpHeader")}${t(conn, "commandsHelp")}`);
      return true;

    case ".lang": {
      const arg = (args[0] || "").toLowerCase();
      const current = getLang(conn);
      if (!arg) {
        const next = current === "ru" ? "en" : "ru";
        setLang(conn, next, connections, scheduleSave);
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "langSet")(next));
        return true;
      }
      if (!SUPPORTED_LANGS.includes(arg)) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "unknownLang")(arg));
        return true;
      }
      setLang(conn, arg, connections, scheduleSave);
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "langSet")(arg));
      return true;
    }

    case ".switch": {
      await cmdSwitch(conn, chatId, msg.message_id, args);
      return true;
    }

    case ".flip":
      await editCommandResponse(conn, chatId, msg.message_id, Math.random() < 0.5 ? t(conn, "flipHeads") : t(conn, "flipTails"));
      return true;

    case ".roll": {
      const max = parseInt(args[0], 10) || 100;
      const n = Math.floor(Math.random() * max) + 1;
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "roll")(n, max));
      return true;
    }

    case ".ox": {
      await cmdOx(conn, chatId, msg.message_id, args);
      return true;
    }

    case ".kub": {
      await cmdKub(conn, chatId, userId, args);
      return true;
    }

    case ".8ball": {
      if (!args.length) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "eightBallUsage"));
        return true;
      }

      await tg("sendMessage", {
        chat_id: chatId,
        business_connection_id: bcid(conn),
        text: t(conn, "eightBallThinking"),
        parse_mode: "Markdown"
      }).then(async (sentMessage) => {
        setTimeout(async () => {
          const answers = t(conn, "eightBallAnswers");
          const answer = answers[Math.floor(Math.random() * answers.length)];
          await tg("editMessageText", {
            chat_id: chatId,
            message_id: sentMessage.result.message_id,
            business_connection_id: bcid(conn),
            text: t(conn, "eightBallAnswer")(answer),
            parse_mode: "Markdown"
          });
        }, 1500);
      });

      return true;
    }

    case ".mock": {
      const text = args.join(" ");
      if (!text) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "mockUsage"));
        return true;
      }
      const mocked = text.split("").map((char, index) => (index % 2 === 0 ? char.toLowerCase() : char.toUpperCase())).join("");
      await editCommandResponse(conn, chatId, msg.message_id, mocked);
      return true;
    }

    case ".love": {
      cmdLove(conn, chatId, args).catch((e) => console.error("Ошибка в .love:", e.message));
      return true;
    }

    case ".quote": {
      const quotes = t(conn, "quotes");
      if (!quotes || quotes.length === 0) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "quoteEmpty"));
        return true;
      }
      const q = quotes[Math.floor(Math.random() * quotes.length)];
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "quotePrefix")(q));
      return true;
    }

    case ".rps": {
      const key = `rps_${conn.id}_${chatId}`;
      games.set(key, { players: {}, choices: {}, names: {} });
      const markup = {
        inline_keyboard: [[
          { text: "\uD83E\uDEA8", callback_data: "rps_камень" },
          { text: "\u2702\uFE0F", callback_data: "rps_ножницы" },
          { text: "\uD83D\uDCC4", callback_data: "rps_бумага" }
        ]]
      };
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "rpsTitle"), markup);
      return true;
    }

    case ".balance": {
      const b = getBalance(conn, userId);
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "balanceText")(b));
      return true;
    }

    case ".choose": {
      const options = args.join(" ").split(",").map((s) => s.trim()).filter(Boolean);
      if (options.length < 2) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "chooseUsage"));
        return true;
      }
      const pick = options[Math.floor(Math.random() * options.length)];
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "choosePick")(pick));
      return true;
    }

    case ".ping": {
      const start = Date.now();
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "pingText")(Date.now() - start));
      return true;
    }

    case ".kurs": {
      await cmdKurs(conn, chatId, msg.message_id);
      return true;
    }

    case ".pils": {
      const list = t(conn, "pils");
      const pick = list[Math.floor(Math.random() * list.length)];
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "pilsPrefix")(pick));
      return true;
    }

    case ".mog": {
      const list = t(conn, "mog");
      const pick = list[Math.floor(Math.random() * list.length)];
      await sendAsBusiness(conn, chatId, t(conn, "mogPrefix")(pick));
      return true;
    }

    case ".rimming": {
      const name = args.join(" ").trim();
      if (!name) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "rimmingUsage"));
        return true;
      }
      await editCommandResponse(conn, chatId, msg.message_id, t(conn, "rimmingDone")(name));
      return true;
    }

    case ".spam": {
      if (conn.isGroup && !(await isGroupAdmin(chatId, userId))) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "spamAdminOnly"));
        return true;
      }
      cmdSpam(conn, chatId, args);
      return true;
    }

    case ".stop": {
      if (conn.isGroup && !(await isGroupAdmin(chatId, userId))) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "spamAdminOnly"));
        return true;
      }
      await cmdStop(conn, chatId);
      return true;
    }

    case ".calc": {
      const expr = args.join(" ").trim();
      if (!expr) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "calcUsage"), null, false);
        return true;
      }
      try {
        const result = evalMathExpression(expr);
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "calcResult")(expr, result), null, false);
      } catch (e) {
        await editCommandResponse(conn, chatId, msg.message_id, t(conn, "calcError"), null, false);
      }
      return true;
    }

    case ".duel": {
      const firstName = msg.from.first_name || "Игрок";
      await cmdDuel(conn, chatId, msg.message_id, userId, firstName, args);
      return true;
    }

    case ".troll":
      cmdTroll(conn, chatId, userId);
      return true;

    case ".gpt": {
      await cmdGpt(conn, chatId, msg.message_id, args);
      return true;
    }

    default:
      return false;
  }
}

async function handleCallback(callbackQuery) {
  const { id, data, message, from } = callbackQuery;
  const chatId = message.chat.id;
  const connId = message.business_connection_id;
  const conn = connId ? connections.get(connId) : await getOrCreateChatConn(chatId);

  await tg("answerCallbackQuery", { callback_query_id: id });

  if (conn && data.startsWith("ox_move_")) {
    const pos = parseInt(data.split("_")[2], 10);
    await processOxMove(conn, chatId, message.message_id, pos, from.id);
  }

  if (conn && data.startsWith("rps_")) {
    const choice = data.split("_")[1];
    await processRpsMove(conn, chatId, message.message_id, choice, from.id, from.first_name);
  }

  if (conn && data === "duel_accept") {
    await processDuelAccept(conn, chatId, message.message_id, from.id, from.first_name);
  }
}

async function handleBusinessMessage(msg) {
  const connId = msg.business_connection_id;
  if (!connId) return;

  let conn = connections.get(connId);

  if (!conn) {
    console.log(`[business] conn не найден для connId: ${connId}, запрашиваю у Telegram...`);
    const res = await tg("getBusinessConnection", { business_connection_id: connId });
    if (res?.ok && res.result) {
      await handleBusinessConnection(res.result);
      conn = connections.get(connId);
      console.log(`[business] conn восстановлен для connId: ${connId}`);
    } else {
      console.log(`[business] не удалось восстановить conn для connId: ${connId}`);
      return;
    }
  }

  if (!conn.userChatId) {
    conn.userChatId = msg.chat.id;
    connections.set(connId, conn);
    saveJsonMap(PATHS.CONNECTIONS, connections);
  }

  if (msg.text && msg.text.startsWith(".") && msg.from && msg.from.id === conn.ownerUserId) {
    const handled = await handleCommand(conn, msg);
    if (handled) return;
  }

  if (msg.from && msg.from.id !== conn.ownerUserId) {
    const text = msg.text || msg.caption || "";
    if (text) rememberLastIncoming(connId, msg.chat.id, text);
  }

  if (msg.from?.id === conn.ownerUserId && msg.reply_to_message?.has_protected_content) {
    const rt = msg.reply_to_message;
    cacheMessage(connId, rt);
    const media = extractMedia(rt);
    await tg("sendMessage", { chat_id: conn.userChatId, text: `👁 Одноразовое сообщение\nОт: ${fmtUser(rt)}\n${rt.text || rt.caption || (media ? `[${media.type}]` : "[медиа]")}` });
    if (media?.fileId) {
      const fileRes = await tg("getFile", { file_id: media.fileId });
      if (fileRes?.ok && fileRes.result?.file_path) {
        const url = `https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${fileRes.result.file_path}`;
        await tg("sendMessage", { chat_id: conn.userChatId, text: `🔗 Ссылка на файл (действителен 60 мин): ${url}` });
      } else {
        await tg("sendMessage", { chat_id: conn.userChatId, text: `⚠️ ${fileRes?.description || "не удалось получить файл"}` });
      }
    }
  }

  cacheMessage(connId, msg);
  if (await checkMirrorReply(conn, msg)) return;
  trollReply(conn, msg);
}

async function handleBotMessage(msg) {
  const isPrivate = msg.chat.type === "private";
  const isGroup = msg.chat.type === "group" || msg.chat.type === "supergroup";
  if (!isPrivate && !isGroup) return;

  const text = msg.text || msg.caption || "";

  if (isPrivate && text.startsWith("/start")) {
    const welcomeText =
      `Привет! Я Telegram Save Bot.\n\n` +
      `Я умею сохранять удаленные сообщения, кидать кубик, спамить, играть в крестики-нолики и много чего еще.\n\n` +
      `Список команд:\n` +
      `Напишите .help в любом подключенном чате или прямо здесь, а также в любой группе, где я состою.\n\n` +
      `Как подключить меня к вашему аккаунту (режим "бизнес"):\n` +
      `1. Убедитесь, что у вас есть Telegram Premium.\n` +
      `2. Зайдите в Настройки Telegram -> Telegram для бизнеса (Telegram Business).\n` +
      `3. Прокрутите вниз до раздела Чат-боты (Chatbots).\n` +
      `4. Введите мой юзернейм.\n` +
      `5. Настройте, в каких чатах я буду работать (рекомендую «Все личные чаты», кроме исключений).\n\n` +
      `Или просто добавьте меня в группу команды (.help, .kurs, .ox, .rps и т.д.) будут работать и там.\n` +
      `ceo - @imrealg0at`;

    await tg("sendMessage", {
      chat_id: msg.chat.id,
      text: welcomeText,
      parse_mode: "Markdown"
    });
    return;
  }

  if (text.startsWith(".")) {
    const conn = await getOrCreateChatConn(msg.chat.id);
    try {
      await handleCommand(conn, msg);
    } catch (e) {
      console.error(`Ошибка handleCommand (cmd ${text.split(" ")[0]}):`, e.message);
    }
    return;
  }

  if (text) {
    const conn = await getOrCreateChatConn(msg.chat.id);
    rememberLastIncoming(conn.id, msg.chat.id, text);
    if (await checkMirrorReply(conn, msg)) return;
    trollReply(conn, msg);
  } else {
    const conn = await getOrCreateChatConn(msg.chat.id);
    if (await checkMirrorReply(conn, msg)) return;
    trollReply(conn, msg);
  }
}

async function handleEditedBusinessMessage(msg) {
  const connId = msg.business_connection_id;
  if (!connId) return;
  const conn = connections.get(connId);
  if (!conn) return;

  const key = `${connId}_${msg.chat.id}_${msg.message_id}`;
  const old = cache.get(key);
  const newText = msg.text || msg.caption || "";

  if (!old) { cacheMessage(connId, msg); return; }
  if (old.text === newText) return;

  const text =
    `Редактированное сообщение\n` +
    `Было:\n«${old.text || "[без текста]"}»\n\n` +
    `Стало:\n«${newText || "[без текста]"}»\n\n` +
    `От: ${old.fromTag}\n` +
    `Время отправки: ${fmtDate(old.date)}`;

  await tg("sendMessage", { chat_id: conn.userChatId, text });
  await resendCachedMedia(conn.userChatId, old, "Медиа из отредактированного сообщения");

  cacheMessage(connId, msg);
}

async function handleDeletedBusinessMessages(update) {
  const connId = update.business_connection_id;
  const conn = connections.get(connId);
  if (!conn) return;
  const chatId = update.chat?.id;

  for (const messageId of update.message_ids || []) {
    const key = `${connId}_${chatId}_${messageId}`;
    const entry = cache.get(key);
    if (!entry) continue;
    const text =
      `🗑 Удалённое сообщение\nСодержимое:\n«${entry.text || (entry.mediaType ? `[${entry.mediaType}]` : "[пусто]")}»\n\n` +
      `От: ${entry.fromTag}\n` +
      `Время отправки: ${fmtDate(entry.date)}`;

    await tg("sendMessage", { chat_id: conn.userChatId, text });
    await resendCachedMedia(conn.userChatId, entry, "Медиа из удалённого сообщения");

    cache.delete(key);
  }
  scheduleSave();
}

module.exports = {
  handleCommand, handleCallback, handleBusinessConnection,
  handleBusinessMessage, handleBotMessage,
  handleEditedBusinessMessage, handleDeletedBusinessMessages,
};
