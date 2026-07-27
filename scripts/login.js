/**
 * Одноразовый скрипт логина userbot-сессии (MTProto) для watcher'а "печатает...".
 *
 * ⚠️ ВАЖНО: логиниться нужно ТЕМ ЖЕ аккаунтом, который подключён как Telegram Business
 * (иначе вы не увидите статус "печатает" в его личных чатах — это приватные данные,
 * видимые только самому аккаунту).
 *
 * Как получить api_id / api_hash: https://my.telegram.org -> API development tools.
 *
 * Запуск:
 *   node scripts/login.js
 * Скрипт спросит номер телефона, код из Telegram и (если включена) 2FA-пароль,
 * а в конце выведет TG_SESSION — его нужно вставить в .env.
 */
require("dotenv").config();
const readline = require("readline");
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

(async () => {
  const apiId = parseInt(process.env.TG_API_ID || (await ask("api_id (с my.telegram.org): ")), 10);
  const apiHash = process.env.TG_API_HASH || (await ask("api_hash (с my.telegram.org): "));

  const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
    connectionRetries: 5,
  });

  await client.start({
    phoneNumber: async () => ask("Номер телефона (с кодом страны, напр. +79991234567): "),
    password: async () => ask("Пароль 2FA (если не включён — просто Enter): "),
    phoneCode: async () => ask("Код из Telegram: "),
    onError: (err) => console.error("Ошибка логина:", err.message),
  });

  console.log("\n✅ Успешный вход.\n");
  console.log("Добавьте в .env:\n");
  console.log(`TG_API_ID=${apiId}`);
  console.log(`TG_API_HASH=${apiHash}`);
  console.log(`TG_SESSION=${client.session.save()}`);
  console.log("\n⚠️ TG_SESSION даёт полный доступ к аккаунту — храните .env так же строго, как пароль.\n");

  await client.disconnect();
  process.exit(0);
})();
