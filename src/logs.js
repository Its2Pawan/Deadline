'use strict';
/**
 * Per-type server logs routed to Staff channels.
 *
 * Types: mod / channel / role / voice / message / member / server.
 * Config: cfg.logs = { mod: channelId, channel: ..., ... } in db.
 * `+setup logs auto` finds Staff-category channels by name
 * (mod-log, channel-log, role-log, voice-log, message-log,
 * members-log, server-log) and maps each type. Missing types fall
 * back to cfg.logChannelId (the single log channel) when set.
 *
 * Events: message delete/edit, member join/leave, role
 * create/delete/update, channel create/delete/update, voice
 * join/leave/move (+ mute/deafen), ban/unban, kick (audit log),
 * timeout add/remove, nickname/role changes on members.
 *
 * Custom emoji only — no unicode emoji.
 */
const { AuditLogEvent } = require('discord.js');
const db = require('./db');
const logger = require('./logger');
const { panel, THEME } = require('./components');
const { eText } = require('./emojis');

const TYPES = ['mod', 'channel', 'role', 'voice', 'message', 'member', 'server'];
const TYPE_EMOJI = {
  mod: 'shield', channel: 'folder', role: 'role', voice: 'mic',
  message: 'status', member: 'wave', server: 'setup',
};
/** Channel-name patterns per type, best match first. */
const NAME_PATTERNS = {
  mod: [/mod[-_ ]?log/i, /moderation/i, /mod[-_ ]?actions/i],
  channel: [/channel[-_ ]?log/i, /channels/i],
  role: [/role[-_ ]?log/i, /roles/i],
  voice: [/voice[-_ ]?log/i, /vc[-_ ]?log/i, /voice/i],
  message: [/message[-_ ]?log/i, /msg[-_ ]?log/i, /messages/i],
  member: [/member(s)?[-_ ]?log/i, /join[-_ ]?log/i, /members/i],
  server: [/server[-_ ]?log/i, /guild[-_ ]?log/i, /server/i],
};

let clientRef = null;

