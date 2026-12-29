'use strict';
/**
 * Invite tracker: caches guild invites, diffs uses on member join to find
 * the inviter, tracks regular/fake/left/bonus counts per inviter.
 * Data: db.data.invites[guildId] = {
 *   counts: { userId: { regular, fake, left, bonus } },
 *   joinedBy: { memberId: { inviterId, code, at, fake, leftAt } },
 * }
 * Config: cfg.invites = { enabled, logChannelId, fakeDays }
 * Needs Manage Server permission to fetch invites; without it joins are
 * logged as unknown instead of crashing.
 */
const db = require('./db');
const { panel, ephemeral, THEME } = require('./components');
const { eText } = require('./emojis');

const DEFAULTS = () => ({ enabled: true, logChannelId: null, fakeDays: 7 });

function cfg(guildId) {
  const g = db.guild(guildId);
  g.invites = { ...DEFAULTS(), ...(g.invites || {}) };
  return g.invites;
}

function store(guildId) {
  if (!db.data.invites || typeof db.data.invites !== 'object') db.data.invites = {};
  if (!db.data.invites[guildId]) db.data.invites[guildId] = { counts: {}, joinedBy: {} };
  const s = db.data.invites[guildId];
  if (!s.counts) s.counts = {};
  if (!s.joinedBy) s.joinedBy = {};
  return s;
}

function counts(guildId, userId) {
  const s = store(guildId);
  if (!s.counts[userId]) s.counts[userId] = { regular: 0, fake: 0, left: 0, bonus: 0 };
  const c = s.counts[userId];
  for (const k of ['regular', 'fake', 'left', 'bonus']) {
    c[k] = Math.floor(Number(c[k])) || 0;
  }
  return c;
}

const totalInvites = (c) => c.regular + c.fake + c.bonus - c.left;

/** guildId -> Map(code -> { uses, inviterId }) */
const cache = new Map();

async function cacheGuild(guild) {
  if (!guild.members.me?.permissions.has('ManageGuild')) return false;
  try {
    const invites = await guild.invites.fetch();
    const map = new Map();
    for (const inv of invites.values()) {
      map.set(inv.code, { uses: inv.uses || 0, inviterId: inv.inviter?.id || null });
    }
    cache.set(guild.id, map);
    return true;
  } catch {
    return false;
  }
}

async function logJoin(guild, member, inviterId, code, fake) {
  const c = cfg(guild.id);
  const g = db.guild(guild.id);
  const channelId = c.logChannelId || g.logs?.member || g.logChannelId;
  if (!channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) return;
  const lines = inviterId
    ? [
      `${eText('join')} <@${member.id}> joined via invite \`${code}\``,
      `${eText('link')} Invited by <@${inviterId}> · **${totalInvites(counts(guild.id, inviterId))} invites** total`,
      fake ? `${eText('warning')} Fake flagged (new account / self invite) — count me fake me gaya.` : null,
    ].filter(Boolean)
    : [
      `${eText('join')} <@${member.id}> joined`,
      `${eText('warning')} Inviter pata nahi chala (vanity URL, widget, ya bot ko Manage Server permission nahi hai).`,
    ];
  await channel.send(panel(`${eText('link')} Invite Tracker`, lines.join('\n'), [],
    { accent: THEME.leaf, thumbnail: member.user.displayAvatarURL?.() || undefined })).catch(() => {});
}

