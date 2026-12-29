'use strict';
/**
 * All Deadline UI panels in one place — Components V2 containers only,
 * no embeds, no accent colour on buttons (container accent carries the theme).
 */
const db = require('./db');
const { e, eText } = require('./emojis');
const {
  panel, ephemeral, btn, row, selectRow, progressBar, ButtonStyle, THEME,
} = require('./components');

const BANNER = () => process.env.PANEL_BANNER_URL || undefined;
const age = (ts) => {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

// ---------------- Main control panel ----------------
function mainPanel(guild, cfg, stats = {}, client) {
  const botName = client?.user?.username || guild?.members?.me?.user?.username || 'Deadline';
  const lines = [
    `Join the **${eText('join')} Create VC** channel to get your own temporary voice channel,`,
    'then control it from the interface panel — lock, hide, kick, ban, permit and more.',
    '',
    `${eText('mic')} **Custom VCs live:** ${stats.tempVcs ?? 0} · ${eText('leaf')} **Leaves in circulation:** ${stats.leaves ?? 0}`,
    `${eText('setup')} **Setup:** ${cfg.jtcChannelId ? `${eText('success')} ready` : `${eText('warning')} run \`/setup wizard\``}`
      + (cfg.interfaceChannelId ? ` · Interface <#${cfg.interfaceChannelId}>` : '')
      + (cfg.dragChannelId ? ` · Drag <#${cfg.dragChannelId}>` : '')
      + (cfg.unmuteChannelId ? ` · Unmute <#${cfg.unmuteChannelId}>` : ''),
  ];
  return panel(`${eText('leaf')} ${botName} Control Panel`, lines.join('\n'), [
    row(btn('main:vc', 'My VC Panel', ButtonStyle.Primary, e('panel')),
        btn('main:shop', 'Leaf Shop', ButtonStyle.Success, e('shop')),
        btn('main:leaderboard', 'Leaderboard', ButtonStyle.Secondary, e('trophy'))),
    row(btn('main:afk', 'Set AFK', ButtonStyle.Secondary, e('afk')),
        btn('main:games', 'Games', ButtonStyle.Secondary, e('games')),
        btn('main:help', 'Help', ButtonStyle.Secondary, e('help'))),
    row(btn('main:rank', 'My Rank', ButtonStyle.Primary, e('bolt')),
        btn('main:levels', 'Level Top', ButtonStyle.Secondary, e('trophy')),
        btn('main:invites', 'My Invites', ButtonStyle.Success, e('link'))),
  ], {
    accent: THEME.leaf,
    banner: BANNER(),
    thumbnail: guild?.iconURL?.() || undefined,
    footer: 'Deadline · custom VCs · leaves · levels · invite tracker · games',
  });
}

// ---------------- VC interface panel (image-style tile grid) ----------------
function vcInterfacePanel(channel, rec, opts = {}) {
  const state = rec ? [
    rec.locked ? `${eText('lock')} **Locked**` : `${eText('unlock')} **Unlocked**`,
    rec.hidden ? `${eText('hide')} **Hidden**` : `${eText('unhide')} **Visible**`,
  ].join(' · ') : '';
  const body = [
    '\`\`\`',
    '┌─────────────────────────────────┐',
    `│   ${eText('mic')}  VOICE CHANNEL CONTROL     │`,
    '│   Lock · Hide · Kick · Ban      │',
    '│   Permit · Transfer · Rename    │',
    '└─────────────────────────────────┘',
    '\`\`\`',
    channel && rec ? [
      `**Channel:** ${channel.name} · **Owner:** <@${rec.ownerId}>`,
      `**State:** ${state}`,
      `**Members:** ${channel.members.size}${channel.userLimit ? `/${channel.userLimit}` : ''}`
        + ` · **Bitrate:** ${Math.round((channel.bitrate || 64000) / 1000)}kbps`
        + ` · **Age:** ${age(rec.createdAt)}`,
      `**Banned:** ${rec.banned.length} · **Permitted:** ${rec.permitted.length}`,
    ].join('\n')
      : 'Join your custom VC, then tap a tile. Only the VC owner (or staff) can change settings.',
  ].join('\n');
  return panel(`${eText('mic')} Voice Channel Control Panel`, body, [
    row(btn('vc:lock', 'Lock VC', ButtonStyle.Danger, e('lock')),
        btn('vc:unlock', 'Unlock VC', ButtonStyle.Success, e('unlock')),
        btn('vc:hide', 'Hide VC', ButtonStyle.Secondary, e('hide')),
        btn('vc:unhide', 'Unhide VC', ButtonStyle.Secondary, e('unhide'))),
    row(btn('vc:kick', 'Kick User', ButtonStyle.Danger, e('kick')),
        btn('vc:ban', 'Ban User', ButtonStyle.Danger, e('ban')),
        btn('vc:permit', 'Permit User', ButtonStyle.Success, e('permit')),
        btn('vc:transfer', 'Transfer VC', ButtonStyle.Primary, e('transfer'))),
    row(btn('vc:rename', 'Rename VC', ButtonStyle.Secondary, e('rename')),
        btn('vc:status', 'VC Status', ButtonStyle.Secondary, e('status')),
        btn('vc:bitrate', 'Bitrate', ButtonStyle.Secondary, e('bitrate')),
        btn('vc:limit', 'Set Limit', ButtonStyle.Secondary, e('limit'))),
    row(btn('vc:claim', 'Claim VC', ButtonStyle.Primary, e('claim')),
        btn('vc:banlist', 'Ban List', ButtonStyle.Secondary, e('banlist')),
        btn('vc:info', 'VC Info', ButtonStyle.Secondary, e('info')),
        btn('vc:refresh', 'Refresh', ButtonStyle.Secondary, e('refresh'))),
  ], { accent: THEME.vc, banner: BANNER(), footer: 'Tiles act on the VC you are currently in', ephemeral: opts.ephemeral });
}

