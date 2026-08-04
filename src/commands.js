const https = require("https");
const { tg, httpsGetJson, httpsPostJson, tgSendFile } = require("./http");
const { extractUrl, detectPlatform, downloadVideo, cleanup } = require("./videoSave");
const { LOVE_FRAMES, KURS_CODES } = require("./config");
const { t, getLang } = require("./i18n");
const {
  cache, games, connections, lastIncoming, scheduleSave, scheduleSaveExtra,
  getBalance, setBalance, rememberLastIncoming, resendCachedMedia,
} = require("./state");
const {
  bcid, sendAsBusiness, beginCommandResponse, updateCommandResponse,
  editCommandResponse,
} = require("./telegram");
const {
  fmtUser, fmtDate, extractMedia, cacheKey, emptyBoard, checkWinner,
  generateOxKeyboard, sleep,
} = require("./utils");
const { getExchangeRates } = require("./exchange");

const activeSpam = new Map();

async function cmdSpam(conn, chatId, args) {
  let count = 50;
  let textArgs = args;
  if (args.length > 1 && /^\d+$/.test(args[0])) {
    count = parseInt(args[0], 10);
    textArgs = args.slice(1);
  }

  const text = textArgs.join(" ").trim();
  if (!text) {
    await sendAsBusiness(conn, chatId, t(conn, "spamUsage"));
    return;
  }

  const MAX_REPEAT = 500;
  count = Math.min(Math.max(count, 1), MAX_REPEAT);

  const key = `${conn.id}_${chatId}`;
  const state = { cancelled: false };
  activeSpam.set(key, state);

  let sent = 0;
  while (sent < count && !state.cancelled) {
    const todo = Math.min(5, count - sent);
    await Promise.all(Array.from({length: todo}, () => sendAsBusiness(conn, chatId, text).catch(() => {})));
    sent += todo;
  }

  activeSpam.delete(key);

  if (state.cancelled) {
    await sendAsBusiness(conn, chatId, t(conn, "spamStopped")(sent, count));
  }
}

async function cmdStop(conn, chatId) {
  const key = `${conn.id}_${chatId}`;
  const state = activeSpam.get(key);
  if (state) {
    state.cancelled = true;
  } else {
    await sendAsBusiness(conn, chatId, t(conn, "spamNothing"));
  }
}

async function cmdLove(conn, chatId, args) {
  const target = args.join(" ").trim();

  const sent = await tg("sendMessage", {
    chat_id: chatId,
    business_connection_id: bcid(conn),
    text: LOVE_FRAMES[0],
  });
  const messageId = sent?.result?.message_id;
  if (!messageId) return;

  for (let i = 1; i < LOVE_FRAMES.length; i++) {
    await sleep(400);
    await tg("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      business_connection_id: bcid(conn),
      text: LOVE_FRAMES[i],
    });
  }

  await sleep(400);
  const finalText = target ? t(conn, "loveSentWithTarget")(target) : t(conn, "loveSentNoTarget");
  await tg("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    business_connection_id: bcid(conn),
    text: finalText,
  });
}

async function cmdKub(conn, chatId, userId, args) {
  const stake = parseInt(args[0], 10);

  if (!args[0] || isNaN(stake) || stake <= 0) {
    await tg("sendDice", { chat_id: chatId, business_connection_id: bcid(conn), emoji: "\uD83C\uDFB2" });
    return;
  }

  const balance = getBalance(conn, userId);
  if (stake > balance) {
    await sendAsBusiness(conn, chatId, t(conn, "kubInsufficient")(balance));
    return;
  }

  const res = await tg("sendDice", { chat_id: chatId, business_connection_id: bcid(conn), emoji: "\uD83C\uDFB2" });
  const value = res?.result?.dice?.value;
  if (!value) return;

  let newBalance;
  let outcome;
  if (value >= 4) {
    newBalance = balance + stake;
    outcome = t(conn, "kubWin")(value, stake);
  } else {
    newBalance = balance - stake;
    outcome = t(conn, "kubLose")(value, stake);
  }
  setBalance(conn, userId, newBalance);
  await sleep(3500);
  await sendAsBusiness(conn, chatId, `${outcome}${t(conn, "kubBalanceLine")(newBalance)}`);
}

async function cmdOx(conn, chatId, messageId, args) {
  const key = `${conn.id}_${chatId}`;
  const board = emptyBoard();
  games.set(key, { board, playerX: null, playerO: null });
  scheduleSaveExtra();

  await beginCommandResponse(
    conn, chatId, messageId,
    `${t(conn, "oxTitle")}${t(conn, "oxIntro")}`,
    generateOxKeyboard(board)
  );
}