function attach(client) {
  clientRef = client;

  client.on('messageDelete', (message) => {
    if (!message.guild || message.author?.bot) return;
    const lines = [
      `**Author:** ${message.author ? `<@${message.author.id}> (${message.author.tag})` : 'unknown (not cached)'}`,
      `**Channel:** <#${message.channel.id}>`,
      message.content ? `**Content:** ${truncate(message.content, 900)}` : '**Content:** (embed/attachment only)',
      message.attachments?.size ? `**Attachments:** ${message.attachments.size}` : '',
    ].filter(Boolean);
    send(message.guild, 'message', 'Message Deleted', lines, THEME.danger);
  });

  client.on('messageUpdate', (oldMessage, newMessage) => {
    if (!newMessage.guild || newMessage.author?.bot) return;
    if (oldMessage.content === newMessage.content) return;
    send(newMessage.guild, 'message', 'Message Edited', [
      `**Author:** <@${newMessage.author.id}> (${newMessage.author.tag})`,
      `**Channel:** <#${newMessage.channel.id}> · [Jump](${newMessage.url})`,
      `**Before:** ${truncate(oldMessage.content || '(not cached)', 450)}`,
      `**After:** ${truncate(newMessage.content || '(empty)', 450)}`,
    ], THEME.warn);
  });

  client.on('guildMemberAdd', (member) => {
    send(member.guild, 'member', 'Member Joined', [
      `**User:** <@${member.id}> (${member.user.tag})`,
      `**Account created:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
      `**Member count:** ${member.guild.memberCount}`,
    ], THEME.leaf);
  });

  client.on('guildMemberRemove', async (member) => {
    const kick = await auditExecutor(member.guild, AuditLogEvent.MemberKick, member.id).catch(() => null);
    if (kick) {
      send(member.guild, 'mod', 'Member Kicked', [
        `**User:** <@${member.id}> (${member.user.tag})`,
        `**Moderator:** <@${kick.executor.id}> (${kick.executor.tag})`,
        kick.reason ? `**Reason:** ${truncate(kick.reason, 300)}` : '',
      ].filter(Boolean), THEME.danger);
      return;
    }
    send(member.guild, 'member', 'Member Left', [
      `**User:** <@${member.id}> (${member.user.tag})`,
      `**Member count:** ${member.guild.memberCount}`,
      member.roles?.cache?.size > 1
        ? `**Roles:** ${[...member.roles.cache.values()].filter((r) => r.id !== member.guild.id).map((r) => r.name).join(', ').slice(0, 400)}`
        : '',
    ].filter(Boolean), THEME.muted);
  });

  client.on('guildMemberUpdate', (oldMember, newMember) => {
    const guild = newMember.guild;
    // Timeout add/remove -> mod log
    const wasTimedOut = oldMember.communicationDisabledUntilTimestamp > Date.now();
    const isTimedOut = newMember.communicationDisabledUntilTimestamp > Date.now();
    if (!wasTimedOut && isTimedOut) {
      send(guild, 'mod', 'Member Timed Out', [
        `**User:** <@${newMember.id}> (${newMember.user.tag})`,
        `**Until:** <t:${Math.floor(newMember.communicationDisabledUntilTimestamp / 1000)}:f> (<t:${Math.floor(newMember.communicationDisabledUntilTimestamp / 1000)}:R>)`,
      ], THEME.danger);
    } else if (wasTimedOut && !isTimedOut) {
      send(guild, 'mod', 'Timeout Removed', [
        `**User:** <@${newMember.id}> (${newMember.user.tag})`,
      ], THEME.leaf);
    }
    // Nickname change -> member log
    if (oldMember.nickname !== newMember.nickname) {
      send(guild, 'member', 'Nickname Changed', [
        `**User:** <@${newMember.id}> (${newMember.user.tag})`,
        `**Before:** ${oldMember.nickname || '(none)'} → **After:** ${newMember.nickname || '(none)'}`,
      ], THEME.muted);
    }
    // Role add/remove -> role log
    const added = newMember.roles.cache.filter((r) => !oldMember.roles.cache.has(r.id));
    const removed = oldMember.roles.cache.filter((r) => !newMember.roles.cache.has(r.id));
    if (added.size || removed.size) {
      send(guild, 'role', 'Member Roles Updated', [
        `**User:** <@${newMember.id}> (${newMember.user.tag})`,
        added.size ? `**Added:** ${added.map((r) => `<@&${r.id}>`).join(' ')}` : '',
        removed.size ? `**Removed:** ${removed.map((r) => r.name).join(', ')}` : '',
      ].filter(Boolean), THEME.admin);
    }
  });

  client.on('guildBanAdd', async (ban) => {
    const entry = await auditExecutor(ban.guild, AuditLogEvent.MemberBanAdd, ban.user.id).catch(() => null);
    send(ban.guild, 'mod', 'Member Banned', [
      `**User:** <@${ban.user.id}> (${ban.user.tag})`,
      entry ? `**Moderator:** <@${entry.executor.id}> (${entry.executor.tag})` : '',
      `**Reason:** ${truncate(ban.reason || entry?.reason || 'No reason given', 300)}`,
    ].filter(Boolean), THEME.danger);
  });

  client.on('guildBanRemove', async (ban) => {
    const entry = await auditExecutor(ban.guild, AuditLogEvent.MemberBanRemove, ban.user.id).catch(() => null);
    send(ban.guild, 'mod', 'Member Unbanned', [
      `**User:** <@${ban.user.id}> (${ban.user.tag})`,
      entry ? `**Moderator:** <@${entry.executor.id}> (${entry.executor.tag})` : '',
    ].filter(Boolean), THEME.leaf);
  });

  client.on('guildRoleCreate', (role) => {
    send(role.guild, 'role', 'Role Created', [
      `**Role:** <@&${role.id}> (${role.name})`,
      `**Color:** #${role.color.toString(16).padStart(6, '0')} · **Position:** ${role.position}`,
    ], THEME.leaf);
  });

  client.on('guildRoleDelete', (role) => {
    send(role.guild, 'role', 'Role Deleted', [
      `**Role:** ${role.name} (\`${role.id}\`)`,
    ], THEME.danger);
  });

  client.on('guildRoleUpdate', (oldRole, newRole) => {
    const changes = [];
    if (oldRole.name !== newRole.name) changes.push(`**Name:** ${oldRole.name} → ${newRole.name}`);
    if (oldRole.color !== newRole.color) changes.push(`**Color:** #${oldRole.color.toString(16).padStart(6, '0')} → #${newRole.color.toString(16).padStart(6, '0')}`);
    if (oldRole.permissions.bitfield !== newRole.permissions.bitfield) changes.push('**Permissions changed**');
    if (oldRole.hoist !== newRole.hoist) changes.push(`**Hoist:** ${oldRole.hoist} → ${newRole.hoist}`);
    if (oldRole.mentionable !== newRole.mentionable) changes.push(`**Mentionable:** ${oldRole.mentionable} → ${newRole.mentionable}`);
    if (!changes.length) return;
    send(newRole.guild, 'role', 'Role Updated', [`**Role:** <@&${newRole.id}>`, ...changes], THEME.warn);
  });

  client.on('channelCreate', (channel) => {
    if (!channel.guild) return;
    send(channel.guild, 'channel', 'Channel Created', [
      `**Channel:** <#${channel.id}> (${channel.name})`,
      `**Type:** ${channel.type}${channel.parent ? ` · **Category:** ${channel.parent.name}` : ''}`,
    ], THEME.leaf);
  });

  client.on('channelDelete', (channel) => {
    if (!channel.guild) return;
    send(channel.guild, 'channel', 'Channel Deleted', [
      `**Channel:** ${channel.name} (\`${channel.id}\`)`,
      `**Type:** ${channel.type}${channel.parent ? ` · **Category:** ${channel.parent.name}` : ''}`,
    ], THEME.danger);
  });

  client.on('channelUpdate', (oldChannel, newChannel) => {
    if (!newChannel.guild) return;
    const changes = [];
    if (oldChannel.name !== newChannel.name) changes.push(`**Name:** ${oldChannel.name} → ${newChannel.name}`);
    if (oldChannel.topic !== newChannel.topic && (oldChannel.topic || newChannel.topic)) {
      changes.push(`**Topic:** ${truncate(oldChannel.topic || '(none)', 200)} → ${truncate(newChannel.topic || '(none)', 200)}`);
    }
    if (oldChannel.parentId !== newChannel.parentId) {
      changes.push(`**Category:** ${oldChannel.parent?.name || '(none)'} → ${newChannel.parent?.name || '(none)'}`);
    }
    if (!changes.length) return;
    send(newChannel.guild, 'channel', 'Channel Updated', [`**Channel:** <#${newChannel.id}>`, ...changes], THEME.warn);
  });

  client.on('voiceStateUpdate', (oldState, newState) => {
    const guild = newState.guild;
    const user = newState.member?.user;
    if (!user || user.bot) return;
    const who = `**User:** <@${user.id}> (${user.tag})`;
    if (!oldState.channelId && newState.channelId) {
      send(guild, 'voice', 'Voice Joined', [who, `**Channel:** <#${newState.channelId}>`], THEME.leaf);
    } else if (oldState.channelId && !newState.channelId) {
      send(guild, 'voice', 'Voice Left', [who, `**Channel:** <#${oldState.channelId}>`], THEME.muted);
    } else if (oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId) {
      send(guild, 'voice', 'Voice Moved', [who, `**From:** <#${oldState.channelId}> → **To:** <#${newState.channelId}>`], THEME.warn);
    }
    if (oldState.serverMute !== newState.serverMute) {
      send(guild, 'mod', newState.serverMute ? 'Voice Server-Muted' : 'Voice Server-Unmuted',
        [who, newState.channelId ? `**Channel:** <#${newState.channelId}>` : ''].filter(Boolean),
        newState.serverMute ? THEME.danger : THEME.leaf);
    }
    if (oldState.serverDeaf !== newState.serverDeaf) {
      send(guild, 'mod', newState.serverDeaf ? 'Voice Server-Deafened' : 'Voice Server-Undeafened',
        [who], newState.serverDeaf ? THEME.danger : THEME.leaf);
    }
  });

  client.on('guildUpdate', (oldGuild, newGuild) => {
    const changes = [];
    if (oldGuild.name !== newGuild.name) changes.push(`**Name:** ${oldGuild.name} → ${newGuild.name}`);
    if (oldGuild.icon !== newGuild.icon) changes.push('**Icon changed**');
    if (oldGuild.ownerId !== newGuild.ownerId) changes.push(`**Owner:** <@${oldGuild.ownerId}> → <@${newGuild.ownerId}>`);
    if (!changes.length) return;
    send(newGuild, 'server', 'Server Updated', changes, THEME.warn);
  });
}

