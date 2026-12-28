'use strict';
const fs = require('node:fs');
const path = require('node:path');

const FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data.json');

/** Per-guild config defaults — every guild gets the full shape. */
const guildDefaults = () => ({
  // channels (setup wizard fills these)
  categoryId: null, jtcChannelId: null, jtcCategoryId: null,
  interfaceChannelId: null, dragChannelId: null, unmuteChannelId: null,
  appealChannelId: null, dropChannelId: null, panelChannelId: null, logChannelId: null,
  // VC infra
  vcNameTemplate: "{user}'s VC",
  defaultUserLimit: 0,          // 0 = unlimited
  defaultBitrateKbps: 64,
  maxTempVcs: 50,               // per guild safety cap
  createCooldownSec: 10,        // per user, anti-spam JTC hopping
  renameCooldownSec: 300,       // Leafy-style rename cooldown
  emptyDeleteDelaySec: 15,      // grace period before empty VC is deleted
  autoTransferMinutes: 0,       // 0 = manual /vc claim only
  banListCap: 25,
  permitListCap: 25,
  // economy
  dropChance: null,             // null = env DROP_CHANCE / 0.02
});

const defaults = () => ({
  guilds: {},      // guildId -> guildDefaults() shape
  tempVcs: {},     // channelId -> { guildId, ownerId, createdAt, locked, hidden, banned:[], permitted:[], lastRenameAt }
  users: {},       // userId -> { leaves, denyDrags, afk:{reason,since,mentions:[],oldNick}|null }
  tempRoles: [],   // { guildId, userId, roleId, expiresAt, label }
  lobbies: {},     // messageId -> { guildId, channelId, hostId, players:[], alive:[], started, title }
  appeals: {},     // `${guildId}:${userId}` -> { status: pending|approved|denied, reason, at, reviewedBy }
});

let data = defaults();
try {
  if (fs.existsSync(FILE)) data = { ...defaults(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch (err) {
  console.error('[db] data.json unreadable, starting fresh:', err.message);
  data = defaults();
}

let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const tmp = `${FILE}.tmp`;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, FILE); // atomic-ish replace
  }, 150);
}

/** Guild config with defaults merged in (old data.json files upgrade in place). */
function guild(id) {
  if (!data.guilds[id]) data.guilds[id] = {};
  data.guilds[id] = { ...guildDefaults(), ...data.guilds[id] };
  return data.guilds[id];
}
function user(id) {
  if (!data.users[id]) data.users[id] = { leaves: 0, denyDrags: false, afk: null };
  return data.users[id];
}

module.exports = { data, save, guild, user, guildDefaults, FILE };
