'use strict';
/**
 * Setup wizard — one command builds the whole Deadline infra:
 *     Custom VCs (category)
 *   ├─  interface   (read-only, VC control panel posted)
 *   ├─  drag        (drag panel posted)
 *   ├─  unmute      (appeal panel posted)
 *   ├─  appeal-review (staff only)
 *   └─  Create VC   (join-to-create voice)
 * Idempotent: stored channel IDs / same-name channels are reused,
 * panels are re-posted only when the channel is new or `forcePanels`.
 */
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const db = require('./db');
const panels = require('./panels');
const { syncEmojis, eText } = require('./emojis');
const { userError } = require('./errors');
const automod = require('./automod');

async function findOrCreate(guild, { id, name, type, parent, overwrites, topic }) {
  if (id) {
    const byId = await guild.channels.fetch(id).catch(() => null);
    if (byId) return { channel: byId, created: false };
  }
  const byName = guild.channels.cache.find(
    (c) => c.name === name && c.type === type && (!parent || c.parentId === parent));
  if (byName) return { channel: byName, created: false };
  const channel = await guild.channels.create({
    name, type, parent, topic, permissionOverwrites: overwrites,
    reason: 'Deadline setup wizard',
  });
  return { channel, created: true };
}

async function runWizard(client, guild, { forcePanels = false } = {}) {
  const me = guild.members.me;
  const needed = [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers,
    PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ModerateMembers];
  const missing = needed.filter((p) => !me.permissions.has(p));
  if (missing.length) {
    throw userError('I need **Manage Channels, Move Members, Manage Roles, Moderate Members** to run setup. '
      + 'Move my role up and grant those, then retry \`/setup wizard\`.');
  }

  // Custom emojis first so freshly posted panels already use them.
  const emojiResult = await syncEmojis(client).catch((e) => ({ failed: [{ name: '*', error: e.message }] }));

  const cfg = db.guild(guild.id);
  const everyone = guild.roles.everyone.id;
  const notes = [];

  const cat = await findOrCreate(guild, {
    id: cfg.categoryId, name: 'Custom VCs', type: ChannelType.GuildCategory,
  });
  cfg.categoryId = cat.channel.id;
  cfg.jtcCategoryId = cat.channel.id;

  const readOnly = [
    { id: everyone, allow: [PermissionFlagsBits.ViewChannel], deny: [PermissionFlagsBits.SendMessages] },
    { id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages] },
  ];
  const open = [
    { id: everyone, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
    { id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages] },
  ];
  const staffOnly = [
    { id: everyone, deny: [PermissionFlagsBits.ViewChannel] },
    { id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
  ];

  const iface = await findOrCreate(guild, {
    id: cfg.interfaceChannelId, name: 'interface', type: ChannelType.GuildText,
    parent: cat.channel.id, overwrites: readOnly,
    topic: 'Voice Channel Control Panel — join your custom VC, then tap a tile.',
  });
  cfg.interfaceChannelId = iface.channel.id;
  if (iface.created || forcePanels) await iface.channel.send(panels.vcInterfacePanel(null, null)).catch(() => {});

  const drag = await findOrCreate(guild, {
    id: cfg.dragChannelId, name: 'drag', type: ChannelType.GuildText,
    parent: cat.channel.id, overwrites: open,
    topic: 'Use /dragme @user to request entry into a custom VC.',
  });
  cfg.dragChannelId = drag.channel.id;
  if (drag.created || forcePanels) await drag.channel.send(panels.dragPanel()).catch(() => {});

  const unmute = await findOrCreate(guild, {
    id: cfg.unmuteChannelId, name: 'unmute', type: ChannelType.GuildText,
    parent: cat.channel.id, overwrites: open,
    topic: 'Voice mute assistance — reason, appeal, claim unmute.',
  });
  cfg.unmuteChannelId = unmute.channel.id;
  if (unmute.created || forcePanels) await unmute.channel.send(panels.appealPanel()).catch(() => {});

  const review = await findOrCreate(guild, {
    id: cfg.appealChannelId, name: 'appeal-review', type: ChannelType.GuildText,
    parent: cat.channel.id, overwrites: staffOnly,
    topic: 'Staff only — voice mute appeals land here.',
  });
  cfg.appealChannelId = review.channel.id;

  const jtc = await findOrCreate(guild, {
    id: cfg.jtcChannelId, name: 'Create VC', type: ChannelType.GuildVoice,
    parent: cat.channel.id,
  });
  cfg.jtcChannelId = jtc.channel.id;
  cfg.panelChannelId = iface.channel.id;
  db.save();

  const createdCount = [cat, iface, drag, unmute, review, jtc].filter((x) => x.created).length;
  notes.push(createdCount
    ? `${eText('success')} Created ${createdCount} channel(s), reused ${6 - createdCount}. Panels posted in interface / drag / unmute.`
    : `${eText('success')} Everything already existed — config re-linked, nothing duplicated.`);
  if (emojiResult.uploaded || emojiResult.reused) {
    notes.push(`${eText('palette')} Custom emojis: ${emojiResult.uploaded} uploaded, ${emojiResult.reused} reused`
      + (emojiResult.failed?.length ? `, ${emojiResult.failed.length} failed (no unicode fallback)` : '') + '.');
  } else if (emojiResult.skipped) {
    notes.push(`${eText('palette')} Custom emojis skipped (EMOJI_AUTO_UPLOAD=false) — no unicode fallback.`);
  }
  const native = await automod.ensureNativeRules(guild, cfg).catch(() => null);
  if (native) {
    notes.push(`${eText('automod')} Native AutoMod rules: ${native.created} created, ${native.reused} already there`
      + (native.failed.length ? `, ${native.failed.length} failed (permission/limit)` : '') + '.');
  }
  notes.push(`Next: join **${eText('join')} Create VC** to test, then \`/setup config\` to tune name/limit/cooldowns.`);
  return { cfg, notes, emojiResult };
}

module.exports = { runWizard };
