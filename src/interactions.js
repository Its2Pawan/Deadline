'use strict';
const { MessageFlags } = require('discord.js');
const { err } = require('./components');
const { isUserError } = require('./errors');

/**
 * Discord gives an interaction ~3s to be acknowledged; after that the
 * token is dead ("Unknown interaction", code 10062) and any reply attempt
 * fails the same way. Slow handlers must defer first, and error handling
 * must never retry a dead token.
 */
const isExpiredInteraction = (e) =>
  e?.code === 10062 || e?.code === 40060
  || /unknown interaction|already been acknowledged/i.test(e?.message || '');

/** Ephemeral is decided at defer/reply time; it is invalid on edits/updates. */
function stripEphemeral(payload) {
  if (!payload || typeof payload !== 'object' || payload.flags == null) return payload;
  return { ...payload, flags: payload.flags & ~MessageFlags.Ephemeral };
}

/** Reply, or edit the deferred reply if we already acknowledged. */
async function replyOrEdit(interaction, payload) {
  if (interaction.deferred) return interaction.editReply(stripEphemeral(payload));
  if (interaction.replied) return interaction.followUp(payload);
  return interaction.reply(payload);
}

/** Update the component message, or edit it if we deferred the update. */
async function updateOrEdit(interaction, payload) {
  if (interaction.deferred) return interaction.editReply(stripEphemeral(payload));
  if (interaction.replied) return interaction.followUp(payload);
  return interaction.update(stripEphemeral(payload));
}

const deferEphemeral = (interaction) =>
  interaction.deferReply({ flags: MessageFlags.Ephemeral });

/**
 * Send an error to the user exactly once, in whatever state the
 * interaction is in. Returns 'expired' | 'user' | 'error' for logging.
 */
async function respondError(interaction, e) {
  if (isExpiredInteraction(e)) return 'expired';
  const payload = err(isUserError(e) ? e.message : 'Something went wrong. Try again in a bit.');
  try {
    await replyOrEdit(interaction, payload);
  } catch (replyErr) {
    if (isExpiredInteraction(replyErr)) return 'expired';
    // Last resort: a follow-up works even if the original reply is gone.
    await interaction.followUp(payload).catch(() => {});
  }
  return isUserError(e) ? 'user' : 'error';
}

module.exports = {
  isExpiredInteraction, stripEphemeral, replyOrEdit, updateOrEdit,
  deferEphemeral, respondError,
};
