const { Bot, InlineKeyboard } = require("grammy");
const { BOT_TOKEN, KURS_CODES, CBR_URL, EXCHANGE_TTL_MS, LOVE_FRAMES, getBotConfig } = require("./config");
const db = require("./db");
const { t, SUPPORTED_LANGS, trollTexts } = require("./i18n");
const {
  fmtUser, extractMedia, fmtDate, evalMathExpression,
  emptyBoard, checkWinner, generateOxKeyboard, isViewOnce, sleep,
} = require("./utils");
const { httpsGetJson, httpsPostJson } = require("./http");

const bot = new Bot(BOT_TOKEN, getBotConfig());

bot.catch((err) => {
  console.error("Bot error:", err.message);
});

const activeSpam = new Map();
const AI_KEY = process.env.GEMINI_API_KEY;
const exchangeRates = { fetchedAt: 0, date: null, rates: {} };

// ───Helpers───────────────────────────────────────────────────────────────

function bcid(conn) {
  if (!conn) return undefined;
  return typeof conn.id === "string" && conn.id.startsWith("grp_") ? undefined : conn.id;
}

function callbackLang(connId) {
  if (!connId) return "ru";
  const conn = db.getConn(connId);
  return conn?.lang || "ru";
}

function getOrCreateChatConn(chatId) {
  const key = `grp_${chatId}`;
  let conn = db.getConn(key);
  if (!conn) {
    conn = { id: key, userChatId: null, ownerUserId: null, isEnabled: true, lang: "ru", isGroup: true, trollChats: {}, trollQueues: {} };
    db.saveConn(conn);
  }
  return conn;
}

async function sendAsBusiness(api, conn, chatId, text, extra = {}) {
  const params = { business_connection_id: bcid(conn), ...extra };
  return api.sendMessage(chatId, text, params);
}

function isIgnorableEditError(err) {
  const text = err?.message || "";
  return text.toLowerCase().includes("message is not modified");
}

async function editCommandResponse(api, conn, chatId, msgId, text, extra = {}) {
  if (!msgId) return null;
  try {
    if (bcid(conn)) {
      return await api.editMessageText(chatId, msgId, text, { business_connection_id: bcid(conn), ...extra });
    } else {
      return await api.editMessageText(chatId, msgId, text, extra);
    }
  } catch (err) {
    if (isIgnorableEditError(err)) return null;
    throw err;
  }
}

async function beginCommandResponse(api, conn, chatId, msgId, text, extra = {}) {
  if (bcid(conn)) {
    await editCommandResponse(api, conn, chatId, msgId, text, extra);
    return msgId;
  } else {
    const sent = await api.sendMessage(chatId, text, extra);
    return sent?.message_id || null;
  }
}

async function updateCommandResponse(api, conn, chatId, msgId, text, opts = {}) {
  if (!msgId) return;
  await editCommandResponse(api, conn, chatId, msgId, text, opts);
}

