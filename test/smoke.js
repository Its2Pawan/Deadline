'use strict';
process.env.DATA_FILE = require('node:path').join(__dirname, 'test-data.json');
const assert = require('node:assert');
const fs = require('node:fs');

const { panel, ephemeral, btn, row } = require('../src/components');
const { commands } = require('../src/commands');
const feat = require('../src/features');
const vc = require('../src/vc');
const db = require('../src/db');

// Components V2 payload shape
const p = panel('Title', 'Body', [row(btn('x:y', 'Go'))]);
assert.strictEqual(p.flags & 32768, 32768, 'IsComponentsV2 flag set');
assert.strictEqual(p.components.length, 1);
const json = p.components[0].toJSON();
assert.strictEqual(json.type, 17, 'container component');
const e = ephemeral('T', 'B');
assert.strictEqual(e.flags & 64, 64, 'ephemeral flag set');

// Slash commands serialize and cover the feature set
const names = commands.map((c) => c.toJSON().name);
for (const n of ['help', 'setup', 'vc', 'dragme', 'denydrags', 'afk', 'balance',
  'leaderboard', 'shop', 'specialrole', 'tictactoe', 'hostgame', 'appealpanel']) {
  assert.ok(names.includes(n), `missing /${n}`);
}
const vcSubs = commands.find((c) => c.toJSON().name === 'vc').toJSON().options.map((o) => o.name);
for (const s of ['panel', 'lock', 'unlock', 'hide', 'unhide', 'kick', 'ban', 'unban',
  'permit', 'transfer', 'rename', 'status', 'bitrate', 'limit', 'claim', 'info']) {
  assert.ok(vcSubs.includes(s), `missing /vc ${s}`);
}

// Tic-tac-toe logic
assert.strictEqual(feat.winner(['X', 'X', 'X', null, 'O', null, 'O', null, null]), 'X');
assert.strictEqual(feat.winner(['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X']), 'draw');
assert.strictEqual(feat.winner(Array(9).fill(null)), null);
feat.tttPayload({ x: '1', o: '2', board: Array(9).fill(null), turn: 'X' });

// Shop / leaderboard / lobby / appeal payloads build
feat.shopPayload('123');
feat.shopPayload('123', true);
feat.leaderboardPayload();
feat.lobbyPayload({ hostId: '1', players: ['1'], alive: ['1'], started: false, title: 'Game' });
feat.appealPanelPayload();

// VC panel payload builds from a fake channel/record
const fakeChannel = { name: "Pawan's VC", members: { size: 2 }, userLimit: 0, bitrate: 64000 };
const payload = vc.panelPayload(fakeChannel, {
  ownerId: '42', locked: true, hidden: false, banned: ['7'], permitted: ['8'],
});
assert.ok(JSON.stringify(payload.components[0].toJSON()).includes('vc:lock'));

// DB helpers
db.user('99').leaves += 5;
assert.strictEqual(db.user('99').leaves, 5);
db.guild('g1').jtcChannelId = 'c1';
assert.strictEqual(db.guild('g1').jtcChannelId, 'c1');
fs.rmSync(process.env.DATA_FILE, { force: true });

console.log('smoke tests passed');

// ---- v2: panels / emojis / queue / logger / config / cooldowns ----
const panels = require('../src/panels');
const emojis = require('../src/emojis');
const queue = require('../src/queue');
const logger = require('../src/logger');
const fsx = require('node:fs');
const pathx = require('node:path');

const fakeGuild = { name: 'Test', iconURL: () => null };
panels.mainPanel(fakeGuild, db.guild('g2'), { tempVcs: 2, leaves: 50 });
panels.vcInterfacePanel(null, null);
panels.dragPanel(); panels.dragRequestPanel('1', '2', 'VC');
panels.helpPanel('vc'); panels.helpPanel('admin'); panels.helpPanel('music');
assert.ok(JSON.stringify(panels.helpPanel('home')).includes('help:music'), 'help menu music button');
panels.setupSummaryPanel(fakeGuild, db.guild('g2'), ['note']);
panels.afkPanel('1', { reason: 'brb', since: Date.now() });
panels.welcomeBackPanel('1', { reason: 'brb', since: Date.now() - 60000, mentions: [{ by: '2', url: 'https://discord.com/x' }] });
panels.appealReviewPanel('1', 'sorry');
const vcGrid = JSON.stringify(panels.vcInterfacePanel(fakeChannel, {
  ownerId: '42', locked: false, hidden: false, banned: [], permitted: [], createdAt: Date.now(),
}).components[0].toJSON());
for (const id of ['vc:lock', 'vc:banlist', 'vc:claim', 'vc:refresh']) assert.ok(vcGrid.includes(id), id);

// Emoji registry: every entry has a PNG asset, NO unicode fallback
for (const name of emojis.REGISTRY) {
  assert.ok(fsx.existsSync(pathx.join(emojis.DIR, `${name}.png`)), `missing asset ${name}.png`);
  assert.strictEqual(emojis.e(name), undefined, 'no unicode fallback before upload');
  assert.strictEqual(emojis.eText(name), '', 'no unicode fallback in text');
}
assert.strictEqual(emojis.status().total, 78);

