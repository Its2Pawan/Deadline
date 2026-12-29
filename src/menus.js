'use strict';
/**
 * Admin menu — Components V2 container + StringSelectMenu navigation.
 * One ephemeral payload, four sub-panels (setup / automod / antinuke /
 * ticket) swapped in place via interaction.update(), so admins never
 * spam the channel with panel messages.
 *
 * cfg.automod / cfg.antinuke / cfg.ticket are optional: until those
 * features land in db.guildDefaults() the panels render "not configured"
 * instead of crashing, and light up automatically once the keys exist.
 */
const { PermissionFlagsBits } = require('discord.js');
const db = require('./db');
const { ephemeral, err, selectRow, THEME } = require('./components');
const { updateOrEdit } = require('./interactions');
const { e, eText } = require('./emojis');

const MENU_ID = 'admin:menu';

// Built per-render so select options carry the uploaded application
// emojis (e() is empty until startup sync finishes — never unicode).
const pages = () => [
  { value: 'home', label: 'Overview', emoji: e('home'), description: 'Status of every admin system' },
  { value: 'setup', label: 'Setup', emoji: e('setup'), description: 'Channels, VC defaults, wizard' },
  { value: 'automod', label: 'AutoMod', emoji: e('automod'), description: 'Spam, links, invites, caps, mentions' },
  { value: 'antinuke', label: 'Anti-Nuke', emoji: e('shield'), description: 'Mass ban/kick/channel-delete protection' },
  { value: 'ticket', label: 'Tickets', emoji: e('ticket'), description: 'Support ticket panel & transcripts' },
  { value: 'autorole', label: 'Autorole', emoji: e('role'), description: 'Role for new members on join' },
  { value: 'levels', label: 'Levels', emoji: e('bolt'), description: 'XP, rank, role rewards' },
  { value: 'invites', label: 'Invite Tracker', emoji: e('link'), description: 'Who invited whom, fake/left counts' },
];

const ch = (id) => (id ? `<#${id}>` : '— not set');
const role = (id) => (id ? `<@&${id}>` : '— not set');
const onOff = (v) => (v ? `${eText('success')} on` : `${eText('error')} off`);
const configured = (obj) => (obj && typeof obj === 'object' ? onOff(obj.enabled) : `${eText('warning')} not configured`);

// ---------------- Sub-panel bodies ----------------
function homeBody(cfg) {
  return [
    `${eText('setup')} **Setup:** ${cfg.jtcChannelId ? `${eText('success')} ready` : `${eText('warning')} run \`/setup wizard\``}`,
    `${eText('automod')} **AutoMod:** ${configured(cfg.automod)}`,
    `${eText('shield')} **Anti-Nuke:** ${configured(cfg.antinuke)}`,
    `${eText('ticket')} **Tickets:** ${configured(cfg.ticket)}`,
    `${eText('role')} **Autorole:** ${cfg.autorole?.roleId ? onOff(true) : onOff(false)}`,
    `${eText('bolt')} **Levels:** ${configured(cfg.levels)} · ${eText('link')} **Invite tracker:** ${configured(cfg.invites)}`,
    `${eText('banlist')} **Log channel:** ${ch(cfg.logChannelId)}`,
    '',
    'Pick a system below to view its settings.',
  ].join('\n');
}

function setupBody(cfg) {
  return [
    `${eText('folder')} **Category:** ${ch(cfg.categoryId)}`,
    `${eText('join')} **Join-to-create:** ${ch(cfg.jtcChannelId)}`,
    `${eText('panel')} **Interface:** ${ch(cfg.interfaceChannelId)} · ${eText('drag')} **Drag:** ${ch(cfg.dragChannelId)} · ${eText('muted')} **Unmute:** ${ch(cfg.unmuteChannelId)}`,
    `${eText('mail')} **Appeal review:** ${ch(cfg.appealChannelId)} · ${eText('leaf')} **Drops:** ${cfg.dropChannelId ? ch(cfg.dropChannelId) : 'any channel'}`,
    `${eText('banlist')} **Logs:** ${ch(cfg.logChannelId)}`,
    '',
    `**VC name:** \`${cfg.vcNameTemplate}\` · **Default limit:** ${cfg.defaultUserLimit || '∞'} · **Bitrate:** ${cfg.defaultBitrateKbps}kbps`,
    `**Max temp VCs:** ${cfg.maxTempVcs} · **Rename cooldown:** ${cfg.renameCooldownSec}s · **Create cooldown:** ${cfg.createCooldownSec}s`,
    '',
    'Change with \`/setup wizard\`, \`/setup config\`, \`/setup logs #channel\`.',
  ].join('\n');
}

