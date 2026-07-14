const { tg } = require("./http");
const { saveOffset } = require("./state");
const {
  handleBotMessage, handleBusinessConnection, handleBusinessMessage,
  handleCallback, handleEditedBusinessMessage, handleDeletedBusinessMessages,
} = require("./handlers");

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function pollLoop() {
  let updateOffset = 0;
  try {
    const fs = require("fs");
    const { PATHS } = require("./config");
    if (fs.existsSync(PATHS.OFFSET)) {
      updateOffset = parseInt(fs.readFileSync(PATHS.OFFSET, "utf-8"), 10) || 0;
    }
  } catch (e) { /* ignore */ }

  console.log("✅ Бот запущен,");
  while (true) {
    try {
      const data = await tg("getUpdates", {
        offset: updateOffset,
        timeout: 30,
        allowed_updates: [
          "message",
          "business_connection",
          "business_message",
          "edited_business_message",
          "deleted_business_messages",
          "callback_query"
        ],
      });

      if (!data || !data.ok) {
        await sleep(3000);
        continue;
      }

      for (const update of data.result) {
        updateOffset = update.update_id + 1;
        const type = Object.keys(update).filter(k => k !== 'update_id')[0];
        if (update.message) {
          await handleBotMessage(update.message);
        } else if (update.business_connection) {
          await handleBusinessConnection(update.business_connection);
        } else if (update.business_message) {
          await handleBusinessMessage(update.business_message);
        } else if (update.callback_query) {
          await handleCallback(update.callback_query);
        } else if (update.edited_business_message) {
          await handleEditedBusinessMessage(update.edited_business_message);
        } else if (update.deleted_business_messages) {
          await handleDeletedBusinessMessages(update.deleted_business_messages);
        }
      }

      if (data.result.length) saveOffset(updateOffset);
    } catch (e) {
      console.error("Ошибка в цикле polling:", e.message);
      await sleep(3000);
    }
  }
}

module.exports = { pollLoop };