// Guild config defaults merged
const cfg = db.guild('g3');
assert.strictEqual(cfg.vcNameTemplate, "{user}'s VC");
assert.ok(cfg.maxTempVcs > 0 && cfg.renameCooldownSec >= 0);

// Cooldowns
vc.armCooldown('test:rename', 60, 1000);
assert.ok(vc.cooldownRemaining('test:rename', 60, 2000) >= 58);
assert.strictEqual(vc.cooldownRemaining('test:rename', 60, 100000), 0);

// Logger redaction
assert.ok(!logger.redact('token=abc123secret').includes('abc123secret'));

// Queue: serial key order + 429 retry + stats (async tail)
(async () => {
  const order = [];
  await Promise.all([1, 2, 3].map((n) => queue.run(async () => {
    await new Promise((r) => setTimeout(r, 5));
    order.push(n);
  }, { key: 'serial-test' })));
  assert.deepStrictEqual(order, [1, 2, 3], 'same-key jobs serial');
  let tries = 0;
  const out = await queue.run(async () => {
    tries += 1;
    if (tries === 1) { const e = new Error('rate limited'); e.status = 429; e.retryAfter = 0.01; throw e; }
    return 'ok';
  }, { label: 'test-429' });
  assert.strictEqual(out, 'ok');
  assert.ok(queue.queueStats().rateLimited >= 1);
  assert.ok(queue.queueStats().completed >= 4);
  console.log('smoke tests v2 passed');
})().catch((e) => { console.error(e); process.exit(1); });