function automodBody(cfg) {
  const a = cfg.automod;
  if (!a || typeof a !== 'object') {
    return `${eText('warning')} **AutoMod is not configured yet** for this server.\n\n`
      + 'Once enabled it can filter spam, links, Discord invites, '
      + 'excessive caps and mass mentions, and log every action.';
  }
  return [
    `**Status:** ${onOff(a.enabled)}`,
    `${eText('denydrag')} **Anti-spam:** ${onOff(a.antiSpam)} · ${eText('link')} **Anti-link:** ${onOff(a.antiLink)} · ${eText('mail')} **Anti-invite:** ${onOff(a.antiInvite)}`,
    `${eText('caps')} **Anti-caps:** ${onOff(a.antiCaps)}${a.capsPercent ? ` (>${a.capsPercent}%)` : ''}`
      + ` · ${eText('announce')} **Max mentions:** ${a.maxMentions ?? '—'}`,
    `${eText('banlist')} **Log channel:** ${ch(a.logChannelId || cfg.logChannelId)}`,
    `${eText('timeout')} **@everyone/@here ping:** 1 min timeout (owner/admin exempt)`,
    `${eText('bolt')} **Auto-reactions:** ${Object.keys(cfg.autoReact?.users || {}).length} user(s) — \`+autoreact list\``, 
    ...(Array.isArray(a.whitelistChannelIds) && a.whitelistChannelIds.length
      ? [`${eText('success')} **Whitelisted channels:** ${a.whitelistChannelIds.map(ch).join(' ')}`] : []),
  ].join('\n');
}

function antinukeBody(cfg) {
  const n = cfg.antinuke;
  if (!n || typeof n !== 'object') {
    return `${eText('warning')} **Anti-Nuke is not configured yet** for this server.\n\n`
      + 'Once enabled it watches for mass bans/kicks and channel/role '
      + 'deletions and strips the offender\'s permissions automatically.';
  }
  const limit = (label, v) => `${label}: **${v ?? '—'}**`;
  return [
    `**Status:** ${onOff(n.enabled)}`,
    `${eText('ban')} ${limit('Ban limit', n.banLimit)} · ${eText('kick')} ${limit('Kick limit', n.kickLimit)}`
      + ` · ${eText('folder')} ${limit('Channel-delete limit', n.channelDeleteLimit)} · ${eText('role')} ${limit('Role-delete limit', n.roleDeleteLimit)}`,
    `${eText('timeout')} **Window:** ${n.windowSec ?? '—'}s · ${eText('bolt')} **Punishment:** ${n.punishment || 'strip roles'}`,
    `${eText('transfer')} **Whitelisted:** ${Array.isArray(n.whitelist) && n.whitelist.length
      ? n.whitelist.map((id) => `<@${id}>`).join(' ') : '— server owner only'}`,
    `${eText('banlist')} **Log channel:** ${ch(n.logChannelId || cfg.logChannelId)}`,
  ].join('\n');
}

function ticketBody(cfg) {
  const t = cfg.ticket;
  if (!t || typeof t !== 'object') {
    return `${eText('warning')} **Tickets are not configured yet** for this server.\n\n`
      + 'Once enabled, members open private support channels from a '
      + 'panel and staff close them with a saved transcript.';
  }
  return [
    `**Status:** ${onOff(t.enabled)}`,
    `${eText('ticket')} **Panel channel:** ${ch(t.panelChannelId)} · ${eText('folder')} **Ticket category:** ${ch(t.categoryId)}`,
    `${eText('support')} **Support role:** ${role(t.supportRoleId)}`,
    `${eText('transcript')} **Transcript/log channel:** ${ch(t.transcriptChannelId || t.logChannelId || cfg.logChannelId)}`,
    `${eText('number')} **Max open per user:** ${t.maxOpenPerUser ?? 1}`
      + (t.welcomeMessage ? `\n${eText('status')} **Welcome message:** ${String(t.welcomeMessage).slice(0, 200)}` : ''),
  ].join('\n');
}


function autoroleBody(cfg) {
  const a = cfg.autorole;
  return [
    `**Status:** ${onOff(!!a?.roleId)}`,
    `${eText('role')} **Member role:** ${role(a?.roleId)}`,
    `${eText('role')} **Bot role:** ${role(a?.botRoleId)}`,
    '',
    'Change with `+autorole set @Role`, `+autorole bot @Role`, `+autorole off`.',
  ].join('\n');
}

