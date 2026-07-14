require("dotenv").config();
const path = require("path");
const https = require("https");
const { HttpsProxyAgent } = require("https-proxy-agent");
const { SocksProxyAgent } = require("socks-proxy-agent");

const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error("Заполните BOT_TOKEN в .env (см. .env.example)");
  process.exit(1);
}

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || "openai/gpt-4o";

const PROXY_URL = process.env.PROXY_URL;
const LOCAL = String(process.env.LOCAL || "").trim().toLowerCase() === "true";

let proxyAgent;
if (LOCAL && PROXY_URL) {
  proxyAgent = PROXY_URL.startsWith("socks")
    ? new SocksProxyAgent(PROXY_URL)
    : new HttpsProxyAgent(PROXY_URL);
  console.log(`\u{1F310} Используется прокси: ${PROXY_URL.replace(/\/\/.*@/, "//***@")}`);
  https.globalAgent = proxyAgent;
  require("http").globalAgent = proxyAgent;
}

const API_URL = `https://api.telegram.org/bot${BOT_TOKEN}`;
const ROOT = path.resolve(__dirname, "..");

const PATHS = {
  CACHE: path.join(ROOT, "cache.json"),
  CONNECTIONS: path.join(ROOT, "connections.json"),
  OFFSET: path.join(ROOT, "offset.txt"),
  BALANCES: path.join(ROOT, "balances.json"),
  GAMES: path.join(ROOT, "games.json"),
  EXCHANGE: path.join(ROOT, "exchangeRates.json"),
  LAST_INCOMING: path.join(ROOT, "lastIncoming.json"),
};

const MAX_CACHE_SIZE = 8000;
const KURS_CODES = ["USD", "EUR", "KZT", "UAH"];
const EXCHANGE_TTL_MS = 24 * 60 * 60 * 1000;
const CBR_URL = "https://www.cbr-xml-daily.ru/daily_json.js";
const DEFAULT_LANG = "ru";
const SUPPORTED_LANGS = ["ru", "en"];

const LOVE_FRAMES = [
  "\u{1F90D}",
  "\u{1F90D} \u{1F90D}",
  "\u{1F497}",
  "\u{1F497} \u{1F497}",
  "\u{1F496} \u{1F496} \u{1F496}",
  "\u2764\uFE0F \u2764\uFE0F \u2764\uFE0F \u2764\uFE0F",
  "\u2764\uFE0F\u2764\uFE0F\u2764\uFE0F\u2764\uFE0F\u2764\uFE0F\u2764\uFE0F\u2764\uFE0F",
];

module.exports = {
  BOT_TOKEN, PROXY_URL, LOCAL, proxyAgent, API_URL, PATHS,
  MAX_CACHE_SIZE, KURS_CODES, EXCHANGE_TTL_MS, CBR_URL,
  DEFAULT_LANG, SUPPORTED_LANGS, LOVE_FRAMES,
  OPENROUTER_API_KEY, OPENROUTER_MODEL,
};
