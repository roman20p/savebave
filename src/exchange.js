const fs = require("fs");
const { PATHS, CBR_URL, KURS_CODES, EXCHANGE_TTL_MS } = require("./config");
const { httpsGetJson } = require("./http");

let exchangeState = { fetchedAt: 0, date: null, rates: {} };

function loadExchangeRates() {
  try {
    if (fs.existsSync(PATHS.EXCHANGE)) {
      exchangeState = JSON.parse(fs.readFileSync(PATHS.EXCHANGE, "utf-8"));
    }
  } catch (e) {
    console.error("Не удалось загрузить exchangeRates.json:", e.message);
  }
}

function saveExchangeRatesToDisk() {
  try {
    fs.writeFileSync(PATHS.EXCHANGE, JSON.stringify(exchangeState));
  } catch (e) {
    console.error("Не удалось сохранить exchangeRates.json:", e.message);
  }
}

async function fetchExchangeRatesFromCbr() {
  const data = await httpsGetJson(CBR_URL);
  if (!data || !data.Valute) throw new Error("Некорректный ответ ЦБ РФ");

  const rates = {};
  for (const code of KURS_CODES) {
    const v = data.Valute[code];
    if (v && v.Nominal) {
      rates[code] = v.Value / v.Nominal;
    }
  }

  exchangeState = {
    fetchedAt: Date.now(),
    date: data.Date || new Date().toISOString(),
    rates,
  };
  saveExchangeRatesToDisk();
  return exchangeState;
}

async function getExchangeRates() {
  const isStale = !exchangeState.fetchedAt || (Date.now() - exchangeState.fetchedAt) > EXCHANGE_TTL_MS;
  if (isStale) {
    try {
      await fetchExchangeRatesFromCbr();
    } catch (e) {
      console.error("Не удалось обновить курс валют:", e.message);
    }
  }
  return exchangeState;
}

function scheduleExchangeAutoUpdate() {
  setInterval(() => {
    fetchExchangeRatesFromCbr().catch((e) =>
      console.error("Ошибка автообновления курса валют:", e.message)
    );
  }, EXCHANGE_TTL_MS);
}

module.exports = {
  exchangeState, loadExchangeRates, fetchExchangeRatesFromCbr,
  getExchangeRates, scheduleExchangeAutoUpdate,
};
