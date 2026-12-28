'use strict';
/**
 * Antinuke — mass-action guard fed by audit-log entries.
 *
 * Counts destructive actions per actor inside a sliding window; when the
 * count reaches the guild's threshold the actor is timed out for 1 hour,
 * every role the bot can manage is stripped, and the guild owner is pinged
 * in the log channel (cfg.logChannelId) or by DM when no log channel is set.
 *
 * Config lives on the guild record: db.guild(guild.id).antinuke =
 *   { enabled, threshold, windowSec, whitelist: [userId, ...] }
 * Missing/partial config is filled from DEFAULTS and saved.
 *
 * Wiring (index.js): add GatewayIntentBits.GuildModeration to the client
 * intents (guildAuditLogEntryCreate needs it), then either
 *   require('./antinuke').attach(client);
 * or manually:
 *   client.on('guildAuditLogEntryCreate', (entry, guild) =>
 *     antinuke.handleAudit(client, guild, entry.action, entry.executorId, entry.targetId));
 *
 * Exempt: guild owner, this bot itself, and whitelisted user ids.
 * Other bots are NOT exempt — whitelist trusted moderation bots explicitly.
 * handleAudit never throws; it resolves to a result object.
 */
const { AuditLogEvent, EmbedBuilder } = require('discord.js');
const db = require('./db');
const logger = require('./logger');
const { eText } = require('./emojis');

const TIMEOUT_MS = 60 * 60 * 1000;      // 1 hour
const PUNISH_COOLDOWN_MS = 10 * 60 * 1000; // don't re-punish in-flight entries

const DEFAULTS = Object.freeze({
  enabled: true,
  threshold: 3,    // destructive actions inside the window that trigger punishment
  windowSec: 30,   // (matches db.guildDefaults().antinuke; per-guild config wins)
  whitelist: [],
});

/** Audit actions that count toward the threshold (combined, one counter). */
const TRACKED_ACTIONS = Object.freeze({
  [AuditLogEvent.MemberBanAdd]: 'Ban',
  [AuditLogEvent.MemberKick]: 'Kick',
  [AuditLogEvent.ChannelDelete]: 'Channel delete',
  [AuditLogEvent.RoleDelete]: 'Role delete',
  [AuditLogEvent.WebhookCreate]: 'Webhook create',
});

/** `${guildId}:${actorId}` -> [{ t, action }] inside the window. */
const hits = new Map();
/** `${guildId}:${actorId}` -> timestamp of last successful punishment. */
const punishedAt = new Map();

const clampInt = (v, min, max, fallback) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Guild antinuke config with defaults merged + sanitised (persisted). */
function config(guildId) {
  const cfg = db.guild(guildId);
  const raw = (cfg.antinuke && typeof cfg.antinuke === 'object') ? cfg.antinuke : {};
  const clean = {
    enabled: raw.enabled === undefined ? DEFAULTS.enabled : Boolean(raw.enabled),
    threshold: clampInt(raw.threshold, 1, 100, DEFAULTS.threshold),
    windowSec: clampInt(raw.windowSec, 5, 3600, DEFAULTS.windowSec),
    whitelist: Array.isArray(raw.whitelist)
      ? [...new Set(raw.whitelist.filter((id) => typeof id === 'string' && id))]
      : [],
  };
  if (JSON.stringify(cfg.antinuke) !== JSON.stringify(clean)) {
    cfg.antinuke = clean;
    db.save();
  }
  return clean;
}

/** Accept an AuditLogEvent number or its enum name ('MemberBanAdd'). */
function normalizeAction(actionType) {
  if (typeof actionType === 'string' && typeof AuditLogEvent[actionType] === 'number') {
    return AuditLogEvent[actionType];
  }
  return typeof actionType === 'number' ? actionType : null;
}

function prune(key, windowMs, now) {
  const list = (hits.get(key) || []).filter((h) => now - h.t < windowMs);
  if (list.length) hits.set(key, list); else hits.delete(key);
  return list;
}

