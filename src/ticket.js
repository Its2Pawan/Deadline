'use strict';
/**
 * Ticket system — Components V2 panels (same pattern as panels.js).
 *
 * Config lives at db.guild(guildId).ticket:
 *   { categoryId, panelChannelId, logChannelId, counter }
 * Open tickets are registered in db.data.tickets:
 *   channelId -> { guildId, userId, claimedBy, openedAt, number }
 * The channel topic mirrors owner/claim as a fallback, so a ticket
 * still closes/claims correctly if the registry entry is ever lost.
 *
 * Button customIds (route these in index.js):
 *   ticket:open · ticket:claim · ticket:close
 * open/close/claim also work from slash commands — each function
 * acknowledges and replies to the interaction itself.
 *
 * Staff = Administrator / Manage Messages / Manage Channels. There is
 * no staff-role config, so roles holding Manage Messages are granted
 * view access on each ticket/log channel at creation time.
 */
const { AttachmentBuilder, ChannelType, PermissionFlagsBits } = require('discord.js');
const db = require('./db');
const { e } = require('./emojis');
const { panel, ephemeral, btn, row, ok, err, ButtonStyle, THEME } = require('./components');
const { replyOrEdit, deferEphemeral } = require('./interactions');
const { userError } = require('./errors');

const CATEGORY_NAME = '🎫 Tickets';
const LOG_NAME = '🎫・ticket-logs';
const CLOSE_DELAY_MS = 5000;
const TRANSCRIPT_CAP = 1000; // messages, newest kept
const closing = new Set(); // channelIds with a close already scheduled

/** Ticket config with shape guaranteed (old data.json may hold a partial). */
function ticketCfg(guildId) {
  const cfg = db.guild(guildId);
  cfg.ticket = {
    categoryId: null, panelChannelId: null, logChannelId: null, counter: 0,
    ...(cfg.ticket && typeof cfg.ticket === 'object' ? cfg.ticket : {}),
  };
  const n = Math.floor(Number(cfg.ticket.counter));
  cfg.ticket.counter = Number.isFinite(n) && n > 0 ? n : 0;
  if (!db.data.tickets || typeof db.data.tickets !== 'object') db.data.tickets = {};
  return cfg.ticket;
}

const pad = (n) => String(n).padStart(4, '0');
const topicFor = (number, ownerId, claimedBy) =>
  `Deadline ticket #${pad(number)} · owner:${ownerId} · claimed:${claimedBy || '-'}`;

function parseTopic(topic) {
  const m = /ticket #(\d+).*owner:(\d+).*claimed:(\d+|-)/.exec(topic || '');
  return m ? { number: Number(m[1]), userId: m[2], claimedBy: m[3] === '-' ? null : m[3] } : null;
}

/** Registry record for a channel, rebuilt from the topic if missing. */
function ticketRecord(channel) {
  if (!channel?.guild) return null;
  ticketCfg(channel.guild.id); // ensures db.data.tickets exists
  const rec = db.data.tickets[channel.id];
  if (rec && rec.guildId === channel.guild.id) return rec;
  const fromTopic = parseTopic(channel.topic);
  if (!fromTopic) return null;
  const rebuilt = {
    guildId: channel.guild.id, userId: fromTopic.userId,
    claimedBy: fromTopic.claimedBy, openedAt: channel.createdTimestamp || Date.now(),
    number: fromTopic.number,
  };
  db.data.tickets[channel.id] = rebuilt;
  db.save();
  return rebuilt;
}

function isStaff(interaction) {
  const perms = interaction.memberPermissions || interaction.member?.permissions;
  return Boolean(perms?.has?.([
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ManageChannels,
  ]));
}

/** Roles (besides @everyone) that look like staff, highest first, capped. */
function staffRoles(guild) {
  return [...guild.roles.cache.values()]
    .filter((r) => r.id !== guild.roles.everyone.id
      && r.permissions.has(PermissionFlagsBits.ManageMessages))
    .sort((a, b) => b.position - a.position)
    .slice(0, 20);
}

const staffOverwrites = (guild, allow) =>
  staffRoles(guild).map((r) => ({ id: r.id, allow }));

// ---------------- Panels ----------------
function ticketPanelPayload(guild) {
  const body = [
    'Need help from the staff team? Open a private ticket below.',
    '',
    '🎫 **Open Ticket** — creates a private channel only you and staff can see.',
    '🙋 A staff member will **claim** your ticket and help you there.',
    '🔒 When it is resolved, close it — a transcript is saved to the ticket logs.',
    '',
    '-# One open ticket per person. Please describe your issue in the ticket.',
  ].join('\n');
  return {
    ...panel('🎫 Support Tickets', body, [
      row(btn('ticket:open', 'Open Ticket', ButtonStyle.Success, '🎫')),
    ], {
      accent: THEME.vc,
      banner: process.env.PANEL_BANNER_URL || undefined,
      thumbnail: guild?.iconURL?.() || undefined,
      footer: 'Deadline · private support tickets',
    }),
    allowedMentions: { parse: [] },
  };
}

