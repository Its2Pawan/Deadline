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
 * If upload is not permitted / fails / EMOJI_AUTO_UPLOAD=false, buttons
 * transparently fall back to the unicode emoji — UI never breaks.
 */
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'assets', 'emojis');

/** name -> unicode fallback */
const REGISTRY = {
  lock: '🔒', unlock: '🔓', hide: '🙈', unhide: '👀', kick: '👢', ban: '⛔',
  permit: '✅', transfer: '👑', rename: '✏️', status: '💬', bitrate: '🎚️',
  limit: '👥', claim: '🙋', banlist: '📋', info: 'ℹ️', refresh: '🔄',
  leaf: '🍃', shop: '🛒', trophy: '🏆', afk: '💤', games: '🎮', help: '❓',
  drag: '🧲', appeal: '📝', balance: '🍃', panel: '🎛️', setup: '🛠️',
  join: '➕', leave: '➖', start: '▶️', eliminate: '💀', end: '🛑',
  reason: '📋', unmute: '🔓', denydrag: '🚫', home: '🏠',
};

const cache = new Map(); // name -> { id, name } application emoji
let lastSync = null;

const appName = (name) => `leafy_${name}`;

/**
 * Emoji for a button/select: application emoji object when uploaded,
 * otherwise the unicode fallback string. ButtonBuilder.setEmoji accepts both.
 */
function e(name) {
  const hit = cache.get(name);
  if (hit) return { id: hit.id, name: hit.name };
  return REGISTRY[name] || '🍃';
}

/** Inline text form `<:leafy_lock:id>` or unicode, for panel body text. */
function eText(name) {
  const hit = cache.get(name);
  return hit ? `<:${hit.name}:${hit.id}>` : (REGISTRY[name] || '🍃');
}

function status() {
  return {
    total: Object.keys(REGISTRY).length,
    uploaded: cache.size,
    missing: Object.keys(REGISTRY).filter((n) => !cache.has(n)),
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

  for (const name of Object.keys(REGISTRY)) {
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
      // No permission / quota / API error → unicode fallback stays active.
      result.failed.push({ name, error: err.message });
    }
  }
  lastSync = new Date().toISOString();
  return result;
}

module.exports = { e, eText, syncEmojis, status, REGISTRY, DIR };
