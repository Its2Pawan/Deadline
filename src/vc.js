'use strict';
const { PermissionFlagsBits, ChannelType } = require('discord.js');
const db = require('./db');
const panels = require('./panels');
const { userError } = require('./errors');
const { eText } = require('./emojis');

const isAdmin = (member) => member?.permissions?.has(PermissionFlagsBits.ManageChannels);
function record(channelId) {
  const rec = db.data.tempVcs[channelId] || null;
  if (!rec) return null;
  // Legacy/partial records: banned/permitted must be arrays or every
  // panel/action touching them throws.
  if (!Array.isArray(rec.banned)) rec.banned = [];
  if (!Array.isArray(rec.permitted)) rec.permitted = [];
  rec.locked = Boolean(rec.locked);
  rec.hidden = Boolean(rec.hidden);
  return rec;
}

/** Cooldowns: `${channelId}:${action}` -> expiry ts. Pure helper exported for tests. */
const cooldowns = new Map();
function cooldownRemaining(key, seconds, now = Date.now()) {
  const until = cooldowns.get(key) || 0;
  return Math.max(0, Math.ceil((until - now) / 1000));
}
function armCooldown(key, seconds, now = Date.now()) {
  if (seconds > 0) cooldowns.set(key, now + seconds * 1000);
}
const createCooldowns = new Map(); // userId -> expiry

function controlledVc(member) {
  const channel = member?.voice?.channel;
  if (!channel) return { error: 'Join your temporary voice channel first.' };
  const rec = record(channel.id);
  if (!rec) return { error: `That is not a Deadline temporary VC. Join ${eText('join')} Create VC to make one.` };
  if (rec.ownerId !== member.id && !isAdmin(member)) {
    return { error: `Only the VC owner (<@${rec.ownerId}>) or staff can do that.` };
  }
  return { channel, rec };
}

/**
 * Single source of truth for permission overwrites.
 * everyone: connect/view from locked/hidden · owner: full control ·
 * permitted: join even when locked/hidden · banned: no view, no connect.
 */
async function syncOverwrites(channel, rec) {
  const everyone = channel.guild.roles.everyone;
  const me = channel.guild.members.me;
  const edits = [
    [everyone.id, { Connect: rec.locked ? false : null, ViewChannel: rec.hidden ? false : null }],
    // Keep the bot's own access: category lockPermissions() can strip it,
    // after which every later overwrite/move silently fails.
    ...(me ? [[me.id, { Connect: true, ViewChannel: true, ManageChannels: true, MoveMembers: true }]] : []),
    [rec.ownerId, { Connect: true, ViewChannel: true, ManageChannels: true, MoveMembers: true }],
    ...rec.permitted.map((id) => [id, { Connect: true, ViewChannel: true }]),
    ...rec.banned.map((id) => [id, { Connect: false, ViewChannel: false }]),
  ];
  // Parallel, not sequential: with long ban/permit lists a serial loop
  // blows Discord's 3s interaction ack window ("Unknown interaction").
  await Promise.allSettled(edits.map(([id, perms]) =>
    channel.permissionOverwrites.edit(id, perms)));
}

function renderVcName(template, member, count) {
  return String(template || "{user}'s VC")
    .replaceAll('{user}', member.displayName || member.user?.username || 'User')
    .replaceAll('{username}', member.user?.username || member.displayName || 'User')
    .replaceAll('{count}', String(count))
    .slice(0, 90);
}
async function reconcileTempVcs(client) {
  let pruned=0, scheduled=0, kept=0;
  for (const [channelId, rec] of Object.entries(db.data.tempVcs)) {
    const guild = client.guilds.cache.get(rec.guildId);
    if (!guild) { kept++; continue; } // guild unavailable != VC deleted; don't lose records
    let channel = null;
    try { channel = await guild.channels.fetch(channelId); }
    catch (e) {
      if (e?.code === 10003) { delete db.data.tempVcs[channelId]; pruned++; }
      else kept++; // transient API error: retry next sweep
      continue;
    }
    if (!channel) { delete db.data.tempVcs[channelId]; pruned++; continue; }
    kept++;
    if (channel.members.size===0) { scheduleDelete(channel, db.guild(rec.guildId)); scheduled++; }
  }
  if (pruned) db.save();
  return {pruned, scheduled, kept};
}
function panelPayload(channel, rec, opts) {
  return panels.vcInterfacePanel(channel, rec, opts);
}