function ticketWelcomePayload(rec) {
  const claimed = Boolean(rec.claimedBy);
  const body = [
    `Welcome <@${rec.userId}> — ticket **#${pad(rec.number || 0)}** is open.`,
    '',
    claimed
      ? `🙋 Claimed by <@${rec.claimedBy}>. They will help you here.`
      : '🙋 Staff: hit **Claim** to take this ticket.',
    'Describe your issue with as much detail as you can — screenshots help.',
    '',
    '🔒 **Close** when resolved. A transcript is saved to the ticket logs.',
  ].join('\n');
  return {
    ...panel(`🎫 Ticket #${pad(rec.number || 0)}`, body, [
      row(btn('ticket:claim', claimed ? 'Claimed' : 'Claim Ticket',
            ButtonStyle.Primary, e('claim'), claimed),
          btn('ticket:close', 'Close Ticket', ButtonStyle.Danger, e('lock'))),
    ], { accent: THEME.vc, footer: 'Only you and staff can see this channel' }),
    allowedMentions: { users: [rec.userId, rec.claimedBy].filter(Boolean) },
  };
}

// ---------------- Setup ----------------
/**
 * Create/reuse the ticket category + staff-only log channel, remember
 * `channel` as the panel channel and post the ticket panel there.
 * Idempotent for channels; the panel is (re)posted on every call.
 * Returns { ticket, category, logChannel, panelChannel, panelMessage }.
 */
async function setupTicket(guild, channel) {
  if (!guild) throw userError('Tickets can only be set up inside a server.');
  if (!channel?.isTextBased?.() || channel.guildId !== guild.id) {
    throw userError('Pick a text channel in this server for the ticket panel.');
  }
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw userError('I need **Manage Channels** to set up tickets. Grant it and retry.');
  }
  const cfg = ticketCfg(guild.id);
  const everyone = guild.roles.everyone.id;
  const botAllow = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageMessages];

  let category = cfg.categoryId
    ? await guild.channels.fetch(cfg.categoryId).catch(() => null) : null;
  if (category?.type !== ChannelType.GuildCategory) {
    category = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildCategory && c.name === CATEGORY_NAME) || null;
  }
  if (!category) {
    category = await guild.channels.create({
      name: CATEGORY_NAME, type: ChannelType.GuildCategory,
      permissionOverwrites: [
        { id: everyone, deny: [PermissionFlagsBits.ViewChannel] },
        { id: me.id, allow: botAllow },
        ...staffOverwrites(guild, [PermissionFlagsBits.ViewChannel]),
      ],
      reason: 'Deadline ticket setup',
    });
  }
  cfg.categoryId = category.id;

  let logChannel = cfg.logChannelId
    ? await guild.channels.fetch(cfg.logChannelId).catch(() => null) : null;
  if (!logChannel?.isTextBased?.()) {
    logChannel = guild.channels.cache.find(
      (c) => c.parentId === category.id && c.name === LOG_NAME) || null;
  }
  if (!logChannel) {
    logChannel = await guild.channels.create({
      name: LOG_NAME, type: ChannelType.GuildText, parent: category.id,
      topic: 'Closed-ticket transcripts land here.',
      permissionOverwrites: [
        { id: everyone, deny: [PermissionFlagsBits.ViewChannel] },
        { id: me.id, allow: botAllow },
        ...staffOverwrites(guild, [PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.ReadMessageHistory]),
      ],
      reason: 'Deadline ticket setup',
    });
  }
  cfg.logChannelId = logChannel.id;
  cfg.panelChannelId = channel.id;
  db.save(); // config survives even if posting the panel below fails

  const panelMessage = await channel.send(ticketPanelPayload(guild)).catch((sendErr) => {
    throw userError(`Ticket channels are ready, but I could not post the panel in `
      + `<#${channel.id}> (${sendErr.message}). Check my permissions there and re-run setup.`);
  });
  return { ticket: cfg, category, logChannel, panelChannel: channel, panelMessage };
}

