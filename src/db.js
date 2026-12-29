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
  renameCooldownSec: 300,       // Deadline-style rename cooldown
  emptyDeleteDelaySec: 15,      // grace period before empty VC is deleted
  autoTransferMinutes: 0,       // 0 = manual /vc claim only
  banListCap: 25,
  permitListCap: 25,
  // economy
  prefix: null, // guild custom prefix (+prefix <new>), null = default +
  dropChance: null,             // null = env DROP_CHANCE / 0.02
  antinuke: { enabled: true, threshold: 3, windowSec: 30, whitelist: [] },
  automod: { enabled: true, disabledRules: [] },
  ticket: { categoryId: null, panelChannelId: null, logChannelId: null, counter: 0 },
  // per-type logs (Staff channels): mod/channel/role/voice/message/member/server
  logs: { mod: null, channel: null, role: null, voice: null, message: null, member: null, server: null },
  invites: { enabled: true, logChannelId: null, fakeDays: 7 },
  autoReact: { users: {} }, // userId -> custom emoji name, bot reacts to their messages
  levels: {
    enabled: true, announceChannelId: null, xpMin: 15, xpMax: 25,
    cooldownSec: 60, voiceXpPerMin: 5, roleRewards: {}, noXpChannels: [],
  },
});

const defaults = () => ({
  guilds: {},      // guildId -> guildDefaults() shape
  tempVcs: {},     // channelId -> { guildId, ownerId, createdAt, locked, hidden, banned:[], permitted:[], lastRenameAt }
  users: {},       // userId -> { leaves, denyDrags, afk:{reason,since,mentions:[],oldNick}|null }
  tempRoles: [],   // { guildId, userId, roleId, expiresAt, label }
  lobbies: {},     // messageId -> { guildId, channelId, hostId, players:[], alive:[], started, title }
  appeals: {},
  tickets: {},     // channelId -> { guildId, userId, claimedBy, openedAt }     // `${guildId}:${userId}` -> { status: pending|approved|denied, reason, at, reviewedBy }
  invites: {},     // guildId -> { counts: {userId:{regular,fake,left,bonus}}, joinedBy: {memberId:{inviterId,code,at,fake,leftAt}} }
  levels: {},      // guildId -> { users: {userId:{xp,messages,voiceMinutes,lastXpAt}} }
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
  if (!data.users[id] || typeof data.users[id] !== 'object') {
    data.users[id] = { leaves: 0, denyDrags: false, afk: null };
  }
  const u = data.users[id];
  // Old/partial records may lack leaves or hold NaN/strings; a NaN balance
  // breaks shop checks (`NaN < price` is false, so purchases "succeed").
  const leaves = Math.floor(Number(u.leaves));
  u.leaves = Number.isFinite(leaves) && leaves > 0 ? leaves : 0;
  u.denyDrags = Boolean(u.denyDrags);
  if (u.afk != null && typeof u.afk !== 'object') u.afk = null;
  return u;
}

module.exports = { data, save, guild, user, guildDefaults, FILE };