function truncate(s, n) {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n)}...` : str;
}

async function auditExecutor(guild, type, targetId) {
  const logs = await guild.fetchAuditLogs({ type, limit: 5 }).catch(() => null);
  const entry = logs?.entries.find((e) => e.target?.id === targetId
    && Date.now() - e.createdTimestamp < 15000);
  return entry ? { executor: entry.executor, reason: entry.reason } : null;
}

/** Resolve the channel for a log type: per-type config, else single log channel. */
function channelFor(guild, type) {
  const cfg = db.guild(guild.id);
  const id = cfg.logs?.[type] || cfg.logChannelId;
  if (!id) return null;
  const channel = guild.channels.cache.get(id);
  return channel?.isTextBased?.() ? channel : null;
}

function send(guild, type, title, lines, accent = THEME.muted) {
  try {
    const channel = channelFor(guild, type);
    if (!channel) return false;
    const payload = panel(`${eText(TYPE_EMOJI[type] || 'info')} ${title}`,
      [...lines, `-# <t:${Math.floor(Date.now() / 1000)}:f>`].join('\n'),
      [], { accent, footer: `${type}-log` });
    channel.send(payload).catch((err) => logger.warn('logs', `${type} log send failed: ${err.message}`, guild.id));
    return true;
  } catch (err) {
    logger.warn('logs', `send failed: ${err.message}`, guild.id);
    return false;
  }
}

