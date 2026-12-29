'use strict';
/**
 * Level system: message XP (cooldown + random), voice XP per minute,
 * level-up announcements and role rewards.
 * Data: db.data.levels[guildId].users[userId] = { xp, messages, voiceMinutes, lastXpAt }
 * Config: cfg.levels = { enabled, announceChannelId, xpMin, xpMax,
 *   cooldownSec, voiceXpPerMin, roleRewards: { level: roleId }, noXpChannels: [] }
 */
const db = require('./db');
const { panel, ephemeral, progressBar, THEME } = require('./components');
const { eText } = require('./emojis');

const DEFAULTS = () => ({
  enabled: true, announceChannelId: null,
  xpMin: 15, xpMax: 25, cooldownSec: 60, voiceXpPerMin: 5,
  roleRewards: {}, noXpChannels: [],
});

function cfg(guildId) {
  const g = db.guild(guildId);
  g.levels = { ...DEFAULTS(), ...(g.levels || {}) };
  if (!g.levels.roleRewards || typeof g.levels.roleRewards !== 'object') g.levels.roleRewards = {};
  if (!Array.isArray(g.levels.noXpChannels)) g.levels.noXpChannels = [];
  return g.levels;
}

function store(guildId) {
  if (!db.data.levels || typeof db.data.levels !== 'object') db.data.levels = {};
  if (!db.data.levels[guildId]) db.data.levels[guildId] = { users: {} };
  if (!db.data.levels[guildId].users) db.data.levels[guildId].users = {};
  return db.data.levels[guildId];
}

function record(guildId, userId) {
  const s = store(guildId);
  if (!s.users[userId]) s.users[userId] = { xp: 0, messages: 0, voiceMinutes: 0, lastXpAt: 0 };
  const r = s.users[userId];
  const xp = Math.floor(Number(r.xp));
  r.xp = Number.isFinite(xp) && xp > 0 ? xp : 0;
  r.messages = Math.max(0, Math.floor(Number(r.messages)) || 0);
  r.voiceMinutes = Math.max(0, Math.floor(Number(r.voiceMinutes)) || 0);
  r.lastXpAt = Number(r.lastXpAt) || 0;
  return r;
}

/** XP needed to go from `level` to `level + 1` (MEE6-style curve). */
const xpToNext = (level) => 5 * level * level + 50 * level + 100;

/** Total XP required to reach `level` from 0. */
function xpForLevel(level) {
  let total = 0;
  for (let l = 0; l < level; l++) total += xpToNext(l);
  return total;
}

function levelFromXp(xp) {
  let level = 0;
  let rest = Math.max(0, Math.floor(xp) || 0);
  while (rest >= xpToNext(level)) { rest -= xpToNext(level); level++; }
  return { level, intoLevel: rest, needed: xpToNext(level) };
}

function rankOf(guildId, userId) {
  const users = store(guildId).users;
  const sorted = Object.entries(users).sort((a, b) => (b[1].xp || 0) - (a[1].xp || 0));
  const idx = sorted.findIndex(([id]) => id === userId);
  return idx === -1 ? sorted.length + 1 : idx + 1;
}

async function grantRoleRewards(member, level) {
  const rewards = cfg(member.guild.id).roleRewards;
  const granted = [];
  for (const [lvl, roleId] of Object.entries(rewards)) {
    if (Number(lvl) > level || member.roles.cache.has(roleId)) continue;
    const role = member.guild.roles.cache.get(roleId);
    if (!role || role.managed) continue;
    if (member.guild.members.me && member.guild.members.me.roles.highest.position <= role.position) continue;
    const okAdd = await member.roles.add(role, `Level ${lvl} reward`).then(() => true).catch(() => false);
    if (okAdd) granted.push(role.name);
  }
  return granted;
}

async function announce(guild, member, level, granted, fallbackChannel) {
  const c = cfg(guild.id);
  let channel = null;
  if (c.announceChannelId) channel = await guild.channels.fetch(c.announceChannelId).catch(() => null);
  if (!channel) channel = fallbackChannel || guild.systemChannel || null;
  if (!channel || !channel.isTextBased?.()) return;
  const lines = [
    `${eText('bolt')} <@${member.id}> reached **Level ${level}**!`,
    granted.length ? `${eText('role')} Role reward unlocked: **${granted.join(', ')}**` : null,
    `-# Chat aur voice me active raho, XP badhta rahega. \`+rank\` se apna rank dekho.`,
  ].filter(Boolean);
  await channel.send(panel(`${eText('trophy')} Level Up`, lines.join('\n'), [], { accent: THEME.gold }))
    .catch(() => {});
}

