'use strict';
/**
 * Logger — console + daily file + optional Discord log channel.
 * Env: LOG_LEVEL=debug|info|warn|error, LOG_DIR=logs, LOG_CHANNEL_ID=<id>
 * Per-guild override: /setup logs #channel (cfg.logChannelId).
 * Never throws; token-shaped strings are redacted.
 */
const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const level = () => LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;
const DIR = process.env.LOG_DIR || path.join(__dirname, '..', 'logs');
const MAX_BYTES = 5 * 1024 * 1024;

let client = null;
let discordQueue = [];
let flushTimer = null;

function redact(s) {
  return String(s)
    .replace(/[\w-]{24,}\.[\w-]{6,}\.[\w-]{27,}/g, '[token-redacted]')
    .replace(/(token|password|secret)\s*[:=]\s*\S+/gi, '$1=[redacted]');
}

function fileLine(line) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(DIR, `leafy-${day}.log`);
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.${Date.now()}.old`);
    } catch { /* new file */ }
    fs.appendFileSync(file, `${line}\n`);
  } catch { /* logging must never crash the bot */ }
}

function queueDiscord(text, guildId) {
  if (!client) return;
  discordQueue.push({ text, guildId });
  if (discordQueue.length > 100) discordQueue = discordQueue.slice(-100);
  if (!flushTimer) {
    flushTimer = setTimeout(flushDiscord, 3000);
    flushTimer.unref?.();
  }
}

async function flushDiscord() {
  flushTimer = null;
  const batch = discordQueue.splice(0, discordQueue.length);
  if (!batch.length || !client) return;
  // Group by target channel: per-guild cfg wins, else env channel.
  const db = require('./db');
  const byChannel = new Map();
  for (const item of batch) {
    const channelId = (item.guildId && db.data.guilds[item.guildId]?.logChannelId)
      || process.env.LOG_CHANNEL_ID;
    if (!channelId) continue;
    if (!byChannel.has(channelId)) byChannel.set(channelId, []);
    byChannel.get(channelId).push(item.text);
  }
  for (const [channelId, lines] of byChannel) {
    try {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased?.()) continue;
      let chunk = '';
      for (const line of lines) {
        if ((chunk + line).length > 1800) {
          await channel.send(`\`\`\`\n${chunk}\n\`\`\``).catch(() => {});
          chunk = '';
        }
        chunk += `${line}\n`;
      }
      if (chunk) await channel.send(`\`\`\`\n${chunk}\n\`\`\``).catch(() => {});
    } catch { /* ignore */ }
  }
}

function log(lvl, scope, message, guildId) {
  if (LEVELS[lvl] < level()) return;
  const ts = new Date().toISOString();
  const shard = process.env.SHARDS ? ` [shard ${process.env.SHARDS}]` : '';
  const line = redact(`${ts} ${lvl.toUpperCase().padEnd(5)} [${scope}]${shard} ${message}`);
  (lvl === 'error' ? console.error : lvl === 'warn' ? console.warn : console.log)(line);
  fileLine(line);
  if (LEVELS[lvl] >= LEVELS.warn) queueDiscord(line, guildId);
}

const logger = {
  debug: (scope, msg, guildId) => log('debug', scope, msg, guildId),
  info: (scope, msg, guildId) => log('info', scope, msg, guildId),
  warn: (scope, msg, guildId) => log('warn', scope, msg, guildId),
  error: (scope, msg, guildId) => log('error', scope, msg, guildId),
  attachClient(c) { client = c; },
  flushDiscord,
  redact,
};

module.exports = logger;