/**
 * Find Staff log channels by name and map every type.
 * Prefers channels inside a category whose name contains "staff",
 * then any text channel matching the name patterns.
 * Returns { mapped: {type: channelId}, missing: [type] }.
 */
function autoSetup(guild) {
  const cfg = db.guild(guild.id);
  cfg.logs = cfg.logs || {};
  const textChannels = [...guild.channels.cache.values()]
    .filter((c) => c.isTextBased?.() && !c.isThread?.());
  const staffFirst = [...textChannels].sort((a, b) => {
    const aStaff = /staff/i.test(a.parent?.name || '') ? 0 : 1;
    const bStaff = /staff/i.test(b.parent?.name || '') ? 0 : 1;
    return aStaff - bStaff;
  });
  const used = new Set();
  const mapped = {};
  for (const type of TYPES) {
    let found = null;
    for (const pattern of NAME_PATTERNS[type]) {
      found = staffFirst.find((c) => !used.has(c.id) && pattern.test(c.name));
      if (found) break;
    }
    if (found) {
      cfg.logs[type] = found.id;
      used.add(found.id);
      mapped[type] = found.id;
    }
  }
  db.save();
  return { mapped, missing: TYPES.filter((t) => !mapped[t]) };
}

function viewLines(guild) {
  const cfg = db.guild(guild.id);
  return TYPES.map((type) => {
    const id = cfg.logs?.[type];
    return `${eText(TYPE_EMOJI[type])} **${type}-log:** ${id ? `<#${id}>` : (cfg.logChannelId ? `fallback <#${cfg.logChannelId}>` : 'not set')}`;
  });
}

module.exports = { attach, send, autoSetup, viewLines, channelFor, TYPES };
