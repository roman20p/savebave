const Database = require("better-sqlite3");
const { DB_PATH, MAX_CACHE_SIZE } = require("./config");

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS connections (
    id TEXT PRIMARY KEY,
    user_chat_id INTEGER,
    owner_user_id INTEGER,
    is_enabled INTEGER DEFAULT 1,
    lang TEXT DEFAULT 'ru',
    troll_chats TEXT DEFAULT '{}',
    troll_queues TEXT DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS cache (
    key TEXT PRIMARY KEY,
    text TEXT,
    media_type TEXT,
    file_id TEXT,
    from_tag TEXT,
    date INTEGER,
    chat_id INTEGER,
    is_view_once INTEGER DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_cache_date ON cache(date);

  CREATE TABLE IF NOT EXISTS balances (
    key TEXT PRIMARY KEY,
    value INTEGER DEFAULT 5000
  );

  CREATE TABLE IF NOT EXISTS games (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS last_incoming (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`);

const stmts = {
  connGet: db.prepare("SELECT * FROM connections WHERE id = ?"),
  connSave: db.prepare(`INSERT INTO connections (id, user_chat_id, owner_user_id, is_enabled, lang, troll_chats, troll_queues)
    VALUES (@id, @userChatId, @ownerUserId, @isEnabled, @lang, @trollChats, @trollQueues)
    ON CONFLICT(id) DO UPDATE SET
      user_chat_id = @userChatId,
      owner_user_id = @ownerUserId,
      is_enabled = @isEnabled,
      lang = @lang,
      troll_chats = @trollChats,
      troll_queues = @trollQueues`),
  connDelete: db.prepare("DELETE FROM connections WHERE id = ?"),

  cacheGet: db.prepare("SELECT * FROM cache WHERE key = ?"),
  cacheSet: db.prepare(`INSERT OR REPLACE INTO cache (key, text, media_type, file_id, from_tag, date, chat_id, is_view_once)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  cacheDelete: db.prepare("DELETE FROM cache WHERE key = ?"),
  cacheCleanOld: db.prepare("DELETE FROM cache WHERE date < ?"),
  cacheCount: db.prepare("SELECT COUNT(*) as cnt FROM cache"),
  cacheTrim: db.prepare(`DELETE FROM cache WHERE rowid IN (
    SELECT rowid FROM cache ORDER BY rowid ASC LIMIT ?
  )`),

  balanceGet: db.prepare("SELECT value FROM balances WHERE key = ?"),
  balanceSet: db.prepare("INSERT OR REPLACE INTO balances (key, value) VALUES (?, ?)"),

  gameGet: db.prepare("SELECT value FROM games WHERE key = ?"),
  gameSet: db.prepare("INSERT OR REPLACE INTO games (key, value) VALUES (?, ?)"),
  gameDelete: db.prepare("DELETE FROM games WHERE key = ?"),

  incomingGet: db.prepare("SELECT value FROM last_incoming WHERE key = ?"),
  incomingSet: db.prepare("INSERT OR REPLACE INTO last_incoming (key, value) VALUES (?, ?)"),

  metaGet: db.prepare("SELECT value FROM meta WHERE key = ?"),
  metaSet: db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)"),
};

function getConn(id) {
  const row = stmts.connGet.get(id);
  if (!row) return null;
  return {
    id: row.id,
    userChatId: row.user_chat_id,
    ownerUserId: row.owner_user_id,
    isEnabled: !!row.is_enabled,
    lang: row.lang,
    trollChats: safeJson(row.troll_chats),
    trollQueues: safeJson(row.troll_queues),
  };
}

function saveConn(conn) {
  stmts.connSave.run({
    id: conn.id,
    userChatId: conn.userChatId ?? null,
    ownerUserId: conn.ownerUserId ?? null,
    isEnabled: conn.isEnabled ? 1 : 0,
    lang: conn.lang || "ru",
    trollChats: JSON.stringify(conn.trollChats || {}),
    trollQueues: JSON.stringify(conn.trollQueues || {}),
  });
}

function deleteConn(id) {
  stmts.connDelete.run(id);
}

function getOrCreateConn(id) {
  const existing = getConn(id);
  if (existing) return existing;
  const conn = { id, userChatId: null, ownerUserId: null, isEnabled: true, lang: "ru", trollChats: {}, trollQueues: {} };
  saveConn(conn);
  return conn;
}

function cacheKey(connId, chatId, messageId) {
  return `${connId}_${chatId}_${messageId}`;
}

function getCacheEntry(key) {
  return stmts.cacheGet.get(key) || null;
}

function setCacheEntry(key, entry) {
  stmts.cacheSet.run(key, entry.text || null, entry.mediaType || null, entry.fileId || null,
    entry.fromTag || null, entry.date || null, entry.chatId || null, entry.isViewOnce ? 1 : 0);
}

function deleteCacheEntry(key) {
  stmts.cacheDelete.run(key);
}

function cleanOldCache() {
  const cutoff = Math.floor(Date.now() / 1000) - 86400;
  const result = stmts.cacheCleanOld.run(cutoff);
  if (result.changes > 0) console.log(`[db] очищено ${result.changes} старых записей кэша`);
}

function trimCache() {
  const { cnt } = stmts.cacheCount.get();
  if (cnt <= MAX_CACHE_SIZE) return;
  const excess = cnt - MAX_CACHE_SIZE;
  stmts.cacheTrim.run(excess);
}

function getBalance(key) {
  const row = stmts.balanceGet.get(key);
  if (!row) { stmts.balanceSet.run(key, 5000); return 5000; }
  return row.value;
}

function setBalance(key, value) {
  stmts.balanceSet.run(key, value);
}

function getGame(key) {
  const row = stmts.gameGet.get(key);
  return row ? JSON.parse(row.value) : null;
}

function setGame(key, value) {
  stmts.gameSet.run(key, JSON.stringify(value));
}

function deleteGame(key) {
  stmts.gameDelete.run(key);
}

function getIncoming(key) {
  const row = stmts.incomingGet.get(key);
  return row ? row.value : null;
}

function setIncoming(key, value) {
  stmts.incomingSet.run(key, value);
}

function getMeta(key) {
  const row = stmts.metaGet.get(key);
  return row ? row.value : null;
}

function setMeta(key, value) {
  stmts.metaSet.run(key, value);
}

function safeJson(str) {
  try { return JSON.parse(str); } catch { return {}; }
}

module.exports = {
  getConn, saveConn, deleteConn, getOrCreateConn,
  cacheKey, getCacheEntry, setCacheEntry, deleteCacheEntry, cleanOldCache, trimCache,
  getBalance, setBalance,
  getGame, setGame, deleteGame,
  getIncoming, setIncoming,
  getMeta, setMeta,
};