function levelsBody(cfg) {
  const l = cfg.levels || {};
  const rewards = Object.entries(l.roleRewards || {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  return [
    `**Status:** ${onOff(l.enabled !== false)}`,
    `${eText('mail')} **Message XP:** ${l.xpMin ?? 15}-${l.xpMax ?? 25} · cooldown ${l.cooldownSec ?? 60}s`,
    `${eText('mic')} **Voice XP:** ${l.voiceXpPerMin ?? 5}/min (akela ya muted par nahi)`,
    `${eText('announce')} **Level-up announce:** ${ch(l.announceChannelId)}`,
    `${eText('role')} **Role rewards:** ${rewards.length ? rewards.map(([lvl, id]) => `L${lvl} <@&${id}>`).join(' · ') : '— none set'}`,
    '',
    'Members: `+rank` · `+levels` — Admin: `+levelconfig announce #channel`, `+levelroles add <level> @role`, `+addxp @user <amount>`, `+setlevel @user <level>`.',
  ].join('\n');
}

function invitesBody(cfg) {
  const v = cfg.invites || {};
  return [
    `**Status:** ${onOff(v.enabled !== false)}`,
    `${eText('banlist')} **Join log:** ${ch(v.logChannelId || cfg.logs?.member || cfg.logChannelId)}`,
    `${eText('warning')} **Fake:** account ${v.fakeDays ?? 7} din se naya ya self-invite`,
    `${eText('shield')} **Needs:** bot role ko Manage Server permission (invites fetch karne ke liye)`,
    '',
    'Members: `+invites` · `+inviteleaderboard` — Admin: `+inviteconfig log #channel`, `+invitebonus @user <amount>`, `+invitereset @user`.',
  ].join('\n');
}

const BODIES = { home: homeBody, setup: setupBody, automod: automodBody, antinuke: antinukeBody, ticket: ticketBody, autorole: autoroleBody, levels: levelsBody, invites: invitesBody };
const titleFor = (page) => ({
  home: `${eText('setup')} Admin Menu`, setup: `${eText('setup')} Setup`,
  automod: `${eText('automod')} AutoMod`, antinuke: `${eText('shield')} Anti-Nuke`,
  ticket: `${eText('ticket')} Tickets`, autorole: `${eText('role')} Autorole`,
  levels: `${eText('bolt')} Levels`, invites: `${eText('link')} Invite Tracker`,
}[page]);
const ACCENTS = {
  home: THEME.admin, setup: THEME.admin, automod: THEME.vc,
  antinuke: THEME.danger, ticket: THEME.gold, autorole: THEME.admin,
  levels: THEME.gold, invites: THEME.leaf,
};

/**
 * Ephemeral admin menu payload. `page` is internal (handleMenuSelect
 * re-renders with it); callers just pass (guild, cfg).
 */
function adminMenuPayload(guild, cfg, page = 'home') {
  const current = BODIES[page] ? page : 'home';
  const safeCfg = cfg && typeof cfg === 'object' ? cfg : {};
  return ephemeral(titleFor(current), BODIES[current](safeCfg), [
    selectRow(MENU_ID, `Admin menu — currently: ${pages().find((p) => p.value === current).label}`, pages()),
  ], {
    accent: ACCENTS[current],
    thumbnail: guild?.iconURL?.() || undefined,
    footer: 'Deadline admin · Manage Server permission required',
  });
}

/**
 * Route the admin select menu. Returns true when handled, false when the
 * interaction belongs to another handler (safe to call unconditionally).
 * Sub-panels swap in place: updateOrEdit strips the Ephemeral flag,
 * which Discord rejects on updates — the message itself stays ephemeral
 * because the original reply was.
 */
async function handleMenuSelect(interaction) {
  if (!interaction.isStringSelectMenu?.() || interaction.customId !== MENU_ID) return false;
  if (!interaction.inGuild?.()) {
    await interaction.reply(err('Admin menu sirf server ke andar chalta hai.'));
    return true;
  }
  const perms = interaction.memberPermissions;
  if (!perms?.has(PermissionFlagsBits.ManageGuild) && !perms?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply(err('Ye menu sirf **Manage Server** permission wale admins ke liye hai.'));
    return true;
  }
  const page = interaction.values?.[0];
  const cfg = db.guild(interaction.guildId);
  await updateOrEdit(interaction, adminMenuPayload(interaction.guild, cfg, page));
  return true;
}

module.exports = { adminMenuPayload, handleMenuSelect, MENU_ID, pages };
