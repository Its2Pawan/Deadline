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

const MENU_ID = 'admin:menu';

const PAGES = [
  { value: 'home', label: 'Overview', emoji: '🏠', description: 'Status of every admin system' },
  { value: 'setup', label: 'Setup', emoji: '🛠️', description: 'Channels, VC defaults, wizard' },
  { value: 'automod', label: 'AutoMod', emoji: '🤖', description: 'Spam, links, invites, caps, mentions' },
  { value: 'antinuke', label: 'Anti-Nuke', emoji: '🛡️', description: 'Mass ban/kick/channel-delete protection' },
  { value: 'ticket', label: 'Tickets', emoji: '🎫', description: 'Support ticket panel & transcripts' },
];

const ch = (id) => (id ? `<#${id}>` : '— not set');
const role = (id) => (id ? `<@&${id}>` : '— not set');
const onOff = (v) => (v ? '✅ on' : '❌ off');
const configured = (obj) => (obj && typeof obj === 'object' ? onOff(obj.enabled) : '⚠️ not configured');

// ---------------- Sub-panel bodies ----------------
function homeBody(cfg) {
  return [
    `🛠️ **Setup:** ${cfg.jtcChannelId ? '✅ ready' : '⚠️ run `/setup wizard`'}`,
    `🤖 **AutoMod:** ${configured(cfg.automod)}`,
    `🛡️ **Anti-Nuke:** ${configured(cfg.antinuke)}`,
    `🎫 **Tickets:** ${configured(cfg.ticket)}`,
    `📋 **Log channel:** ${ch(cfg.logChannelId)}`,
    '',
    'Pick a system below to view its settings.',
  ].join('\n');
}

function setupBody(cfg) {
  return [
    `📁 **Category:** ${ch(cfg.categoryId)}`,
    `➕ **Join-to-create:** ${ch(cfg.jtcChannelId)}`,
    `🎛️ **Interface:** ${ch(cfg.interfaceChannelId)} · 🧲 **Drag:** ${ch(cfg.dragChannelId)} · 🔇 **Unmute:** ${ch(cfg.unmuteChannelId)}`,
    `📨 **Appeal review:** ${ch(cfg.appealChannelId)} · 🍃 **Drops:** ${cfg.dropChannelId ? ch(cfg.dropChannelId) : 'any channel'}`,
    `📋 **Logs:** ${ch(cfg.logChannelId)}`,
    '',
    `**VC name:** \`${cfg.vcNameTemplate}\` · **Default limit:** ${cfg.defaultUserLimit || '∞'} · **Bitrate:** ${cfg.defaultBitrateKbps}kbps`,
    `**Max temp VCs:** ${cfg.maxTempVcs} · **Rename cooldown:** ${cfg.renameCooldownSec}s · **Create cooldown:** ${cfg.createCooldownSec}s`,
    '',
    'Change with `/setup wizard`, `/setup config`, `/setup logs #channel`.',
  ].join('\n');
}

function automodBody(cfg) {
  const a = cfg.automod;
  if (!a || typeof a !== 'object') {
    return '⚠️ **AutoMod is not configured yet** for this server.\n\n'
      + 'Once enabled it can filter spam, links, Discord invites, '
      + 'excessive caps and mass mentions, and log every action.';
  }
  return [
    `**Status:** ${onOff(a.enabled)}`,
    `🚫 **Anti-spam:** ${onOff(a.antiSpam)} · 🔗 **Anti-link:** ${onOff(a.antiLink)} · 📨 **Anti-invite:** ${onOff(a.antiInvite)}`,
    `🔠 **Anti-caps:** ${onOff(a.antiCaps)}${a.capsPercent ? ` (>${a.capsPercent}%)` : ''}`
      + ` · 📣 **Max mentions:** ${a.maxMentions ?? '—'}`,
    `📋 **Log channel:** ${ch(a.logChannelId || cfg.logChannelId)}`,
    ...(Array.isArray(a.whitelistChannelIds) && a.whitelistChannelIds.length
      ? [`✅ **Whitelisted channels:** ${a.whitelistChannelIds.map(ch).join(' ')}`] : []),
  ].join('\n');
}

function antinukeBody(cfg) {
  const n = cfg.antinuke;
  if (!n || typeof n !== 'object') {
    return '⚠️ **Anti-Nuke is not configured yet** for this server.\n\n'
      + 'Once enabled it watches for mass bans/kicks and channel/role '
      + 'deletions and strips the offender\'s permissions automatically.';
  }
  const limit = (label, v) => `${label}: **${v ?? '—'}**`;
  return [
    `**Status:** ${onOff(n.enabled)}`,
    `⛔ ${limit('Ban limit', n.banLimit)} · 👢 ${limit('Kick limit', n.kickLimit)}`
      + ` · 📁 ${limit('Channel-delete limit', n.channelDeleteLimit)} · 🎭 ${limit('Role-delete limit', n.roleDeleteLimit)}`,
    `⏱️ **Window:** ${n.windowSec ?? '—'}s · ⚡ **Punishment:** ${n.punishment || 'strip roles'}`,
    `👑 **Whitelisted:** ${Array.isArray(n.whitelist) && n.whitelist.length
      ? n.whitelist.map((id) => `<@${id}>`).join(' ') : '— server owner only'}`,
    `📋 **Log channel:** ${ch(n.logChannelId || cfg.logChannelId)}`,
  ].join('\n');
}

function ticketBody(cfg) {
  const t = cfg.ticket;
  if (!t || typeof t !== 'object') {
    return '⚠️ **Tickets are not configured yet** for this server.\n\n'
      + 'Once enabled, members open private support channels from a '
      + 'panel and staff close them with a saved transcript.';
  }
  return [
    `**Status:** ${onOff(t.enabled)}`,
    `🎫 **Panel channel:** ${ch(t.panelChannelId)} · 📁 **Ticket category:** ${ch(t.categoryId)}`,
    `🧑‍💼 **Support role:** ${role(t.supportRoleId)}`,
    `📜 **Transcript/log channel:** ${ch(t.transcriptChannelId || t.logChannelId || cfg.logChannelId)}`,
    `🔢 **Max open per user:** ${t.maxOpenPerUser ?? 1}`
      + (t.welcomeMessage ? `\n💬 **Welcome message:** ${String(t.welcomeMessage).slice(0, 200)}` : ''),
  ].join('\n');
}

const BODIES = { home: homeBody, setup: setupBody, automod: automodBody, antinuke: antinukeBody, ticket: ticketBody };
const TITLES = {
  home: '🛠️ Admin Menu', setup: '🛠️ Setup', automod: '🤖 AutoMod',
  antinuke: '🛡️ Anti-Nuke', ticket: '🎫 Tickets',
};
const ACCENTS = {
  home: THEME.admin, setup: THEME.admin, automod: THEME.vc,
  antinuke: THEME.danger, ticket: THEME.gold,
};

/**
 * Ephemeral admin menu payload. `page` is internal (handleMenuSelect
 * re-renders with it); callers just pass (guild, cfg).
 */
function adminMenuPayload(guild, cfg, page = 'home') {
  const current = BODIES[page] ? page : 'home';
  const safeCfg = cfg && typeof cfg === 'object' ? cfg : {};
  return ephemeral(TITLES[current], BODIES[current](safeCfg), [
    selectRow(MENU_ID, `Admin menu — currently: ${PAGES.find((p) => p.value === current).label}`, PAGES),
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

module.exports = { adminMenuPayload, handleMenuSelect, MENU_ID, PAGES };