// Emoji sync with a fake application (upload + reuse + fallback)
(async () => {
  const store = new Map();
  const fakeClient = { application: { emojis: {
    fetch: async () => new Map([...store.values()].map((e) => [e.id, e])),
    create: async ({ name, attachment }) => {
      assert.ok(Buffer.isBuffer(attachment) && attachment.length > 100, 'png bytes');
      const em = { id: String(1000 + store.size), name };
      store.set(name, em);
      return em;
    },
  } } };
  const r1 = await emojis.syncEmojis(fakeClient, { force: true });
  assert.strictEqual(r1.uploaded, 78);
  assert.deepStrictEqual(emojis.e('lock'), { id: store.get('leafy_lock').id, name: 'leafy_lock' });
  const r2 = await emojis.syncEmojis(fakeClient, { force: true });
  assert.strictEqual(r2.reused, 78);
  assert.strictEqual(r2.uploaded, 0);
  console.log('emoji sync tests passed');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- interaction error fixes: expiry, ack states, balance normalization ----
(async () => {
  const ix = require('../src/interactions');
  const { userError, isUserError } = require('../src/errors');
  const { MessageFlags } = require('discord.js');

  assert.ok(ix.isExpiredInteraction({ code: 10062, message: 'Unknown interaction' }));
  assert.ok(ix.isExpiredInteraction({ code: 40060 }));
  assert.ok(!ix.isExpiredInteraction(new Error('boom')));
  assert.ok(isUserError(userError('nope')));
  assert.ok(!isUserError(new Error('boom')));

  // Ephemeral stripped on edit/update payloads, ComponentsV2 kept
  const stripped = ix.stripEphemeral(ephemeral('T', 'B'));
  assert.strictEqual(stripped.flags & MessageFlags.Ephemeral, 0);
  assert.strictEqual(stripped.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);

  // respondError: expired token is dropped, never retried
  let calls = 0;
  const dead = { deferred: false, replied: false,
    reply: async () => { calls++; }, followUp: async () => { calls++; } };
  assert.strictEqual(await ix.respondError(dead, { code: 10062, message: 'Unknown interaction' }), 'expired');
  assert.strictEqual(calls, 0);

  // respondError: deferred -> editReply; user error message shown, bug hidden
  const seen = [];
  const deferredIx = { deferred: true, replied: false,
    editReply: async (p) => seen.push(JSON.stringify(p.components[0].toJSON())),
    reply: async () => { throw new Error('should not reply'); },
    followUp: async () => {} };
  assert.strictEqual(await ix.respondError(deferredIx, userError('You need 100 leaves')), 'user');
  assert.ok(seen[0].includes('You need 100 leaves'));
  assert.strictEqual(await ix.respondError(deferredIx, new Error('secret stack detail')), 'error');
  assert.ok(!seen[1].includes('secret stack detail'));

  // Balance normalization: NaN/missing/negative/string legacy records
  db.data.users['nan-user'] = { leaves: NaN };
  assert.strictEqual(db.user('nan-user').leaves, 0);
  db.data.users['str-user'] = { leaves: '250.9' };
  assert.strictEqual(db.user('str-user').leaves, 250);
  db.data.users['neg-user'] = { leaves: -5 };
  assert.strictEqual(db.user('neg-user').leaves, 0);
  feat.shopPayload('nan-user', true); // must not render NaN
  feat.leaderboardPayload('nan-user');

  // Shop: insufficient balance is a user error and charges nothing
  const poor = { id: 'poor-user' };
  db.user('poor-user').leaves = 10;
  await assert.rejects(() => feat.buyItem({ members: { me: null } }, poor, 'leaf-sprout'),
    (e) => isUserError(e) && /You need 100/.test(e.message));
  assert.strictEqual(db.user('poor-user').leaves, 10);

  // Shop: enough balance but no ManageRoles -> user error, no charge
  db.user('rich-user').leaves = 500;
  const noPermGuild = { members: { me: { permissions: { has: () => false } } },
    roles: { cache: new Map() } };
  await assert.rejects(() => feat.buyItem(noPermGuild, { id: 'rich-user' }, 'leaf-sprout'),
    (e) => isUserError(e) && /Manage Roles/.test(e.message));
  assert.strictEqual(db.user('rich-user').leaves, 500);

  // VC record normalization: legacy record without banned/permitted arrays
  db.data.tempVcs['legacy-vc'] = { guildId: 'g', ownerId: '1' };
  const rec = vc.record('legacy-vc');
  assert.deepStrictEqual(rec.banned, []);
  assert.deepStrictEqual(rec.permitted, []);
  delete db.data.tempVcs['legacy-vc'];

  console.log('interaction fix tests passed');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- invite tracker + level system ----
{
  const levels = require('../src/levels');
  const invites = require('../src/invites');
  const names2 = commands.map((c) => c.toJSON().name);
  for (const n of ['invites', 'inviteleaderboard', 'rank', 'levels', 'levelroles', 'inviteconfig', 'levelconfig']) {
    assert.ok(names2.includes(n), `missing /${n}`);
  }
  // Level curve
  assert.strictEqual(levels.xpToNext(0), 100);
  assert.strictEqual(levels.xpForLevel(1), 100);
  assert.strictEqual(levels.xpForLevel(2), 255);
  assert.deepStrictEqual(levels.levelFromXp(0), { level: 0, intoLevel: 0, needed: 100 });
  assert.strictEqual(levels.levelFromXp(255).level, 2);
  assert.strictEqual(levels.levelFromXp(254).level, 1);
  // Records + payloads
  const fakeUser = { id: 'u-level', displayAvatarURL: () => null };
  const rec = levels.record('g-level', 'u-level');
  rec.xp = 300; rec.messages = 12; rec.voiceMinutes = 30;
  levels.record('g-level', 'u-other').xp = 50;
  assert.strictEqual(levels.rankOf('g-level', 'u-level'), 1);
  levels.rankPayload({ id: 'g-level' }, fakeUser);
  levels.leaderboardPayload({ id: 'g-level' }, 'u-level');
  levels.roleRewardsPayload({ id: 'g-level' });
  assert.strictEqual(levels.cfg('g-level').enabled, true);
  // Invite counts math
  const c = invites.counts('g-inv', 'u-inv');
  c.regular = 5; c.fake = 2; c.left = 1; c.bonus = 3;
  assert.strictEqual(invites.totalInvites(c), 9);
  invites.invitesPayload({ id: 'g-inv' }, { id: 'u-inv', displayAvatarURL: () => null });
  invites.leaderboardPayload({ id: 'g-inv' }, 'u-inv');
  assert.strictEqual(invites.cfg('g-inv').fakeDays, 7);
  // Help progress page
  panels.helpPanel('progress');
  console.log('invite + level tests passed');
}

// ---- panel: main buttons + admin menu pages ----
{
  const menus = require('../src/menus');
  const mainJson = JSON.stringify(panels.mainPanel(fakeGuild, db.guild('g2'), { tempVcs: 0, leaves: 0 }).components[0].toJSON());
  for (const id of ['main:rank', 'main:levels', 'main:invites']) assert.ok(mainJson.includes(id), id);
  const pageValues = menus.pages().map((pg) => pg.value);
  for (const v of ['levels', 'invites']) assert.ok(pageValues.includes(v), `admin menu ${v}`);
  menus.adminMenuPayload(fakeGuild, db.guild('g2'), 'levels');
  menus.adminMenuPayload(fakeGuild, db.guild('g2'), 'invites');
  assert.ok(JSON.stringify(panels.helpPanel('home')).includes('help:progress'), 'help progress button');
  console.log('panel tests passed');
}

// ---- @everyone timeout + auto-reaction ----
{
  const automod = require('../src/automod');
  const autoreact = require('../src/autoreact');
  for (const id of ['mention-everyone', 'mention-here', 'format-everyone-role']) {
    const rule = automod.RULES.find((r) => r.id === id);
    assert.ok(rule, id);
    assert.strictEqual(rule.action, 'timeout', id);
    assert.strictEqual(rule.timeoutSec, 60, id);
  }
  assert.strictEqual(automod.RULES.length, 75, 'still 75 rules');
  autoreact.cfg('g-react').users['1520986952608907436'] = 'success';
  autoreact.listPayload({ id: 'g-react' });
  const names3 = commands.map((c) => c.toJSON().name);
  assert.ok(names3.includes('autoreact'), 'missing /autoreact');
  console.log('everyone-timeout + autoreact tests passed');
}