async function processOxMove(conn, chatId, messageId, pos, userId) {
  const key = `${conn.id}_${chatId}`;
  let game = games.get(key);
  if (!game) return;
  if (!game.playerX) game.playerX = userId;
  else if (!game.playerO && userId !== game.playerX) game.playerO = userId;
  const isXTurn = game.board.filter(c => c !== " ").length % 2 === 0;
  if (isXTurn && userId !== game.playerX) return;
  if (!isXTurn && userId !== game.playerO) return;
  if (game.board[pos] !== " ") return;
  game.board[pos] = isXTurn ? "X" : "O";

  let winner = checkWinner(game.board);
  games.set(key, game);
  scheduleSaveExtra();
  let status = winner === "draw"
    ? t(conn, "oxDraw")
    : (winner ? t(conn, "oxWin")(winner) : t(conn, "oxTurn")(isXTurn ? "⭕" : "❌"));

  await tg("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    business_connection_id: bcid(conn),
    text: t(conn, "oxFinished")(status),
    parse_mode: "Markdown",
    reply_markup: JSON.stringify(generateOxKeyboard(game.board, !!winner))
  });

  if (winner) games.delete(key);
}

async function processRpsMove(conn, chatId, messageId, choice, userId, firstName) {
  const key = `rps_${conn.id}_${chatId}`;
  let game = games.get(key) || { players: {}, choices: {}, names: {} };
  if (!game) {
    game = { players: {}, choices: {}, names: {} };
  }

  if (!game.names) game.names = {};
  if (!game.choices) game.choices = {};
  game.choices[userId] = choice;
  game.players[userId] = true;
  game.names[userId] = firstName;

  const playerIds = Object.keys(game.choices);
  if (playerIds.length === 2) {
    const p1 = playerIds[0];
    const p2 = playerIds[1];
    const name1 = game.names[p1];
    const name2 = game.names[p2];
    const c1 = game.choices[p1];
    const c2 = game.choices[p2];

    let result = "";
    if (c1 === c2) result = t(conn, "rpsDraw");
    else if (
      (c1 === "камень" && c2 === "ножницы") ||
      (c1 === "ножницы" && c2 === "бумага") ||
      (c1 === "бумага" && c2 === "камень")
    ) result = t(conn, "rpsWinner")(name1);
    else result = t(conn, "rpsWinner")(name2);

    await tg("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      business_connection_id: bcid(conn),
      text: t(conn, "rpsResult")(result, name1, c1, name2, c2),
      parse_mode: "Markdown"
    });
    games.delete(key);
  } else {
    await tg("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      business_connection_id: bcid(conn),
      text: t(conn, "rpsWaiting")(game.names[userId]),
      parse_mode: "Markdown",
      reply_markup: JSON.stringify({
        inline_keyboard: [[
          { text: "\uD83E\uDEA8", callback_data: "rps_камень" },
          { text: "\u2702\uFE0F", callback_data: "rps_ножницы" },
          { text: "\uD83D\uDCC4", callback_data: "rps_бумага" }
        ]]
      })
    });
    games.set(key, game);
  }
}

async function cmdDuel(conn, chatId, messageId, userId, firstName, args) {
  const key = `duel_${conn.id}_${chatId}`;
  const stake = Math.max(0, parseInt(args[0], 10) || 0);

  if (stake > 0) {
    const balance = getBalance(conn, userId);
    if (stake > balance) {
      await editCommandResponse(conn, chatId, messageId, t(conn, "duelInsufficient")(balance));
      return;
    }
  }

  games.set(key, { challengerId: userId, challengerName: firstName, stake });
  scheduleSaveExtra();

  await beginCommandResponse(
    conn, chatId, messageId,
    t(conn, "duelChallenge")(firstName, stake),
    { inline_keyboard: [[{ text: t(conn, "duelAcceptButton"), callback_data: "duel_accept" }]] }
  );
}

