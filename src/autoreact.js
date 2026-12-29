'use strict';
/**
 * Auto-reaction: bot reacts to every message from configured users.
 * Config: cfg.autoReact = { users: { userId: emojiName } }
 * emojiName is a custom application-emoji name from emojis.REGISTRY
 * (e.g. success, leaf, bolt) or a guild custom emoji name.
 * No unicode fallback: if the custom emoji is not uploaded/found,
 * the reaction is skipped instead of using a normal emoji.
 */
const db = require('./db');
const { ephemeral, THEME } = require('./components');
const { eText, REGISTRY } = require('./emojis');

function cfg(guildId) {
  const g = db.guild(guildId);
  if (!g.autoReact || typeof g.autoReact !== 'object') g.autoReact = { users: {} };
  if (!g.autoReact.users || typeof g.autoReact.users !== 'object') g.autoReact.users = {};
  return g.autoReact;
}

async function onMessage(message) {
  if (!message.guild || message.author.bot) return;
  const name = cfg(message.guild.id).users[message.author.id];
  if (!name) return;
  const appEmoji = eText(name);
  if (appEmoji) {
    await message.react(appEmoji).catch(() => {});
    return;
  }
  const guildEmoji = message.guild.emojis.cache.find((em) => em.name === name);
  if (guildEmoji) await message.react(guildEmoji).catch(() => {});
}

function listPayload(guild) {
  const users = Object.entries(cfg(guild.id).users);
  const lines = users.length
    ? users.map(([id, name]) => `${eText(name) || ''} <@${id}> → \`${name}\``)
    : ['Abhi koi auto-reaction set nahi hai.', 'Admin: `+autoreact add @user <emoji>`'];
  lines.push('', `-# Emoji names: ${REGISTRY.slice(0, 12).join(', ')} … (custom emoji only)`);
  return ephemeral(`${eText('bolt')} Auto-Reactions`, lines.join('\n'), [], { accent: THEME.gold });
}

module.exports = { cfg, onMessage, listPayload };
