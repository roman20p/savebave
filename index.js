const { acquireInstanceLock, releaseInstanceLock } = require("./src/singleInstance");
const { loadAll } = require("./src/state");
const { loadExchangeRates, scheduleExchangeAutoUpdate } = require("./src/exchange");
const { pollLoop } = require("./src/polling");
const { startTypingWatcher } = require("./src/typingWatcher");

try {
  acquireInstanceLock();
} catch (err) {
  console.error("Бот уже запущен. Останавливаю второй экземпляр.");
  process.exit(1);
}

loadAll();
loadExchangeRates();
scheduleExchangeAutoUpdate();
pollLoop();
startTypingWatcher().catch((e) => console.error("[typing] не удалось запустить watcher:", e.message));

process.on("SIGINT", () => {
  releaseInstanceLock();
  process.exit(0);
});

process.on("SIGTERM", () => {
  releaseInstanceLock();
  process.exit(0);
});