async function processDuelAccept(conn, chatId, messageId, userId, firstName) {
  const key = `duel_${conn.id}_${chatId}`;
  const game = games.get(key);
  if (!game) return;
  if (userId === game.challengerId) return;

  if (game.stake > 0) {
    const balance = getBalance(conn, userId);
    if (balance < game.stake) {
      await tg("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        business_connection_id: bcid(conn),
        text: `${t(conn, "duelChallenge")(game.challengerName, game.stake)}\n\n${t(conn, "duelAcceptorInsufficient")(firstName, balance)}`,
        parse_mode: "Markdown",
        reply_markup: JSON.stringify({ inline_keyboard: [[{ text: t(conn, "duelAcceptButton"), callback_data: "duel_accept" }]] }),
      });
      return;
    }
  }

  const challengerWins = Math.random() < 0.5;
  const winnerName = challengerWins ? game.challengerName : firstName;

  if (game.stake > 0) {
    const winnerId = challengerWins ? game.challengerId : userId;
    const loserId = challengerWins ? userId : game.challengerId;
    setBalance(conn, winnerId, getBalance(conn, winnerId) + game.stake);
    setBalance(conn, loserId, getBalance(conn, loserId) - game.stake);
  }

  await tg("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    business_connection_id: bcid(conn),
    text: t(conn, "duelResult")(game.challengerName, firstName, winnerName, game.stake),
    parse_mode: "Markdown",
  });

  games.delete(key);
  scheduleSaveExtra();
}

async function googleTranslateRequest(text, sl, tl) {
  const { URL } = require("url");
  const params = new URLSearchParams({ client: "gtx", sl, tl, dt: "t", q: text });
  const url = `https://translate.googleapis.com/translate_a/single?${params.toString()}`;
  const data = await httpsGetJson(url);
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Некорректный ответ переводчика");
  }
  const translated = data[0].map((chunk) => chunk[0]).filter(Boolean).join("");
  const detectedLang = data[2] || sl;
  return { translated, detectedLang };
}

async function translateAuto(text) {
  const first = await googleTranslateRequest(text, "auto", "en");
  if (first.detectedLang && first.detectedLang.toLowerCase().startsWith("en")) {
    const second = await googleTranslateRequest(text, "en", "ru");
    return { translated: second.translated, from: "en", to: "ru" };
  }
  return { translated: first.translated, from: first.detectedLang, to: "en" };
}

async function cmdSwitch(conn, chatId, messageId, args) {
  const workingId = await beginCommandResponse(conn, chatId, messageId, t(conn, "switchTranslating"), null);

  let sourceText;
  if (args.length) {
    sourceText = args.join(" ");
  } else {
    sourceText = lastIncoming.get(`${conn.id}_${chatId}`);
    if (!sourceText) {
      await updateCommandResponse(conn, chatId, workingId, t(conn, "switchNoLastMessage"));
      return;
    }
  }

  let result;
  try {
    result = await translateAuto(sourceText);
  } catch (e) {
    console.error("Ошибка перевода:", e.message);
    await updateCommandResponse(conn, chatId, workingId, t(conn, "switchError"));
    return;
  }

  await updateCommandResponse(conn, chatId, workingId, result.translated, { markdown: false });
}

async function cmdKurs(conn, chatId, messageId) {
  const workingId = await beginCommandResponse(conn, chatId, messageId, t(conn, "kursLoading"));

  let state;
  try {
    state = await getExchangeRates();
  } catch (e) {
    state = null;
  }

  if (!state || !state.rates || Object.keys(state.rates).length === 0) {
    await updateCommandResponse(conn, chatId, workingId, t(conn, "kursError"));
    return;
  }

  const names = t(conn, "kursNames");
  const lines = [];
  for (const code of KURS_CODES) {
    const rate = state.rates[code];
    if (rate === undefined) continue;
    const decimals = rate < 1 ? 4 : 2;
    lines.push(`${names[code]}: **${rate.toFixed(decimals)} \u20BD**`);
  }

  const dateStr = state.date ? new Date(state.date).toLocaleDateString(getLang(conn) === "ru" ? "ru-RU" : "en-US") : "\u2014";

  const text = `${t(conn, "kursTitle")}\n\n${lines.join("\n")}${t(conn, "kursFooter")(dateStr)}`;

  await updateCommandResponse(conn, chatId, workingId, text);
}

function cmdTroll(conn, chatId, userId) {
  if (!conn.trollChats) conn.trollChats = {};
  const enabled = conn.trollChats[chatId];
  if (enabled) {
    delete conn.trollChats[chatId];
    delete conn.trollQueues?.[chatId];
    sendAsBusiness(conn, chatId, "❌ тролль-режим выключен");
  } else {
    conn.trollChats[chatId] = userId;
    sendAsBusiness(conn, chatId, "✅ тролль-режим включён");
  }
  scheduleSave();
}