async function vcAction(client, member, action, arg) {
  const cfg = db.guild(member.guild.id);

  if (action === 'claim') {
    const channel = member?.voice?.channel;
    if (!channel) throw userError('Join the VC you want to claim first.');
    const rec = record(channel.id);
    if (!rec) throw userError('That is not a Deadline temporary VC.');
    if (rec.ownerId === member.id) throw userError('You already own this VC.');
    if (channel.members.has(rec.ownerId)) throw userError('The owner is still in the VC.');
    const left = cooldownRemaining(`${channel.id}:claim`, 0);
    if (left) throw userError(`Claim cooldown: ${left}s left.`);
    const oldOwner = rec.ownerId;
    rec.ownerId = member.id;
    rec.banned = rec.banned.filter((id) => id !== member.id);
    if (!rec.permitted.includes(oldOwner)) rec.permitted.push(oldOwner);
    armCooldown(`${channel.id}:claim`, 60);
    await syncOverwrites(channel, rec);
    db.save();
    return `${eText('transfer')} You now own **${channel.name}**.`;
  }

  if (action === 'banlist' || action === 'info') {
    const { channel, rec, error } = controlledVc(member);
    if (error) throw userError(error);
    const list = (ids) => (ids.length ? ids.map((id) => `<@${id}>`).join(' ') : 'none');
    return [
      `**${channel.name}** · owner <@${rec.ownerId}>`,
      `State: ${rec.locked ? `${eText('lock')} Locked` : `${eText('unlock')} Unlocked`} · ${rec.hidden ? `${eText('hide')} Hidden` : `${eText('unhide')} Visible`}`,
      `Members: ${channel.members.size}${channel.userLimit ? `/${channel.userLimit}` : ''} · Bitrate: ${Math.round(channel.bitrate / 1000)}kbps`,
      `${eText('ban')} **Banned (${rec.banned.length}/${cfg.banListCap}):** ${list(rec.banned)}`,
      `${eText('success')} **Permitted (${rec.permitted.length}/${cfg.permitListCap}):** ${list(rec.permitted)}`,
      'Unban with \`/vc unban @user\` (or \`+vc unban @user\`).',
    ].join('\n');
  }

  const { channel, rec, error } = controlledVc(member);
  if (error) throw userError(error);

  // Per-action cooldowns (staff bypass).
  const cdSeconds = {
    rename: cfg.renameCooldownSec, status: 30, bitrate: 15, limit: 15, transfer: 60,
  }[action] || 0;
  if (cdSeconds && !isAdmin(member)) {
    const left = cooldownRemaining(`${channel.id}:${action}`, cdSeconds);
    if (left) throw userError(`${eText('cooldown')} **${action}** cooldown — try again in **${left >= 60 ? `${Math.ceil(left / 60)}m` : `${left}s`}**.`);
  }

  const targetId = ['kick', 'ban', 'unban', 'permit', 'transfer'].includes(action) ? String(arg || '') : null;
  if (targetId) {
    if (!/^\d{15,25}$/.test(targetId)) throw userError('Pick a valid user.');
    if (targetId === client.user.id) throw userError('You cannot target Deadline.');
    if (targetId === channel.guild.ownerId && action !== 'permit') {
      throw userError('You cannot target the server owner.');
    }
  }

  switch (action) {
    case 'lock': rec.locked = true; await syncOverwrites(channel, rec); break;
    case 'unlock': rec.locked = false; await syncOverwrites(channel, rec); break;
    case 'hide': rec.hidden = true; await syncOverwrites(channel, rec); break;
    case 'unhide': rec.hidden = false; await syncOverwrites(channel, rec); break;
    case 'kick': {
      const target = channel.members.get(targetId);
      if (!target) throw userError('That user is not in your VC.');
      if (target.id === rec.ownerId) throw userError('You cannot kick the owner.');
      await target.voice.disconnect('Kicked by VC owner');
      break;
    }
    case 'ban': {
      if (targetId === rec.ownerId) throw userError('You cannot ban the owner.');
      if (rec.banned.length >= cfg.banListCap && !rec.banned.includes(targetId)) {
        throw userError(`Ban list full (${cfg.banListCap}). Unban someone first.`);
      }
      if (!rec.banned.includes(targetId)) rec.banned.push(targetId);
      rec.permitted = rec.permitted.filter((id) => id !== targetId);
      await syncOverwrites(channel, rec);
      const target = channel.members.get(targetId);
      if (target) await target.voice.disconnect('Banned from VC by owner').catch(() => {});
      break;
    }
    case 'unban':
      rec.banned = rec.banned.filter((id) => id !== targetId);
      await channel.permissionOverwrites.delete(targetId).catch(() => {});
      await syncOverwrites(channel, rec);
      break;
    case 'permit': {
      if (rec.permitted.length >= cfg.permitListCap && !rec.permitted.includes(targetId)) {
        throw userError(`Permit list full (${cfg.permitListCap}).`);
      }
      rec.banned = rec.banned.filter((id) => id !== targetId);
      if (!rec.permitted.includes(targetId)) rec.permitted.push(targetId);
      await syncOverwrites(channel, rec);
      break;
    }
    case 'transfer': {
      if (targetId === rec.ownerId) throw userError('That user already owns this VC.');
      if (!channel.members.has(targetId)) throw userError('New owner must be in the VC.');
      const oldOwner = rec.ownerId;
      rec.ownerId = targetId;
      rec.banned = rec.banned.filter((id) => id !== targetId);
      if (!rec.permitted.includes(oldOwner)) rec.permitted.push(oldOwner);
      await channel.permissionOverwrites.edit(oldOwner, { ManageChannels: null, MoveMembers: null }).catch(() => {});
      await syncOverwrites(channel, rec);
      break;
    }
    case 'rename': {
      const name = String(arg || '').trim().slice(0, 90);
      if (!name) throw userError('Give a name: \`/vc rename <name>\`');
      await channel.setName(name);
      rec.lastRenameAt = Date.now();
      break;
    }
    case 'status': {
      const status = String(arg || '').slice(0, 100) || null;
      if (typeof channel.setStatus === 'function') await channel.setStatus(status);
      else await client.rest.put(`/channels/${channel.id}/voice-status`, { body: { status } });
      break;
    }
    case 'bitrate': {
      const kbps = Math.min(384, Math.max(8, Number(arg) || cfg.defaultBitrateKbps),
        Math.floor((channel.guild.maximumBitrate || 96000) / 1000));
      await channel.setBitrate(kbps * 1000);
      break;
    }
    case 'limit': {
      const limit = Math.min(99, Math.max(0, Number(arg) || 0));
      await channel.setUserLimit(limit);
      break;
    }
    default:
      throw userError(`Unknown VC action: ${action}`);
  }
  if (cdSeconds) armCooldown(`${channel.id}:${action}`, cdSeconds);
  db.save();
  return `**${action}** applied to **${channel.name}**.`;
}