// ---------------- Open ----------------
async function openTicket(interaction) {
  const guild = interaction.guild;
  if (!guild) {
    await replyOrEdit(interaction, err('Tickets can only be opened inside a server.'));
    return null;
  }
  const cfg = ticketCfg(guild.id);
  if (!cfg.categoryId) {
    await replyOrEdit(interaction,
      err('Tickets are not set up yet — an admin needs to run ticket setup first.'));
    return null;
  }
  await deferEphemeral(interaction);

  const category = await guild.channels.fetch(cfg.categoryId).catch(() => null);
  if (category?.type !== ChannelType.GuildCategory) {
    await replyOrEdit(interaction,
      err('The ticket category is missing — an admin needs to re-run ticket setup.'));
    return null;
  }
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    await replyOrEdit(interaction, err('I need **Manage Channels** to open tickets.'));
    return null;
  }

  // One open ticket per user; prune registry entries whose channel is gone.
  for (const [channelId, rec] of Object.entries(db.data.tickets)) {
    if (rec.guildId !== guild.id || rec.userId !== interaction.user.id) continue;
    const existing = guild.channels.cache.get(channelId)
      || await guild.channels.fetch(channelId).catch(() => null);
    if (existing) {
      await replyOrEdit(interaction,
        err(`You already have an open ticket: <#${existing.id}>`));
      return null;
    }
    delete db.data.tickets[channelId];
  }

  cfg.counter += 1;
  const number = cfg.counter;
  const slug = interaction.user.username.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'user';
  const me = guild.members.me;
  const channel = await guild.channels.create({
    name: `ticket-${pad(number)}-${slug}`,
    type: ChannelType.GuildText,
    parent: category.id,
    topic: topicFor(number, interaction.user.id, null),
    permissionOverwrites: [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
      { id: me.id, allow: [PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] },
      ...staffOverwrites(guild, [PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]),
    ],
    reason: `Deadline ticket #${pad(number)} for ${interaction.user.tag}`,
  });

  const rec = {
    guildId: guild.id, userId: interaction.user.id, claimedBy: null,
    openedAt: Date.now(), number,
  };
  db.data.tickets[channel.id] = rec;
  db.save();

  const welcome = await channel.send(ticketWelcomePayload(rec)).catch(() => null);
  if (welcome) await welcome.pin().catch(() => {});
  await replyOrEdit(interaction,
    ok(`🎫 Ticket **#${pad(number)}** opened: <#${channel.id}>`));
  return channel;
}

// ---------------- Claim ----------------
async function claimTicket(interaction) {
  const channel = interaction.channel;
  const rec = channel ? ticketRecord(channel) : null;
  if (!rec) {
    await replyOrEdit(interaction, err('This is not a ticket channel.'));
    return null;
  }
  if (!isStaff(interaction)) {
    await replyOrEdit(interaction, err('Only staff can claim tickets.'));
    return null;
  }
  if (rec.claimedBy === interaction.user.id) {
    await replyOrEdit(interaction, err('You have already claimed this ticket.'));
    return null;
  }
  if (rec.claimedBy) {
    await replyOrEdit(interaction, err(`Already claimed by <@${rec.claimedBy}>.`));
    return null;
  }

  rec.claimedBy = interaction.user.id;
  db.save();
  // Topic is only the fallback record; topic edits are rate-limited, so
  // a failure here must not fail the claim (registry already saved).
  channel.setTopic(topicFor(rec.number || 0, rec.userId, rec.claimedBy)).catch(() => {});

  if (interaction.isButton?.()) {
    // Refresh the welcome panel so Claim disables itself, confirm privately.
    let updated = true;
    await interaction.update(ticketWelcomePayload(rec)).catch(async () => {
      updated = false;
      await replyOrEdit(interaction, ok(`🙋 You claimed ticket **#${pad(rec.number || 0)}**.`));
    });
    if (updated) {
      await interaction.followUp(
        ephemeral('🙋 Claimed', `You claimed ticket **#${pad(rec.number || 0)}**.`,
          [], { accent: THEME.leaf })).catch(() => {});
    }
  } else {
    await replyOrEdit(interaction, ok(`🙋 You claimed ticket **#${pad(rec.number || 0)}**.`));
    await channel.send({
      ...panel('🙋 Ticket Claimed',
        `<@${interaction.user.id}> claimed this ticket and will help <@${rec.userId}> here.`,
        [], { accent: THEME.leaf }),
      allowedMentions: { users: [rec.userId] },
    }).catch(() => {});
  }
  return rec;
}