function getTrollTextFromQueue(conn, chatId) {
  let queue = conn.trollQueues[chatId];
  if (!queue || queue.length === 0) {
    const indices = Array.from({ length: trollTexts.length }, (_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    conn.trollQueues[chatId] = indices;
    queue = indices;
  }
  const text = trollTexts[queue.pop()];
  db.saveConn(conn);
  return text;
}

async function checkMirrorReply(ctx, msg, conn) {
  const text = (msg.text || msg.caption || "").trim().toLowerCase();
  if (text.includes("в зеркальной броне") || text.includes("в зеркало")) {
    const params = { reply_parameters: { message_id: msg.message_id } };
    if (bcid(conn)) params.business_connection_id = bcid(conn);
    await ctx.api.sendMessage(msg.chat.id, "сломал твоё зеркало детским матом", params);
    return true;
  }
  return false;
}

async function trollReply(ctx, msg, conn) {
  const val = conn.trollChats?.[msg.chat.id];
  if (!val || (typeof val === "number" && msg.from?.id === val)) return;
  const text = getTrollTextFromQueue(conn, msg.chat.id);
  const params = { reply_parameters: { message_id: msg.message_id } };
  if (bcid(conn)) params.business_connection_id = bcid(conn);
  await ctx.api.sendMessage(msg.chat.id, text, params);
}

async function cmdTroll(conn, chatId, userId) {
  if (!conn.trollChats) conn.trollChats = {};
  if (conn.trollChats[chatId]) {
    delete conn.trollChats[chatId];
    delete conn.trollQueues?.[chatId];
  } else {
    conn.trollChats[chatId] = userId;
  }
  db.saveConn(conn);
  return conn.trollChats[chatId] ? "✅ тролль-режим включён" : "❌ тролль-режим выключен";
}

// ───Exchange Rates───────────────────────────────────────────────────────

async function fetchExchangeRates() {
  try {
    const data = await httpsGetJson(CBR_URL);
    if (!data?.Valute) throw new Error("Некорректный ответ ЦБ РФ");
    const rates = {};
    for (const code of KURS_CODES) {
      const v = data.Valute[code];
      if (v?.Nominal) rates[code] = v.Value / v.Nominal;
    }
    exchangeRates.fetchedAt = Date.now();
    exchangeRates.date = data.Date || new Date().toISOString();
    exchangeRates.rates = rates;
  } catch (e) {
    console.error("Ошибка получения курса валют:", e.message);
  }
}

async function getExchangeRates() {
  if (!exchangeRates.fetchedAt || Date.now() - exchangeRates.fetchedAt > EXCHANGE_TTL_MS) {
    await fetchExchangeRates();
  }
  return exchangeRates;
}

setInterval(async () => { await fetchExchangeRates(); }, EXCHANGE_TTL_MS);
fetchExchangeRates();

// ───Business Connection──────────────────────────────────────────────────

bot.on("business_connection", (ctx) => {
  const bc = ctx.businessConnection;
  const existing = db.getConn(bc.id);
  const conn = {
    id: bc.id,
    userChatId: bc.user_chat_id,
    ownerUserId: bc.user.id,
    isEnabled: bc.is_enabled,
    lang: existing?.lang || "ru",
    trollChats: existing?.trollChats || {},
    trollQueues: existing?.trollQueues || {},
  };
  db.saveConn(conn);
});

// ───Messages (Business + Regular)───────────────────────────────────────

async function handleMsg(ctx) {
  const msg = ctx.msg;
  if (!msg) return;
  if (msg.business_connection_id) {
    await handleBusinessMessage(ctx, msg);
  } else {
    await handleRegularMessage(ctx, msg);
  }
}

bot.on(["message", "business_message"], handleMsg);

async function handleBusinessMessage(ctx, msg) {
  const connId = msg.business_connection_id;
  let conn = db.getConn(connId);
  if (!conn) {
    console.log(`[savemode] auto-created business conn ${connId}`);
    conn = {
      id: connId,
      userChatId: msg.chat.id,
      ownerUserId: msg.from?.id || null,
      isEnabled: true,
      lang: "ru",
      trollChats: {},
      trollQueues: {},
    };
    db.saveConn(conn);
  }

  if (!conn.userChatId) {
    conn.userChatId = msg.chat.id;
    db.saveConn(conn);
  }

  if ((msg.text || msg.caption || "").startsWith(".") && msg.from?.id === conn.ownerUserId) {
    await handleCommand(ctx, conn, msg);
    return;
  }

  if (msg.from?.id !== conn.ownerUserId) {
    const text = msg.text || msg.caption || "";
    if (text) db.setIncoming(`${connId}_${msg.chat.id}`, text);
  }

  if (msg.from?.id === conn.ownerUserId && msg.reply_to_message?.has_protected_content) {
    const rt = msg.reply_to_message;
    cacheMessage(connId, rt);
    const media = extractMedia(rt);
    await ctx.api.sendMessage(conn.userChatId, `👁 Одноразовое сообщение\nОт: ${fmtUser(rt)}\n${rt.text || rt.caption || (media ? `[${media.type}]` : "[медиа]")}`);
    if (media?.fileId) {
      try {
        const fileInfo = await ctx.api.getFile(media.fileId);
        if (fileInfo?.file_path) {
          const url = `https://api.telegram.org/file/bot${BOT_TOKEN}/${fileInfo.file_path}`;
          await ctx.api.sendMessage(conn.userChatId, `🔗 Ссылка на файл (действителен 60 мин): ${url}`);
        } else {
          await ctx.api.sendMessage(conn.userChatId, "⚠️ не удалось получить файл");
        }
      } catch (e) {
        await ctx.api.sendMessage(conn.userChatId, `⚠️ ${e.message}`);
      }
    }
  }

  cacheMessage(connId, msg);
  if (await checkMirrorReply(ctx, msg, conn)) return;
  await trollReply(ctx, msg, conn);
}

async function handleRegularMessage(ctx, msg) {
  const chatType = ctx.chat?.type;
  if (chatType !== "private" && chatType !== "group" && chatType !== "supergroup") return;

  const text = msg.text || msg.caption || "";

  if (chatType === "private" && msg.text?.startsWith("/start")) {
    await ctx.reply(
      `Привет! Я Telegram Save Bot.\n\nЯ умею сохранять удаленные сообщения, кидать кубик, спамить, играть в крестики-нолики и много чего еще.\n\nСписок команд:\nНапишите .help в любом подключенном чате или прямо здесь, а также в любой группе, где я состою.\n\nКак подключить меня к вашему аккаунту (режим "бизнес"):\n1. Убедитесь, что у вас есть Telegram Premium.\n2. Зайдите в Настройки Telegram -> Telegram для бизнеса (Telegram Business).\n3. Прокрутите вниз до раздела Чат-боты (Chatbots).\n4. Введите мой юзернейм.\n5. Настройте, в каких чатах я буду работать (рекомендую «Все личные чаты», кроме исключений).\n\nИли просто добавьте меня в группу команды (.help, .kurs, .ox, .rps и т.д.) будут работать и там.\nceo - @imrealg0at`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  if (text.startsWith(".")) {
    const conn = getOrCreateChatConn(msg.chat.id);
    try {
      const handled = await handleCommand(ctx, conn, msg);
      if (!handled) {
        await ctx.api.sendMessage(msg.chat.id, `⚠️ Команда не найдена: ${text}`);
      }
    } catch (e) {
      await ctx.api.sendMessage(msg.chat.id, `⚠️ Ошибка: ${e.message}`);
    }
    return;
  }

  const conn = getOrCreateChatConn(msg.chat.id);
  if (text) db.setIncoming(`${conn.id}_${msg.chat.id}`, text);
  if (await checkMirrorReply(ctx, msg, conn)) return;
  trollReply(ctx, msg, conn);
}

// ───Edited Business Messages─────────────────────────────────────────────

bot.on("edited_message", async (ctx) => {
  const msg = ctx.editedMessage;
  const connId = msg.business_connection_id;
  if (!connId) return;
  const conn = db.getConn(connId);
  if (!conn || !conn.userChatId) return;

  const key = db.cacheKey(connId, msg.chat.id, msg.message_id);
  const cached = db.getCacheEntry(key);
  if (!cached) {
    cacheMessage(connId, msg);
    return;
  }

  const newText = msg.text || msg.caption || "";
  const header = `✏️ **Отредактировано**\nОт: ${fmtUser(msg)}\nДата: ${fmtDate(msg.edit_date)}\n\n`;
  let log = header;

  if (cached.text !== newText) {
    log += `**Было:**\n${cached.text}\n\n**Стало:**\n${newText}`;
    console.log(`${key} text changed, sending notification`);
  }

  const media = extractMedia(msg);
  if (media) {
    log += `\n[${media.type}] ID: \`${media.fileId}\``;
  }

  if (log === header) log += "📎 Медиа или другие изменения без текста";

  await ctx.api.sendMessage(conn.userChatId, log, { parse_mode: "Markdown" });
  cacheMessage(connId, msg);
});

// ───Deleted Business Messages─────────────────────────────────────────────

bot.on("deleted_business_messages", async (ctx) => {
  const d = ctx.deletedBusinessMessages;
  const connId = d.business_connection_id;
  const chatId = d.chat.id;
  const msgIds = d.message_ids;
  if (!connId) return;
  const conn = db.getConn(connId);
  if (!conn || !conn.userChatId) return;

  const fragments = [];
  for (const msgId of msgIds) {
    const key = db.cacheKey(connId, chatId, msgId);
    const cached = db.getCacheEntry(key);
    if (cached) {
      fragments.push(`🗑 **Удалено**\nОт: ${cached.fromTag}\nВремя: ${fmtDate(cached.date)}\nChat ID: \`${cached.chatId}\`\nСообщение ID: \`${msgId}\`\nТекст: ${cached.text || "[медиа]"}`);
      if (cached.mediaType) {
        fragments.push(`[${cached.mediaType}] ID: \`${cached.fileId}\``);
      }
      db.deleteCacheEntry(key);
    } else {
      fragments.push(`🗑 **Удалено** (не в кэше)\nСообщение ID: \`${msgId}\``);
    }
  }

  if (fragments.length === 0) return;
  const totalLen = fragments.reduce((s, f) => s + f.length + 1, 0);
  if (totalLen <= 4000) {
    const batched = fragments.join("\n\n");
    await ctx.api.sendMessage(conn.userChatId, batched, { parse_mode: "Markdown" });
  } else {
    for (const f of fragments) {
      await ctx.api.sendMessage(conn.userChatId, f, { parse_mode: "Markdown" });
    }
  }
});

// ───Callback Queries (Games)─────────────────────────────────────────────

bot.on("callback_query:data", async (ctx) => {
  const data = ctx.callbackQuery.data;
  const msg = ctx.callbackQuery.message;

  if (data === "ox_noop") {
    await ctx.answerCallbackQuery();
    return;
  }

  if (data.startsWith("ox_")) {
    const idx = parseInt(data.replace("ox_move_", ""), 10);
    if (isNaN(idx)) { await ctx.answerCallbackQuery(); return; }
    let gameKey, playerSymbol;
    const chatId = msg.chat.id;
    const userId = ctx.callbackQuery.from.id;
    const businessConnId = ctx.callbackQuery.message?.business_connection_id || null;

    if (businessConnId) {
      const conn = db.getConn(businessConnId);
      if (conn && conn.ownerUserId === userId) { playerSymbol = "X"; gameKey = `ox_${businessConnId}_${chatId}`; }
      else { playerSymbol = "O"; gameKey = `ox_${businessConnId}_${chatId}`; }
    } else {
      gameKey = `ox_grp_${chatId}`;
      playerSymbol = "X";
    }

    const gameData = db.getGame(gameKey);
    if (!gameData) { await ctx.answerCallbackQuery({ text: "Игра не найдена" }); return; }
    if (gameData.board[idx] !== " ") { await ctx.answerCallbackQuery({ text: "Клетка занята" }); return; }
    if (gameData.currentTurn !== playerSymbol) { await ctx.answerCallbackQuery({ text: "Не ваш ход" }); return; }

    gameData.board[idx] = gameData.currentTurn;
    const winner = checkWinner(gameData.board);
    let newText;
    if (winner) {
      if (winner === "draw") { newText = t(callbackLang(businessConnId), "oxDraw"); }
      else { newText = t(callbackLang(businessConnId), "oxWinner", gameData.players[winner]); }
      db.deleteGame(gameKey);
    } else {
      gameData.currentTurn = gameData.currentTurn === "X" ? "O" : "X";
      db.setGame(gameKey, gameData);
      newText = t(callbackLang(businessConnId), "oxTurn", gameData.players[gameData.currentTurn]);
    }

    const keyboard = generateOxKeyboard(gameData.board, !!winner);
    const editOpts = {
      reply_markup: keyboard,
      parse_mode: "Markdown",
      business_connection_id: businessConnId,
    };
    await ctx.api.editMessageText(chatId, msg.message_id, newText, editOpts);
    await ctx.answerCallbackQuery();
    return;
  }

  if (data.startsWith("rps_")) {
    const [_, action, param] = data.split("_");
    const fromId = ctx.callbackQuery.from.id;
    const chatId = msg.chat.id;
    const businessConnId = ctx.callbackQuery.message?.business_connection_id || null;
    const gameKey = businessConnId ? `rps_${businessConnId}_${chatId}` : `rps_grp_${chatId}`;
    const gameData = db.getGame(gameKey);

    if (!gameData) { await ctx.answerCallbackQuery({ text: "Игра не найдена" }); return; }

    if (action === "join") {
      if (gameData.player2) { await ctx.answerCallbackQuery({ text: "Игра уже началась" }); return; }
      if (gameData.player1.id === fromId) { await ctx.answerCallbackQuery({ text: "Вы уже в игре" }); return; }
      gameData.player2 = { id: fromId, name: ctx.callbackQuery.from.first_name || "Игрок 2" };
      db.setGame(gameKey, gameData);
      const lang = callbackLang(businessConnId);
      const keyboard = new InlineKeyboard()
        .text(`${t(lang, "rpsRock")} 🪨`, `rps_move_${fromId}_rock`)
        .text(`${t(lang, "rpsScissors")} ✂️`, `rps_move_${fromId}_scissors`)
        .text(`${t(lang, "rpsPaper")} 📄`, `rps_move_${fromId}_paper`);
      await ctx.api.editMessageText(chatId, msg.message_id, t(lang, "rpsTitle", gameData.player1.name, gameData.player2.name), {
        reply_markup: keyboard,
        parse_mode: "Markdown",
        business_connection_id: businessConnId,
      });
      await ctx.answerCallbackQuery();
      return;
    }

    if (action === "move") {
      const [_, _a, uid, move] = data.split("_");
      const playerId = parseInt(uid, 10);
      if (playerId !== fromId) { await ctx.answerCallbackQuery({ text: "Не ваш ход" }); return; }
      const playerKey = gameData.player1.id === fromId ? "player1" : "player2";
      if (gameData.moves[playerKey]) { await ctx.answerCallbackQuery({ text: "Вы уже выбрали" }); return; }
      gameData.moves[playerKey] = move;
      db.setGame(gameKey, gameData);

      if (gameData.moves.player1 && gameData.moves.player2) {
        const rpsResult = { rock: "scissors", scissors: "paper", paper: "rock" };
        const p1 = gameData.moves.player1;
        const p2 = gameData.moves.player2;
        let resultText;
        if (p1 === p2) resultText = t(callbackLang(businessConnId), "rpsDraw");
        else if (rpsResult[p1] === p2) resultText = t(callbackLang(businessConnId), "rpsWinner", gameData.player1.name);
        else resultText = t(callbackLang(businessConnId), "rpsWinner", gameData.player2.name);
        const lang = callbackLang(businessConnId);
        const resultMsg = `${t(lang, "rpsTitle", gameData.player1.name, gameData.player2.name)}\n\n${resultText}`;
        await ctx.api.editMessageText(chatId, msg.message_id, resultMsg, {
          parse_mode: "Markdown",
          business_connection_id: businessConnId,
        });
        db.deleteGame(gameKey);
      } else {
        await ctx.answerCallbackQuery({ text: "Ход принят! Ожидаем второго игрока." });
      }
      return;
    }
  }

  if (data.startsWith("duel_")) {
    const [_, action, param] = data.split("_");
    const fromId = ctx.callbackQuery.from.id;
    const chatId = msg.chat.id;
    const businessConnId = ctx.callbackQuery.message?.business_connection_id || null;
    const gameKey = businessConnId ? `duel_${businessConnId}_${chatId}` : `duel_grp_${chatId}`;
    const gameData = db.getGame(gameKey);

    if (!gameData) { await ctx.answerCallbackQuery({ text: "Дуэль не найдена" }); return; }

    if (action === "accept") {
      if (gameData.player2) { await ctx.answerCallbackQuery({ text: "Уже принято" }); return; }
      if (gameData.player1.id === fromId) { await ctx.answerCallbackQuery({ text: "Нельзя принять свою дуэль" }); return; }
      gameData.player2 = { id: fromId, name: ctx.callbackQuery.from.first_name || "Игрок 2" };
      db.setGame(gameKey, gameData);
      const p1roll = Math.floor(Math.random() * 6) + 1;
      const p2roll = Math.floor(Math.random() * 6) + 1;
      const lang = callbackLang(businessConnId);
      const resultMsg = `${t(lang, "duelTitle", gameData.player1.name, gameData.player2.name)}\n\n${gameData.player1.name}: 🎲 ${p1roll}\n${gameData.player2.name}: 🎲 ${p2roll}\n\n${p1roll > p2roll ? t(lang, "duelWinner", gameData.player1.name) : p2roll > p1roll ? t(lang, "duelWinner", gameData.player2.name) : t(lang, "duelDraw")}`;
      if (gameData.stake > 0) {
        const balKey = businessConnId ? `${businessConnId}_` : `grp_${chatId}_`;
        const loserKey = p1roll === p2roll ? null : (p1roll > p2roll ? `${balKey}${gameData.player2.id}` : `${balKey}${gameData.player1.id}`);
        const winnerKey = p1roll === p2roll ? null : (p1roll > p2roll ? `${balKey}${gameData.player1.id}` : `${balKey}${gameData.player2.id}`);
        if (winnerKey && loserKey) {
          const winnerBal = db.getBalance(winnerKey);
          const loserBal = db.getBalance(loserKey);
          if (loserBal >= gameData.stake) {
            db.setBalance(winnerKey, winnerBal + gameData.stake);
            db.setBalance(loserKey, loserBal - gameData.stake);
          }
        }
      }
      await ctx.api.editMessageText(chatId, msg.message_id, resultMsg, {
        parse_mode: "Markdown",
        business_connection_id: businessConnId,
      });
      db.deleteGame(gameKey);
      await ctx.answerCallbackQuery();
      return;
    }
  }

  await ctx.answerCallbackQuery();
});

// ───Message Cache────────────────────────────────────────────────────────

function cacheMessage(connId, msg) {
  if (!msg?.chat) return;
  const media = extractMedia(msg);
  const key = db.cacheKey(connId, msg.chat.id, msg.message_id);
  db.setCacheEntry(key, {
    text: msg.text || msg.caption || "",
    mediaType: media?.type || null,
    fileId: media?.fileId || null,
    fromTag: fmtUser(msg),
    date: msg.date,
    chatId: msg.chat.id,
    isViewOnce: false,
  });
  db.trimCache();
}

// ───Commands─────────────────────────────────────────────────────────────

async function handleCommand(ctx, conn, msg) {
  const chatId = msg.chat.id;
  const userId = msg.from?.id;
  if (!userId) return false;
  const [cmdRaw, ...args] = (msg.text || msg.caption || "").trim().split(/\s+/);
  const cmd = cmdRaw.split("@")[0].toLowerCase();
  const api = ctx.api;

  const getLangCached = () => conn.lang || "ru";

  switch (cmd) {
    case ".help": {
      const helpText = t(getLangCached(), "commandsHelp");
      await beginCommandResponse(api, conn, chatId, msg.message_id, `${t(getLangCached(), "helpHeader")}${helpText}`);
      return true;
    }

    case ".mock": {
      const input = args.join(" ");
      if (!input) {
        await sendAsBusiness(api, conn, chatId, "Использование: .mock <текст>");
        return true;
      }
      const result = input.split("").map((c, i) => i % 2 === 0 ? c.toUpperCase() : c.toLowerCase()).join("");
      await sendAsBusiness(api, conn, chatId, result);
      return true;
    }

    case ".love": {
      const target = args.join(" ") || "тебя";
      let msgId = await beginCommandResponse(api, conn, chatId, msg.message_id, `${t(getLangCached(), "loveTitle", target)} ${LOVE_FRAMES[0]}`);
      for (let i = 1; i < LOVE_FRAMES.length; i++) {
        await sleep(300);
        await updateCommandResponse(api, conn, chatId, msgId, `${t(getLangCached(), "loveTitle", target)} ${LOVE_FRAMES[i]}`);
      }
      return true;
    }

    case ".spam": {
      if (activeSpam.has(chatId)) {
        await sendAsBusiness(api, conn, chatId, "❌ Предыдущий спам ещё не завершён. Используйте .stop");
        return true;
      }
      const count = Math.min(parseInt(args[0], 10) || 5, 500);
      const spamText = args.slice(1).join(" ") || args[0] || "спам";
      activeSpam.set(chatId, true);
      const batchSize = 5;
      for (let i = 0; i < count && activeSpam.get(chatId); i += batchSize) {
        const batch = [];
        for (let j = i; j < Math.min(i + batchSize, count); j++) {
          batch.push(api.sendMessage(chatId, spamText, { business_connection_id: bcid(conn) }));
        }
        await Promise.all(batch);
      }
      activeSpam.delete(chatId);
      return true;
    }

    case ".stop": {
      if (activeSpam.has(chatId)) {
        activeSpam.delete(chatId);
        await sendAsBusiness(api, conn, chatId, "⏹ Спам остановлен");
      }
      return true;
    }

    case ".flip": {
      const result = Math.random() < 0.5 ? "flipHeads" : "flipTails";
      await sendAsBusiness(api, conn, chatId, t(getLangCached(), result));
      return true;
    }

    case ".ox": {
      const gameKey = bcid(conn) ? `ox_${conn.id}_${chatId}` : `ox_grp_${chatId}`;
      if (db.getGame(gameKey)) { await sendAsBusiness(api, conn, chatId, "❌ Игра уже идёт в этом чате"); return true; }
      const player1 = { id: userId, name: msg.from?.first_name || "Игрок 1", symbol: "X" };
      const board = emptyBoard();
      db.setGame(gameKey, { board, currentTurn: "X", players: { X: player1.name, O: "Игрок 2" }, player1 });
      const keyboard = generateOxKeyboard(board);
      const title = `${t(getLangCached(), "oxTitle")}\n${t(getLangCached(), "oxTurn", player1.name)}`;
      const opts = { parse_mode: "Markdown", reply_markup: keyboard, business_connection_id: bcid(conn) };
      await beginCommandResponse(api, conn, chatId, msg.message_id, title, opts);
      return true;
    }

    case ".kub": {
      const stake = parseInt(args[0], 10);
      if (stake > 0) {
        const balKey = bcid(conn) ? `${conn.id}_${userId}` : `grp_${chatId}_${userId}`;
        const bal = db.getBalance(balKey);
        if (stake > bal) { await sendAsBusiness(api, conn, chatId, `❌ Недостаточно средств. Баланс: ${bal}`); return true; }
        const roll = Math.floor(Math.random() * 6) + 1;
        const win = roll >= 4;
        const diff = win ? stake : -stake;
        db.setBalance(balKey, bal + diff);
        await sendAsBusiness(api, conn, chatId, `🎲 ${roll}\n${win ? `✅ Вы выиграли ${stake}!` : `❌ Вы проиграли ${stake}`}\n💰 Новый баланс: ${bal + diff}`);
      } else {
        const roll = Math.floor(Math.random() * 6) + 1;
        await sendAsBusiness(api, conn, chatId, `🎲 ${roll}`);
      }
      return true;
    }

    case ".balance": {
      const balKey = bcid(conn) ? `${conn.id}_${userId}` : `grp_${chatId}_${userId}`;
      const bal = db.getBalance(balKey);
      await sendAsBusiness(api, conn, chatId, t(getLangCached(), "balanceText", bal));
      return true;
    }

    case ".roll": {
      const max = Math.min(parseInt(args[0], 10) || 100, 1000000);
      const n = Math.floor(Math.random() * max) + 1;
      await sendAsBusiness(api, conn, chatId, t(getLangCached(), "roll", n, max));
      return true;
    }

    case ".8ball": {
      const q = args.join(" ");
      if (!q) { await sendAsBusiness(api, conn, chatId, "❓ Задайте вопрос"); return true; }
      const answers = ["Бесспорно", "Предрешено", "Никаких сомнений", "Определённо да", "Можешь быть уверен в этом", "Мне кажется — «да»", "Вероятнее всего", "Хорошие перспективы", "Знаки говорят — «да»", "Да", "Пока не ясно, попробуй снова", "Спроси позже", "Лучше не рассказывать", "Сейчас нельзя предсказать", "Сконцентрируйся и спроси опять", "Даже не думай", "Мой ответ — «нет»", "По моим данным — «нет»", "Перспективы не очень хорошие", "Весьма сомнительно"];
      const answer = answers[Math.floor(Math.random() * answers.length)];
      await sendAsBusiness(api, conn, chatId, `🎱 ${q}\n\n${answer}`);
      return true;
    }

    case ".rps": {
      const gameKey = bcid(conn) ? `rps_${conn.id}_${chatId}` : `rps_grp_${chatId}`;
      if (db.getGame(gameKey)) { await sendAsBusiness(api, conn, chatId, "❌ Игра уже идёт"); return true; }
      const lang = getLangCached();
      const player1 = { id: userId, name: msg.from?.first_name || "Игрок 1" };
      db.setGame(gameKey, { player1, player2: null, moves: {} });
      const keyboard = new InlineKeyboard()
        .text(t(lang, "rpsJoin"), `rps_join_${userId}`);
      const title = `${t(lang, "rpsTitle", player1.name, "?")}\n${t(lang, "rpsWaiting")}`;
      await beginCommandResponse(api, conn, chatId, msg.message_id, title, { reply_markup: keyboard });
      return true;
    }

    case ".choose": {
      const opts = args.join(" ").split(",").map(s => s.trim()).filter(Boolean);
      if (opts.length < 2) { await sendAsBusiness(api, conn, chatId, t(getLangCached(), "chooseUsage")); return true; }
      const pick = opts[Math.floor(Math.random() * opts.length)];
      await sendAsBusiness(api, conn, chatId, t(getLangCached(), "choosePick", pick));
      return true;
    }

    case ".ping": {
      const start = Date.now();
      const sent = await sendAsBusiness(api, conn, chatId, "🏓 Понг!");
      if (sent) {
        const ms = Date.now() - start;
        await sendAsBusiness(api, conn, chatId, t(getLangCached(), "pingText", ms));
      }
      return true;
    }

    case ".quote": {
      const quotes = ["Жизнь — это то, что с тобой происходит, пока ты строишь планы. — Джон Леннон", "Будь собой; остальные роли уже заняты. — Оскар Уайльд", "Единственный способ делать великие дела — любить то, что ты делаешь. — Стив Джобс", "Всё, что ты можешь себе представить — реально. — Пабло Пикассо", "Сложнее всего начать действовать, всё остальное зависит только от упорства. — Амелия Эрхарт", "Живи так, как будто умрёшь завтра. Учись так, как будто будешь жить вечно. — Махатма Ганди", "Разум — это всё. Ты становишься тем, о чём думаешь. — Будда", "Лучшее время посадить дерево было 20 лет назад. Следующее лучшее время — сейчас. — Китайская пословица", "Успех — это способность шагать от одной неудачи к другой, не теряя энтузиазма. — Уинстон Черчилль", "Не судите, да не судимы будете. — Матф. 7:1"];
      const quote = quotes[Math.floor(Math.random() * quotes.length)];
      await sendAsBusiness(api, conn, chatId, `💭 ${quote}`);
      return true;
    }

    case ".lang": {
      const newLang = args[0]?.toLowerCase();
      if (!newLang || !SUPPORTED_LANGS.includes(newLang)) {
        await sendAsBusiness(api, conn, chatId, t(getLangCached(), "langUsage", getLangCached()));
        return true;
      }
      conn.lang = newLang;
      db.saveConn(conn);
      await sendAsBusiness(api, conn, chatId, t(getLangCached(), "langSet", newLang));
      return true;
    }

    case ".switch": {
      const targetText = args.join(" ");
      if (!targetText) {
        const prev = db.getIncoming(`${conn.id}_${chatId}`);
        if (!prev) { await sendAsBusiness(api, conn, chatId, t(getLangCached(), "switchNoLastMessage")); return true; }
        await sendAsBusiness(api, conn, chatId, `${t(getLangCached(), "switchTranslating")}\n\n${prev.split("").reverse().join("")}`, { parse_mode: undefined });
      } else {
        await sendAsBusiness(api, conn, chatId, `${t(getLangCached(), "switchTranslating")}\n\n${targetText.split("").reverse().join("")}`, { parse_mode: undefined });
      }
      return true;
    }

    case ".kurs": {
      const rates = await getExchangeRates();
      const lines = Object.entries(rates.rates).map(([code, val]) => `${code}: ${val.toFixed(2)} ₽`);
      await beginCommandResponse(api, conn, chatId, msg.message_id, `${t(getLangCached(), "kursTitle")}\n📅 ${rates.date || "—"}\n\n${lines.join("\n")}`);
      return true;
    }

    case ".pils": {
      const pills = ["💊 Красная — ты останешься в этом мире, и поверь, глубина кроличьей норы здесь не меньше.", "💊 Синяя — ты увидишь мир таким, какой он есть на самом деле.", "💊 Жёлтая — ты получишь суперспособность видеть на 10 минут в будущее.", "💊 Зелёная — ты проснёшься завтра миллиардером.", "💊 Фиолетовая — ты узнаешь правду о смысле жизни.", "💊 Белая — ты станешь невидимым на 24 часа.", "💊 Чёрная — ты получишь возможность переместиться в любую точку мира.", "💊 Оранжевая — ты научишься читать мысли, но только кошек.", "💊 Розовая — каждое твоё слово будет рифмоваться.", "💊 Серая — ты будешь говорить только правду."];
      await sendAsBusiness(api, conn, chatId, pills[Math.floor(Math.random() * pills.length)]);
      return true;
    }

    case ".mog": {
      const mogs = ["chad", "betamale", "incel", "slayer", "gigachad", "volcel", "cel", "tyrone", "chadpreet", "nightowl", "psyop", "manlet", "heightfuel", "looksmaxxer", "gandy", "clavicular", "tomboymaxxer"];
      await sendAsBusiness(api, conn, chatId, `🧬 ${mogs[Math.floor(Math.random() * mogs.length)]}`);
      return true;
    }

    case ".rimming": {
      const target = args.join(" ") || "тебя";
      const lines = [
        `👅 **${target}**, ты даже не представляешь, что тебя ждёт...`,
        `😋 **${target}**, готовься к незабываемым ощущениям!`,
        `🔥 **${target}**, расслабься и получай удовольствие...`,
        `💦 **${target}**, это будет жарко!`,
        `🍑 **${target}**, язычок уже на подходе...`,
      ];
      await sendAsBusiness(api, conn, chatId, lines[Math.floor(Math.random() * lines.length)]);
      return true;
    }

    case ".calc": {
      const expr = args.join(" ");
      if (!expr) { await sendAsBusiness(api, conn, chatId, "Использование: .calc <выражение>"); return true; }
      try {
        const result = evalMathExpression(expr);
        await sendAsBusiness(api, conn, chatId, `🧮 ${expr} = ${result}`);
      } catch (e) {
        await sendAsBusiness(api, conn, chatId, `❌ ${e.message}`);
      }
      return true;
    }

    case ".duel": {
      const gameKey = bcid(conn) ? `duel_${conn.id}_${chatId}` : `duel_grp_${chatId}`;
      if (db.getGame(gameKey)) { await sendAsBusiness(api, conn, chatId, "❌ Дуэль уже идёт"); return true; }
      const stake = parseInt(args[0], 10) || 0;
      const balKey = bcid(conn) ? `${conn.id}_${userId}` : `grp_${chatId}_${userId}`;
      if (stake > 0) {
        const bal = db.getBalance(balKey);
        if (stake > bal) { await sendAsBusiness(api, conn, chatId, `❌ Недостаточно средств. Баланс: ${bal}`); return true; }
      }
      const lang = getLangCached();
      const player1 = { id: userId, name: msg.from?.first_name || "Игрок 1" };
      db.setGame(gameKey, { player1, player2: null, stake });
      const keyboard = new InlineKeyboard()
        .text(stake > 0 ? `${t(lang, "duelAccept", stake)}` : t(lang, "duelAcceptFree"), `duel_accept_${userId}`);
      const title = `${t(lang, "duelTitle", player1.name, "?")}\n${stake > 0 ? `💰 Ставка: ${stake}\n` : ""}⏳ Ожидание противника...`;
      await beginCommandResponse(api, conn, chatId, msg.message_id, title, { reply_markup: keyboard });
      return true;
    }

    case ".troll": {
      const state = await cmdTroll(conn, chatId, userId);
      await sendAsBusiness(api, conn, chatId, state);
      return true;
    }

    case ".ai": {
      const question = args.join(" ");
      if (!question) {
        await sendAsBusiness(api, conn, chatId, "Использование: .ai <вопрос>");
        return true;
      }
      const reply = await beginCommandResponse(api, conn, chatId, msg.message_id, "🤔 Думаю...");
      try {
        // Primary: OpenRouter, then Groq, then Gemini generateContent.
        const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY;
        const GROQ_KEY = process.env.GROQ_API_KEY;
        const GEMINI_KEY = process.env.GEMINI_API_KEY;
        let answer = null;
        let errMsg = null;

        if (OPENROUTER_KEY) {
          const orModel = process.env.OPENROUTER_MODEL || "openrouter/free";
          try {
            const res = await httpsPostJson(
              "https://openrouter.ai/api/v1/chat/completions",
              { model: orModel, messages: [{ role: "user", content: question }], temperature: 0.2, max_tokens: 1000 },
              { Authorization: `Bearer ${OPENROUTER_KEY}`, "HTTP-Referer": "https://t.me", "X-Title": "savemode-bot" }
            );
            answer = res?.choices?.[0]?.message?.content || null;
            if (!answer) errMsg = res?.error?.message || "Нет ответа от OpenRouter";
          } catch (e) {
            errMsg = e.message;
          }
        }

        if (!answer && GROQ_KEY) {
          const groqModel = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
          try {
            const res = await httpsPostJson(
              "https://api.groq.com/openai/v1/chat/completions",
              { model: groqModel, messages: [{ role: "user", content: question }], temperature: 0.2, max_tokens: 1000 },
              { Authorization: `Bearer ${GROQ_KEY}` }
            );
            answer = res?.choices?.[0]?.message?.content || null;
            if (!answer) errMsg = res?.error?.message || "Нет ответа от Groq";
          } catch (e) {
            errMsg = e.message;
          }
        }

        if (!answer && GEMINI_KEY) {
          const model = (process.env.GEMINI_MODEL || "gemini-2.0-flash").replace(/^models\//, "");
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_KEY}`;
          const res = await httpsPostJson(url, {
            contents: [{ role: "user", parts: [{ text: question }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 1000 },
          });
          answer = res?.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || null;
          if (!answer) errMsg = res?.error?.message || res?.parseError || "Нет ответа от ИИ";
        }

        if (answer && typeof answer === 'string' && answer.length > 0) {
          await updateCommandResponse(api, conn, chatId, reply, `🤖 ${escapeMarkdown(answer).slice(0, 4000)}`);
        } else {
          await updateCommandResponse(api, conn, chatId, reply, `❌ Ошибка: ${errMsg || "нет ответа от ИИ"}`);
        }
      } catch (e) {
        await updateCommandResponse(api, conn, chatId, reply, `❌ Ошибка: ${e.message}`);
      }
      return true;
    }

    default:
      return false;
  }
}

// ───Cleanup & Start───────────────────────────────────────────────────────

db.cleanOldCache();
setInterval(() => console.clear(), 6 * 60 * 60 * 1000);

console.log("✅ Бот запущен");
bot.start();