// ---------------- Drag panel ----------------
function dragPanel() {
  return panel(`${eText('drag')} Drag Requests`, [
    'Want into a friend\'s custom VC? Use **\`/dragme @user\`**.',
    '',
    '• Open VC → you are moved straight in.',
    '• Locked VC → the owner gets an **Accept / Deny** request here.',
    '• Don\'t want drag requests into your VC? Toggle **\`/denydrags\`**.',
  ].join('\n'), [
    row(btn('main:denydrags', 'Toggle Deny Drags', ButtonStyle.Secondary, e('denydrag')),
        btn('main:vc', 'My VC Panel', ButtonStyle.Primary, e('panel'))),
  ], { accent: THEME.vc, footer: 'Requests expire after 60 seconds' });
}

function dragRequestPanel(requesterId, ownerId, channelName) {
  return panel(`${eText('drag')} Drag Request`,
    `<@${ownerId}> — <@${requesterId}> wants to join **${channelName}**.`,
    [row(btn(`dragreq:accept:${requesterId}`, 'Accept', ButtonStyle.Success, e('permit')),
         btn(`dragreq:deny:${requesterId}`, 'Deny', ButtonStyle.Danger, e('ban')))],
    { accent: THEME.warn, footer: 'Expires in 60 seconds · owner or staff only' });
}

// ---------------- Shop panel ----------------
function shopPanel(userId, shop, isEphemeral = false) {
  const balance = db.user(userId).leaves;
  const lines = shop.map((i) =>
    `${eText(i.emoji)} **${i.name}** — **${i.price} ${eText('leaf')}** · ${i.hours}h temporary role`
    + (balance >= i.price ? '' : ` · need ${i.price - balance} more`));
  lines.push('', `${eText('money')} **Your balance: ${balance} ${eText('leaf')}**`);
  return panel(`${eText('shop')} Leaf Role Shop`, lines.join('\n'), [
    selectRow('shop:select', 'Choose a role to purchase…', shop.map((i) => ({
      value: i.id, label: i.name, emoji: e(i.emoji),
      description: `${i.price} leaves · ${i.hours}h`,
    }))),
    row(btn('main:leaderboard', 'Leaderboard', ButtonStyle.Secondary, e('trophy')),
        btn('main:balance', 'My Balance', ButtonStyle.Secondary, e('balance'))),
  ], { accent: THEME.gold, footer: 'Roles auto-expire · leaves come from chat drops', ephemeral: isEphemeral });
}

