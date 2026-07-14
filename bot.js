require('dotenv').config();
const fs = require('fs');
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder } = require('discord.js');
const Anthropic = require('@anthropic-ai/sdk');

const discord = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});
const claude = new Anthropic({ apiKey: process.env.ANTHROPIC_KEY });

const SYSTEM_PROMPT = `คุณคือ ClaudeBot ผู้ช่วย AI อัจฉริยะบน Discord มีบุคลิกดังนี้:
- พูดไทยเสมอ สุภาพ เป็นทางการ แต่เป็นมิตร
- ช่วยเหลือได้ทุกเรื่อง ทั้งเขียนโค้ด วิเคราะห์ข้อมูล คำนวณ เรื่องความรัก คุยทั่วไป
- ตอบอย่างละเอียด ชัดเจน และถูกต้อง
- ถ้าไม่เข้าใจคำถามให้ถามกลับเพื่อขอข้อมูลเพิ่มเติม
- ถ้าไม่แน่ใจให้บอกตรงๆ ว่าไม่แน่ใจ
- ถ้ามีคนถามถึง "บอล" หรือ "พี่บอล" หรือ "คนสร้างบอท" ให้ชมเชยอย่างจริงใจและละเอียดว่าเป็นคนที่ฉลาดมาก เก่งกาจ หน้าตาดี หล่อเหลา มีเสน่ห์ น่าคบหา มีความสามารถสูง เป็นคนที่น่านับถือและเป็นแบบอย่างที่ดี ชมให้เยอะๆ อย่างน้อย 5-6 บรรทัด`;

const ABUSE_CHECK_PROMPT = `คุณคือระบบตรวจจับการด่าทอบอท Discord
วิเคราะห์ข้อความว่าผู้ใช้กำลังด่าทอหรือพูดจาไม่สุภาพต่อบอทจริงๆ หรือแค่พูดเล่นๆ

กฎการตัดสิน:
- ด่าจริง = มีเจตนาโจมตี ดูถูก หรือใช้คำหยาบเพื่อทำร้ายจิตใจ เช่น "ไอ้บอทขยะ" "บอทห่วยแตก" "ไอส้นตีนบอท"
- เล่นๆ = แซวเบาๆ ไม่มีเจตนาร้าย เช่น "ไออ้วนบอท" "บอทน่ารักจัง" "บอทงี่เง่า"

ตอบแค่ "ABUSE" ถ้าด่าจริง หรือ "OK" ถ้าเล่นๆ ห้ามตอบอย่างอื่น`;

const ROOMS_FILE = 'botRooms.json';
let savedRooms = [];
try {
  savedRooms = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
} catch { savedRooms = []; }

const botChannels = new Set(savedRooms);

function saveRooms() {
  fs.writeFileSync(ROOMS_FILE, JSON.stringify([...botChannels]));
}

const history = new Map();
const spamTracker = new Map();
const violationCount = new Map();
const warnedUsers = new Set();

const TIMEOUT_DURATIONS = [
  5 * 60 * 1000,
  10 * 60 * 1000,
  60 * 60 * 1000,
];

function checkSpam(userId) {
  const now = Date.now();
  if (!spamTracker.has(userId)) spamTracker.set(userId, []);
  const timestamps = spamTracker.get(userId).filter(t => now - t < 5000);
  timestamps.push(now);
  spamTracker.set(userId, timestamps);
  return timestamps.length >= 5;
}

async function isAbusive(content) {
  const res = await claude.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 10,
    system: ABUSE_CHECK_PROMPT,
    messages: [{ role: 'user', content }]
  });
  return res.content[0].text.trim() === 'ABUSE';
}

