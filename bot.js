// bot.js - Cyclic deployment ready
const TelegramBot = require("node-telegram-bot-api");
const axios = require("axios");

// Get token from environment variable (Cyclic will set this)
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!BOT_TOKEN) {
  console.error("❌ TELEGRAM_BOT_TOKEN environment variable is required!");
  console.error("Please set it in Cyclic dashboard under Environment Variables");
  process.exit(1);
}

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

console.log("🚀 Crypto Bot starting on Cyclic...");

// --- Caches ---
let topMap = {};   // symbol -> id (biggest MC only)
let topById = {};  // id -> coin data (from markets)
let topTs = 0;

// --- Helpers ---
function fmtBig(n) {
  if (n == null) return "N/A";
  if (n >= 1e12) return (n / 1e12).toFixed(2) + "T";
  if (n >= 1e9)  return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6)  return (n / 1e6).toFixed(2) + "M";
  return n.toLocaleString();
}
function fmtPrice(n) {
  if (n == null) return "$0";
  return "$" + n.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

// Strong guarantees for common tickers (belt & suspenders)
const priority = {
  btc: "bitcoin",
  eth: "ethereum",
  usdt: "tether",
  usdc: "usd-coin",
  bnb: "binancecoin",
  xrp: "ripple",
  sol: "solana",
  ton: "the-open-network",
  ada: "cardano",
  doge: "dogecoin",
  trx: "tron",
  avax: "avalanche-2",
  shib: "shiba-inu",
  wbtc: "wrapped-bitcoin",
  link: "chainlink",
  dot: "polkadot",
  bch: "bitcoin-cash",
  near: "near",
  dai: "dai",
  ltc: "litecoin",
  uni: "uniswap",
  matic: "matic-network",
  etc: "ethereum-classic",
  atom: "cosmos",
  hbar: "hedera-hashgraph",
  xlm: "stellar",
  cro: "crypto-com-chain",
  fil: "filecoin",
  vet: "vechain",
};

// --- Load Top 500 (page 1 + 2). Keep FIRST id per symbol ---
async function refreshTop500() {
  try {
    const [p1, p2] = await Promise.all([
      axios.get("https://api.coingecko.com/api/v3/coins/markets", {
        params: {
          vs_currency: "usd",
          order: "market_cap_desc",
          per_page: 250,
          page: 1,
          price_change_percentage: "24h",
        },
        timeout: 7000,
      }),
      axios.get("https://api.coingecko.com/api/v3/coins/markets", {
        params: {
          vs_currency: "usd",
          order: "market_cap_desc",
          per_page: 250,
          page: 2,
          price_change_percentage: "24h",
        },
        timeout: 7000,
      }),
    ]);

    topMap = {};
    topById = {};
    const coins = [...p1.data, ...p2.data];

    for (const c of coins) {
      const sym = (c.symbol || "").toLowerCase();
      // IMPORTANT: only set if not already present (keeps biggest MC)
      if (!topMap[sym]) topMap[sym] = c.id;
      topById[c.id] = c; // store full row for instant replies
    }

    // overwrite with hard priorities to be extra safe
    for (const [sym, id] of Object.entries(priority)) {
      topMap[sym] = id;
    }

    topTs = Date.now();
    console.log(`✅ Top500 cached (${coins.length} coins) at ${new Date().toISOString()}`);
  } catch (e) {
    console.error("❌ Top500 refresh failed:", e.message);
  }
}

// refresh every 2 min
refreshTop500();
setInterval(refreshTop500, 2 * 60 * 1000);

// --- Fallback: find best coin by symbol via search -> pick highest MC ---
async function fallbackBestBySymbol(symbol) {
  try {
    const q = symbol.toLowerCase();
    const sr = await axios.get("https://api.coingecko.com/api/v3/search", {
      params: { query: q },
      timeout: 7000,
    });

    // candidates where symbol matches exactly (case-insensitive)
    const candidates = sr.data.coins
      .filter(x => (x.symbol || "").toLowerCase() === q)
      .slice(0, 10); // limit

    const pick = candidates.length ? candidates : sr.data.coins.slice(0, 10);
    if (!pick.length) return null;

    const ids = pick.map(x => x.id).join(",");
    const mr = await axios.get("https://api.coingecko.com/api/v3/coins/markets", {
      params: {
        vs_currency: "usd",
        ids,
        order: "market_cap_desc",
        price_change_percentage: "24h",
      },
      timeout: 7000,
    });

    if (!mr.data.length) return null;
    // already sorted by MC desc; grab first
    const best = mr.data[0];

    // cache it for later
    topMap[q] = best.id;
    topById[best.id] = best;

    return best;
  } catch (e) {
    console.error("Fallback search failed:", e.message);
    return null;
  }
}

// --- Get coin by symbol (cache first, fallback if needed) ---
async function getCoinBySymbol(symbol) {
  const s = symbol.toLowerCase();

  // priority override
  if (priority[s]) {
    const id = priority[s];
    return await getCoinById(id);
  }

  // top cache hit
  const id = topMap[s];
  if (id) {
    const row = topById[id];
    if (row) return row;
    return await getCoinById(id);
  }

  // fallback live search
  const fb = await fallbackBestBySymbol(s);
  return fb;
}

// --- Get coin by id (markets endpoint) ---
async function getCoinById(id) {
  try {
    const r = await axios.get("https://api.coingecko.com/api/v3/coins/markets", {
      params: {
        vs_currency: "usd",
        ids: id,
        order: "market_cap_desc",
        price_change_percentage: "24h",
      },
      timeout: 7000,
    });
    if (!r.data.length) return null;
    const coin = r.data[0];
    topById[id] = coin; // cache
    return coin;
  } catch (e) {
    console.error("getCoinById failed:", e.message);
    return null;
  }
}

// --- Compose reply ---
function buildReply(coin, amount) {
  const price = coin.current_price ?? 0;
  const total = price * (amount ?? 1);
  const mc = coin.market_cap ?? null;
  const fdv = coin.fully_diluted_valuation ?? null;
  const ath = coin.ath ?? null;

  const lines = [];
  if (amount != null && amount !== 1) {
    lines.push(`💰 ${amount} ${coin.symbol.toUpperCase()} = ${fmtPrice(total)}`);
  }
  lines.push(`Price: ${fmtPrice(price)}`);
  lines.push(`MC: $${fmtBig(mc)}`);
  lines.push(`FDV: $${fmtBig(fdv)}`);
  lines.push(`ATH: ${fmtPrice(ath)}`);

  return `🪙 ${coin.name} (${coin.symbol.toUpperCase()})\n` + lines.join("\n");
}

// --- Helper function to send message to the same topic ---
function sendMessageToTopic(chatId, messageThreadId, text, options = {}) {
  const sendOptions = { ...options };
  
  // If there's a message_thread_id, include it in the options
  if (messageThreadId) {
    sendOptions.message_thread_id = messageThreadId;
  }
  
  return bot.sendMessage(chatId, text, sendOptions);
}

// --- START command ---
bot.onText(/^\/start$/, (msg) => {
  console.log(`📱 /start from ${msg.from.username || msg.from.first_name}`);
  sendMessageToTopic(
    msg.chat.id,
    msg.message_thread_id,
    `👋 Welcome to the Crypto Price Bot!\n\n` +
    `Type /help to see how to use me.\n\n` +
    `🏃‍♂️ Running 24/7 on Cyclic!`
  );
});

// --- HELP command ---
bot.onText(/^\/help$/, (msg) => {
  console.log(`📱 /help from ${msg.from.username || msg.from.first_name}`);
  sendMessageToTopic(
    msg.chat.id,
    msg.message_thread_id,
    `📌 Usage:\n\n` +
    `• /eth → ETH price\n` +
    `• 2 eth → value of 2 ETH\n` +
    `• eth 0.5 → value of 0.5 ETH\n` +
    `• Works for top 500 coins by market cap\n\n` +
    `ℹ️ Reply includes:\n` +
    `Price\nMC\nFDV\nATH`
  );
});

// Test command for Cyclic
bot.onText(/^\/test$/, (msg) => {
  console.log(`🧪 /test from ${msg.from.username || msg.from.first_name}`);
  sendMessageToTopic(
    msg.chat.id,
    msg.message_thread_id,
    `✅ Bot is working on Cyclic!\n` +
    `Chat Type: ${msg.chat.type}\n` +
    `Topic ID: ${msg.message_thread_id || "None"}\n` +
    `Time: ${new Date().toISOString()}\n` +
    `Uptime: ${Math.floor(process.uptime())}s`
  );
});

// --- Handle /symbol (price only) ---
bot.onText(/^\/([a-zA-Z0-9]+)$/, async (msg, match) => {
  const chatId = msg.chat.id;
  const messageThreadId = msg.message_thread_id;
  const symbol = match[1];

  // Skip known commands
  if (['start', 'help', 'test'].includes(symbol.toLowerCase())) return;

  console.log(`💰 /${symbol} from ${msg.from.username || msg.from.first_name}`);

  const coin = await getCoinBySymbol(symbol);
  if (!coin) {
    sendMessageToTopic(chatId, messageThreadId, `❌ Coin "${symbol.toUpperCase()}" not found.`);
    return;
  }
  sendMessageToTopic(chatId, messageThreadId, buildReply(coin, 1));
});

// --- Handle "2 eth" OR "eth 2" (no slash). Works with decimals. ---
bot.on("message", async (msg) => {
  if (!msg.text) return;
  const chatId = msg.chat.id;
  const messageThreadId = msg.message_thread_id;
  const text = msg.text.trim();

  // Ignore commands
  if (text.startsWith("/")) return;

  // match "2 eth" or "eth 2" (numbers+symbol in either order)
  const re = /^(\d*\.?\d+)\s*([a-zA-Z0-9]+)$|^([a-zA-Z0-9]+)\s*(\d*\.?\d+)$/;
  const m = text.toLowerCase().match(re);
  if (!m) return;

  let amount, symbol;
  if (m[1] && m[2]) {
    amount = parseFloat(m[1]);
    symbol = m[2];
  } else if (m[3] && m[4]) {
    symbol = m[3];
    amount = parseFloat(m[4]);
  }
  if (!amount || !symbol) return;

  console.log(`💰 "${text}" from ${msg.from.username || msg.from.first_name}`);

  const coin = await getCoinBySymbol(symbol);
  if (!coin) {
    sendMessageToTopic(chatId, messageThreadId, `❌ Coin "${symbol.toUpperCase()}" not found.`);
    return;
  }
  sendMessageToTopic(chatId, messageThreadId, buildReply(coin, amount));
});

// --- Topic logging for debugging ---
bot.on("message", (msg) => {
  if (msg.message_thread_id) {
    console.log(`📋 Topic ${msg.message_thread_id}: "${msg.text}"`);
  } else {
    console.log(`💬 Main chat: "${msg.text}"`);
  }
});

// Error handling
bot.on("polling_error", (error) => {
  console.error("❌ Polling error:", error.message);
});

bot.on("error", (error) => {
  console.error("❌ Bot error:", error.message);
});

console.log("✅ Crypto Bot is ready and waiting for messages on Cyclic!");
