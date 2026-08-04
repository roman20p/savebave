const { URL } = require("url");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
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

// Загружает локальный файл в Telegram методом multipart/form-data (sendVideo, sendDocument и т.п.),
// без сторонних зависимостей вроде form-data.
function tgSendFile(method, params, filePath, fileFieldName) {
  return new Promise((resolve, reject) => {
    let fileBuffer;
    try {
      fileBuffer = fs.readFileSync(filePath);
    } catch (e) {
      reject(e);
      return;
    }

    const boundary = `----savemodeBoundary${crypto.randomBytes(12).toString("hex")}`;
    const fileName = path.basename(filePath);

    const preParts = [];
    for (const [key, value] of Object.entries(params || {})) {
      if (value === undefined || value === null) continue;
      preParts.push(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`
      );
    }
    preParts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fileFieldName}"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`
    );

    const preBuffer = Buffer.from(preParts.join(""), "utf-8");
    const endBuffer = Buffer.from(`\r\n--${boundary}--\r\n`, "utf-8");
    const body = Buffer.concat([preBuffer, fileBuffer, endBuffer]);

    const u = new URL(`${API_URL}/${method}`);
    const options = {
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: "POST",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length,
      },
      timeout: 120000,
    };

    const req = https.request(options, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const txt = Buffer.concat(chunks).toString("utf-8");
        try {
          resolve(txt ? JSON.parse(txt) : { ok: false, description: "empty response" });
        } catch (e) {
          resolve({ ok: false, rawText: txt, parseError: e.message });
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

module.exports = { httpsPostJson, httpsGetJson, tg, tgSendFile };
