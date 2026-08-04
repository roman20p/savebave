const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

// Путь к бинарнику yt-dlp. Можно переопределить в .env (YTDLP_PATH=/usr/local/bin/yt-dlp).
const YTDLP_PATH = process.env.YTDLP_PATH || "yt-dlp";

// Telegram Bot API (api.telegram.org, без локального Bot API сервера) не даёт
// загружать файлы тяжелее 50 МБ, поэтому режем скачивание чуть ниже лимита.
const MAX_FILESIZE_MB = 49;

const TMP_DIR = path.join(os.tmpdir(), "savemode-dl");
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

const URL_REGEX = /https?:\/\/\S+/i;

const PLATFORM_PATTERNS = [
  { name: "tiktok", re: /(?:vt\.|vm\.|www\.)?tiktok\.com/i },
  { name: "youtube_shorts", re: /(?:youtube\.com\/shorts\/|youtu\.be\/)/i },
  { name: "instagram", re: /instagram\.com\/(reel|reels|p)\//i },
  { name: "vk", re: /(?:vk\.com|vkvideo\.ru)\//i },
];

function extractUrl(text) {
  const m = (text || "").match(URL_REGEX);
  if (!m) return null;
  // Отрезаем случайно прицепившиеся знаки препинания/скобки в конце ссылки.
  return m[0].replace(/[)\]>,.!"']+$/, "");
}

function detectPlatform(url) {
  for (const p of PLATFORM_PATTERNS) {
    if (p.re.test(url)) return p.name;
  }
  return null;
}

/**
 * Скачивает видео по ссылке через yt-dlp во временную папку.
 * Возвращает путь к скачанному файлу. Кидает Error с человекочитаемым текстом при неудаче.
 */
function downloadVideo(url) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomBytes(6).toString("hex");
    const outputTemplate = path.join(TMP_DIR, `${id}.%(ext)s`);

    const args = [
      url,
      "-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/best",
      "--merge-output-format", "mp4",
      "--max-filesize", `${MAX_FILESIZE_MB}M`,
      "--no-playlist",
      "--no-warnings",
      "--socket-timeout", "20",
      "-o", outputTemplate,
      "--print", "after_move:filepath",
    ];

    execFile(
      YTDLP_PATH,
      args,
      { timeout: 120000, maxBuffer: 20 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const stderrText = (stderr || "").trim();
          if (/max-?filesize|too large|File is larger/i.test(stderrText)) {
            reject(new Error("too_large"));
            return;
          }
          if (/Unsupported URL/i.test(stderrText)) {
            reject(new Error("unsupported"));
            return;
          }
          reject(new Error(stderrText || err.message));
          return;
        }
        const filePath = stdout.trim().split("\n").filter(Boolean).pop();
        if (!filePath || !fs.existsSync(filePath)) {
          reject(new Error("no_output_file"));
          return;
        }
        resolve(filePath);
      }
    );
  });
}

function cleanup(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

module.exports = { extractUrl, detectPlatform, downloadVideo, cleanup, MAX_FILESIZE_MB };
