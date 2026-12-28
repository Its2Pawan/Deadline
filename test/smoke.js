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
panels.helpPanel('vc'); panels.helpPanel('admin');
panels.setupSummaryPanel(fakeGuild, db.guild('g2'), ['note']);
panels.afkPanel('1', { reason: 'brb', since: Date.now() });
panels.welcomeBackPanel('1', { reason: 'brb', since: Date.now() - 60000, mentions: [{ by: '2', url: 'https://discord.com/x' }] });
panels.appealReviewPanel('1', 'sorry');
const vcGrid = JSON.stringify(panels.vcInterfacePanel(fakeChannel, {
  ownerId: '42', locked: false, hidden: false, banned: [], permitted: [], createdAt: Date.now(),
}).components[0].toJSON());
for (const id of ['vc:lock', 'vc:banlist', 'vc:claim', 'vc:refresh']) assert.ok(vcGrid.includes(id), id);

// Emoji registry: every entry has a PNG asset + unicode fallback
for (const [name, unicode] of Object.entries(emojis.REGISTRY)) {
  assert.ok(unicode, name);
  assert.ok(fsx.existsSync(pathx.join(emojis.DIR, `${name}.png`)), `missing asset ${name}.png`);
  assert.strictEqual(emojis.e(name), unicode, 'fallback before upload');
}
assert.strictEqual(emojis.status().total, 36);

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
  assert.strictEqual(r1.uploaded, 36);
  assert.deepStrictEqual(emojis.e('lock'), { id: store.get('leafy_lock').id, name: 'leafy_lock' });
  const r2 = await emojis.syncEmojis(fakeClient, { force: true });
  assert.strictEqual(r2.reused, 36);
  assert.strictEqual(r2.uploaded, 0);
  console.log('emoji sync tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