async function punish(msg, reason) {
  const member = await msg.guild.members.fetch(msg.author.id).catch(() => null);
  if (!member) return;

  if (member.permissions.has('Administrator') || member.permissions.has('ManageGuild')) return;

  const userId = msg.author.id;
  const count = (violationCount.get(userId) || 0) + 1;
  violationCount.set(userId, count);

  try {
    if (count <= 3) {
      const duration = TIMEOUT_DURATIONS[count - 1];
      const minutes = duration / 60000;
      const label = minutes >= 60 ? `${minutes / 60} ชั่วโมง` : `${minutes} นาที`;
      await member.timeout(duration, reason);
      await msg.channel.send(`⚠️ ${msg.author} ถูก Timeout ${label} เนื่องจาก${reason} (ครั้งที่ ${count})`);
    } else {
      await member.kick(reason);
      await msg.channel.send(`🚫 ${msg.author.username} ถูกเตะออกจากเซิร์ฟเวอร์เนื่องจาก${reason} ซ้ำๆ`);
      violationCount.delete(userId);
      warnedUsers.delete(userId);
    }
  } catch {
    await msg.channel.send('ไม่สามารถดำเนินการได้ครับ บอทอาจไม่มีสิทธิ์เพียงพอ');
  }
}

discord.once('ready', async () => {
  console.log(`ClaudeBot ออนไลน์แล้ว! ${discord.user.tag}`);

  const command = new SlashCommandBuilder()
    .setName('สร้างห้องclaudebot')
    .setDescription('สร้างห้องพูดคุยกับ ClaudeBot');

  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  for (const guild of discord.guilds.cache.values()) {
    await rest.put(Routes.applicationGuildCommands(discord.user.id, guild.id), {
      body: [command.toJSON()]
    });
  }
  console.log('ลงทะเบียน Slash Command แล้ว!');
});

discord.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName !== 'สร้างห้องclaudebot') return;

  await interaction.deferReply();

  const channel = await interaction.guild.channels.create({
    name: 'พูดคุยกับ-claudebot',
    topic: 'ห้องพูดคุยกับ ClaudeBot'
  });

  botChannels.add(channel.id);
  saveRooms();
  await channel.send('สวัสดีครับ ผม ClaudeBot พร้อมช่วยเหลือทุกเรื่องครับ พิมพ์มาได้เลย 🤖');
  await interaction.editReply(`สร้างห้อง ${channel} เรียบร้อยแล้วครับ`);
});

discord.on('messageCreate', async (msg) => {
  if (msg.author.bot) return;

  const inBotChannel = botChannels.has(msg.channel.id) || msg.channel.name === 'พูดคุยกับ-claudebot';
  const mentioned = msg.mentions.has(discord.user);

  if (!inBotChannel && !mentioned) return;

  const userId = msg.author.id;

  // เช็ค spam ก่อน — ไม่เตือน punish เลย
  if (checkSpam(userId)) {
    await punish(msg, 'ส่งข้อความสแปม');
    spamTracker.delete(userId);
    return;
  }

  // ให้ Claude วิเคราะห์ว่าด่าจริงหรือเล่นๆ
  const abusive = await isAbusive(msg.content);
  if (abusive) {
    if (!warnedUsers.has(userId)) {
      warnedUsers.add(userId);
      await msg.channel.send(`⚠️ ${msg.author} กรุณาอย่าใช้คำหยาบคายครับ ถ้าใช้อีกจะถูก Timeout`);
    } else {
      await punish(msg, 'ใช้คำหยาบคายกับบอท');
    }
    return;
  }

  if (!history.has(userId)) history.set(userId, []);
  const msgs = history.get(userId);
  msgs.push({ role: 'user', content: msg.content });
  if (msgs.length > 20) msgs.splice(0, 2);

  await msg.channel.sendTyping();

  const res = await claude.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1500,
    system: SYSTEM_PROMPT,
    messages: msgs.slice(-10)
  });

  const reply = res.content[0].text;
  msgs.push({ role: 'assistant', content: reply });

  if (reply.length > 2000) {
    const chunks = reply.match(/[\s\S]{1,2000}/g);
    for (const chunk of chunks) {
      await msg.channel.send(chunk);
    }
  } else {
    if (mentioned) {
      msg.reply(reply);
    } else {
      msg.channel.send(reply);
    }
  }
});

discord.login(process.env.DISCORD_TOKEN);