// ---------------- Close + transcript ----------------
async function buildTranscript(channel, rec, closedById) {
  const fetched = [];
  let before;
  while (fetched.length < TRANSCRIPT_CAP) {
    const batch = await channel.messages
      .fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch?.size) break;
    fetched.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  const messages = fetched.slice(0, TRANSCRIPT_CAP).reverse(); // chronological
  const lines = [
    `Ticket #${pad(rec.number || 0)} transcript — ${channel.guild.name}`,
    `Channel: #${channel.name} (${channel.id})`,
    `Opened by: ${rec.userId} at ${new Date(rec.openedAt || channel.createdTimestamp).toISOString()}`,
    `Claimed by: ${rec.claimedBy || 'nobody'}`,
    `Closed by: ${closedById} at ${new Date().toISOString()}`,
    `Messages: ${messages.length}${fetched.length >= TRANSCRIPT_CAP ? ` (capped at ${TRANSCRIPT_CAP})` : ''}`,
    '-'.repeat(60),
  ];
  for (const m of messages) {
    const at = new Date(m.createdTimestamp).toISOString();
    const parts = [];
    if (m.content) parts.push(m.content);
    for (const a of m.attachments.values()) parts.push(`[attachment: ${a.url}]`);
    if (m.embeds.length) parts.push(`[${m.embeds.length} embed(s)]`);
    if (!parts.length && m.components.length) parts.push('[panel/components message]');
    lines.push(`[${at}] ${m.author.tag} (${m.author.id}): ${parts.join(' ') || '[empty]'}`);
  }
  return lines.join('\n');
}

async function closeTicket(interaction) {
  const channel = interaction.channel;
  const rec = channel ? ticketRecord(channel) : null;
  if (!rec) {
    await replyOrEdit(interaction, err('This is not a ticket channel.'));
    return false;
  }
  if (rec.userId !== interaction.user.id && !isStaff(interaction)) {
    await replyOrEdit(interaction, err('Only the ticket owner or staff can close this ticket.'));
    return false;
  }
  if (closing.has(channel.id)) {
    await replyOrEdit(interaction, err('This ticket is already closing.'));
    return false;
  }
  closing.add(channel.id);
  try {
    await deferEphemeral(interaction);
    const cfg = ticketCfg(channel.guild.id);
    const transcript = await buildTranscript(channel, rec, interaction.user.id);
    const file = new AttachmentBuilder(Buffer.from(transcript, 'utf8'),
      { name: `transcript-ticket-${pad(rec.number || 0)}.txt` });
    const summary = `🎫 Ticket **#${pad(rec.number || 0)}** closed — `
      + `opened by <@${rec.userId}>, claimed by `
      + `${rec.claimedBy ? `<@${rec.claimedBy}>` : 'nobody'}, `
      + `closed by <@${interaction.user.id}>. Transcript attached.`;

    let logged = false;
    if (cfg.logChannelId) {
      const logChannel = await channel.guild.channels
        .fetch(cfg.logChannelId).catch(() => null);
      if (!logChannel?.isTextBased?.()) {
        // Keep the ticket open rather than lose the transcript.
        await replyOrEdit(interaction, err('The ticket log channel is missing, so I did '
          + 'not close this ticket (transcript would be lost). An admin should re-run ticket setup.'));
        closing.delete(channel.id);
        return false;
      }
      await logChannel.send({ content: summary, files: [file], allowedMentions: { parse: [] } });
      logged = true;
    } else {
      // No log configured: DM the transcript to the owner as a fallback.
      const owner = await interaction.client.users.fetch(rec.userId).catch(() => null);
      if (owner) {
        await owner.send({ content: summary, files: [file], allowedMentions: { parse: [] } })
          .then(() => { logged = true; }).catch(() => {});
      }
    }

    await channel.send({
      ...panel('🔒 Ticket Closing',
        `Closed by <@${interaction.user.id}>. This channel deletes in `
        + `${CLOSE_DELAY_MS / 1000} seconds.`
        + (logged ? ' Transcript saved.' : ' ⚠️ No log channel configured — transcript not saved.'),
        [], { accent: THEME.danger }),
      allowedMentions: { parse: [] },
    }).catch(() => {});
    await replyOrEdit(interaction, ok(`🔒 Ticket **#${pad(rec.number || 0)}** closing — `
      + (logged ? 'transcript saved.' : '⚠️ transcript not saved (no log channel).')));

    const timer = setTimeout(async () => {
      await channel.delete(`Deadline ticket #${pad(rec.number || 0)} closed`)
        .catch(() => {});
      delete db.data.tickets[channel.id];
      db.save();
      closing.delete(channel.id);
    }, CLOSE_DELAY_MS);
    timer.unref?.();
    return true;
  } catch (closeErr) {
    closing.delete(channel.id);
    throw closeErr;
  }
}

module.exports = { ticketPanelPayload, openTicket, closeTicket, claimTicket, setupTicket };