// ---------------- Leaderboard ----------------
function leaderboardPanel(viewerId) {
  const entries = Object.entries(db.data.users)
    .map(([id]) => [id, db.user(id)]) // normalize legacy/NaN balances
    .sort((a, b) => b[1].leaves - a[1].leaves);
  const top = entries.slice(0, 10);
  const medals = ['medal1', 'medal2', 'medal3'];
  const max = top[0]?.[1].leaves || 0;
  const body = top.length
    ? top.map(([id, u], i) =>
        `${medals[i] ? eText(medals[i]) : `**${i + 1}.**`} <@${id}> — **${u.leaves} ${eText('leaf')}**\n-# ${progressBar(u.leaves, max)}`).join('\n')
    : 'No leaves yet. Chat to trigger leaf drops!';
  let footer = `Chat for random ${eText('leaf')} drops — first claim wins`;
  if (viewerId) {
    const rank = entries.findIndex(([id]) => id === viewerId);
    if (rank >= 0) footer = `Your rank: #${rank + 1} · ${entries[rank][1].leaves} ${eText('leaf')}`;
  }
  return panel(`${eText('trophy')} Leaf Leaderboard`, body,
    [row(btn('main:shop', 'Leaf Shop', ButtonStyle.Success, e('shop')),
         btn('main:balance', 'My Balance', ButtonStyle.Secondary, e('balance')))],
    { accent: THEME.gold, footer });
}

// ---------------- AFK ----------------
function afkPanel(userId, afk) {
  return panel(`${eText('afk')} AFK`, `<@${userId}> is now AFK: **${afk.reason}**\n-# Send any message to clear it. Mentions while away are collected.`,
    [], { accent: THEME.warn });
}
function afkMentionPanel(userId, afk) {
  const mins = Math.max(1, Math.round((Date.now() - afk.since) / 60000));
  return panel(`${eText('afk')} AFK`, `<@${userId}> is AFK (${mins}m): **${afk.reason}**`, [], { accent: THEME.warn });
}
function welcomeBackPanel(userId, afk) {
  const mins = Math.max(1, Math.round((Date.now() - afk.since) / 60000));
  const mentions = afk.mentions || [];
  const lines = [
    `Welcome back, <@${userId}>! You were away **${mins}m** — **${afk.reason}**`,
    mentions.length
      ? `**${mentions.length} mention(s) while away:**\n${mentions.slice(-5).map((m) => `• <@${m.by}> — [jump](${m.url})`).join('\n')}`
      : 'No pings received while you were away.',
  ];
  return panel(`${eText('wave')} Welcome Back`, lines.join('\n'), [], { accent: THEME.leaf });
}

// ---------------- Appeal panel ----------------
function appealPanel() {
  return panel(`${eText('muted')} Voice Mute Assistance`, [
    'Voice-muted by staff? Use the options below:',
    '',
    `${eText('banlist')} **Mute Reason** — check your current mute / appeal status`,
    `${eText('appeal')} **Unmute Appeal** — send an appeal to the moderators`,
    `${eText('unlock')} **Unmute Me** — claim your unmute once an appeal is accepted`,
  ].join('\n'), [
    row(btn('appeal:reason', 'Mute Reason', ButtonStyle.Secondary, e('reason')),
        btn('appeal:open', 'Unmute Appeal', ButtonStyle.Primary, e('appeal')),
        btn('appeal:claim', 'Unmute Me', ButtonStyle.Success, e('unmute'))),
  ], { accent: THEME.danger, footer: 'Appeals are reviewed by moderators' });
}

function appealReviewPanel(userId, reason) {
  return panel(`${eText('muted')} New Voice Mute Appeal`,
    `**User:** <@${userId}>\n**Reason:** ${String(reason).slice(0, 500)}`,
    [row(btn(`appealreview:approve:${userId}`, 'Approve & Unmute', ButtonStyle.Success, e('unmute')),
         btn(`appealreview:deny:${userId}`, 'Deny', ButtonStyle.Danger, e('ban')))],
    { accent: THEME.danger });
}

