const fs = require("fs");
const { PATHS, MAX_CACHE_SIZE } = require("./config");
const { loadJsonMap, saveJsonMap } = require("./storage");
const { tg } = require("./http");
const { fmtUser, extractMedia, cacheKey, sleep } = require("./utils");

let connections = new Map();
let cache = new Map();
let balances = new Map();
let games = new Map();
let lastIncoming = new Map();
let tasks = new Map();

let saveTimer = null;
let saveExtraTimer = null;
let saveLastIncomingTimer = null;
let saveTasksTimer = null;
let uidCounter = 0;
let taskIdCounter = 0;

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function loadAll() {
  const merge = (target, file) => {
    const data = loadJsonMap(file);
    target.clear();
    for (const [k, v] of data) target.set(k, v);
  };
  merge(connections, PATHS.CONNECTIONS);
  merge(cache, PATHS.CACHE);
  merge(balances, PATHS.BALANCES);
  merge(games, PATHS.GAMES);
  merge(lastIncoming, PATHS.LAST_INCOMING);
  merge(tasks, PATHS.TASKS);

  try {
    if (fs.existsSync(PATHS.UID_COUNTER)) {
      const parsed = JSON.parse(fs.readFileSync(PATHS.UID_COUNTER, "utf-8"));
      uidCounter = parsed?.value || 0;
    }
  } catch (e) { uidCounter = 0; }

  taskIdCounter = 0;
  for (const list of tasks.values()) {
    for (const task of list || []) {
      if (typeof task.id === "number" && task.id > taskIdCounter) taskIdCounter = task.id;
    }
  }

  cleanupExpiredCache();
  console.log(`[cache] автоочистка готова`);

  setInterval(cleanupExpiredCache, 6 * 60 * 60 * 1000);

  setInterval(() => {
    console.clear();
    console.log(`[keepalive] ${new Date().toLocaleString("ru-RU")}`);
  }, 6 * 60 * 60 * 1000);
}

function cleanupExpiredCache() {
  const now = Date.now();
  let removed = 0;
  for (const [k, v] of cache) {
    if (v.date && now - v.date * 1000 > CACHE_TTL_MS) {
      cache.delete(k);
      removed++;
    }
  }
  if (removed) {
    console.log(`[cache] очищено ${removed} старых записей`);
    scheduleSave();
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveJsonMap(PATHS.CACHE, cache);
    saveJsonMap(PATHS.CONNECTIONS, connections);
  }, 1500);
}

function saveOffset(offset) {
  fs.writeFileSync(PATHS.OFFSET, String(offset));
}

function scheduleSaveExtra() {
  if (saveExtraTimer) return;
  saveExtraTimer = setTimeout(() => {
    saveExtraTimer = null;
    saveJsonMap(PATHS.BALANCES, balances);
    saveJsonMap(PATHS.GAMES, games);
  }, 1000);
}

function scheduleSaveLastIncoming() {
  if (saveLastIncomingTimer) return;
  saveLastIncomingTimer = setTimeout(() => {
    saveLastIncomingTimer = null;
    saveJsonMap(PATHS.LAST_INCOMING, lastIncoming);
  }, 1000);
}

function trimCache() {
  if (cache.size <= MAX_CACHE_SIZE) return;
  const excess = cache.size - MAX_CACHE_SIZE;
  const it = cache.keys();
  for (let i = 0; i < excess; i++) {
    const { value, done } = it.next();
    if (done) break;
    cache.delete(value);
  }
}

function cacheMessage(connId, msg) {
  if (!msg || !msg.chat) return;
  const media = extractMedia(msg);
  const key = cacheKey(connId, msg.chat.id, msg.message_id);

  cache.set(key, {
    text: msg.text || msg.caption || "",
    mediaType: media ? media.type : null,
    fileId: media ? media.fileId : null,
    fromTag: fmtUser(msg),
    date: msg.date,
    chatId: msg.chat.id,
    isViewOnce: false,
  });

  trimCache();
  scheduleSave();
}

async function resendCachedMedia(targetChatId, entry, captionPrefix) {
  if (!entry.mediaType || !entry.fileId) return;
  const methodMap = {
    photo: "sendPhoto",
    video: "sendVideo",
    animation: "sendAnimation",
    video_note: "sendVideoNote",
    voice: "sendVoice",
    audio: "sendAudio",
    document: "sendDocument",
    sticker: "sendSticker",
  };
  const method = methodMap[entry.mediaType];
  if (!method) return;

  const params = { chat_id: targetChatId };
  if (entry.mediaType === "video_note") {
    params.video_note = entry.fileId;
  } else if (entry.mediaType === "sticker") {
    params.sticker = entry.fileId;
  } else {
    params[entry.mediaType] = entry.fileId;
    if (captionPrefix) params.caption = captionPrefix;
  }
  await tg(method, params);
}

function getBalance(conn, userId) {
  const key = `${conn.id}_${userId}`;
  if (!balances.has(key)) balances.set(key, 5000);
  return balances.get(key);
}

function setBalance(conn, userId, value) {
  balances.set(`${conn.id}_${userId}`, value);
  scheduleSaveExtra();
}

function scheduleSaveTasks() {
  if (saveTasksTimer) return;
  saveTasksTimer = setTimeout(() => {
    saveTasksTimer = null;
    saveJsonMap(PATHS.TASKS, tasks);
  }, 1000);
}

function getTasks(userId) {
  return tasks.get(String(userId)) || [];
}

function addTask(userId, text) {
  const key = String(userId);
  const list = tasks.get(key) || [];
  taskIdCounter += 1;
  list.push({ id: taskIdCounter, text: String(text).slice(0, 500), createdAt: Math.floor(Date.now() / 1000) });
  tasks.set(key, list);
  scheduleSaveTasks();
  return list;
}

function removeTask(userId, taskId) {
  const key = String(userId);
  const list = tasks.get(key) || [];
  const next = list.filter((task) => String(task.id) !== String(taskId));
  tasks.set(key, next);
  scheduleSaveTasks();
  return next;
}

function rememberLastIncoming(connId, chatId, text) {
  if (!text) return;
  lastIncoming.set(`${connId}_${chatId}`, text);
  scheduleSaveLastIncoming();
}

function getNextUid() {
  uidCounter += 1;
  try { fs.writeFileSync(PATHS.UID_COUNTER, JSON.stringify({ value: uidCounter })); } catch (e) { /* ignore */ }
  return uidCounter;
}

function ensureProfileStats(conn) {
  let changed = false;
  if (!conn.uid) { conn.uid = getNextUid(); changed = true; }
  if (!conn.firstVisit) { conn.firstVisit = Math.floor(Date.now() / 1000); changed = true; }
  if (typeof conn.commandsCount !== "number") { conn.commandsCount = 0; changed = true; }
  if (changed) scheduleSave();
  return conn;
}

module.exports = {
  connections, cache, balances, games, lastIncoming, tasks,
  loadAll, scheduleSave, saveOffset, scheduleSaveExtra,
  cacheKey, cacheMessage, resendCachedMedia, trimCache,
  getBalance, setBalance, rememberLastIncoming,
  getNextUid, ensureProfileStats,
  getTasks, addTask, removeTask, scheduleSaveTasks,
};