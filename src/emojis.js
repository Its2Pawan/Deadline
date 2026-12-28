'use strict';
/**
 * Custom emoji manager.
 *
 * Original PNG tiles live in assets/emojis/<name>.png (see
 * assets/generate_emojis.py). On startup / `/setup emojis` the bot uploads
 * them as *application emojis* (Discord API, no guild emoji slots used,
 * usable in every server) named `leafy_<name>`, then every panel button
 * shows custom emoji + label like the reference image panel.
 *
 * NO unicode fallback anywhere: until an emoji is uploaded, e() returns
 * undefined (button/select simply shows its label) and eText() returns
 * '' (panel text shows no icon). Normal emoji are never rendered.
 */
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'assets', 'emojis');

/** Every custom application-emoji name; tile at assets/emojis/<name>.png. */
const REGISTRY = [
  'lock', 'unlock', 'hide', 'unhide', 'kick', 'ban', 'permit', 'transfer',
  'rename', 'status', 'bitrate', 'limit', 'claim', 'banlist', 'info', 'refresh',
  'leaf', 'shop', 'trophy', 'afk', 'games', 'help', 'drag', 'appeal',
  'balance', 'panel', 'setup', 'join', 'leave', 'start', 'eliminate', 'end',
  'reason', 'unmute', 'denydrag', 'home', 'ticket', 'shield', 'automod', 'warning',
  'success', 'error', 'timeout', 'alert', 'cleanup', 'mic', 'muted', 'volume',
  'palette', 'dice', 'health', 'folder', 'mail', 'link', 'caps', 'announce',
  'role', 'bolt', 'support', 'transcript', 'number', 'money', 'medal1', 'medal2',
  'medal3', 'wave', 'live', 'waiting', 'online', 'sprout', 'guardian', 'goldenleaf',
  'circle', 'square', 'draw', 'maple', 'cooldown', 'music',
];

const cache = new Map(); // name -> { id, name } application emoji
let lastSync = null;

const appName = (name) => `leafy_${name}`;

/**
 * Emoji for a button/select: the uploaded application-emoji object, or
 * undefined before sync (callers omit setEmoji then — label only).
 */
function e(name) {
  const hit = cache.get(name);
  return hit ? { id: hit.id, name: hit.name } : undefined;
}

/** Inline `<:leafy_lock:id>` for panel text, or '' before sync. */
function eText(name) {
  const hit = cache.get(name);
  return hit ? `<:${hit.name}:${hit.id}>` : '';
}

function status() {
  return {
    total: REGISTRY.length,
    uploaded: cache.size,
    missing: REGISTRY.filter((n) => !cache.has(n)),
    lastSync,
  };
}

/**
 * Upload any missing application emojis. Idempotent: existing
 * `leafy_*` emojis are reused, never duplicated. Never throws —
 * returns { uploaded, reused, failed:[{name,error}] }.
 */
async function syncEmojis(client, { force = false } = {}) {
  const result = { uploaded: 0, reused: 0, failed: [] };
  if (!force && process.env.EMOJI_AUTO_UPLOAD === 'false') {
    result.skipped = 'EMOJI_AUTO_UPLOAD=false';
    return result;
  }
  if (!client?.application?.emojis) {
    result.failed.push({ name: '*', error: 'application emojis unavailable (not logged in?)' });
    return result;
  }
  let existing;
  try {
    existing = await client.application.emojis.fetch();
  } catch (err) {
    result.failed.push({ name: '*', error: `fetch failed: ${err.message}` });
    return result;
  }
  const byName = new Map([...existing.values()].map((em) => [em.name, em]));

  for (const name of REGISTRY) {
    const found = byName.get(appName(name));
    if (found) {
      cache.set(name, { id: found.id, name: found.name });
      result.reused += 1;
      continue;
    }
    const file = path.join(DIR, `${name}.png`);
    if (!fs.existsSync(file)) {
      result.failed.push({ name, error: 'asset missing' });
      continue;
    }
    try {
      const created = await client.application.emojis.create({
        name: appName(name),
        attachment: fs.readFileSync(file),
      });
      cache.set(name, { id: created.id, name: created.name });
      result.uploaded += 1;
    } catch (err) {
      // No permission / quota / API error: icon stays absent, never unicode.
      result.failed.push({ name, error: err.message });
    }
  }
  lastSync = new Date().toISOString();
  return result;
}

module.exports = { e, eText, syncEmojis, status, REGISTRY, DIR };