async function onJoin(member) {
  const guild = member.guild;
  const c = cfg(guild.id);
  if (!c.enabled || member.user.bot) return;
  const before = cache.get(guild.id) || new Map();
  let inviterId = null;
  let usedCode = null;
  if (guild.members.me?.permissions.has('ManageGuild')) {
    try {
      const invites = await guild.invites.fetch();
      const after = new Map();
      for (const inv of invites.values()) {
        after.set(inv.code, { uses: inv.uses || 0, inviterId: inv.inviter?.id || null });
        const prev = before.get(inv.code);
        if (!usedCode && prev && (inv.uses || 0) > prev.uses) {
          usedCode = inv.code;
          inviterId = inv.inviter?.id || null;
        }
      }
      // Invite deleted after a single use: present before, gone now.
      if (!usedCode) {
        for (const [code, prev] of before.entries()) {
          if (!after.has(code)) { usedCode = code; inviterId = prev.inviterId; break; }
        }
      }
      cache.set(guild.id, after);
    } catch { /* keep unknown */ }
  }
  const accountAgeDays = (Date.now() - member.user.createdTimestamp) / 86400e3;
  const fake = Boolean(inviterId) && (accountAgeDays < c.fakeDays || inviterId === member.id);
  if (inviterId) {
    const cnt = counts(guild.id, inviterId);
    if (fake) cnt.fake += 1; else cnt.regular += 1;
    store(guild.id).joinedBy[member.id] = {
      inviterId, code: usedCode, at: Date.now(), fake, leftAt: null,
    };
    db.save();
  }
  await logJoin(guild, member, inviterId, usedCode, fake).catch(() => {});
}

async function onLeave(member) {
  const s = store(member.guild.id);
  const rec = s.joinedBy[member.id];
  if (!rec || rec.leftAt) return;
  rec.leftAt = Date.now();
  counts(member.guild.id, rec.inviterId).left += 1;
  db.save();
}

function attach(client) {
  client.once('ready', async () => {
    for (const guild of client.guilds.cache.values()) await cacheGuild(guild).catch(() => {});
  });
  client.on('guildCreate', (guild) => cacheGuild(guild).catch(() => {}));
  client.on('inviteCreate', (invite) => {
    const map = cache.get(invite.guild.id) || new Map();
    map.set(invite.code, { uses: invite.uses || 0, inviterId: invite.inviter?.id || null });
    cache.set(invite.guild.id, map);
  });
  client.on('inviteDelete', (invite) => {
    cache.get(invite.guild.id)?.delete(invite.code);
  });
  client.on('guildMemberAdd', (m) => onJoin(m).catch(() => {}));
  client.on('guildMemberRemove', (m) => onLeave(m).catch(() => {}));
}

function invitesPayload(guild, user) {
  const c = counts(guild.id, user.id);
  const lines = [
    `${eText('link')} <@${user.id}> ke **${totalInvites(c)} invites** hain`,
    `${eText('success')} Regular: **${c.regular}** · ${eText('warning')} Fake: **${c.fake}**`,
    `${eText('leave')} Left: **${c.left}** · ${eText('bolt')} Bonus: **${c.bonus}**`,
    '-# `+inviteleaderboard` se top inviters dekho.',
  ];
  return ephemeral(`${eText('link')} Invite Tracker`, lines.join('\n'), [],
    { accent: THEME.leaf, thumbnail: user.displayAvatarURL?.() || undefined });
}

function leaderboardPayload(guild, viewerId) {
  const rows = Object.entries(store(guild.id).counts)
    .map(([id, c]) => [id, totalInvites(counts(guild.id, id))])
    .filter(([, total]) => total > 0)
    .sort((a, b) => b[1] - a[1]).slice(0, 10);
  const medals = ['medal1', 'medal2', 'medal3'];
  const lines = rows.length
    ? rows.map(([id, total], i) => `${eText(medals[i] || 'circle')} **#${i + 1}** <@${id}> — **${total} invites**`)
    : ['Abhi koi invite track nahi hua — invite link share karo!'];
  if (viewerId && !rows.some(([id]) => id === viewerId)) {
    lines.push('', `-# Tumhare invites: ${totalInvites(counts(guild.id, viewerId))}`);
  }
  return ephemeral(`${eText('trophy')} Invite Leaderboard`, lines.join('\n'), [], { accent: THEME.gold });
}

module.exports = {
  attach, cfg, counts, totalInvites, cacheGuild, onJoin, onLeave,
  invitesPayload, leaderboardPayload,
};
