const { tg } = require("./http");
const { getLang, DEFAULT_LANG, t } = require("./i18n");
const { connections, scheduleSave, ensureProfileStats } = require("./state");

function bcid(conn) {
  return conn && conn.isGroup ? undefined : (conn ? conn.id : undefined);
}

function isIgnorableEditError(err) {
  const text = err?.message || "";
  return text.toLowerCase().includes("message is not modified");
}

async function getOrCreateChatConn(chatId) {
  const key = `grp_${chatId}`;
  let conn = connections.get(key);
  if (!conn) {
    conn = { id: key, isGroup: true, ownerUserId: null, lang: DEFAULT_LANG };
    connections.set(key, conn);
    scheduleSave();
  }
  ensureProfileStats(conn);
  return conn;
}

async function isGroupAdmin(chatId, userId) {
  const res = await tg("getChatMember", { chat_id: chatId, user_id: userId });
  const status = res?.result?.status;
  return status === "administrator" || status === "creator";
}

async function sendAsBusiness(conn, chatId, text, extra = {}) {
  return tg("sendMessage", {
    chat_id: chatId,
    business_connection_id: bcid(conn),
    text,
    ...extra,
  });
}

async function beginCommandResponse(conn, chatId, commandMessageId, text, markup = null, markdown = true) {
  if (!bcid(conn)) {
    const sent = await tg("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: markdown ? "Markdown" : undefined,
      reply_markup: markup ? JSON.stringify(markup) : undefined,
    });
    return sent?.result?.message_id || null;
  }
  await tg("editMessageText", {
    chat_id: chatId,
    message_id: commandMessageId,
    business_connection_id: bcid(conn),
    text,
    parse_mode: markdown ? "Markdown" : undefined,
    reply_markup: markup ? JSON.stringify(markup) : undefined,
  }).catch((e) => {
    if (isIgnorableEditError(e)) return null;
    throw e;
  });
  return commandMessageId;
}

async function updateCommandResponse(conn, chatId, workingMessageId, text, { markup = null, markdown = true } = {}) {
  if (!workingMessageId) return;
  await tg("editMessageText", {
    chat_id: chatId,
    message_id: workingMessageId,
    business_connection_id: bcid(conn),
    text,
    parse_mode: markdown ? "Markdown" : undefined,
    reply_markup: markup ? JSON.stringify(markup) : undefined,
  }).catch((e) => {
    if (isIgnorableEditError(e)) return null;
    throw e;
  });
}

async function editCommandResponse(conn, chatId, messageId, text, markup = null, markdown = true) {
  await beginCommandResponse(conn, chatId, messageId, text, markup, markdown);
}

module.exports = {
  bcid, getOrCreateChatConn, isGroupAdmin,
  sendAsBusiness, beginCommandResponse, updateCommandResponse, editCommandResponse,
};
