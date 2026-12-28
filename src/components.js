'use strict';
const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SectionBuilder,
  ThumbnailBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
  StringSelectMenuBuilder, StringSelectMenuOptionBuilder, UserSelectMenuBuilder,
  SeparatorSpacingSize,
} = require('discord.js');

/** Deadline UI theme — one accent per panel family, no rainbow soup. */
const { eText } = require('./emojis');

const THEME = {
  leaf: 0x57f287,     // main / success / economy
  vc: 0x5865f2,       // voice control
  warn: 0xfee75c,     // AFK / waiting
  danger: 0xed4245,   // bans / appeals denied
  gold: 0xf1c40f,     // leaderboard / shop premium
  game: 0xeb459e,     // games / lobbies
  admin: 0x9b59b6,    // setup / admin
  muted: 0x95a5a6,    // info
};

const text = (content) => new TextDisplayBuilder().setContent(String(content).slice(0, 4000));
const sep = (spacing = SeparatorSpacingSize.Small) =>
  new SeparatorBuilder().setSpacing(spacing).setDivider(true);

/**
 * Build a polished Components V2 container message payload.
 * opts: { accent, footer, thumbnail (url), banner (url), ephemeral }
 */
function panel(title, body, rows = [], opts = {}) {
  const container = new ContainerBuilder()
    .setAccentColor(opts.accent ?? THEME.leaf);

  if (opts.banner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(opts.banner)),
    );
  }

  if (opts.thumbnail) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(text(`## ${title}`))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(opts.thumbnail)),
    );
  } else {
    container.addTextDisplayComponents(text(`## ${title}`));
  }

  if (body) {
    container.addSeparatorComponents(sep())
      .addTextDisplayComponents(text(body));
  }
  for (const row of rows) if (row) container.addActionRowComponents(row);
  if (opts.footer) {
    container.addSeparatorComponents(sep())
      .addTextDisplayComponents(text(`-# ${opts.footer}`));
  }
  const payload = { components: [container], flags: MessageFlags.IsComponentsV2 };
  if (opts.ephemeral) payload.flags |= MessageFlags.Ephemeral;
  return payload;
}

function ephemeral(title, body, rows = [], opts = {}) {
  return panel(title, body, rows, { ...opts, ephemeral: true });
}

function btn(id, label, style = ButtonStyle.Secondary, emoji, disabled = false) {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
  if (emoji) b.setEmoji(emoji);
  return b;
}

function row(...buttons) {
  return new ActionRowBuilder().addComponents(...buttons.filter(Boolean).slice(0, 5));
}

/** String select menu row. options: [{value,label,description,emoji}] */
function selectRow(id, placeholder, options) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(id)
    .setPlaceholder(placeholder)
    .addOptions(options.slice(0, 25).map((o) => {
      const opt = new StringSelectMenuOptionBuilder()
        .setValue(String(o.value)).setLabel(String(o.label).slice(0, 100));
      if (o.description) opt.setDescription(String(o.description).slice(0, 100));
      if (o.emoji) opt.setEmoji(o.emoji);
      return opt;
    }));
  return new ActionRowBuilder().addComponents(menu);
}

/** Native user-picker row — replaces typing raw user IDs in modals. */
function userSelectRow(id, placeholder) {
  return new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).setMaxValues(1),
  );
}

/** `██████░░░░ 60%` style bar for leaderboards / lobby fill. */
function progressBar(value, max, width = 10) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const filled = Math.round(ratio * width);
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)} ${Math.round(ratio * 100)}%`;
}

const ok = (textBody) => ephemeral(`${eText('leaf')} Done`, textBody, [], { accent: THEME.leaf });
const err = (textBody) => ephemeral(`${eText('warning')} Deadline`, textBody, [], { accent: THEME.danger });

module.exports = {
  panel, ephemeral, btn, row, selectRow, userSelectRow, progressBar,
  ok, err, ButtonStyle, THEME,
};
