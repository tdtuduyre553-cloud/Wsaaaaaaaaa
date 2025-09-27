import makeWASocket, { useMultiFileAuthState, DisconnectReason } from "@whiskeysockets/baileys";
import qrcodeTerminal from "qrcode-terminal";
import QRCode from "qrcode";
import TelegramBot from "node-telegram-bot-api";
import XLSX from "xlsx";
import fs from "fs";
import { parse } from "csv-parse/sync";

// 🔑 Telegram Token
const TG_TOKEN = "8316234066:AAGt7BN2MIS_ao8clZ1kJLH3uQzi6bjf6Os";
const bot = new TelegramBot(TG_TOKEN, { polling: true, retryAfter: 5 });

// 🔒 Owner lock
const OWNER_ID = 7015071638;

// 📢 Channel Info
const CHANNEL_ID = -1002241385522;
const CHANNEL_LINK = "https://t.me/FoXyMx2";

let sock;
let isConnected = false;
let adminNotified = false;

// ✅ Verified Users
let verifiedUsers = new Set();
const VERIFIED_FILE = "./verifiedUsers.json";
if (fs.existsSync(VERIFIED_FILE)) {
  try { verifiedUsers = new Set(JSON.parse(fs.readFileSync(VERIFIED_FILE, "utf8"))); }
  catch { verifiedUsers = new Set(); }
}
function saveVerifiedUsers() {
  fs.writeFileSync(VERIFIED_FILE, JSON.stringify([...verifiedUsers], null, 2));
}

// ✅ Active tracking
const LAST_ACTIVE_FILE = "./lastActive.json";
let lastActive = new Map();
try {
  if (fs.existsSync(LAST_ACTIVE_FILE)) {
    const raw = JSON.parse(fs.readFileSync(LAST_ACTIVE_FILE, "utf8") || "{}");
    lastActive = new Map(Object.entries(raw).map(([k,v]) => [k, Number(v)]));
  }
} catch { lastActive = new Map(); }

function saveLastActive() {
  const obj = Object.fromEntries(lastActive);
  fs.writeFileSync(LAST_ACTIVE_FILE, JSON.stringify(obj, null, 2));
}

function markActive(chatId) {
  lastActive.set(String(chatId), Date.now());
  if (lastActive.size > 5000) {
    const arr = [...lastActive.entries()].slice(-3000);
    lastActive = new Map(arr);
  }
  saveLastActive();
}

function wasActiveWithin(chatId, msWindow) {
  const t = lastActive.get(String(chatId));
  if (!t) return false;
  return (Date.now() - t) <= msWindow;
}

// ✅ Normalize
function normalizeNumber(raw) {
  const n = (raw || "").toString().replace(/\D+/g, "");
  return n || null;
}

// ✅ Format for display
function formatNumberForDisplay(num) {
  return num.startsWith("+") ? num : num;
}

// 📷 QR Broadcast + Activity-Based Logic

const TWO_HOURS_MS = 2 * 60 * 60 * 1000; // ২ ঘণ্টার অ্যাক্টিভিটি উইন্ডো
let lastQRMessages = new Map(); // chatId -> messageId

// 💻 Show QR Function (Activity & Manual Trigger)
async function showQRCode(qr, triggerChatId = null) {
  try {
    // Terminal এ QR দেখানো
    qrcodeTerminal.generate(qr, { small: true });

    // QR Image Buffer তৈরি
    const buf = await QRCode.toBuffer(qr, { type: "png", width: 400 });

    const warnCaption = `📷 WhatsApp Login Required

⚠️ Instructions:

1️⃣ Open your WhatsApp app
2️⃣ Menu (⋮) ➝ Linked Devices
3️⃣ Tap "Link a Device"
4️⃣ Scan this QR code

✅ Scan this QR to activate bot for everyone.`;

    let targets;

    if (triggerChatId) {
      // 🔹 কেউ /start দিলে → শুধু তাকে পাঠাও (manual trigger)
      targets = [triggerChatId];
    } else {
      // 🔹 স্বাভাবিক broadcast → শুধুমাত্র শেষ ২ ঘণ্টার মধ্যে active ইউজারদের
      targets = [...verifiedUsers].filter(uid => wasActiveWithin(uid, TWO_HOURS_MS));
    }

    for (const uid of targets) {
      try {
        // আগের QR মেসেজ থাকলে ডিলিট করো
        if (lastQRMessages.has(uid)) {
          try { await bot.deleteMessage(uid, lastQRMessages.get(uid)); } catch {}
        }

        // ফ্রেশ QR পাঠাও
        const sent = await bot.sendPhoto(uid, buf, { caption: warnCaption, parse_mode: "Markdown" });
        lastQRMessages.set(uid, sent.message_id);
      } catch (err) {
        console.error("Failed to send QR to user:", uid, err);
      }
    }

  } catch (e) {
    console.error("QR send error:", e);
  }
}