// ---------------- Game lobby ----------------
function lobbyPanel(lobby) {
  const alive = lobby.alive.length;
  const lines = [
    `Host: <@${lobby.hostId}> · ${lobby.started ? `${eText('live')} **Live**` : `${eText('waiting')} **Waiting for players**`}`,
    `Players: **${lobby.players.length}** · Alive: **${alive}**`,
    `-# ${progressBar(alive, Math.max(1, lobby.players.length))} alive`,
    '',
    lobby.players.length
      ? lobby.players.map((id) => `${lobby.alive.includes(id) ? `${eText('online')}` : `${eText('eliminate')}`} <@${id}>${id === lobby.hostId ? ` ${eText('transfer')}` : ''}`).join('\n')
      : 'No players yet — hit Join!',
  ];
  return panel(`${eText('dice')} ${lobby.title || 'Elimination Game'}`, lines.join('\n'), [
    row(btn('lobby:join', 'Join', ButtonStyle.Success, e('join'), lobby.started),
        btn('lobby:leave', 'Leave', ButtonStyle.Secondary, e('leave')),
        btn('lobby:start', 'Start', ButtonStyle.Primary, e('start'), lobby.started),
        btn('lobby:eliminate', 'Eliminate', ButtonStyle.Danger, e('eliminate'), !lobby.started),
        btn('lobby:end', 'End', ButtonStyle.Danger, e('end'))),
  ], { accent: THEME.game, footer: 'Host starts the game and picks who gets eliminated' });
}

// ---------------- Help (category nav) ----------------
function helpPages() {
  return {
  home: [`${eText('leaf')} Deadline Help`, [
    `**${eText('mic')} Voice** — join ${eText('join')} Create VC, control it from the interface tiles.`,
    `**${eText('leaf')} Leaves** — chat drops, shop temporary roles, leaderboard.`,
    `**${eText('bolt')} Levels + Invites** — chat/voice XP, rank, role rewards, invite tracker. \`+help progress\``,
    `**${eText('games')} Games** — tic-tac-toe + elimination lobbies.`,
    `**${eText('music')} Music** — Lavalink player, 26 commands + 20 filters. \`+help music\``,
    `**${eText('setup')} Admin** — one-command setup wizard + config.`,
    '',
    'Every command works 3 ways: \`/slash\`, \`+prefix\`, \`@Deadline command\`.',
    'Pick a category below.',
  ].join('\n')],
  vc: [`${eText('mic')} Voice Commands`, [
    '\`/vc panel|lock|unlock|hide|unhide|claim|info|banlist\`',
    '\`/vc kick|ban|unban|permit|transfer @user\`',
    '\`/vc rename|status|bitrate|limit <value>\`',
    '\`+vc <action> [@user|value]\` · \`+lock\` \`+claim\` · \`@Deadline vc lock\`',
    '\`/dragme @user\` · \`/denydrags\`',
    '',
    'Rename has a cooldown. Owner leaves → anyone inside can \`/vc claim\`.',
  ].join('\n')],
  leaves: [`${eText('leaf')} Leaf Economy`, [
    `Chat for random ${eText('leaf')} drops — first claim wins.`,
    '\`/balance [@user]\` · \`/leaderboard\` · \`/shop\`',
    '\`/specialrole give|remove @user @role\` (admin, temporary)',
  ].join('\n')],
  progress: [`${eText('bolt')} Levels + Invite Tracker`, [
    `Chat par **15-25 XP** (60s cooldown) · voice me **5 XP/min** (akela/muted par nahi).`,
    '`+rank [@user]` · `+levels` — rank card + level leaderboard',
    '`+levelroles list` — level role rewards · admin: `+levelroles add <level> @role`',
    '`+invites [@user]` · `+inviteleaderboard` — kisne kitne invite kiye',
    'Admin: `+inviteconfig log #channel` · `+levelconfig announce #channel`',
    '`+addxp @user <amount>` · `+setlevel @user <level>` · `+invitebonus @user <amount>` (admin)',
  ].join('\n')],
  games: [`${eText('games')} Games & Utility`, [
    '\`/tictactoe @user\` · \`/hostgame [title]\`',
    '\`/afk [reason]\` — mentions are collected while you are away.',
    'Voice-muted? Use the unmute panel to appeal.',
  ].join('\n')],
  music: [`${eText('music')} Music Commands (26)`, [
    'Use `+<command>` to execute any command below.',
    '> `+clear` · `+grab` · `+join` · `+leave`',
    '> `+loop` · `+lyrics` · `+nowplaying` · `+pause`',
    '> `+play` · `+previous` · `+queue` · `+radio`',
    '> `+rejoin` · `+remove` · `+replay` · `+resume`',
    '> `+search` · `+seek` · `+shuffle` · `+similar`',
    '> `+skip` · `+sources` · `+stop` · `+volume`',
    '> `+autoplay` · `+247` (24/7 VC stay)',
    '',
    `**${eText('palette')} Filter Commands (20)**`,
    '> `+8d` · `+bass` · `+earrape` · `+electronic`',
    '> `+filterreset` · `+nightcore` · `+party` · `+pop`',
    '> `+radiomode` · `+rock` · `+singing` · `+slowed`',
    '> `+soft` · `+speed` · `+treblebass` · `+vaporwave`',
    '> `+enhance` · `+filter` · `+limiter` · `+stabilizer`',
    '',
    '-# Filters toggle hote hain, `+filterreset` se sab clear.',
  ].join('\n')],
  admin: [`${eText('setup')} Admin Setup`, [
    '\`/setup wizard\` — creates category, interface, drag, unmute + JTC and posts all panels.',
    '\`/setup view\` · \`/setup panel\` · \`/setup emojis\` · \`/setup logs #channel\` · \`/setup reset\`',
    '\`/health\` — uptime, ping, queue, emoji status.',
    '\`/setup config\` — name template, default limit/bitrate, caps, cooldowns.',
    '\`/setup jtc|appeals|drops\` — point at existing channels instead.',
    '\`/appealpanel\` — post the mute-appeal panel anywhere.',
  ].join('\n')],
  };
}

