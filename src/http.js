const { URL } = require("url");
const https = require("https");
const { API_URL } = require("./config");

function httpsPostJson(urlString, bodyObj, extraHeaders = {}, timeoutMs = 35000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(bodyObj);
    const u = new URL(urlString);
    const options = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
        ...extraHeaders,
      },
      timeout: timeoutMs,
    };
    const req = https.request(options, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
          const txt = Buffer.concat(chunks).toString("utf-8");
          try {
            if (!txt || txt.trim().length === 0) {
              resolve({ rawText: "" , statusCode: res.statusCode, headers: res.headers });
            } else {
              resolve(JSON.parse(txt));
            }
          } catch (e) {
            // Return raw text and parse error for diagnostics instead of throwing
            resolve({ rawText: txt, parseError: e.message, statusCode: res.statusCode, headers: res.headers });
          }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

function httpsGetJson(urlString) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const options = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: "GET",
      headers: { "Accept": "application/json" },
      timeout: 15000,
    };
    const req = https.request(options, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8"))); }
        catch (e) { reject(e); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function tg(method, params) {
  try {
    const data = await httpsPostJson(`${API_URL}/${method}`, params);
    if (!data.ok) {
      console.error(`Ошибка ${method} (chat: ${params?.chat_id}):`, data.description, JSON.stringify(params));
    }
    return data;
  } catch (e) {
    console.error(`Сбой запроса ${method}:`, e.message);
    return null;
  }
}

module.exports = { httpsPostJson, httpsGetJson, tg };