// ---- Empty-VC grace timers + owner-left claim notices ----
const deleteTimers = new Map();
function scheduleDelete(channel, cfg) {
  cancelDelete(channel.id);
  const delay = Math.max(0, cfg.emptyDeleteDelaySec) * 1000;
  const t = setTimeout(async () => {
    deleteTimers.delete(channel.id);
    const rec = record(channel.id);
    if (!rec) return;
    const fresh = await channel.guild.channels.fetch(channel.id).catch(() => null);
    if (fresh && fresh.members.size === 0) {
      delete db.data.tempVcs[channel.id];
      db.save();
      await fresh.delete('Temporary VC empty').catch(() => {});
    }
  }, delay);
  t.unref?.();
  deleteTimers.set(channel.id, t);
}
function cancelDelete(channelId) {
  const t = deleteTimers.get(channelId);
  if (t) { clearTimeout(t); deleteTimers.delete(channelId); }
}

async function onVoiceStateUpdate(oldState, newState) {
  const guild = newState.guild;
  const cfg = db.guild(guild.id);
  const jtcId = cfg.jtcChannelId || process.env.JTC_CHANNEL_ID;

  if (newState.channelId) cancelDelete(newState.channelId);

  // Ban enforcement.
  if (newState.channelId && newState.member && !newState.member.user.bot) {
    const rec = record(newState.channelId);
    if (rec && rec.banned.includes(newState.id) && rec.ownerId !== newState.id) {
      await newState.disconnect('Banned from this VC').catch(() => {});
      return;
    }
  }

  // Join-to-create.
  if (jtcId && newState.channelId === jtcId && newState.member && !newState.member.user.bot
      && oldState.channelId !== jtcId) {
    const member = newState.member;
    const guildVcs = Object.values(db.data.tempVcs).filter((r) => r.guildId === guild.id).length;
    const cdLeft = cooldownRemaining(`create:${member.id}`, 0);
    const me = guild.members.me;
    const canManage = me?.permissions.has([PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers]);
    if (!canManage) {
      console.error('[jtc] missing ManageChannels/MoveMembers permission');
    } else if (guildVcs >= cfg.maxTempVcs) {
      await member.send(`${eText('warning')} **${guild.name}** hit the custom VC cap (${cfg.maxTempVcs}). Try again in a bit.`).catch(() => {});
      await member.voice.disconnect('VC cap reached').catch(() => {});
    } else if (cdLeft) {
      await member.voice.disconnect('Create cooldown').catch(() => {});
    } else {
      armCooldown(`create:${member.id}`, cfg.createCooldownSec);
      createCooldowns.set(member.id, Date.now());
      const categoryId = cfg.jtcCategoryId || cfg.categoryId || process.env.JTC_CATEGORY_ID
        || newState.channel?.parentId || undefined;
      try {
        const seq = Object.values(db.data.tempVcs).filter(r=>r.guildId===guild.id).length + 1;
        const name = renderVcName(cfg.vcNameTemplate, member, seq);
        const channel = await guild.channels.create({
          name,
          type: ChannelType.GuildVoice,
          parent: categoryId,
          userLimit: cfg.defaultUserLimit || 0,
          bitrate: Math.min(384, Math.max(8, cfg.defaultBitrateKbps),
            Math.floor((guild.maximumBitrate || 96000) / 1000)) * 1000,
          permissionOverwrites: [
            { id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers] },
            { id: member.id, allow: [PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers] },
          ],
          reason: `Deadline temp VC for ${member.user.tag}`,
        });
        db.data.tempVcs[channel.id] = {
          guildId: guild.id, ownerId: member.id, createdAt: Date.now(),
          locked: false, hidden: false, banned: [], permitted: [], lastRenameAt: 0,
        };
        db.save();
        if (cfg.inheritCategoryPermissions !== false && channel.parent) {
          await channel.lockPermissions().catch(()=>{});
          await syncOverwrites(channel, db.data.tempVcs[channel.id]).catch(()=>{});
        }
        const moved = await member.voice.setChannel(channel).then(() => true).catch(() => false);
        if (!moved) {
          // User disconnected / move denied: don't leave an orphan empty VC
          // (and don't burn their create cooldown on our failure).
          cooldowns.delete(`create:${member.id}`);
          scheduleDelete(channel, cfg);
        }
        await channel.send(panelPayload(channel, db.data.tempVcs[channel.id])).catch(() => {});
      } catch (err) {
        cooldowns.delete(`create:${member.id}`);
        console.error('[jtc] create failed:', err.message);
      }
    }
  }

  // Owner left but people remain → claim notice (+ optional auto-transfer).
  if (oldState.channelId && oldState.channelId !== newState.channelId) {
    const rec = record(oldState.channelId);
    const channel = oldState.channel;
    if (rec && channel && channel.members.size > 0 && rec.ownerId === oldState.id
        && !channel.members.has(rec.ownerId)) {
      const claimNote = () => channel.send(panels.vcInterfacePanel(channel, rec)).catch(() => {});
      if (cfg.autoTransferMinutes > 0) {
        const t = setTimeout(async () => {
          const r = record(channel.id);
          const fresh = await guild.channels.fetch(channel.id).catch(() => null);
          if (r && fresh && fresh.members.size > 0 && !fresh.members.has(r.ownerId)) {
            const next = [...fresh.members.values()].find((m) => !m.user.bot);
            if (next) {
              r.ownerId = next.id;
              await syncOverwrites(fresh, r);
              db.save();
              await fresh.send(`${eText('transfer')} VC ownership auto-transferred to <@${next.id}> (owner left).`).catch(() => {});
            }
          }
        }, cfg.autoTransferMinutes * 60000);
        t.unref?.();
      }
      await channel.send(`${eText('transfer')} The VC owner left. Anyone inside can claim it with \`/vc claim\` (or \`+vc claim\`).`).catch(() => {});
      await claimNote();
    }
    // Empty temp VC cleanup (grace period, cancelled on rejoin).
    if (rec && channel && channel.members.size === 0) scheduleDelete(channel, cfg);
  }
}

module.exports = {
  record, controlledVc, panelPayload, vcAction, onVoiceStateUpdate,
  isAdmin, syncOverwrites, cooldownRemaining, armCooldown, renderVcName, reconcileTempVcs, scheduleDelete, cancelDelete,
};
