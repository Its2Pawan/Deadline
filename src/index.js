'use strict';
require('dotenv').config();
const {
  Client, GatewayIntentBits, Partials, ModalBuilder, TextInputBuilder,
  TextInputStyle, ActionRowBuilder, PermissionFlagsBits,
} = require('discord.js');
const db = require('./db');
const logger = require('./logger');
const queue = require('./queue');
const { panel, ephemeral, btn, row, userSelectRow, selectRow, ok, err, ButtonStyle, THEME } = require('./components');
const panels = require('./panels');
const vc = require('./vc');
const feat = require('./features');
const { runWizard } = require('./setup');
const emojis = require('./emojis');
const antinuke = require('./antinuke');
const automod = require('./automod');
const autorole = require('./autorole');
const ticket = require('./ticket');
const menus = require('./menus');
const music = require('./music');
const logs = require('./logs');
const invites = require('./invites');
const levels = require('./levels');
const autoreact = require('./autoreact');
const { userError, isUserError } = require('./errors');
const {
  isExpiredInteraction, replyOrEdit, updateOrEdit, deferEphemeral, respondError,
} = require('./interactions');
const { e, eText } = emojis;

/** Prefixes: `+` and `$` always work; PREFIX env adds a custom one. */
const PREFIXES = [...new Set(['+', '$', process.env.PREFIX].filter(Boolean))];
const startedAt = Date.now();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
});
logger.attachClient(client);
antinuke.attach(client);
autorole.attach(client);
logs.attach(client);
music.attach(client);
invites.attach(client);
levels.attach(client);

// ---------- Global error handling ----------
process.on('unhandledRejection', (err) => logger.error('process', `unhandledRejection: ${err?.stack || err}`));
process.on('uncaughtException', (err) => logger.error('process', `uncaughtException: ${err?.stack || err}`));
client.on('error', (err) => logger.error('client', err.message));
client.on('shardError', (err, id) => logger.error('client', `shard ${id}: ${err.message}`));
client.on('warn', (msg) => logger.warn('client', msg));
client.rest.on('rateLimited', (info) => logger.warn('ratelimit',
  `${info.method} ${info.route} limited, retry after ${info.retryAfter}ms (global=${info.global})`));

// ---------- Helpers ----------
function modal(id, title, fieldId, label, placeholder, required = true, paragraph = false) {
  return new ModalBuilder().setCustomId(id).setTitle(title).addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(fieldId).setLabel(label)
        .setStyle(paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setPlaceholder(placeholder || '').setRequired(required).setMaxLength(paragraph ? 500 : 100),
    ),
  );
}

const stats = () => ({
  tempVcs: Object.keys(db.data.tempVcs).length,
  leaves: Object.values(db.data.users).reduce((a, u) => a + (u.leaves || 0), 0),
});

function healthPayload() {
  const up = Math.floor((Date.now() - startedAt) / 1000);
  const fmt = (s) => `${Math.floor(s / 86400)}d ${Math.floor(s % 86400 / 3600)}h ${Math.floor(s % 3600 / 60)}m ${s % 60}s`;
  const mem = process.memoryUsage();
  const q = queue.queueStats();
  const em = emojis.status();
  return ephemeral(`${eText('health')} Deadline Health`, [
    `**Status:** online · **Uptime:** ${fmt(up)} · **Ping:** ${Math.round(client.ws.ping)}ms`,
    `**Guilds:** ${client.guilds.cache.size} · **Shard:** ${client.shard ? client.shard.ids.join(',') : 'single process'}`,
    `**Temp VCs:** ${stats().tempVcs} · **Users tracked:** ${Object.keys(db.data.users).length} · **Leaves:** ${stats().leaves}`,
    `**Queue:** running ${q.running}/${q.concurrency} · waiting ${q.waiting} · done ${q.completed} · retried ${q.retried} · 429s ${q.rateLimited} · failed ${q.failed}`,
    `**Custom emojis:** ${em.uploaded}/${em.total} uploaded${em.missing.length ? ` (missing: ${em.missing.join(', ')})` : ''}`,
    `**Music:** Lavalink ${music.status().host} · ${music.status().connected ? 'connected' : music.status().configured ? 'connecting' : 'LAVALINK_PASSWORD not set'} · players ${music.status().players}`,
    `**Memory:** ${Math.round(mem.rss / 1048576)}MB RSS · **Node:** ${process.version}`,
  ].join('\n'), [], { accent: THEME.leaf, footer: 'Slash, +prefix and @mention all work for every command' });
}

/** Pending drag requests: `${guildId}:${requesterId}` -> { destId, ownerId, expires } */
const dragRequests = new Map();

async function dragMe(member, target, channel) {
  if (!member.voice.channel) throw userError('Join a voice channel first, then drag.');
  const dest = target.voice?.channel;
  if (!dest) throw userError('That user is not in a voice channel.');
  if (dest.id === member.voice.channel.id) throw userError('You are already in that VC.');
  if (db.user(target.id).denyDrags && target.id !== member.id) {
    throw userError(`<@${target.id}> has drags denied.`);
  }
  const rec = vc.record(dest.id);
  if (rec && rec.banned.includes(member.id)) throw userError('You are banned from that VC.');
  const needsApproval = rec && rec.locked && rec.ownerId !== member.id && !rec.permitted.includes(member.id);
  if (!needsApproval) {
    await queue.run(() => member.voice.setChannel(dest), { label: 'drag move' });
    return `${eText('drag')} Dragged you into **${dest.name}**.`;
  }
  // Locked VC → owner accept/deny request panel in the drag channel (or here).
  const cfg = db.guild(member.guild.id);
  const postChannel = (cfg.dragChannelId
    && await member.guild.channels.fetch(cfg.dragChannelId).catch(() => null)) || channel;
  dragRequests.set(`${member.guild.id}:${member.id}`,
    { destId: dest.id, ownerId: rec.ownerId, expires: Date.now() + 60000 });
  const sent = await postChannel.send(panels.dragRequestPanel(member.id, rec.ownerId, dest.name));
  setTimeout(() => {
    dragRequests.delete(`${member.guild.id}:${member.id}`);
    sent.delete().catch(() => {});
  }, 60000).unref?.();
  return `${eText('drag')} Drag request sent to <@${rec.ownerId}> for **${dest.name}** — waiting for Accept.`;
}

// ---------- Shared command core (slash / +prefix / $prefix / @mention) ----------
/**
 * ctx: { guild, member, user, channel, args:[], mentions:{users,channels,roles},
 *        reply(payload), source }
 * Every command is implemented once here; all three routes call it.
 */
