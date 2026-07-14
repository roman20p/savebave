const { loadAll } = require("./src/state");
const { loadExchangeRates, scheduleExchangeAutoUpdate } = require("./src/exchange");
const { pollLoop } = require("./src/polling");

loadAll();
loadExchangeRates();
scheduleExchangeAutoUpdate();
pollLoop();
