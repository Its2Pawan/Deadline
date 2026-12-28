'use strict';
const db = require('./db');
const { panel, btn, row, ButtonStyle, THEME } = require('./components');
const panels = require('./panels');
const { e, eText } = require('./emojis');
const { userError } = require('./errors');

// ---------- Shop (temporary roles) ----------
const SHOP = [
  { id: 'leaf-sprout', name: 'Leaf Sprout', emoji: 'sprout', price: 100, hours: 24, color: 0x57f287 },
  { id: 'leaf-guardian', name: 'Leaf Guardian', emoji: 'guardian', price: 350, hours: 72, color: 0x2ecc71 },
  { id: 'golden-leaf', name: 'Golden Leaf', emoji: 'goldenleaf', price: 1000, hours: 168, color: 0xf1c40f },
];

function shopPayload(userId, isEphemeral = false) {
  return panels.shopPanel(userId, SHOP, isEphemeral);
}

async function buyItem(guild, member, itemId) {
  const item = SHOP.find((i) => i.id === itemId);
  if (!item) throw userError('Unknown shop item.');
  const u = db.user(member.id); // normalized: never NaN/undefined
  if (u.leaves < item.price) {
    throw userError(`You need ${item.price} ${eText('leaf')}, you have ${u.leaves} ${eText('leaf')}.`);
  }
  // Check we can actually grant the role BEFORE charging anything.
  const me = guild.members.me;
  if (!me?.permissions.has('ManageRoles')) {
    throw userError('I need the **Manage Roles** permission to sell shop roles. Ask an admin.');
  }
  let role = guild.roles.cache.find((r) => (r.name === item.name || r.name.endsWith(` ${item.name}`)) && !r.managed);
  if (role && me.roles.highest.position <= role.position) {
    throw userError(`My highest role must be above **${item.name}** to grant it. Ask an admin.`);
  }
  if (!role) role = await guild.roles.create({ name: item.name, color: item.color, reason: 'Leaf shop temporary role' });
  await member.roles.add(role, 'Leaf shop purchase'); // throws -> no charge
  u.leaves -= item.price;
  // Re-buying the same role extends its expiry instead of stacking records
  // (a stacked early record would strip the role while a later one is live).
  const existing = db.data.tempRoles.find(
    (t) => t.guildId === guild.id && t.userId === member.id && t.roleId === role.id);
  if (existing) existing.expiresAt = Math.max(existing.expiresAt, Date.now()) + item.hours * 3600e3;
  else {
    db.data.tempRoles.push({
      guildId: guild.id, userId: member.id, roleId: role.id,
      expiresAt: Date.now() + item.hours * 3600e3, label: item.name,
    });
  }
  db.save();
  return `You bought **${item.name}** for ${item.hours}h. Balance: **${u.leaves} ${eText('leaf')}**`;
}

async function giveTempRole(guild, userId, role, hours, label) {
  const member = await guild.members.fetch(userId);
  await member.roles.add(role, label || 'Temporary special role');
  const existing = db.data.tempRoles.find(
    (t) => t.guildId === guild.id && t.userId === userId && t.roleId === role.id);
  if (existing) existing.expiresAt = Math.max(existing.expiresAt, Date.now()) + hours * 3600e3;
  else {
    db.data.tempRoles.push({
      guildId: guild.id, userId, roleId: role.id,
      expiresAt: Date.now() + hours * 3600e3, label: label || role.name,
    });
  }
  db.save();
}

async function sweepTempRoles(client) {
  const now = Date.now();
  const due = db.data.tempRoles.filter((t) => t.expiresAt <= now);
  if (!due.length) return;
  db.data.tempRoles = db.data.tempRoles.filter((t) => t.expiresAt > now);
  db.save();
  for (const t of due) {
    try {
      const guild = await client.guilds.fetch(t.guildId);
      const member = await guild.members.fetch(t.userId).catch(() => null);
      if (member) await member.roles.remove(t.roleId, 'Temporary role expired').catch(() => {});
    } catch { /* guild gone */ }
  }
}

// ---------- Leaf drops ----------
const activeDrops = new Map(); // messageId -> amount

async function maybeDrop(message) {
  if (message.author.bot || !message.guild) return;
  const cfg = db.guild(message.guild.id);
  const dropChannel = cfg.dropChannelId || process.env.DROP_CHANNEL_ID;
  if (dropChannel && message.channel.id !== dropChannel) return;
  const chance = cfg.dropChance ?? Number(process.env.DROP_CHANCE || 0.02);
  if (Math.random() > chance) return;
  const min = Number(process.env.DROP_MIN || 10);
  const max = Number(process.env.DROP_MAX || 60);
  const amount = min + Math.floor(Math.random() * (max - min + 1));
  const sent = await message.channel.send(panel(`${eText('leaf')} Leaf Drop!`,
    `**${amount} leaves** fell from the tree. First to claim keeps them!`,
    [row(btn('drop:claim', 'Claim', ButtonStyle.Success, e('leaf')))])).catch(() => null);
  if (sent) {
    activeDrops.set(sent.id, amount);
    setTimeout(() => activeDrops.delete(sent.id), 5 * 60e3).unref?.();
  }
}

function claimDrop(messageId, userId) {
  const amount = activeDrops.get(messageId);
  if (!amount) return null;
  activeDrops.delete(messageId);
  db.user(userId).leaves += amount;
  db.save();
  return amount;
}

function leaderboardPayload(viewerId) {
  return panels.leaderboardPanel(viewerId);
}

// ---------- Tic-tac-toe ----------
const games = new Map(); // messageId -> { x, o, board:[9], turn }
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
function winner(board) {
  for (const [a, b, c] of LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  }
  return board.every(Boolean) ? 'draw' : null;
}
function tttPayload(game) {
  const mark = (i) => (game.board[i] === 'X' ? 'error' : game.board[i] === 'O' ? 'circle' : 'square');
  const rows = [0, 1, 2].map((r) => row(...[0, 1, 2].map((c) => {
    const i = r * 3 + c;
    return btn(`ttt:${i}`, game.board[i] || '·', game.board[i] ? ButtonStyle.Secondary : ButtonStyle.Primary, e(mark(i)));
  })));
  const w = winner(game.board);
  const status = w === 'draw' ? `${eText('draw')} Draw!`
    : w ? `${eText('trophy')} <@${w === 'X' ? game.x : game.o}> wins!`
    : `Turn: <@${game.turn === 'X' ? game.x : game.o}> (${game.turn})`;
  return panel(`${eText('games')} Tic-Tac-Toe`, `${eText('error')} <@${game.x}> vs ${eText('circle')} <@${game.o}>\n${status}`, rows);
}

// ---------- Elimination lobby ----------
function lobbyPayload(lobby) {
  return panels.lobbyPanel(lobby);
}

// ---------- Appeal panel ----------
function appealPanelPayload() {
  return panels.appealPanel();
}

module.exports = {
  SHOP, shopPayload, buyItem, giveTempRole, sweepTempRoles,
  maybeDrop, claimDrop, leaderboardPayload,
  games, winner, tttPayload, lobbyPayload, appealPanelPayload,
};