async function executeCommand(ctx, cmd, sub, args) {
  const { guild, member, user, channel } = ctx;
  const reply = ctx.reply;
  const cfg = db.guild(guild.id);
  const isAdminUser = member.permissions.has(PermissionFlagsBits.ManageGuild);
  const needAdmin = () => { if (!isAdminUser) throw userError('Admins only (Manage Server).'); };

  switch (cmd) {
    case 'help': return reply(panels.helpPanel(args[0] || 'home'));
    case 'health': return reply(healthPayload());
    case 'panel': return reply(panels.mainPanel(guild, cfg, stats(), client));

    case 'setup': {
      needAdmin();
      const action = (sub || 'view').toLowerCase();
      if (action === 'wizard') {
        const { notes } = await queue.run(() => runWizard(client, guild),
          { key: `setup:${guild.id}`, label: 'setup wizard' });
        logger.info('setup', `wizard run in ${guild.name}`, guild.id);
        return reply(panels.setupSummaryPanel(guild, db.guild(guild.id), notes));
      }
      if (action === 'panel') {
        await channel.send(panels.mainPanel(guild, cfg, stats(), client));
        return reply(ok('Main control panel posted.'));
      }
      if (action === 'emojis') {
        const r = await queue.run(() => emojis.syncEmojis(client, { force: true }),
          { key: 'emojis', label: 'emoji sync' });
        const st = emojis.status();
        return reply(ok([
          `${eText('palette')} Custom emojis: **${st.uploaded}/${st.total}** ready (${r.uploaded} new, ${r.reused} reused).`,
          r.failed.length ? `Failed: ${r.failed.map((f) => `${f.name} (${f.error})`).join('; ')} — unicode fallback active for those.` : 'All buttons now use custom emoji + label.',
          'Already-posted panels pick them up on Refresh / repost.',
        ].join('\n')));
      }
      if (action === 'config') {
        // args: key=value pairs from prefix, or pre-mapped object from slash
        const map = {
          name_template: 'vcNameTemplate', default_limit: 'defaultUserLimit',
          default_bitrate: 'defaultBitrateKbps', max_vcs: 'maxTempVcs',
          rename_cooldown: 'renameCooldownSec', auto_transfer: 'autoTransferMinutes',
        };
        const entries = ctx.configEntries || args.map((a) => a.split(/=(.+)/).slice(0, 2));
        for (const [k, v] of entries) {
          if (v == null || v === '') continue;
          const field = map[k];
          if (!field) throw userError(`Unknown config key \`${k}\`. Keys: ${Object.keys(map).join(', ')}`);
          cfg[field] = field === 'vcNameTemplate' ? String(v).slice(0, 90) : Number(v);
        }
        db.save();
        return reply(panels.setupSummaryPanel(guild, cfg, [`${eText('success')} Config updated.`]));
      }
      if (action === 'reset') {
        db.data.guilds[guild.id] = {};
        db.save();
        return reply(ok('Deadline config cleared for this server (channels were left untouched). Run \`/setup wizard\` to rebuild.'));
      }
      if (action === 'logs') {
        const mode = (args[0] || '').toLowerCase();
        if (mode === 'auto') {
          const r = logs.autoSetup(guild);
          const lines = logs.viewLines(guild);
          if (r.missing.length) lines.push(`\n${eText('warning')} Nahi mile: **${r.missing.join(', ')}** — Staff category me \`${r.missing[0]}-log\` naam ka channel banao, ya \`+setup logs #channel\` se single fallback set karo.`);
          else lines.push(`\n${eText('success')} Saare per-type logs Staff channels me set ho gaye.`);
          return reply(ephemeral(`${eText('banlist')} Per-Type Logs`, lines.join('\n'), [], { accent: THEME.admin }));
        }
        if (mode === 'view' || !ctx.mentions.channels.first()) {
          return reply(ephemeral(`${eText('banlist')} Per-Type Logs`,
            [...logs.viewLines(guild), '', '`+setup logs auto` — naam se Staff channels auto-set', '`+setup logs #channel` — single fallback log channel'].join('\n'),
            [], { accent: THEME.admin }));
        }
        cfg.logChannelId = ctx.mentions.channels.first().id;
        db.save();
        return reply(ok(`${eText('success')} Fallback log channel → <#${cfg.logChannelId}>. Per-type ke liye \`+setup logs auto\` chalao.`));
      }
      if (['jtc', 'appeals', 'drops'].includes(action)) {
        const target = ctx.mentions.channels.first() || channel;
        if (action === 'jtc') cfg.jtcChannelId = target.id;
        if (action === 'appeals') cfg.appealChannelId = target.id;
        if (action === 'drops') cfg.dropChannelId = target.id;
        db.save();
        return reply(panels.setupSummaryPanel(guild, cfg, [`${eText('success')} ${action} → <#${target.id}>`]));
      }
      return reply(panels.setupSummaryPanel(guild, cfg));
    }

    case 'vc': {
      const action = (sub || 'panel').toLowerCase();
      if (action === 'panel' || action === 'refresh') {
        const { channel: vcChannel, rec, error } = vc.controlledVc(member);
        if (error) throw userError(error);
        return reply(vc.panelPayload(vcChannel, rec, { ephemeral: ctx.source === 'slash' }));
      }
      if (action === 'info' || action === 'banlist') {
        return reply(ephemeral(`${eText('mic')} VC Info`, await vc.vcAction(client, member, action), [], { accent: THEME.vc }));
      }
      const USER_ACTIONS = ['kick', 'ban', 'unban', 'permit', 'transfer'];
      const mentioned = USER_ACTIONS.includes(action)
        ? [...ctx.mentions.users.values()].find((u) => u.id !== client.user.id)
        : null;
      let arg = mentioned?.id;
      if (!arg) {
        arg = ['bitrate', 'limit'].includes(action) ? Number(args[0]) : args.join(' ');
      }
      const result = await queue.run(() => vc.vcAction(client, member, action, arg),
        { key: `vc:${member.voice.channelId || member.id}`, label: `vc ${action}` });
      return reply(ok(result));
    }
    case 'lock': case 'unlock': case 'hide': case 'unhide': case 'claim':
      return reply(ok(await vc.vcAction(client, member, cmd)));

    case 'dragme': {
      const targetUser = ctx.mentions.users.first();
      if (!targetUser) throw userError('Usage: \`/dragme @user\` · \`+dragme @user\` · \`@Deadline dragme @user\`');
      const target = await guild.members.fetch(targetUser.id);
      return reply(ok(await dragMe(member, target, channel)));
    }
    case 'denydrags': {
      const u = db.user(user.id);
      u.denyDrags = !u.denyDrags;
      db.save();
      return reply(ok(`Drags are now **${u.denyDrags ? `denied ${eText('denydrag')}` : `allowed ${eText('success')}`}** for your VC.`));
    }
    case 'afk': {
      const reason = (args.join(' ') || 'AFK').slice(0, 120);
      const u = db.user(user.id);
      u.afk = { reason, since: Date.now(), mentions: [], oldNick: member.nickname };
      db.save();
      const sent = reply(panels.afkPanel(user.id, u.afk)); // ack first (public panel)
      if (member.manageable && !member.displayName.startsWith('[AFK]')) {
        member.setNickname(`[AFK] ${member.displayName}`.slice(0, 32)).catch(() => {});
      }
      return sent;
    }
    case 'balance': case 'bal': {
      const target = ctx.mentions.users.first() || user;
      return reply(ephemeral(`${eText('leaf')} Balance`, `<@${target.id}> has **${db.user(target.id).leaves} leaves**.`,
        [row(btn('main:shop', 'Leaf Shop', ButtonStyle.Success, e('shop')),
             btn('main:leaderboard', 'Leaderboard', ButtonStyle.Secondary, e('trophy')))],
        { accent: THEME.leaf }));
    }
    case 'leaderboard': case 'lb': return reply(feat.leaderboardPayload(user.id));
    case 'shop': return reply(feat.shopPayload(user.id, ctx.source === 'slash'));

    case 'specialrole': {
      if (!member.permissions.has(PermissionFlagsBits.ManageRoles)) throw userError('Admins only (Manage Roles).');
      const action = (sub || '').toLowerCase();
      const targetUser = ctx.mentions.users.first();
      const role = ctx.mentions.roles.first();
      if (!targetUser || !role) throw userError('Usage: \`+specialrole give @user @role <hours>\`');
      if (role.managed || role.id === guild.id) throw userError('Pick a normal assignable role.');
      if (guild.members.me.roles.highest.position <= role.position) {
        throw userError('My highest role must be above that role.');
      }
      if (action === 'give') {
        const hours = Math.min(720, Math.max(1, Number(args.find((a) => /^\d+$/.test(a))) || 24));
        await feat.giveTempRole(guild, targetUser.id, role, hours, 'Special role');
        return reply(ok(`<@${targetUser.id}> got **${role.name}** for ${hours}h.`));
      }
      const target = await guild.members.fetch(targetUser.id);
      await target.roles.remove(role, 'Special role removed early');
      db.data.tempRoles = db.data.tempRoles.filter(
        (t) => !(t.guildId === guild.id && t.userId === targetUser.id && t.roleId === role.id));
      db.save();
      return reply(ok(`Removed **${role.name}** from <@${targetUser.id}>.`));
    }

    case 'tictactoe': case 'ttt': {
      const opponent = ctx.mentions.users.first();
      if (!opponent || opponent.bot || opponent.id === user.id) throw userError('Challenge another human: \`+tictactoe @user\`');
      const game = { x: user.id, o: opponent.id, board: Array(9).fill(null), turn: 'X' };
      const sent = await channel.send(feat.tttPayload(game));
      feat.games.set(sent.id, game);
      if (ctx.source === 'slash') return reply(ok(`${eText('games')} Game started below.`));
      return undefined;
    }
    case 'hostgame': {
      const lobby = {
        guildId: guild.id, channelId: channel.id, hostId: user.id,
        players: [user.id], alive: [user.id], started: false,
        title: args.join(' ') || 'Elimination Game',
      };
      const sent = await channel.send(feat.lobbyPayload(lobby));
      db.data.lobbies[sent.id] = lobby;
      db.save();
      if (ctx.source === 'slash') return reply(ok(`${eText('dice')} Lobby created below.`));
      return undefined;
    }
    case 'appealpanel': {
      needAdmin();
      await channel.send(feat.appealPanelPayload());
      return reply(ok('Appeal panel posted.'));
    }
    case 'antinuke': {
      needAdmin();
      cfg.antinuke = cfg.antinuke || { enabled: true, threshold: 3, windowSec: 30, whitelist: [] };
      const a = (sub || 'view').toLowerCase();
      if (a === 'on') cfg.antinuke.enabled = true;
      if (a === 'off') cfg.antinuke.enabled = false;
      if (a === 'whitelist') { const u = ctx.mentions.users.first(); if (u && !cfg.antinuke.whitelist.includes(u.id)) cfg.antinuke.whitelist.push(u.id); }
      db.save();
      return reply(ok(`${eText('shield')} Antinuke ${cfg.antinuke.enabled ? 'ON' : 'OFF'} · threshold ${cfg.antinuke.threshold}/${cfg.antinuke.windowSec}s · whitelist ${cfg.antinuke.whitelist.length}`));
    }
    case 'automod': {
      needAdmin();
      cfg.automod = cfg.automod || { enabled: true, disabledRules: [] };
      const a = (sub || 'view').toLowerCase();
      if (a === 'on') cfg.automod.enabled = true;
      if (a === 'off') cfg.automod.enabled = false;
      db.save();
      if (a === 'rules') return reply(ok(automod.RULES.map((r) => `${r.id} · ${r.category} · ${r.action}`).join('\n').slice(0, 3900)));
      if (a === 'setup') {
        const r = await automod.ensureNativeRules(guild, cfg);
        return reply(ok(`${eText('automod')} Native AutoMod rules: **${r.created} created, ${r.reused} already there**`
          + (r.failed.length ? `, ${r.failed.length} failed (${r.failed.map((f) => f.name).join(', ')}) — check Manage Server permission / rule limits.` : '.')));
      }
      return reply(ok(`${eText('automod')} Automod ${cfg.automod.enabled ? 'ON' : 'OFF'} · ${automod.RULES.length} rules · owner ping = 1 min timeout`));
    }
    case 'autorole': {
      needAdmin();
      cfg.autorole = cfg.autorole || { roleId: null, botRoleId: null };
      const a = (sub || 'view').toLowerCase();
      if (a === 'set' || a === 'bot') {
        const r = (ctx.mentions.roles.first ? ctx.mentions.roles.first() : [...ctx.mentions.roles.values()][0])
          || guild.roles.cache.get(args.find((x) => /^\d{17,20}$/.test(x)));
        if (!r) throw userError('Role mention ya ID do: `+autorole set @Member`');
        if (a === 'set') cfg.autorole.roleId = r.id; else cfg.autorole.botRoleId = r.id;
      }
      if (a === 'off') { cfg.autorole.roleId = null; cfg.autorole.botRoleId = null; }
      db.save();
      return reply(ok(`${eText('role')} Autorole ${cfg.autorole.roleId ? `ON · <@&${cfg.autorole.roleId}>` : 'OFF'}${cfg.autorole.botRoleId ? ` · bots <@&${cfg.autorole.botRoleId}>` : ''}`));
    }
    case 'ticket': {
      const a = (sub || 'open').toLowerCase();
      if (a === 'setup') { needAdmin(); await ticket.setupTicket(guild, channel); return reply(ok(`${eText('ticket')} Ticket panel setup done.`)); }
      throw userError('Use the ticket panel buttons, or \`/ticket setup\` (admin).');
    }
    case 'admin': {
      needAdmin();
      return reply(menus.adminMenuPayload(guild, cfg));
    }
    case 'invites': case 'invite': {
      const target = ctx.mentions.users.first() || user;
      return reply(invites.invitesPayload(guild, target));
    }
    case 'inviteleaderboard': case 'invitelb': case 'inviteslb': {
      return reply(invites.leaderboardPayload(guild, user.id));
    }
    case 'invitebonus': {
      needAdmin();
      const target = ctx.mentions.users.first();
      const amount = Math.floor(Number(args.find((a) => /^-?\d+$/.test(a))));
      if (!target || !Number.isFinite(amount) || amount === 0) {
        throw userError('Usage: `+invitebonus @user <amount>` (negative bhi chalega)');
      }
      const c = invites.counts(guild.id, target.id);
      c.bonus += amount;
      db.save();
      return reply(ok(`${eText('link')} <@${target.id}> bonus ${amount > 0 ? '+' : ''}${amount} · total invites ab **${invites.totalInvites(c)}**`));
    }
    case 'invitereset': {
      needAdmin();
      const target = ctx.mentions.users.first();
      if (!target) throw userError('Usage: `+invitereset @user`');
      const c = invites.counts(guild.id, target.id);
      c.regular = 0; c.fake = 0; c.left = 0; c.bonus = 0;
      db.save();
      return reply(ok(`${eText('link')} <@${target.id}> ke invite counts reset ho gaye.`));
    }
    case 'inviteconfig': {
      needAdmin();
      const c = invites.cfg(guild.id);
      const a = (sub || 'view').toLowerCase();
      if (a === 'on') c.enabled = true;
      if (a === 'off') c.enabled = false;
      if (a === 'log') {
        const ch = ctx.mentions.channels.first();
        if (!ch) throw userError('Usage: `+inviteconfig log #channel`');
        c.logChannelId = ch.id;
      }
      db.save();
      return reply(ok(`${eText('link')} Invite tracker ${c.enabled ? 'ON' : 'OFF'} · log ${c.logChannelId ? `<#${c.logChannelId}>` : 'member-log / fallback'} · fake = account ${c.fakeDays} din se naya`));
    }
    case 'rank': case 'level': {
      const target = ctx.mentions.users.first() || user;
      return reply(levels.rankPayload(guild, target));
    }
    case 'levels': case 'levellb': case 'xpleaderboard': case 'xplb': {
      return reply(levels.leaderboardPayload(guild, user.id));
    }
    case 'levelroles': {
      const a = (sub || 'list').toLowerCase();
      if (a === 'list' || a === 'view') return reply(levels.roleRewardsPayload(guild));
      needAdmin();
      const c = levels.cfg(guild.id);
      const lvl = Math.floor(Number(args.find((x) => /^\d+$/.test(x))));
      if (!Number.isFinite(lvl) || lvl < 1 || lvl > 200) {
        throw userError('Usage: `+levelroles add <level> @role` · `+levelroles remove <level>` · `+levelroles list`');
      }
      if (a === 'add') {
        const role = ctx.mentions.roles.first()
          || guild.roles.cache.get(args.find((x) => /^\d{17,20}$/.test(x)));
        if (!role) throw userError('Role mention ya ID do: `+levelroles add 5 @Active`');
        if (role.managed || role.id === guild.id) throw userError('Normal assignable role pick karo.');
        if (guild.members.me.roles.highest.position <= role.position) {
          throw userError('Meri highest role us role se upar honi chahiye, warna reward nahi de paunga.');
        }
        c.roleRewards[String(lvl)] = role.id;
        db.save();
        return reply(ok(`${eText('role')} Level **${lvl}** par <@&${role.id}> milega.`));
      }
      if (a === 'remove') {
        delete c.roleRewards[String(lvl)];
        db.save();
        return reply(ok(`${eText('role')} Level **${lvl}** ka role reward hata diya.`));
      }
      throw userError('Usage: `+levelroles add <level> @role` · `+levelroles remove <level>` · `+levelroles list`');
    }
    case 'addxp': {
      needAdmin();
      const targetUser = ctx.mentions.users.first();
      const amount = Math.floor(Number(args.find((a) => /^-?\d+$/.test(a))));
      if (!targetUser || !Number.isFinite(amount) || amount === 0) {
        throw userError('Usage: `+addxp @user <amount>`');
      }
      const target = await guild.members.fetch(targetUser.id).catch(() => null);
      if (!target) throw userError('User server me nahi mila.');
      const r = await levels.addXp(guild, target, amount, channel);
      return reply(ok(`${eText('bolt')} <@${target.id}> ko ${amount > 0 ? '+' : ''}${amount} XP · ab Level **${r.level}** · **${r.xp} XP**`));
    }
    case 'setlevel': {
      needAdmin();
      const targetUser = ctx.mentions.users.first();
      const lvl = Math.floor(Number(args.find((a) => /^\d+$/.test(a))));
      if (!targetUser || !Number.isFinite(lvl) || lvl < 0 || lvl > 200) {
        throw userError('Usage: `+setlevel @user <level>`');
      }
      const target = await guild.members.fetch(targetUser.id).catch(() => null);
      if (!target) throw userError('User server me nahi mila.');
      const rec = levels.record(guild.id, target.id);
      rec.xp = levels.xpForLevel(lvl);
      db.save();
      const granted = await levels.grantRoleRewards(target, lvl).catch(() => []);
      return reply(ok(`${eText('bolt')} <@${target.id}> ab Level **${lvl}** (${rec.xp} XP)${granted.length ? ` · roles: ${granted.join(', ')}` : ''}`));
    }
    case 'levelconfig': {
      needAdmin();
      const c = levels.cfg(guild.id);
      const a = (sub || 'view').toLowerCase();
      if (a === 'on') c.enabled = true;
      if (a === 'off') c.enabled = false;
      if (a === 'announce') {
        const ch = ctx.mentions.channels.first();
        if (ch) c.announceChannelId = ch.id;
        else if ((args[0] || '').toLowerCase() === 'off') c.announceChannelId = null;
        else throw userError('Usage: `+levelconfig announce #channel` ya `+levelconfig announce off`');
      }
      db.save();
      return reply(ok(`${eText('bolt')} Level system ${c.enabled ? 'ON' : 'OFF'} · message XP ${c.xpMin}-${c.xpMax} (${c.cooldownSec}s cooldown) · voice ${c.voiceXpPerMin} XP/min · announce ${c.announceChannelId ? `<#${c.announceChannelId}>` : 'usi channel me jahan level up hua'}`));
    }
    case 'autoreact': {
      const a = (sub || 'list').toLowerCase();
      if (a === 'list' || a === 'view') return reply(autoreact.listPayload(guild));
      needAdmin();
      const target = ctx.mentions.users.first()
        || await client.users.fetch(args.find((x) => /^\d{17,20}$/.test(x)) || '').catch(() => null);
      if (!target) throw userError('Usage: `+autoreact add @user <emoji>` · `+autoreact remove @user` · `+autoreact list`');
      const c = autoreact.cfg(guild.id);
      if (a === 'add') {
        const name = (args.find((x) => /^[a-z0-9_]+$/i.test(x) && !/^\d+$/.test(x)) || 'success').toLowerCase();
        if (!emojis.REGISTRY.includes(name) && !guild.emojis.cache.some((em) => em.name === name)) {
          throw userError(`Emoji \`${name}\` nahi mila. Custom names: ${emojis.REGISTRY.slice(0, 15).join(', ')} …`);
        }
        c.users[target.id] = name;
        db.save();
        return reply(ok(`${eText(name)} <@${target.id}> ke har message par ab auto-reaction lagega.`));
      }
      if (a === 'remove') {
        delete c.users[target.id];
        db.save();
        return reply(ok(`<@${target.id}> ka auto-reaction hata diya.`));
      }
      throw userError('Usage: `+autoreact add @user <emoji>` · `+autoreact remove @user` · `+autoreact list`');
    }
    case 'music': {
      return reply(panels.helpPanel('music'));
    }
    case 'prefix': {
      const arg = (args[0] || '').trim();
      if (!arg || arg.toLowerCase() === 'view') {
        return reply(ok(`${eText('setup')} Is server ka prefix: \`${cfg.prefix || '+'}\` (default \`+\` aur \`$\` bhi chalte hain). Badalne ke liye admin: \`+prefix <new>\``));
      }
      needAdmin();
      if (arg.toLowerCase() === 'reset') { cfg.prefix = null; db.save(); return reply(ok(`${eText('success')} Prefix reset — ab \`+\` hai.`)); }
      if (arg.length > 3 || /\s/.test(arg) || /[<@#&!0-9a-zA-Z]/.test(arg)) throw userError('Prefix 1-3 symbol chars do, jaise `!` `?` `>>` — letters/numbers/space nahi.');
      cfg.prefix = arg; db.save();
      return reply(ok(`${eText('success')} Prefix badal gaya: ab \`${arg}help\` chalega (\`+\` bhi backup me chalega).`));
    }
    default: {
      if (music.isMusicCommand(cmd)) {
        return music.handleCommand(ctx, cmd, args);
      }
      throw userError(`Unknown command \`${cmd}\`. Try \`/help\`, \`+help\` or \`@${client.user.username} help\`.`);
    }
  }
}

// ---------- Slash route ----------
async function onSlash(i) {
  const cmd = i.commandName;
  const sub = i.options.getSubcommand?.(false) || null;
  const mentions = { users: new Map(), channels: new Map(), roles: new Map() };
  const userOpt = i.options.getUser?.('user');
  if (userOpt) mentions.users.set(userOpt.id, userOpt);
  const chanOpt = i.options.getChannel?.('channel');
  if (chanOpt) mentions.channels.set(chanOpt.id, chanOpt);
  const roleOpt = i.options.getRole?.('role');
  if (roleOpt) mentions.roles.set(roleOpt.id, roleOpt);
  mentions.users.first = () => [...mentions.users.values()][0];
  mentions.channels.first = () => [...mentions.channels.values()][0];
  mentions.roles.first = () => [...mentions.roles.values()][0];

  const args = [];
  for (const key of ['name', 'text', 'reason', 'title', 'page', 'emoji']) {
    const v = i.options.getString?.(key);
    if (v) args.push(v);
  }
  for (const key of ['kbps', 'users', 'hours', 'level', 'amount']) {
    const v = i.options.getInteger?.(key);
    if (v != null) args.push(String(v));
  }
  // Slow commands (wizard, VC overwrites, role grants, channel posts)
  // must ack within ~3s or Discord kills the token: defer first.
  const SLOW = ['setup', 'vc', 'dragme', 'specialrole', 'tictactoe', 'hostgame', 'appealpanel', 'ticket', 'antinuke', 'automod', 'admin', 'levelroles', 'addxp', 'setlevel', 'inviteconfig', 'levelconfig', 'invitebonus', 'invitereset'];
  if (SLOW.includes(cmd)) await deferEphemeral(i);
  const ctx = {
    guild: i.guild, member: i.member, user: i.user, channel: i.channel,
    mentions, source: 'slash',
    reply: (payload) => replyOrEdit(i, payload),
  };
  if (cmd === 'setup' && sub === 'config') {
    ctx.configEntries = ['name_template', 'default_limit', 'default_bitrate',
      'max_vcs', 'rename_cooldown', 'auto_transfer']
      .map((k) => [k, i.options.getString?.(k) ?? i.options.getInteger?.(k)])
      .filter(([, v]) => v != null);
  }
  if (cmd === 'setup' && sub === 'jtc') {
    const cat = i.options.getChannel('category');
    if (cat) db.guild(i.guild.id).jtcCategoryId = cat.id;
  }
  await executeCommand(ctx, cmd, sub, args);
}

// ---------- Prefix / mention route ----------
function parsePrefix(message) {
  const content = message.content.trim();
  // @mention prefix: "<@id> command ..." or "<@!id> +command ..."
  const mention = new RegExp(`^<@!?${client.user.id}>\\s*\\+?\\s*`).exec(content);
  if (mention) return content.slice(mention[0].length);
  const guildPrefix = message.guild ? db.guild(message.guild.id).prefix : null;
  for (const p of [...new Set([guildPrefix, ...PREFIXES].filter(Boolean))].sort((a,b)=>b.length-a.length)) {
    if (content.startsWith(p) && content.length > p.length && !/\s/.test(content[p.length])) {
      return content.slice(p.length);
    }
  }
  return null;
}

async function onMessageCommand(message, body) {
  const parts = body.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) {
    return message.reply(panels.helpPanel('home')).catch(() => {});
  }
  const cmd = parts[0].toLowerCase();
  const rest = parts.slice(1);
  const SUB_COMMANDS = ['setup', 'vc', 'specialrole', 'antinuke', 'automod', 'ticket', 'autorole', 'levelroles', 'levelconfig', 'inviteconfig', 'autoreact'];
  let sub = null;
  let args = rest;
  if (SUB_COMMANDS.includes(cmd) && rest.length && !rest[0].startsWith('<@')) {
    sub = rest[0].toLowerCase();
    args = rest.slice(1);
  }
  // Strip mention tokens from args (they are in message.mentions).
  args = args.filter((a) => !/^<@[!&#]?\d+>$/.test(a));
  const ctx = {
    guild: message.guild, member: message.member, user: message.author,
    channel: message.channel, source: 'prefix',
    mentions: {
      users: message.mentions.users, channels: message.mentions.channels,
      roles: message.mentions.roles,
    },
    reply: (payload) => message.reply(payload),
  };
  // message.mentions collections already have .first()
  await executeCommand(ctx, cmd, sub, args);
}

// ---------- Buttons / selects / modals ----------
async function onButton(i) {
  if (i.customId.startsWith('music:')) return music.handleComponent(i);
  if (i.customId === 'ticket:open') return ticket.openTicket(i);
  if (i.customId === 'ticket:claim') return ticket.claimTicket(i);
  if (i.customId === 'ticket:close') return ticket.closeTicket(i);
  const [ns, action] = i.customId.split(':');

  if (ns === 'help') return updateOrEdit(i, panels.helpPanel(action));
  if (ns === 'main') {
    if (action === 'vc') {
      const { channel, rec, error } = vc.controlledVc(i.member);
      if (error) throw userError(error);
      return i.reply(vc.panelPayload(channel, rec, { ephemeral: true }));
    }
    if (action === 'shop') return i.reply(feat.shopPayload(i.user.id, true));
    if (action === 'leaderboard') return i.reply(feat.leaderboardPayload(i.user.id));
    if (action === 'balance') {
      return i.reply(ephemeral(`${eText('leaf')} Balance`, `You have **${db.user(i.user.id).leaves} leaves**.`));
    }
    if (action === 'afk') return i.showModal(modal('afkmodal', 'Set AFK', 'reason', 'AFK reason', 'brb', false));
    if (action === 'games') return i.reply(panels.helpPanel('games'));
    if (action === 'rank') return i.reply(levels.rankPayload(i.guild, i.user));
    if (action === 'levels') return i.reply(levels.leaderboardPayload(i.guild, i.user.id));
    if (action === 'invites') return i.reply(invites.invitesPayload(i.guild, i.user));
    if (action === 'help') return i.reply(panels.helpPanel('home'));
    if (action === 'panel') return i.reply(panels.mainPanel(i.guild, db.guild(i.guild.id), stats(), client));
    if (action === 'denydrags') {
      const u = db.user(i.user.id);
      u.denyDrags = !u.denyDrags;
      db.save();
      return i.reply(ok(`Drags are now **${u.denyDrags ? `denied ${eText('denydrag')}` : `allowed ${eText('success')}`}**.`));
    }
  }

  if (ns === 'vc') {
    const needsUser = ['kick', 'ban', 'permit', 'transfer', 'unban'];
    if (needsUser.includes(action)) {
      return i.reply(ephemeral(`${eText('mic')} ${action} user`, 'Pick a user:',
        [userSelectRow(`vcselect:${action}`, `Select user to ${action}`)], { accent: THEME.vc }));
    }
    const needsValue = {
      rename: 'New VC name', status: 'VC status text',
      bitrate: 'Bitrate kbps (8-384)', limit: 'User limit (0-99)',
    };
    if (needsValue[action]) {
      return i.showModal(modal(`vcmodal:${action}`, needsValue[action], 'value',
        needsValue[action], '', action !== 'status'));
    }
    if (action === 'banlist' || action === 'info') {
      return i.reply(ephemeral(`${eText('mic')} VC Info`, await vc.vcAction(client, i.member, action),
        [], { accent: THEME.vc }));
    }
    if (action === 'refresh') {
      const { channel, rec, error } = vc.controlledVc(i.member);
      if (error) throw userError(error);
      if (i.message.editable) await updateOrEdit(i, vc.panelPayload(channel, rec));
      else await i.reply(vc.panelPayload(channel, rec, { ephemeral: true }));
      return undefined;
    }
    if (!['lock', 'unlock', 'hide', 'unhide', 'claim'].includes(action)) {
      return i.reply(err('This panel is outdated — run \`/setup panel\` for a fresh one.'));
    }
    await deferEphemeral(i); // overwrite sync can exceed the 3s ack window
    const result = await vc.vcAction(client, i.member, action);
    await replyOrEdit(i, ok(result));
    const { channel, rec } = vc.controlledVc(i.member);
    if (channel && rec && i.message.editable) {
      await i.message.edit(vc.panelPayload(channel, rec)).catch(() => {});
    }
    return undefined;
  }

  if (ns === 'dragreq') {
    const [, verdict, requesterId] = i.customId.split(':');
    const key = `${i.guild.id}:${requesterId}`;
    const req = dragRequests.get(key);
    if (!req || req.expires < Date.now()) return i.reply(err('This drag request expired.'));
    if (i.user.id !== req.ownerId && !vc.isAdmin(i.member)) {
      return i.reply(err('Only the VC owner or staff can answer this request.'));
    }
    dragRequests.delete(key);
    if (verdict === 'deny') {
      return updateOrEdit(i, panel(`${eText('drag')} Drag Denied`, `<@${requesterId}>'s drag request was denied by <@${i.user.id}>.`,
        [], { accent: THEME.danger }));
    }
    await i.deferUpdate();
    const requester = await i.guild.members.fetch(requesterId).catch(() => null);
    const dest = await i.guild.channels.fetch(req.destId).catch(() => null);
    if (!requester?.voice.channel || !dest) {
      return updateOrEdit(i, panel(`${eText('drag')} Drag Failed`, 'Requester left voice or the VC is gone.', [], { accent: THEME.danger }));
    }
    await queue.run(() => requester.voice.setChannel(dest), { label: 'drag accept move' });
    return updateOrEdit(i, panel(`${eText('drag')} Drag Accepted`,
      `<@${requesterId}> was dragged into **${dest.name}** by <@${i.user.id}>.`, [], { accent: THEME.leaf }));
  }

  if (ns === 'drop' && action === 'claim') {
    const amount = feat.claimDrop(i.message.id, i.user.id);
    if (!amount) return i.reply(err('Too late — this drop was already claimed or expired.'));
    return updateOrEdit(i, panel(`${eText('leaf')} Leaf Drop Claimed`,
      `<@${i.user.id}> claimed **${amount} leaves**! Balance: **${db.user(i.user.id).leaves} ${eText('leaf')}**`,
      [], { accent: THEME.leaf }));
  }

  if (ns === 'ttt') {
    const game = feat.games.get(i.message.id);
    if (!game) return i.reply(err('This game has ended.'));
    const idx = Number(action);
    const mark = i.user.id === game.x ? 'X' : i.user.id === game.o ? 'O' : null;
    if (!mark) return i.reply(err('You are not in this game.'));
    if (feat.winner(game.board)) return i.reply(err('Game already finished.'));
    if (game.turn !== mark) return i.reply(err('Not your turn.'));
    if (game.board[idx]) return i.reply(err('That square is taken.'));
    game.board[idx] = mark;
    game.turn = mark === 'X' ? 'O' : 'X';
    await updateOrEdit(i, feat.tttPayload(game));
    if (feat.winner(game.board)) feat.games.delete(i.message.id);
    return undefined;
  }

  if (ns === 'lobby') {
    const lobby = db.data.lobbies[i.message.id];
    if (!lobby) return i.reply(err('This lobby no longer exists.'));
    const isHost = i.user.id === lobby.hostId;
    if (action === 'join') {
      if (lobby.started) return i.reply(err('Game already started.'));
      if (!lobby.players.includes(i.user.id)) { lobby.players.push(i.user.id); lobby.alive.push(i.user.id); }
    } else if (action === 'leave') {
      if (isHost) return i.reply(err('Host cannot leave — use End.'));
      lobby.players = lobby.players.filter((id) => id !== i.user.id);
      lobby.alive = lobby.alive.filter((id) => id !== i.user.id);
    } else if (action === 'start') {
      if (!isHost) return i.reply(err('Only the host can start.'));
      if (lobby.players.length < 2) return i.reply(err('Need at least 2 players.'));
      lobby.started = true;
    } else if (action === 'eliminate') {
      if (!isHost) return i.reply(err('Only the host can eliminate.'));
      if (!lobby.started) return i.reply(err('Start the game first.'));
      if (lobby.alive.length <= 1) return i.reply(err('Only one player left.'));
      return i.reply(ephemeral(`${eText('eliminate')} Eliminate`, 'Pick who gets eliminated:',
        [selectRow(`lobbyselect:${i.message.id}`, 'Choose a player…',
          lobby.alive.map((id) => ({ value: id, label: `Player ${id.slice(-4)}`, description: `<@${id}>`, emoji: e('eliminate') })))],
        { accent: THEME.game }));
    } else if (action === 'end') {
      if (!isHost) return i.reply(err('Only the host can end the game.'));
      delete db.data.lobbies[i.message.id];
      db.save();
      return updateOrEdit(i, panel(`${eText('end')} Game Ended`, `Host <@${lobby.hostId}> ended **${lobby.title}**.`, [], { accent: THEME.game }));
    }
    db.save();
    return updateOrEdit(i, feat.lobbyPayload(lobby));
  }

  if (ns === 'appeal') {
    const key = `${i.guild.id}:${i.user.id}`;
    const appeal = db.data.appeals[key];
    if (action === 'reason') {
      const muted = i.member.voice?.serverMute;
      return i.reply(ephemeral(`${eText('banlist')} Mute Status`, [
        muted ? `${eText('muted')} You are currently **server-muted** in voice.` : `${eText('volume')} You are not server-muted right now.`,
        appeal ? `Appeal: **${appeal.status}** — “${appeal.reason}”` : 'No appeal on record.',
      ].join('\n'), [], { accent: THEME.danger }));
    }
    if (action === 'claim') {
      if (appeal?.status !== 'approved') {
        return i.reply(err('No approved appeal to claim. Submit an appeal first.'));
      }
      if (!i.member.voice?.channel) return i.reply(err('Join a voice channel first, then claim.'));
      await deferEphemeral(i);
      await i.member.voice.setMute(false, 'Mute appeal approved — claimed').catch(() => {});
      delete db.data.appeals[key];
      db.save();
      return replyOrEdit(i, ok(`${eText('unlock')} Unmuted. Be nice in VC!`));
    }
    // open
    if (!i.member.voice?.serverMute) {
      return i.reply(err('You are not server-muted in voice right now, so there is nothing to appeal.'));
    }
    return i.showModal(modal('appealmodal', 'Voice mute appeal', 'reason',
      'Why should you be unmuted?', 'Be honest and brief', true, true));
  }

  if (ns === 'appealreview') {
    if (!i.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      return i.reply(err('Moderators only.'));
    }
    const [, verdict, userId] = i.customId.split(':');
    const key = `${i.guild.id}:${userId}`;
    await i.deferUpdate();
    const member = await i.guild.members.fetch(userId).catch(() => null);
    if (verdict === 'approve') {
      db.data.appeals[key] = { ...(db.data.appeals[key] || {}), status: 'approved', reviewedBy: i.user.id };
      if (member?.voice?.channel) await member.voice.setMute(false, `Mute appeal approved by ${i.user.tag}`).catch(() => {});
    } else {
      db.data.appeals[key] = { ...(db.data.appeals[key] || {}), status: 'denied', reviewedBy: i.user.id };
    }
    db.save();
    logger.info('appeal', `${verdict} for ${userId} by ${i.user.tag}`, i.guild.id);
    return updateOrEdit(i, panel(`${eText('muted')} Mute Appeal Reviewed`,
      `<@${userId}>'s appeal was **${verdict === 'approve' ? `approved ${eText('success')} (unmuted if in VC, else claim via Unmute Me)` : `denied ${eText('error')}`}** by <@${i.user.id}>.`,
      [], { accent: verdict === 'approve' ? THEME.leaf : THEME.danger }));
  }
  // Unknown/legacy component (old panel, another bot's button): ack it,
  // otherwise Discord shows "interaction failed" and logs Unknown interaction.
  return i.reply(err('This panel is outdated — run \`/setup panel\` for a fresh one.'));
}

async function onSelect(i) {
  if (i.customId === 'musicsearch') return music.handleComponent(i);
  if (await menus.handleMenuSelect(i)) return undefined;
  const [ns, action] = i.customId.split(':');
  if (ns === 'vcselect') {
    await i.deferUpdate();
    const targetId = i.values[0];
    const result = await vc.vcAction(client, i.member, action, targetId);
    return updateOrEdit(i, ephemeral(`${eText('leaf')} Done`, result, [], { accent: THEME.vc }));
  }
  if (ns === 'shop') {
    await i.deferUpdate(); // role create/add can exceed the 3s ack window
    try {
      const result = await feat.buyItem(i.guild, i.member, i.values[0]);
      await updateOrEdit(i, feat.shopPayload(i.user.id, false));
      return i.followUp(ok(result));
    } catch (e) {
      // e.g. insufficient balance: refresh shop (shows balance) + tell user.
      await updateOrEdit(i, feat.shopPayload(i.user.id, false)).catch(() => {});
      if (isUserError(e)) return i.followUp(err(e.message));
      throw e;
    }
  }
  if (ns === 'lobbyselect') {
    const lobby = db.data.lobbies[action];
    if (!lobby) return i.reply(err('This lobby no longer exists.'));
    if (i.user.id !== lobby.hostId) return i.reply(err('Only the host can eliminate.'));
    const victim = i.values[0];
    lobby.alive = lobby.alive.filter((id) => id !== victim);
    db.save();
    await i.deferUpdate();
    const msg = await i.channel.messages.fetch(action).catch(() => null);
    if (msg) await msg.edit(feat.lobbyPayload(lobby)).catch(() => {});
    const left = lobby.alive.length === 1 ? `\n${eText('trophy')} <@${lobby.alive[0]}> wins the game!` : '';
    return updateOrEdit(i, ephemeral(`${eText('eliminate')} Elimination`, `<@${victim}> was eliminated!${left}`, [], { accent: THEME.game }));
  }
  return i.reply(err('This panel is outdated — run \`/setup panel\` for a fresh one.'));
}

async function onModal(i) {
  if (i.customId.startsWith('vcmodal:')) {
    await deferEphemeral(i);
    const value = i.fields.getTextInputValue('value')?.trim();
    const action = i.customId.split(':')[1];
    const arg = ['bitrate', 'limit'].includes(action) ? Number(value) : value;
    return replyOrEdit(i, ok(await vc.vcAction(client, i.member, action, arg)));
  }
  if (i.customId === 'afkmodal') {
    const reason = (i.fields.getTextInputValue('reason')?.trim() || 'AFK').slice(0, 120);
    const u = db.user(i.user.id);
    u.afk = { reason, since: Date.now(), mentions: [], oldNick: i.member.nickname };
    db.save();
    return i.reply(panels.afkPanel(i.user.id, u.afk));
  }
  if (i.customId === 'appealmodal') {
    await deferEphemeral(i);
    const reason = i.fields.getTextInputValue('reason')?.trim() || '(no reason)';
    const cfg = db.guild(i.guild.id);
    const channelId = cfg.appealChannelId || process.env.APPEAL_CHANNEL_ID;
    const channel = channelId ? await i.guild.channels.fetch(channelId).catch(() => null) : null;
    if (!channel) throw userError('Appeal channel not set. Ask an admin to run \`/setup wizard\`.');
    db.data.appeals[`${i.guild.id}:${i.user.id}`] = { status: 'pending', reason, at: Date.now() };
    db.save();
    await channel.send(panels.appealReviewPanel(i.user.id, reason));
    logger.info('appeal', `new appeal from ${i.user.tag}`, i.guild.id);
    return replyOrEdit(i, ok('Appeal sent to the moderators.'));
  }
  return i.reply(err('This form is outdated — open a fresh panel and try again.'));
}

client.on('interactionCreate', async (interaction) => {
  const label = interaction.commandName || interaction.customId || 'unknown';
  try {
    if (interaction.isChatInputCommand()) await onSlash(interaction);
    else if (interaction.isButton()) await onButton(interaction);
    else if (interaction.isAnySelectMenu()) await onSelect(interaction);
    else if (interaction.isModalSubmit()) await onModal(interaction);
    else return undefined;
    // Safety net: an unacknowledged interaction shows "interaction failed".
    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply(err('This panel is outdated — run \`/setup panel\` for a fresh one.')).catch(() => {});
    }
  } catch (e) {
    if (isExpiredInteraction(e)) {
      logger.warn('interaction', `${label}: expired before ack (10062), dropped`, interaction.guildId);
      return undefined;
    }
    const kind = await respondError(interaction, e);
    if (kind === 'user') logger.warn('interaction', `${label}: ${e.message}`, interaction.guildId);
    else if (kind === 'expired') logger.warn('interaction', `${label}: expired before ack (10062), dropped`, interaction.guildId);
    else logger.error('interaction', `${label}: ${e.stack || e.message}`, interaction.guildId);
  }
  return undefined;
});

// ---------- Messages: AFK, drops, prefix/mention commands ----------
client.on('messageCreate', async (message) => {
  if (!message.guild) return;
  // Infra channels auto-clean: text/embed messages delete after 10s (panels with buttons stay).
  const cfg0 = db.guild(message.guild.id);
  const infra = [cfg0.interfaceChannelId, cfg0.dragChannelId, cfg0.unmuteChannelId, cfg0.panelChannelId].filter(Boolean);
  if (infra.includes(message.channel.id) && !(message.components && message.components.length)) {
    setTimeout(() => message.delete().catch(() => {}), 10000);
  }
  if (message.author.bot) return;
  if (await automod.checkMessage(client, message).catch(() => null)) return;
  autoreact.onMessage(message).catch(() => {});
  try {
    const author = db.user(message.author.id);
    const body = parsePrefix(message);
    if (author.afk && body === null) {
      const afk = author.afk;
      author.afk = null;
      db.save();
      if (message.member?.manageable) {
        await message.member.setNickname(afk.oldNick || null).catch(() => {});
      }
      message.reply(panels.welcomeBackPanel(message.author.id, afk))
        .then((m) => setTimeout(() => m.delete().catch(() => {}), 15000)).catch(() => {});
    }
    for (const mentioned of message.mentions.users.values()) {
      if (mentioned.id === message.author.id || mentioned.id === client.user.id) continue;
      const u = db.data.users[mentioned.id];
      if (u?.afk) {
        u.afk.mentions = [...(u.afk.mentions || []), { by: message.author.id, url: message.url }].slice(-20);
        db.save();
        await message.reply(panels.afkMentionPanel(mentioned.id, u.afk)).catch(() => {});
      }
    }
    await feat.maybeDrop(message).catch((e) => logger.warn('drop', e.message, message.guild.id));
    if (body !== null) await onMessageCommand(message, body);
    else await levels.onMessage(message).catch((e) => logger.warn('levels', e.message, message.guild.id));
  } catch (e) {
    if (isUserError(e)) logger.warn('message', e.message, message.guild.id);
    else logger.error('message', e.stack || e.message, message.guild.id);
    await message.reply(panel(`${eText('warning')} Deadline`, e.message || 'Something went wrong.', [], { accent: THEME.danger })).catch(() => {});
  }
});

client.on('voiceStateUpdate', (oldState, newState) => {
  queue.run(() => vc.onVoiceStateUpdate(oldState, newState),
    { key: `voice:${newState.guild.id}:${newState.id}`, label: 'voice state' })
    .catch((e) => logger.error('voice', e.message, newState.guild.id));
});

client.on('guildCreate', (guild) => {
  automod.ensureNativeRules(guild, db.guild(guild.id)).catch(() => {});
});

client.once('ready', async () => {
  logger.info('ready', `${eText('leaf')} Deadline online as ${client.user.tag} · prefixes ${PREFIXES.join(' ')} + @mention · guilds ${client.guilds.cache.size}`);
  // Custom emojis: auto-upload application emojis; no unicode fallback.
  const r = await queue.run(() => emojis.syncEmojis(client), { key: 'emojis', label: 'emoji sync' })
    .catch((e) => ({ failed: [{ name: '*', error: e.message }] }));
  if (r.skipped) logger.info('emoji', `auto-upload skipped (${r.skipped}); icons absent until sync`);
  else logger.info('emoji', `custom emojis: ${r.uploaded} uploaded, ${r.reused} reused, ${r.failed.length} failed`);
  if (r.failed.length) logger.warn('emoji', `failed: ${r.failed.map((f) => `${f.name}:${f.error}`).join('; ')}`);
  const rec = await vc.reconcileTempVcs(client).catch(()=>null);
  if (rec) logger.info('reconcile', `temp VCs kept=${rec.kept} pruned=${rec.pruned} empty-scheduled=${rec.scheduled}`);
  setInterval(()=>vc.reconcileTempVcs(client).catch(()=>{}), 5*60e3).unref?.();
  for (const guild of client.guilds.cache.values()) {
    automod.ensureNativeRules(guild, db.guild(guild.id)).catch(() => {});
  }
  feat.sweepTempRoles(client).catch(() => {});
  setInterval(() => feat.sweepTempRoles(client).catch(() => {}), 60e3).unref?.();
});

if (process.env.PORT) {
  require('node:http').createServer((req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,bot:client.user?.tag||null,guilds:client.guilds.cache.size}));}).listen(process.env.PORT,()=>logger.info('http',`health server on ${process.env.PORT}`));
}
if (!process.env.DISCORD_TOKEN) {
  console.error('Missing DISCORD_TOKEN. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
client.on('shardDisconnect', (event, id) => logger.warn('client', `shard ${id} disconnected code=${event?.code}`));
client.on('shardReconnecting', (id) => logger.warn('client', `shard ${id} reconnecting`));
client.on('shardResume', (id, replayed) => logger.info('client', `shard ${id} resumed, replayed=${replayed}`));
client.on('invalidated', () => logger.error('client', 'session invalidated'));
logger.info('login', `token present=${Boolean(process.env.DISCORD_TOKEN)} length=${(process.env.DISCORD_TOKEN || '').length} clientId set=${Boolean(process.env.CLIENT_ID)}`);
fetch('https://discord.com/api/v10/gateway', { signal: AbortSignal.timeout(10000) })
  .then(async (r) => logger.info('login', `discord gateway REST check status=${r.status}`))
  .catch((e) => logger.error('login', `discord gateway REST check failed: ${e.message}`));
const loginTimer = setTimeout(() => {
  if (!client.isReady()) logger.warn('login', 'still not ready after 30s — gateway login slow or blocked, check intents/token/network');
}, 30000);
loginTimer.unref?.();
client.login(process.env.DISCORD_TOKEN).then(() => clearTimeout(loginTimer)).catch((e) => {
  clearTimeout(loginTimer);
  logger.error('login', e.message);
  process.exit(1);
});
