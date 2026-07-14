const fs = require("fs");

function loadJsonMap(file) {
  try {
    if (fs.existsSync(file)) {
      return new Map(Object.entries(JSON.parse(fs.readFileSync(file, "utf-8"))));
    }
  } catch (e) {
    console.error(`Не удалось загрузить ${file}:`, e.message);
  }
  return new Map();
}

function saveJsonMap(file, map) {
  try {
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(map)));
  } catch (e) {
    console.error(`Не удалось сохранить ${file}:`, e.message);
  }
}

module.exports = { loadJsonMap, saveJsonMap };
