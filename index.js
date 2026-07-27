const { loadAll } = require("./src/state");
const { loadExchangeRates, scheduleExchangeAutoUpdate } = require("./src/exchange");
const { pollLoop } = require("./src/polling");
const { startTypingWatcher } = require("./src/typingWatcher");

loadAll();
loadExchangeRates();
scheduleExchangeAutoUpdate();
pollLoop();
startTypingWatcher().catch((e) => console.error("[typing] не удалось запустить watcher:", e.message));