/** Opportunistic sweep so idle guilds/actors don't accumulate forever. */
function sweep(now) {
  if (hits.size < 500 && punishedAt.size < 500) return;
  for (const [key, list] of hits) {
    if (!list.length || now - list[list.length - 1].t > 3600 * 1000) hits.delete(key);
  }
  for (const [key, t] of punishedAt) {
    if (now - t > PUNISH_COOLDOWN_MS) punishedAt.delete(key);
  }
}

async function alertOwner(client, guild, embed) {
  const cfg = db.guild(guild.id);
  const payload = {
    content: `<@${guild.ownerId}>`,
    embeds: [embed],
    allowedMentions: { users: [guild.ownerId] },
  };
  if (cfg.logChannelId) {
    const channel = await guild.channels.fetch(cfg.logChannelId).catch(() => null)
      || await client.channels.fetch(cfg.logChannelId).catch(() => null);
    if (channel?.isTextBased?.() && await channel.send(payload).then(() => true, () => false)) {
      return 'log-channel';
    }
  }
  const owner = await guild.fetchOwner().catch(() => null);
  if (owner && await owner.send({ embeds: [embed] }).then(() => true, () => false)) return 'dm';
  return null;
}

async function punish(client, guild, actorId, breakdown, cfg) {
  const reason = `Antinuke: ${breakdown.total} destructive actions in ${cfg.windowSec}s `
    + `(threshold ${cfg.threshold})`;
  const member = await guild.members.fetch(actorId).catch(() => null);
  const result = { memberFound: Boolean(member), timedOut: false, stripped: 0, unmanageable: 0, errors: [] };

  if (member) {
    // Timeout first — stops further damage while roles are stripped.
    if (member.moderatable) {
      await member.timeout(TIMEOUT_MS, reason)
        .then(() => { result.timedOut = true; })
        .catch((err) => result.errors.push(`timeout: ${err.message}`));
    } else {
      result.errors.push('timeout: member not moderatable (hierarchy/permission)');
    }

    const roles = member.roles.cache.filter((r) => r.id !== guild.id);
    const strippable = roles.filter((r) => r.editable);
    result.unmanageable = roles.size - strippable.size;
    if (strippable.size) {
      await member.roles.remove(strippable, reason)
        .then(() => { result.stripped = strippable.size; })
        .catch((err) => result.errors.push(`strip roles: ${err.message}`));
    }
  }

  const lines = Object.entries(breakdown.byAction)
    .map(([label, n]) => `• ${label}: **${n}**`).join('\n');
  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle(`${eText('alert')} Antinuke triggered`)
    .setDescription(
      `<@${actorId}> (\`${actorId}\`) performed **${breakdown.total}** destructive actions `
      + `within ${cfg.windowSec}s (threshold ${cfg.threshold}).`)
    .addFields(
      { name: 'Actions in window', value: lines || '—', inline: true },
      {
        name: 'Punishment',
        value: [
          result.memberFound ? null : `${eText('warning')} Actor no longer in server — nothing to punish`,
          result.timedOut ? `${eText('timeout')} Timed out for 1 hour` : `${eText('error')} Timeout failed`,
          `${eText('cleanup')} Roles stripped: **${result.stripped}**`
            + (result.unmanageable ? ` (${result.unmanageable} above bot / managed, left in place)` : ''),
          ...result.errors.map((e) => `${eText('warning')} ${e}`),
        ].filter(Boolean).join('\n'),
        inline: true,
      },
    )
    .setFooter({ text: guild.name })
    .setTimestamp();

  result.alertedVia = await alertOwner(client, guild, embed).catch(() => null);
  logger.error('antinuke',
    `${guild.id}: actor ${actorId} hit ${breakdown.total}/${cfg.threshold} in ${cfg.windowSec}s; `
    + `timeout=${result.timedOut} stripped=${result.stripped} alert=${result.alertedVia || 'FAILED'}`
    + (result.errors.length ? ` errors=[${result.errors.join('; ')}]` : ''),
    guild.id);
  return result;
}