async function checkMirrorReply(conn, msg) {
  const text = (msg.text || msg.caption || "").trim().toLowerCase();
  if (text.includes("в зеркальной броне") || text.includes("в зеркало")) {
    const params = { chat_id: msg.chat.id, text: "сломал твоё зеркало детским матом", reply_parameters: { message_id: msg.message_id } };
    if (bcid(conn)) params.business_connection_id = bcid(conn);
    await tg("sendMessage", params);
    return true;
  }
  return false;
}

async function trollReply(conn, msg) {
  const val = conn.trollChats?.[msg.chat.id];
  if (!val || (typeof val === "number" && msg.from?.id === val)) return;
  const { trollTexts } = require("./i18n");
  if (!conn.trollQueues) conn.trollQueues = {};
  let queue = conn.trollQueues[msg.chat.id];
  if (!queue || queue.length === 0) {
    const indices = Array.from({ length: trollTexts.length }, (_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    conn.trollQueues[msg.chat.id] = indices;
    queue = indices;
  }
  const text = trollTexts[queue.pop()];
  scheduleSave();
  const params = { chat_id: msg.chat.id, text, reply_parameters: { message_id: msg.message_id } };
  if (bcid(conn)) params.business_connection_id = bcid(conn);
  await tg("sendMessage", params);
}

function taskButtonLabel(text) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 40 ? `✅ ${clean.slice(0, 40)}…` : `✅ ${clean}`;
}

function buildTaskListText(conn, tasks) {
  if (!tasks.length) return t(conn, "taskEmpty");
  const lines = tasks.map((task, i) => `${i + 1}. ${task.text}`);
  return `${t(conn, "taskListHeader")}\n\n${lines.join("\n")}\n\n${t(conn, "taskListFooter")}`;
}

function buildTaskListMarkup(ownerId, tasks) {
  if (!tasks.length) return null;
  return {
    inline_keyboard: tasks.map((task) => [
      { text: taskButtonLabel(task.text), callback_data: `task_done|${ownerId}|${task.id}` },
    ]),
  };
}

async function cmdTask(conn, chatId, messageId, args, userId) {
  const { addTask, getTasks } = require("./state");
  const text = args.join(" ").trim();

  if (text) {
    addTask(userId, text);
  }

  const tasks = getTasks(userId);

  if (text) {
    await editCommandResponse(conn, chatId, messageId, `${t(conn, "taskAdded")(text)}\n\n${buildTaskListText(conn, tasks)}`, buildTaskListMarkup(userId, tasks), false);
    return;
  }

  await editCommandResponse(conn, chatId, messageId, buildTaskListText(conn, tasks), buildTaskListMarkup(userId, tasks), false);
}

async function cmdGpt(conn, chatId, messageId, args) {
  const question = args.join(" ").trim();
  if (!question) {
    await editCommandResponse(conn, chatId, messageId, t(conn, "gptUsage"), null, false);
    return;
  }
  const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY;
  const GROQ_KEY = process.env.GROQ_API_KEY;
  const GEMINI_KEY = process.env.GEMINI_API_KEY;
  if (!OPENROUTER_KEY && !GROQ_KEY && !GEMINI_KEY) {
    await editCommandResponse(conn, chatId, messageId, t(conn, "gptNoKey"), null, false);
    return;
  }

  const workingId = await beginCommandResponse(conn, chatId, messageId, t(conn, "gptThinking"), null, false);

  // Primary: OpenRouter (OpenAI-compatible, free-tier models via ":free" suffix).
  if (OPENROUTER_KEY) {
    const model = process.env.OPENROUTER_MODEL || "openrouter/free";
    try {
      const res = await httpsPostJson(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          model,
          messages: [{ role: "user", content: question }],
          temperature: 0.2,
          max_tokens: 1000,
        },
        {
          Authorization: `Bearer ${OPENROUTER_KEY}`,
          "HTTP-Referer": "https://t.me",
          "X-Title": "savemode-bot",
        }
      );
      const answer = res?.choices?.[0]?.message?.content || null;
      if (answer) {
        await updateCommandResponse(conn, chatId, workingId, t(conn, "gptAnswer")(answer.slice(0, 4000)), { markdown: false });
        return;
      }
      console.error("OpenRouter unexpected response:", JSON.stringify(res, null, 2));
      if (!GROQ_KEY && !GEMINI_KEY) {
        await updateCommandResponse(conn, chatId, workingId, t(conn, "gptError")(res?.error?.message || "no response"), { markdown: false });
        return;
      }
      // fall through
    } catch (e) {
      console.error("OpenRouter call failed:", e);
      if (!GROQ_KEY && !GEMINI_KEY) {
        await updateCommandResponse(conn, chatId, workingId, t(conn, "gptError")(e.message), { markdown: false });
        return;
      }
      // fall through
    }
  }

  // Fallback #1: Groq.
  if (GROQ_KEY) {
    const model = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
    try {
      const res = await httpsPostJson(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          model,
          messages: [{ role: "user", content: question }],
          temperature: 0.2,
          max_tokens: 1000,
        },
        { Authorization: `Bearer ${GROQ_KEY}` }
      );
      const answer = res?.choices?.[0]?.message?.content || null;
      if (answer) {
        await updateCommandResponse(conn, chatId, workingId, t(conn, "gptAnswer")(answer.slice(0, 4000)), { markdown: false });
        return;
      }
      console.error("Groq unexpected response:", JSON.stringify(res, null, 2));
      if (!GEMINI_KEY) {
        await updateCommandResponse(conn, chatId, workingId, t(conn, "gptError")(res?.error?.message || "no response"), { markdown: false });
        return;
      }
      // fall through to Gemini below
    } catch (e) {
      console.error("Groq call failed:", e);
      if (!GEMINI_KEY) {
        await updateCommandResponse(conn, chatId, workingId, t(conn, "gptError")(e.message), { markdown: false });
        return;
      }
      // fall through to Gemini below
    }
  }

  // Fallback #2: Gemini (current generateContent API).
  const model = (process.env.GEMINI_MODEL || "gemini-2.0-flash").replace(/^models\//, "");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_KEY}`;

  let res;
  try {
    res = await httpsPostJson(
      url,
      {
        contents: [{ role: "user", parts: [{ text: question }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 1000 },
      }
    );
  } catch (e) {
    console.error("Gemini call failed:", e);
    await updateCommandResponse(conn, chatId, workingId, t(conn, "gptError")(e.message), { markdown: false });
    return;
  }

  const answer = res?.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || null;
  if (!answer) {
    console.error("Gemini unexpected response:", JSON.stringify(res, null, 2));
    const blockReason = res?.promptFeedback?.blockReason;
    await updateCommandResponse(conn, chatId, workingId, t(conn, "gptError")(res?.error?.message || blockReason || "no response"), { markdown: false });
    return;
  }

  await updateCommandResponse(conn, chatId, workingId, t(conn, "gptAnswer")(answer.slice(0, 4000)), { markdown: false });
}

async function cmdSave(conn, chatId, messageId, args, repliedMsg) {
  const raw = args.join(" ").trim() || repliedMsg?.text || repliedMsg?.caption || "";
  const url = extractUrl(raw);

  if (!url) {
    await editCommandResponse(conn, chatId, messageId, t(conn, "saveUsage"), null, false);
    return;
  }

  const platform = detectPlatform(url);
  if (!platform) {
    await editCommandResponse(conn, chatId, messageId, t(conn, "saveUnsupported"), null, false);
    return;
  }

  const workingId = await beginCommandResponse(conn, chatId, messageId, t(conn, "saveDownloading"), null, false);

  let filePath;
  try {
    filePath = await downloadVideo(url);
  } catch (e) {
    console.error("Ошибка .save (скачивание):", e.message);
    const key = e.message === "too_large"
      ? "saveTooLarge"
      : e.message === "unsupported"
        ? "saveUnsupported"
        : "saveError";
    await updateCommandResponse(conn, chatId, workingId, t(conn, key), { markdown: false });
    return;
  }

  await updateCommandResponse(conn, chatId, workingId, t(conn, "saveUploading"), { markdown: false });

  try {
    const params = { chat_id: chatId, supports_streaming: "true" };
    if (bcid(conn)) params.business_connection_id = bcid(conn);

    const res = await tgSendFile("sendVideo", params, filePath, "video");
    if (!res?.ok) throw new Error(res?.description || "upload failed");

    await updateCommandResponse(conn, chatId, workingId, t(conn, "saveDone"), { markdown: false });
  } catch (e) {
    console.error("Ошибка .save (загрузка в Telegram):", e.message);
    await updateCommandResponse(conn, chatId, workingId, t(conn, "saveError"), { markdown: false });
  } finally {
    cleanup(filePath);
  }
}

module.exports = {
  activeSpam, cmdSpam, cmdStop, cmdLove, cmdKub,
  cmdOx, processOxMove, processRpsMove,
  cmdDuel, processDuelAccept,
  cmdSwitch, cmdKurs, cmdTroll, trollReply, checkMirrorReply,
  cmdGpt, cmdSave, cmdTask,
};
