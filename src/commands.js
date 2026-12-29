'use strict';
const { SlashCommandBuilder, ChannelType, PermissionFlagsBits } = require('discord.js');

const vcSub = (name, description, extra) => {
  const sub = (s) => s.setName(name).setDescription(description);
  return extra ? (s) => extra(sub(s)) : sub;
};
const userOpt = (s) => s.addUserOption((o) => o.setName('user').setDescription('Target user').setRequired(true));

const commands = [
  new SlashCommandBuilder().setName('help').setDescription('Show all Deadline commands')
    .addStringOption((o) => o.setName('page').setDescription('Help category')
      .addChoices({ name: 'Voice', value: 'vc' }, { name: 'Leaves', value: 'leaves' },
        { name: 'Levels + Invites', value: 'progress' },
        { name: 'Games', value: 'games' }, { name: 'Admin', value: 'admin' })),
  new SlashCommandBuilder().setName('health').setDescription('Bot health: uptime, ping, queue, emojis'),
  new SlashCommandBuilder().setName('panel').setDescription('Show the Deadline main control panel'),
  new SlashCommandBuilder().setName('setup').setDescription('Configure Deadline for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('jtc').setDescription('Set the join-to-create voice channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Join-to-create VC').setRequired(true).addChannelTypes(ChannelType.GuildVoice))
      .addChannelOption((o) => o.setName('category').setDescription('Category for created VCs').addChannelTypes(ChannelType.GuildCategory)))
    .addSubcommand((s) => s.setName('appeals').setDescription('Set the voice-mute appeal channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Appeal review channel').setRequired(true).addChannelTypes(ChannelType.GuildText)))
    .addSubcommand((s) => s.setName('drops').setDescription('Set the leaf-drop channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Drop channel').setRequired(true).addChannelTypes(ChannelType.GuildText)))
    .addSubcommand((s) => s.setName('wizard').setDescription('Auto-create category, interface, drag, unmute, appeal-review + join-to-create'))
    .addSubcommand((s) => s.setName('panel').setDescription('Post the main control panel in this channel'))
    .addSubcommand((s) => s.setName('emojis').setDescription('Upload/re-sync custom button emojis (application emojis)'))
    .addSubcommand((s) => s.setName('config').setDescription('Tune VC infra for this server')
      .addStringOption((o) => o.setName('name_template').setDescription('VC name, {user} = display name').setMaxLength(90))
      .addIntegerOption((o) => o.setName('default_limit').setDescription('Default VC user limit 0-99').setMinValue(0).setMaxValue(99))
      .addIntegerOption((o) => o.setName('default_bitrate').setDescription('Default bitrate kbps 8-384').setMinValue(8).setMaxValue(384))
      .addIntegerOption((o) => o.setName('max_vcs').setDescription('Max temp VCs in this server').setMinValue(1).setMaxValue(500))
      .addIntegerOption((o) => o.setName('rename_cooldown').setDescription('Rename cooldown seconds').setMinValue(0).setMaxValue(3600))
      .addIntegerOption((o) => o.setName('auto_transfer').setDescription('Auto-transfer minutes after owner leaves (0=off)').setMinValue(0).setMaxValue(120)))
    .addSubcommand((s) => s.setName('reset').setDescription('Clear Deadline config for this server (channels stay)'))
    .addSubcommand((s) => s.setName('logs').setDescription('Set Discord log channel (warn/error logs)')
      .addChannelOption((o) => o.setName('channel').setDescription('Log channel').setRequired(true).addChannelTypes(ChannelType.GuildText)))
    .addSubcommand((s) => s.setName('view').setDescription('View current setup')),
  new SlashCommandBuilder().setName('vc').setDescription('Control your temporary voice channel')
    .addSubcommand(vcSub('panel', 'Show the VC control panel'))
    .addSubcommand(vcSub('lock', 'Lock your VC'))
    .addSubcommand(vcSub('unlock', 'Unlock your VC'))
    .addSubcommand(vcSub('hide', 'Hide your VC'))
    .addSubcommand(vcSub('unhide', 'Unhide your VC'))
    .addSubcommand(vcSub('claim', 'Claim this VC if the owner left'))
    .addSubcommand(vcSub('info', 'Show VC info'))
    .addSubcommand(vcSub('banlist', 'Show banned + permitted users'))
    .addSubcommand(vcSub('kick', 'Kick a user from your VC', userOpt))
    .addSubcommand(vcSub('ban', 'Ban a user from your VC', userOpt))
    .addSubcommand(vcSub('unban', 'Unban a user from your VC', userOpt))
    .addSubcommand(vcSub('permit', 'Permit a user to join your locked VC', userOpt))
    .addSubcommand(vcSub('transfer', 'Transfer VC ownership', userOpt))
    .addSubcommand(vcSub('rename', 'Rename your VC', (s) => s.addStringOption((o) => o.setName('name').setDescription('New name').setRequired(true).setMaxLength(90))))
    .addSubcommand(vcSub('status', 'Set your VC status', (s) => s.addStringOption((o) => o.setName('text').setDescription('Status text (empty clears)').setMaxLength(100))))
    .addSubcommand(vcSub('bitrate', 'Set VC bitrate in kbps', (s) => s.addIntegerOption((o) => o.setName('kbps').setDescription('8-384').setRequired(true).setMinValue(8).setMaxValue(384))))
    .addSubcommand(vcSub('limit', 'Set VC user limit (0 = unlimited)', (s) => s.addIntegerOption((o) => o.setName('users').setDescription('0-99').setRequired(true).setMinValue(0).setMaxValue(99)))),
  new SlashCommandBuilder().setName('dragme').setDescription('Drag yourself into a user\'s VC (if allowed)')
    .addUserOption((o) => o.setName('user').setDescription('User whose VC to join').setRequired(true)),
  new SlashCommandBuilder().setName('denydrags').setDescription('Toggle whether others can drag into your VC'),
  new SlashCommandBuilder().setName('afk').setDescription('Set your AFK status')
    .addStringOption((o) => o.setName('reason').setDescription('AFK reason').setMaxLength(120)),
  new SlashCommandBuilder().setName('balance').setDescription('Check leaf balance')
    .addUserOption((o) => o.setName('user').setDescription('User to check')),
  new SlashCommandBuilder().setName('leaderboard').setDescription('Leaf leaderboard'),
  new SlashCommandBuilder().setName('shop').setDescription('Leaf shop — temporary roles'),
  new SlashCommandBuilder().setName('specialrole').setDescription('Give/remove a temporary special role (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((s) => s.setName('give').setDescription('Give a temporary role')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
      .addIntegerOption((o) => o.setName('hours').setDescription('Duration in hours').setRequired(true).setMinValue(1).setMaxValue(720)))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove a temporary role early')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))),
  new SlashCommandBuilder().setName('tictactoe').setDescription('Challenge someone to tic-tac-toe')
    .addUserOption((o) => o.setName('user').setDescription('Opponent').setRequired(true)),
  new SlashCommandBuilder().setName('hostgame').setDescription('Host an elimination lobby game')
    .addStringOption((o) => o.setName('title').setDescription('Game title').setMaxLength(60)),
  new SlashCommandBuilder().setName('appealpanel').setDescription('Post the voice-mute appeal panel (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('antinuke').setDescription('Antinuke protection (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('on').setDescription('Enable antinuke'))
    .addSubcommand((s) => s.setName('off').setDescription('Disable antinuke'))
    .addSubcommand((s) => s.setName('whitelist').setDescription('Whitelist a user').addUserOption((o) => o.setName('user').setDescription('User').setRequired(true)))
    .addSubcommand((s) => s.setName('view').setDescription('View antinuke config')),
  new SlashCommandBuilder().setName('automod').setDescription('Automod 75 rules (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('on').setDescription('Enable automod'))
    .addSubcommand((s) => s.setName('off').setDescription('Disable automod'))
    .addSubcommand((s) => s.setName('rules').setDescription('List all 75 rules'))
    .addSubcommand((s) => s.setName('setup').setDescription('Create Discord native AutoMod rules'))
    .addSubcommand((s) => s.setName('view').setDescription('View automod config')),
  new SlashCommandBuilder().setName('ticket').setDescription('Ticket system')
    .addSubcommand((s) => s.setName('setup').setDescription('Setup ticket panel (admin)'))
    .addSubcommand((s) => s.setName('open').setDescription('Open a ticket'))
    .addSubcommand((s) => s.setName('close').setDescription('Close this ticket'))
    .addSubcommand((s) => s.setName('claim').setDescription('Claim this ticket (staff)')),
  new SlashCommandBuilder().setName('invites').setDescription('Invite tracker: kitne invites kiye')
    .addUserOption((o) => o.setName('user').setDescription('User to check')),
  new SlashCommandBuilder().setName('inviteleaderboard').setDescription('Top inviters leaderboard'),
  new SlashCommandBuilder().setName('rank').setDescription('Level rank card')
    .addUserOption((o) => o.setName('user').setDescription('User to check')),
  new SlashCommandBuilder().setName('levels').setDescription('Level leaderboard'),
  new SlashCommandBuilder().setName('levelroles').setDescription('Level role rewards')
    .addSubcommand((s) => s.setName('list').setDescription('List level role rewards'))
    .addSubcommand((s) => s.setName('add').setDescription('Add a role reward (admin)')
      .addIntegerOption((o) => o.setName('level').setDescription('Level').setRequired(true).setMinValue(1).setMaxValue(200))
      .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove a role reward (admin)')
      .addIntegerOption((o) => o.setName('level').setDescription('Level').setRequired(true).setMinValue(1).setMaxValue(200))),
  new SlashCommandBuilder().setName('inviteconfig').setDescription('Invite tracker config (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('on').setDescription('Enable invite tracker'))
    .addSubcommand((s) => s.setName('off').setDescription('Disable invite tracker'))
    .addSubcommand((s) => s.setName('log').setDescription('Set invite log channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Log channel').setRequired(true).addChannelTypes(ChannelType.GuildText)))
    .addSubcommand((s) => s.setName('view').setDescription('View invite config')),
  new SlashCommandBuilder().setName('levelconfig').setDescription('Level system config (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('on').setDescription('Enable level system'))
    .addSubcommand((s) => s.setName('off').setDescription('Disable level system'))
    .addSubcommand((s) => s.setName('announce').setDescription('Set level-up announce channel')
      .addChannelOption((o) => o.setName('channel').setDescription('Announce channel').setRequired(true).addChannelTypes(ChannelType.GuildText)))
    .addSubcommand((s) => s.setName('view').setDescription('View level config')),
  new SlashCommandBuilder().setName('autoreact').setDescription('Auto-reaction on a user messages (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('list').setDescription('List auto-reactions'))
    .addSubcommand((s) => s.setName('add').setDescription('Add auto-reaction for a user')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
      .addStringOption((o) => o.setName('emoji').setDescription('Custom emoji name, e.g. success')))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove auto-reaction')
      .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))),
  new SlashCommandBuilder().setName('admin').setDescription('Admin menu (setup/automod/antinuke/ticket)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
];

module.exports = { commands };