/**
 * Feed one audit-log action into the antinuke counter.
 * @param {import('discord.js').Client} client
 * @param {import('discord.js').Guild} guild
 * @param {number|string} actionType AuditLogEvent value or enum name
 * @param {string} actorId executor user id (entry.executorId)
 * @param {string} [targetId] optional, only used for logging context
 * @returns {Promise<{ignored?:string, exempt?:string, count?:number,
 *   threshold?:number, punished?:boolean, cooldown?:boolean, result?:object}>}
 */
async function handleAudit(client, guild, actionType, actorId, targetId) {
  try {
    if (!client || !guild?.id || !actorId) return { ignored: 'missing client/guild/actor' };
    const action = normalizeAction(actionType);
    if (action === null || !(action in TRACKED_ACTIONS)) return { ignored: 'untracked action' };

    const cfg = config(guild.id);
    if (!cfg.enabled) return { ignored: 'disabled' };
    if (actorId === guild.ownerId) return { exempt: 'owner' };
    if (actorId === client.user?.id) return { exempt: 'self' };
    if (cfg.whitelist.includes(actorId)) return { exempt: 'whitelist' };

    const now = Date.now();
    sweep(now);
    const key = `${guild.id}:${actorId}`;
    const list = prune(key, cfg.windowSec * 1000, now);
    list.push({ t: now, action });
    hits.set(key, list);

    logger.debug('antinuke',
      `${guild.id}: ${TRACKED_ACTIONS[action]} by ${actorId}`
      + `${targetId ? ` on ${targetId}` : ''} — ${list.length}/${cfg.threshold} in ${cfg.windowSec}s`,
      guild.id);

    if (list.length < cfg.threshold) return { count: list.length, threshold: cfg.threshold, punished: false };

    const last = punishedAt.get(key) || 0;
    if (now - last < PUNISH_COOLDOWN_MS) {
      return { count: list.length, threshold: cfg.threshold, punished: false, cooldown: true };
    }

    const byAction = {};
    for (const h of list) byAction[TRACKED_ACTIONS[h.action]] = (byAction[TRACKED_ACTIONS[h.action]] || 0) + 1;
    const breakdown = { total: list.length, byAction };
    hits.delete(key); // window consumed by the punishment either way

    const result = await punish(client, guild, actorId, breakdown, cfg);
    const punished = result.timedOut || result.stripped > 0;
    if (punished) punishedAt.set(key, now); // failed punish may retry on next action
    return { count: breakdown.total, threshold: cfg.threshold, punished, result };
  } catch (err) {
    logger.error('antinuke', `handleAudit failed: ${err?.stack || err}`, guild?.id);
    return { ignored: 'error', error: err?.message };
  }
}

const attached = new WeakSet();
/** One-line wiring: listen to guildAuditLogEntryCreate on the client. */
function attach(client) {
  if (attached.has(client)) return client;
  attached.add(client);
  client.on('guildAuditLogEntryCreate', (entry, guild) => {
    handleAudit(client, guild, entry.action, entry.executorId, entry.targetId)
      .catch((err) => logger.error('antinuke', `attach handler: ${err?.message || err}`, guild?.id));
  });
  return client;
}

/** Clear counters (all, one guild, or one actor) — e.g. after a pardon. */
function reset(guildId, actorId) {
  for (const map of [hits, punishedAt]) {
    for (const key of [...map.keys()]) {
      if (!guildId || key === `${guildId}:${actorId}` || (!actorId && key.startsWith(`${guildId}:`))) {
        map.delete(key);
      }
    }
  }
}

module.exports = { handleAudit, attach, config, reset, TRACKED_ACTIONS, DEFAULTS, TIMEOUT_MS };