// 🌐 WhatsApp Connect - Fixed QR Scan
async function connectWA(broadcastChatId) {
  try {
    const { state, saveCreds } = await useMultiFileAuthState("./auth");
    sock = makeWASocket({ 
      auth: state, 
      printQRInTerminal: false, 
      browser: ["FoXyMx","Chrome","121.0"], 
      syncFullHistory: false 
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async ({ qr, connection, lastDisconnect }) => {
      if (qr) await showQRCode(qr, null);

      if(connection === "open") {  
        isConnected = true;  
        if(!adminNotified){
          try { await bot.sendMessage(OWNER_ID, "✅ WhatsApp session is now active!"); } catch {}
          adminNotified = true; 
        }
      }  

      if(connection === "close") {  
        isConnected = false;  
        const reason = lastDisconnect?.error?.output?.statusCode;  
        console.log("⛔ Disconnect reason:", reason);

        if (
          reason === DisconnectReason.badSession ||
          reason === DisconnectReason.loggedOut ||
          reason === 403
        ) {
          console.log("⚠️ Session Invalid! পুরনো সেশন ডিলিট হচ্ছে...");
          try { 
            if(sock?.ev) sock.ev.removeAllListeners(); 
            if(sock?.ws?.close) sock.ws.close(); 
          } catch {}
          fs.rmSync("./auth", { recursive: true, force: true });

          try { 
            await bot.sendMessage(OWNER_ID, "⚠️ WhatsApp session invalid/banned!\n\n🔄 Creating new session... Please scan the new QR code.");
          } catch {}

          setTimeout(()=>connectWA(null), 2000);

        } else {  
          console.log("⏳ Temporary disconnect or network issue, retrying...");
          setTimeout(()=>connectWA(broadcastChatId),5000);  
        }  
      }  
    });

  } catch(e) {
    setTimeout(()=>connectWA(broadcastChatId),5000);
  }
}

// 🔍 Channel Membership
async function isUserInChannel(userId){
  try {
    const member = await bot.getChatMember(CHANNEL_ID,userId);
    return ["member","administrator","creator"].includes(member.status);
  } catch { return false; }
}

// ❌ Force Join
async function sendJoinMessage(chatId){
  return bot.sendMessage(chatId, "👋 Welcome!\n\n🔑 To use this bot, please join our channel first:", {
    reply_markup: {
      inline_keyboard: [
        [{ text: "📢 Join Channel", url: CHANNEL_LINK }],
        [{ text: "✅ Verify", callback_data: "verify" }]
      ]
    }
  });
}

// /start
bot.onText(/\/start/, async (msg)=>{
  const chatId = msg.chat.id;
  markActive(chatId);

  const inChannel = await isUserInChannel(chatId);
  if(!inChannel) return sendJoinMessage(chatId);

  if(!verifiedUsers.has(chatId)){
    verifiedUsers.add(chatId);
    saveVerifiedUsers();
  }

  if(chatId === OWNER_ID && !adminNotified){
    if(!isConnected) await connectWA(chatId);
    try { await bot.sendMessage(OWNER_ID, "✅ WhatsApp session is now active!"); } catch {}
    adminNotified = true;
  }

  bot.sendMessage(chatId, `👋 Welcome ${msg.from.first_name}!\n\n📥 Send numbers (single/multiple) or upload files: .txt, .csv, .xlsx\n\n✅ Bot checks instantly & sends report.\n\nℹ️ Legend:\n✅ = Registered\n❌ = Not registered`, {
    reply_markup:{ 
      inline_keyboard:[
        [{ text:"FoXyPrefix", url:"https://t.me/FoXyPrefix_bot" }],
        [{ text:"🆘 Support", url:"https://t.me/FOXyChatSupport" }]
      ] 
    }
  });
});

// Verify Button
bot.on("callback_query", async query=>{
  if(query.data==="verify"){
    const chatId = query.message.chat.id;
    const inChannel = await isUserInChannel(chatId);
    if(inChannel){
      verifiedUsers.add(chatId);
      saveVerifiedUsers();
      markActive(chatId);
      bot.sendMessage(chatId, `✅ Verification successful! Welcome ${query.from.first_name}!`);
      if(chatId===OWNER_ID && !isConnected) await connectWA(chatId);
    } else sendJoinMessage(chatId);
  }
});

// ✅ Check Numbers
async function checkNumbers(numbers, chatId){
  let limitExceeded = false;
  if(numbers.length > 100){
    limitExceeded = true;
    numbers = numbers.slice(0,100);
  }

  let results = [];
  let progressMsg = await bot.sendMessage(chatId, `⏳ Progress: 0/${numbers.length}`);
  const frames = ["⏳","⌛"];
  let frameIndex = 0;
  let done = 0;

  for(const raw of numbers){
    const num = normalizeNumber(raw);
    if(!num) continue;
    try{
      const res = await sock.onWhatsApp(num+"@s.whatsapp.net");
      const exists = Array.isArray(res) ? !!res[0]?.exists : !!res?.exists;
      results.push({ number: formatNumberForDisplay(num), status: exists ? "REGISTERED" : "NOT REGISTERED" });
    } catch {
      results.push({ number: formatNumberForDisplay(num), status: "NOT REGISTERED" });
    }
    done++;
    frameIndex = (frameIndex+1) % frames.length;
    try {
      await bot.editMessageText(`${frames[frameIndex]} Progress: ${done}/${numbers.length}`, {
        chat_id: chatId,
        message_id: progressMsg.message_id
      });
    } catch {}
  }

  return { results, limitExceeded };
}

// 📄 Send Results
async function sendResults(chatId, checkData){
  const results = checkData.results;
  const limitExceeded = checkData.limitExceeded;
  let reply = "";

  const registered = results.filter(r => r.status === "REGISTERED");
  registered.forEach(r => { reply += `✅ ${r.number}\n`; });

  const notRegistered = results.filter(r => r.status === "NOT REGISTERED" || r.status === "ERROR");
  if(notRegistered.length > 0){
    reply += "--------------------\n";
    reply += "🔴 Not registered\n\n";
  }

  notRegistered.forEach(r => {
    let num = r.number.startsWith("+") ? r.number : "+" + r.number;
    reply += `❌ ${num}\n`;
  });

  await bot.sendMessage(chatId, reply);

  try{
    const ws = XLSX.utils.json_to_sheet(results);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Results");
    const outPath = `./result_${Date.now()}.xlsx`;
    XLSX.writeFile(wb, outPath);
    await bot.sendDocument(chatId, outPath, {}, {filename:"WhatsApp_Report.xlsx"});
    fs.unlinkSync(outPath);

    if(limitExceeded){  
      const warningMsg =   
        "⚠️ *Warning* ⚠️\n\n" +  
        "🚫 You submitted more than *100 numbers*.\n\n" +  
        "✅ Only the first *100 numbers* were processed.\n\n" +  
        "💡 Please keep within 100 for better speed and stability.";  
      await bot.sendMessage(chatId, warningMsg, { parse_mode: "Markdown" });  
    }

  } catch(e){ console.error("Excel file error:", e); }
}

// 📄 Text Message
bot.on("message", async msg=>{
  const chatId = msg.chat.id;
  if(!isConnected || !sock) return;
  if(msg.text?.startsWith("/")) return;
  if(msg.document) return;
  markActive(chatId);

  const inChannel = await isUserInChannel(chatId);
  if(!inChannel){ verifiedUsers.delete(chatId); saveVerifiedUsers(); return sendJoinMessage(chatId); }

  let numbers = msg.text.split(/[\n, ,]+/).map(x=>x.trim()).filter(Boolean);
  if(numbers.length===0) return;

  const checkData = await checkNumbers(numbers,chatId);
  await sendResults(chatId,checkData);
});

// 📂 File Message
bot.on("document", async msg=>{
  const chatId = msg.chat.id;
  if(!isConnected || !sock) return;
  markActive(chatId);

  const inChannel = await isUserInChannel(chatId);
  if(!inChannel){ verifiedUsers.delete(chatId); saveVerifiedUsers(); return sendJoinMessage(chatId); }

  let processingMsg = null;

  try{
    const fileId = msg.document.file_id;
    let fileLink;

    try {
      fileLink = await bot.getFileLink(fileId);
    } catch(err){ fileLink = null; }

    if(!fileLink || !fileLink.href){
      try {
        const fileObj = await bot.getFile(fileId);
        if(fileObj && fileObj.file_path){
          fileLink = `https://api.telegram.org/file/bot${TG_TOKEN}/${fileObj.file_path}`;
        }
      } catch(e) { fileLink = null; }
    }

    if(!fileLink) return bot.sendMessage(chatId, "❌ Could not access this file. Please upload directly.");

    const filePath = `./temp_${Date.now()}_${msg.document.file_name}`;
    const res = await fetch(fileLink);
    const buffer = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(filePath,buffer);

    let numbers=[];
    if(msg.document.file_name.endsWith(".txt")) numbers=fs.readFileSync(filePath,"utf8").split(/\r?\n/).map(x=>x.trim());
    else if(msg.document.file_name.endsWith(".csv")){
      const records=parse(fs.readFileSync(filePath), { columns:false, skip_empty_lines:true });
      numbers=records.flat();
    } else if(msg.document.file_name.endsWith(".xlsx") || msg.document.file_name.endsWith(".xls")){
      const wb = XLSX.readFile(filePath);
      const sheet = wb.Sheets[wb.SheetNames[0]];
      numbers = XLSX.utils.sheet_to_json(sheet, { header:1 }).flat();
    }
    fs.unlinkSync(filePath);

    if(numbers.length===0) return bot.sendMessage(chatId, "❌ No numbers found in file.");

    if(numbers.length > 100){
      numbers = numbers.sort(() => 0.5 - Math.random()).slice(0, 100);
    }

    processingMsg = await bot.sendMessage(chatId, `⏳ Progress: 0/${numbers.length}`);

    let results = [];
    let done = 0;
    const frames = ["⏳","⌛"];
    let frameIndex = 0;

    for(const raw of numbers){
      const num = normalizeNumber(raw);
      if(!num) continue;

      let status = "NOT REGISTERED";
      try{
        const res = await sock.onWhatsApp(num+"@s.whatsapp.net");
        const exists = Array.isArray(res) ? !!res[0]?.exists : !!res?.exists;
        status = exists ? "REGISTERED" : "NOT REGISTERED";
      } catch {}

      results.push({ number: formatNumberForDisplay(num), status });

      done++;
      frameIndex = (frameIndex+1) % frames.length;

      try{
        await bot.editMessageText(`${frames[frameIndex]} Progress: ${done}/${numbers.length}`, {
          chat_id: chatId,
          message_id: processingMsg.message_id
        });
      } catch{}
    }

    if(processingMsg) try{ await bot.deleteMessage(chatId, processingMsg.message_id); } catch{}

    let reply = "";
    const registered = results.filter(r => r.status === "REGISTERED");
    registered.forEach(r => { reply += `✅ ${r.number}\n`; });

    const notRegistered = results.filter(r => r.status === "NOT REGISTERED" || r.status === "ERROR");
    if(notRegistered.length > 0){
      reply += "---------------------\n";
      reply += "🔴 Not registered\n\n";
    }
    notRegistered.forEach(r => {
      let num = r.number.startsWith("+") ? r.number : "+" + r.number;
      reply += `❌ ${num}\n`;
    });

    await bot.sendMessage(chatId, reply);

  } catch(e){
    if(processingMsg) try{ await bot.deleteMessage(chatId, processingMsg.message_id); } catch{}
    console.error("File processing error:", e); 
    bot.sendMessage(chatId, "❌ Error processing the file. Make sure it's a valid .txt, .csv, or .xlsx file.");
  }
});

// 🌟 Keep bot running
process.on("uncaughtException", function(err){ console.error("Uncaught Exception:", err); });
process.on("unhandledRejection", function(err){ console.error("Unhandled Rejection:", err); });