/** Add XP; announces + grants role rewards on level up. Returns {level, leveled}. */
async function addXp(guild, member, amount, fallbackChannel = null) {
  const r = record(guild.id, member.id);
  const before = levelFromXp(r.xp).level;
  r.xp = Math.max(0, r.xp + Math.floor(amount));
  const after = levelFromXp(r.xp).level;
  db.save();
  if (after > before) {
    const granted = await grantRoleRewards(member, after).catch(() => []);
    await announce(guild, member, after, granted, fallbackChannel).catch(() => {});
  }
  return { level: after, leveled: after > before, xp: r.xp };
}

/** Message XP with per-user cooldown. Called for non-command human messages. */
async function onMessage(message) {
  if (!message.guild || message.author.bot || !message.member) return;
  const c = cfg(message.guild.id);
  if (!c.enabled || c.noXpChannels.includes(message.channel.id)) return;
  const r = record(message.guild.id, message.author.id);
  const now = Date.now();
  if (now - r.lastXpAt < c.cooldownSec * 1000) return;
  r.lastXpAt = now;
  r.messages += 1;
  const amount = c.xpMin + Math.floor(Math.random() * (c.xpMax - c.xpMin + 1));
  await addXp(message.guild, message.member, amount, message.channel);
}

/** Voice XP tick: human, unmuted, not alone in the channel. */
async function voiceTick(client) {
  for (const guild of client.guilds.cache.values()) {
    const c = cfg(guild.id);
    if (!c.enabled || !c.voiceXpPerMin) continue;
    for (const channel of guild.channels.cache.values()) {
      if (!channel.isVoiceBased?.()) continue;
      const humans = [...channel.members.values()].filter((m) => !m.user.bot);
      if (humans.length < 2) continue;
      for (const member of humans) {
        const vs = member.voice;
        if (!vs || vs.selfMute || vs.selfDeaf || vs.serverMute || vs.serverDeaf) continue;
        record(guild.id, member.id).voiceMinutes += 1;
        await addXp(guild, member, c.voiceXpPerMin, null).catch(() => {});
      }
    }
  }
}

function attach(client) {
  client.once('ready', () => {
    setInterval(() => voiceTick(client).catch(() => {}), 60e3).unref?.();
  });
}

function rankPayload(guild, user) {
  const r = record(guild.id, user.id);
  const { level, intoLevel, needed } = levelFromXp(r.xp);
  const lines = [
    `${eText('trophy')} <@${user.id}> · **Rank #${rankOf(guild.id, user.id)}**`,
    `${eText('bolt')} **Level ${level}** · **${r.xp} XP** total`,
    `-# ${progressBar(intoLevel, needed)} ${intoLevel}/${needed} XP to Level ${level + 1}`,
    `${eText('mail')} Messages: **${r.messages}** · ${eText('mic')} Voice: **${r.voiceMinutes} min**`,
  ];
  return ephemeral(`${eText('bolt')} Rank Card`, lines.join('\n'), [],
    { accent: THEME.gold, thumbnail: user.displayAvatarURL?.() || undefined });
}

function leaderboardPayload(guild, viewerId) {
  const users = Object.entries(store(guild.id).users)
    .sort((a, b) => (b[1].xp || 0) - (a[1].xp || 0)).slice(0, 10);
  const medals = ['medal1', 'medal2', 'medal3'];
  const lines = users.length
    ? users.map(([id, r], i) => `${eText(medals[i] || 'circle')} **#${i + 1}** <@${id}> — Level **${levelFromXp(r.xp).level}** · **${r.xp} XP**`)
    : ['Abhi koi XP nahi hai — chat karo, XP kamao!'];
  if (viewerId && !users.some(([id]) => id === viewerId)) {
    const r = record(guild.id, viewerId);
    lines.push('', `-# Tum: Rank #${rankOf(guild.id, viewerId)} · Level ${levelFromXp(r.xp).level} · ${r.xp} XP`);
  }
  return ephemeral(`${eText('trophy')} Level Leaderboard`, lines.join('\n'), [], { accent: THEME.gold });
}

function roleRewardsPayload(guild) {
  const rewards = Object.entries(cfg(guild.id).roleRewards)
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  const lines = rewards.length
    ? rewards.map(([lvl, roleId]) => `${eText('role')} Level **${lvl}** → <@&${roleId}>`)
    : ['Abhi koi level role set nahi hai.', 'Admin: `+levelroles add <level> @role`'];
  return ephemeral(`${eText('role')} Level Role Rewards`, lines.join('\n'), [], { accent: THEME.gold });
}

module.exports = {
  attach, cfg, record, addXp, onMessage, voiceTick,
  xpToNext, xpForLevel, levelFromXp, rankOf,
  rankPayload, leaderboardPayload, roleRewardsPayload, grantRoleRewards,
};