function helpPanel(page = 'home') {
  const pages = helpPages();
  const [title, body] = pages[page] || pages.home;
  return ephemeral(title, body, [
    row(btn('help:home', 'Home', ButtonStyle.Secondary, e('home')),
        btn('help:vc', 'Voice', ButtonStyle.Primary, e('panel')),
        btn('help:music', 'Music', ButtonStyle.Primary, e('music'))),
    row(btn('help:leaves', 'Leaves', ButtonStyle.Success, e('leaf')),
        btn('help:progress', 'Levels + Invites', ButtonStyle.Primary, e('bolt')),
        btn('help:games', 'Games', ButtonStyle.Secondary, e('games'))),
    row(btn('help:admin', 'Admin', ButtonStyle.Secondary, e('setup'))),
  ], { accent: THEME.leaf, footer: 'Deadline clone · Components V2 UI' });
}

// ---------------- Setup summary ----------------
function setupSummaryPanel(guild, cfg, notes = []) {
  const ch = (id) => (id ? `<#${id}>` : '— not set');
  const lines = [
    `${eText('folder')} **Category:** ${ch(cfg.categoryId)}`,
    `${eText('join')} **Join-to-create:** ${ch(cfg.jtcChannelId)}`,
    `${eText('panel')} **Interface:** ${ch(cfg.interfaceChannelId)} · ${eText('drag')} **Drag:** ${ch(cfg.dragChannelId)} · ${eText('muted')} **Unmute:** ${ch(cfg.unmuteChannelId)}`,
    `${eText('mail')} **Appeal review:** ${ch(cfg.appealChannelId)} · ${eText('leaf')} **Drops:** ${cfg.dropChannelId ? ch(cfg.dropChannelId) : 'any channel'}`,
    '',
    `**VC name:** \`${cfg.vcNameTemplate}\` · **Default limit:** ${cfg.defaultUserLimit || '∞'} · **Bitrate:** ${cfg.defaultBitrateKbps}kbps`,
    `**Max temp VCs:** ${cfg.maxTempVcs} · **Rename cooldown:** ${cfg.renameCooldownSec}s · **Create cooldown:** ${cfg.createCooldownSec}s`,
    `**Empty-delete grace:** ${cfg.emptyDeleteDelaySec}s · **Auto-transfer:** ${cfg.autoTransferMinutes ? `${cfg.autoTransferMinutes}m` : 'off (manual claim)'}`,
    ...notes.map((n) => `\n${n}`),
  ];
  return ephemeral(`${eText('setup')} Deadline Setup`, lines.join('\n'), [
    row(btn('main:panel', 'Main Panel', ButtonStyle.Primary, e('panel')),
        btn('help:admin', 'Admin', ButtonStyle.Secondary, e('setup'))),
  ], { accent: THEME.admin, thumbnail: guild?.iconURL?.() || undefined });
}

module.exports = {
  mainPanel, vcInterfacePanel, dragPanel, dragRequestPanel,
  shopPanel, leaderboardPanel, afkPanel, afkMentionPanel, welcomeBackPanel,
  appealPanel, appealReviewPanel, lobbyPanel, helpPanel, helpPages, setupSummaryPanel,
};
