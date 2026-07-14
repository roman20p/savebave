function fmtUser(msg) {
  if (!msg || !msg.from) return "неизвестно";
  const u = msg.from;
  const handle = u.username ? `@${u.username}` : [u.first_name, u.last_name].filter(Boolean).join(" ");
  return `${handle} (id: ${u.id})`;
}

function fmtDate(unixSeconds) {
  if (!unixSeconds) return "неизвестно";
  return new Date(unixSeconds * 1000).toLocaleString("ru-RU");
}

function isViewOnce(msg) {
  if (!msg) return false;
  if (msg.video?.self_destruct) return true;
  if (msg.animation?.self_destruct) return true;
  if (msg.video_note?.self_destruct) return true;
  if (msg.photo?.length) {
    const last = msg.photo[msg.photo.length - 1];
    if (last?.self_destruct) return true;
  }
  return false;
}

function extractMedia(msg) {
  if (!msg) return null;
  if (msg.photo && msg.photo.length) {
    const largest = msg.photo[msg.photo.length - 1];
    return { type: "photo", fileId: largest.file_id, sendMethod: "sendPhoto", field: "photo" };
  }
  if (msg.video) return { type: "video", fileId: msg.video.file_id, sendMethod: "sendVideo", field: "video" };
  if (msg.animation) return { type: "animation", fileId: msg.animation.file_id, sendMethod: "sendAnimation", field: "animation" };
  if (msg.video_note) return { type: "video_note", fileId: msg.video_note.file_id, sendMethod: "sendVideoNote", field: "video_note" };
  if (msg.voice) return { type: "voice", fileId: msg.voice.file_id, sendMethod: "sendVoice", field: "voice" };
  if (msg.audio) return { type: "audio", fileId: msg.audio.file_id, sendMethod: "sendAudio", field: "audio" };
  if (msg.document) return { type: "document", fileId: msg.document.file_id, sendMethod: "sendDocument", field: "document" };
  if (msg.sticker) return { type: "sticker", fileId: msg.sticker.file_id, sendMethod: "sendSticker", field: "sticker" };
  return null;
}

function cacheKey(connId, chatId, messageId) {
  return `${connId}_${chatId}_${messageId}`;
}

function emptyBoard() { return Array(9).fill(" "); }

function checkWinner(board) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (let [a,b,c] of lines) {
    if (board[a] !== " " && board[a] === board[b] && board[a] === board[c]) return board[a];
  }
  return board.includes(" ") ? null : "draw";
}

function generateOxKeyboard(board, isGameOver = false) {
  const keyboard = [];
  for (let r = 0; r < 3; r++) {
    const row = [];
    for (let c = 0; c < 3; c++) {
      const idx = r * 3 + c;
      const val = board[idx];
      let text = val === " " ? String(idx + 1) : (val === "X" ? "\u274C" : "\u2B55");
      const callback_data = (isGameOver || val !== " ") ? "ox_noop" : `ox_move_${idx}`;
      row.push({ text, callback_data });
    }
    keyboard.push(row);
  }
  return { inline_keyboard: keyboard };
}

function tokenizeMath(str) {
  const cleaned = str.trim().replace(/,/g, ".");
  const matched = cleaned.match(/\d+\.?\d*|\.\d+|[+\-*/%^()]/g);
  if (!matched) throw new Error("Пустое выражение");
  const withoutSpaces = cleaned.replace(/\s+/g, "");
  if (matched.join("").length !== withoutSpaces.length) {
    throw new Error("Недопустимые символы в выражении");
  }
  return matched;
}

function evalMathExpression(exprStr) {
  const tokens = tokenizeMath(exprStr);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseExpression() {
    let value = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = next();
      const rhs = parseTerm();
      value = op === "+" ? value + rhs : value - rhs;
    }
    return value;
  }
  function parseTerm() {
    let value = parseFactor();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = next();
      const rhs = parseFactor();
      if ((op === "/" || op === "%") && rhs === 0) throw new Error("Деление на ноль");
      value = op === "*" ? value * rhs : op === "/" ? value / rhs : value % rhs;
    }
    return value;
  }
  function parseFactor() {
    const value = parseUnary();
    if (peek() === "^") {
      next();
      return Math.pow(value, parseFactor());
    }
    return value;
  }
  function parseUnary() {
    if (peek() === "-") { next(); return -parseUnary(); }
    if (peek() === "+") { next(); return parseUnary(); }
    return parsePrimary();
  }
  function parsePrimary() {
    const tok = next();
    if (tok === "(") {
      const value = parseExpression();
      if (next() !== ")") throw new Error("Ожидалась закрывающая скобка");
      return value;
    }
    const num = tok === undefined ? NaN : parseFloat(tok);
    if (isNaN(num)) throw new Error("Некорректное выражение");
    return num;
  }

  const result = parseExpression();
  if (pos !== tokens.length) throw new Error("Некорректное выражение");
  if (!isFinite(result)) throw new Error("Некорректный результат");
  return Math.round(result * 1e10) / 1e10;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = {
  fmtUser, fmtDate, extractMedia, cacheKey, emptyBoard, checkWinner,
  generateOxKeyboard, tokenizeMath, evalMathExpression, sleep, isViewOnce,
};
