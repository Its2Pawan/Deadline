'use strict';
/**
 * Lavalink music system (Kazagumo + Shoukaku).
 *
 * Node: echo.rozhost.in:2333 (env LAVALINK_HOST / LAVALINK_PORT override).
 * Password: env LAVALINK_PASSWORD only — never hard-coded, never logged.
 * If the password is missing the bot still boots; music commands reply
 * with a setup hint instead of crashing.
 *
 * Custom emoji only (src/emojis.js eText/e) — no unicode emoji anywhere.
 */
const { Kazagumo } = require('kazagumo');
const { Connectors } = require('shoukaku');
const logger = require('./logger');
const { panel, ephemeral, btn, row, selectRow, ok, ButtonStyle, THEME } = require('./components');
const { e, eText } = require('./emojis');
const { userError } = require('./errors');

const NODE_NAME = 'rozhost';
const HOST = process.env.LAVALINK_HOST || 'echo.rozhost.in';
const PORT = process.env.LAVALINK_PORT || '2333';

const MUSIC_COMMANDS = [
  'clear', 'grab', 'join', 'leave', 'loop', 'lyrics', 'nowplaying', 'pause',
  'play', 'previous', 'queue', 'radio', 'rejoin', 'remove', 'replay', 'resume',
  'search', 'seek', 'shuffle', 'similar', 'skip', 'sources', 'stop', 'volume',
  'autoplay', '247',
];
const FILTER_COMMANDS = [
  '8d', 'bass', 'earrape', 'electronic', 'filterreset', 'nightcore', 'party',
  'pop', 'radiomode', 'rock', 'singing', 'slowed', 'soft', 'speed',
  'treblebass', 'vaporwave', 'enhance', 'filter', 'limiter', 'stabilizer',
];
const ALIASES = { np: 'nowplaying', q: 'queue', dc: 'leave', disconnect: 'leave', vol: 'volume', p: 'play', s: 'skip', '24/7': '247', stay: '247' };

let kazagumo = null;
let clientRef = null;
/** guildId -> per-guild music state. np = THE single now-playing message. */
const guildState = new Map();
const state = (guildId) => {
  if (!guildState.has(guildId)) {
    guildState.set(guildId, {
      radio: false, autoplay: false, stay247: false,
      filters: new Set(), searchResults: [],
      npChannelId: null, npMessageId: null, npTrackKey: null,
      npChain: Promise.resolve(), emptyTimer: null, lastErrorKey: null,
    });
  }
  return guildState.get(guildId);
};

const isMusicCommand = (cmd) => MUSIC_COMMANDS.includes(ALIASES[cmd] || cmd)
  || FILTER_COMMANDS.includes(cmd);

function attach(client) {
  clientRef = client;
  const password = process.env.LAVALINK_PASSWORD;
  if (!password) {
    logger.warn('music', 'LAVALINK_PASSWORD not set — music commands will ask for setup');
    return null;
  }
  kazagumo = new Kazagumo(
    {
      defaultSearchEngine: process.env.LAVALINK_SEARCH || 'youtube',
      send: (guildId, payload) => {
        const guild = client.guilds.cache.get(guildId);
        if (guild) guild.shard.send(payload);
      },
    },
    new Connectors.DiscordJS(client),
    [{ name: NODE_NAME, url: `${HOST}:${PORT}`, auth: password, secure: process.env.LAVALINK_SECURE === 'true' }],
    { resume: true, resumeTimeout: 60, reconnectTries: 10, reconnectInterval: 5 },
  );

  kazagumo.shoukaku.on('ready', (name) => logger.info('music', `Lavalink node ${name} connected (${HOST}:${PORT})`));
  kazagumo.shoukaku.on('error', (name, error) => logger.error('music', `Lavalink node ${name}: ${error.message}`));
  kazagumo.shoukaku.on('close', (name, code, reason) => logger.warn('music', `Lavalink node ${name} closed ${code} ${reason || ''}`));
  kazagumo.shoukaku.on('disconnect', (name, count) => logger.warn('music', `Lavalink node ${name} disconnected, ${count} players moved`));

  kazagumo.on('playerStart', (player, track) => {
    const st = state(player.guildId);
    if (st.emptyTimer) { clearTimeout(st.emptyTimer); st.emptyTimer = null; }
    publishNowPlaying(player, track).catch(() => {});
  });
  kazagumo.on('playerEmpty', async (player) => {
    const st = state(player.guildId);
    if ((st.autoplay || st.radio) && player.queue.previous.length) {
      const last = player.queue.previous[player.queue.previous.length - 1];
      const added = await autoplaySimilar(player, last).catch(() => 0);
      if (added) return;
    }
    // Queue finished: edit the SAME now-playing message, never a new embed.
    await updateNowPlayingMessage(player, queueFinishedPayload(player)).catch(() => {});
    if (st.stay247) return; // 24/7: VC me hi raho, destroy kabhi nahi
    if (st.emptyTimer) clearTimeout(st.emptyTimer);
    st.emptyTimer = setTimeout(() => {
      const p = kazagumo.getPlayer(player.guildId);
      const s2 = state(player.guildId);
      if (p && !s2.stay247 && !p.playing && !p.queue.current) {
        clearNowPlaying(player.guildId).catch(() => {});
        p.destroy().catch(() => {});
      }
    }, 120000);
    st.emptyTimer.unref?.();
  });
  kazagumo.on('playerException', (player, data) => {
    logger.error('music', `track exception guild ${player.guildId}: ${data.exception?.message || 'unknown'}`, player.guildId);
    // Duplicate guard: ek hi track ke liye error embed sirf ek baar.
    const st = state(player.guildId);
    const key = player.queue.current?.identifier || player.queue.current?.title || 'unknown';
    if (st.lastErrorKey === key) return;
    st.lastErrorKey = key;
    const channel = textChannel(player);
    if (channel) {
      channel.send(ephemeral(`${eText('warning')} Track Error`,
        'Ye track play nahi ho paya, next par ja raha hu.', [], { accent: THEME.danger })).catch(() => {});
    }
  });
  kazagumo.on('playerStuck', (player) => {
    logger.warn('music', `track stuck guild ${player.guildId}, skipping`, player.guildId);
    player.skip();
  });
  kazagumo.on('playerClosed', (player, data) => {
    logger.warn('music', `voice closed guild ${player.guildId} code ${data.code}`, player.guildId);
  });
  // Forward raw gateway packets (voice state/server updates) to Shoukaku.
  client.on('raw', (packet) => {
    if (['VOICE_STATE_UPDATE', 'VOICE_SERVER_UPDATE'].includes(packet.t)) {
      const sh=kazagumo.shoukaku; if(sh.handleVoiceUpdate) sh.handleVoiceUpdate(packet); else if(sh.handleVoiceStateUpdate) sh.handleVoiceStateUpdate(packet);
    }
  });
  return kazagumo;
}

function textChannel(player) {
  if (!clientRef || !player.textId) return null;
  return clientRef.channels.cache.get(player.textId) || null;
}

/**
 * DUPLICATE-EMBED GUARD — per guild sirf EK now-playing message.
 * Har publish ek serialized chain se guzarta hai (race me do send kabhi nahi),
 * existing message edit hota hai; channel badla ho to purana delete karke
 * naya banta hai; message delete ho gaya ho to fresh send hota hai.
 */
function trackKey(track) {
  return track ? `${track.identifier || track.uri || track.title}` : null;
}

async function fetchNpMessage(st) {
  if (!clientRef || !st.npChannelId || !st.npMessageId) return null;
  const channel = clientRef.channels.cache.get(st.npChannelId);
  if (!channel?.messages) return null;
  return channel.messages.fetch(st.npMessageId).catch(() => null);
}

function queueFinishedPayload(player) {
  const st = state(player.guildId);
  return panel(`${eText('mic')} Queue Finished`, [
    'Queue khatam ho gayi.',
    '`+play <song>` se naya gaana lagao.',
    `${eText('refresh')} Autoplay **${st.autoplay ? 'ON' : 'OFF'}** · ${eText('live')} 24/7 **${st.stay247 ? 'ON' : 'OFF'}**`,
  ].join('\n'), [row(
    btn('music:autoplay', `Autoplay ${st.autoplay ? 'ON' : 'OFF'}`, st.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary, e('refresh')),
    btn('music:247', `24/7 ${st.stay247 ? 'ON' : 'OFF'}`, st.stay247 ? ButtonStyle.Success : ButtonStyle.Secondary, e('live')),
    btn('music:leave', 'Leave', ButtonStyle.Danger, e('leave')),
  )], { accent: THEME.muted, footer: 'Music · Lavalink · +help music' });
}

/** Edit the single NP message in place; returns false if none exists. */
async function updateNowPlayingMessage(player, payload) {
  const st = state(player.guildId);
  const run = async () => {
    const msg = await fetchNpMessage(st);
    if (!msg) { st.npMessageId = null; st.npChannelId = null; st.npTrackKey = null; return false; }
    await msg.edit(payload).catch(() => { throw new Error('edit failed'); });
    return true;
  };
  const result = st.npChain.then(run, run);
  st.npChain = result.catch(() => {});
  return result;
}

/** Publish now-playing: edit existing single message, else send exactly one. */
async function publishNowPlaying(player, track) {
  const st = state(player.guildId);
  const channel = textChannel(player);
  if (!channel) return null;
  const payload = nowPlayingPayload(player, track, true);
  const run = async () => {
    const existing = await fetchNpMessage(st);
    if (existing && st.npChannelId === channel.id) {
      const edited = await existing.edit(payload).then(() => true).catch(() => false);
      if (edited) { st.npTrackKey = trackKey(track); return existing; }
      await existing.delete().catch(() => {}); // stale/broken: fresh single message
    }
    if (existing) await existing.delete().catch(() => {});
    const sent = await channel.send(payload).catch(() => null);
    if (sent) {
      st.npChannelId = channel.id;
      st.npMessageId = sent.id;
      st.npTrackKey = trackKey(track);
    }
    return sent;
  };
  const result = st.npChain.then(run, run);
  st.npChain = result.catch(() => {});
  return result;
}

/** Delete the NP message and forget it (leave / destroy / timeout). */
async function clearNowPlaying(guildId) {
  const st = state(guildId);
  const run = async () => {
    const msg = await fetchNpMessage(st);
    if (msg) await msg.delete().catch(() => {});
    st.npChannelId = null; st.npMessageId = null; st.npTrackKey = null;
  };
  const result = st.npChain.then(run, run);
  st.npChain = result.catch(() => {});
  return result;
}

function requireKazagumo() {
  if (!kazagumo) {
    throw userError('Music setup pending: server par `LAVALINK_PASSWORD` env set karo, phir bot restart karo.');
  }
  return kazagumo;
}

function fmt(ms) {
  if (!ms || !Number.isFinite(ms)) return 'LIVE';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

function trackLine(track, i) {
  const req = track.requester?.id ? ` · <@${track.requester.id}>` : '';
  return `**${i}.** [${String(track.title || 'Unknown').slice(0, 70)}](${track.uri || ''}) \`${fmt(track.length)}\`${req}`;
}

function nowPlayingPayload(player, track, announce = false) {
  const t = track || player.queue.current;
  if (!t) throw userError('Abhi kuch play nahi ho raha. `+play <song>` lagao.');
  const pos = player.position || 0;
  const bar = t.length ? progressText(pos, t.length) : 'LIVE stream';
  const st = state(player.guildId);
  const lines = [
    `**[${String(t.title).slice(0, 90)}](${t.uri || ''})**`,
    `${eText('mic')} ${t.author || 'Unknown artist'} · ${eText('link')} ${t.sourceName || 'lavalink'}`,
    `\`${fmt(pos)} ${bar} ${fmt(t.length)}\``,
    `${eText('volume')} Volume **${player.volume}%** · ${eText('refresh')} Loop **${player.loop}** · ${eText('banlist')} Queue **${player.queue.size}**${st.autoplay ? ` · ${eText('refresh')} Autoplay **ON**` : ''}${st.stay247 ? ` · ${eText('live')} 24/7 **ON**` : ''}${st.radio ? ` · ${eText('live')} Radio **ON**` : ''}${player.paused ? ` · ${eText('waiting')} **Paused**` : ''}`,
    st.filters.size ? `${eText('palette')} Filters: ${[...st.filters].join(', ')}` : '',
    t.requester?.id ? `Requested by <@${t.requester.id}>` : '',
  ].filter(Boolean).join('\n');
  const rows = [row(
    btn('music:pause', player.paused ? 'Resume' : 'Pause', ButtonStyle.Primary, e(player.paused ? 'start' : 'waiting')),
    btn('music:skip', 'Skip', ButtonStyle.Secondary, e('bolt')),
    btn('music:stop', 'Stop', ButtonStyle.Danger, e('end')),
    btn('music:queue', 'Queue', ButtonStyle.Secondary, e('banlist')),
    btn('music:loop', 'Loop', ButtonStyle.Secondary, e('refresh')),
  ), row(
    btn('music:shuffle', 'Shuffle', ButtonStyle.Secondary, e('dice')),
    btn('music:previous', 'Previous', ButtonStyle.Secondary, e('leave')),
    btn('music:volume-down', 'Vol -', ButtonStyle.Secondary, e('muted')),
    btn('music:volume-up', 'Vol +', ButtonStyle.Secondary, e('volume')),
    btn('music:leave', 'Leave', ButtonStyle.Danger, e('leave')),
  ), row(
    btn('music:autoplay', `Autoplay ${st.autoplay ? 'ON' : 'OFF'}`, st.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary, e('refresh')),
    btn('music:247', `24/7 ${st.stay247 ? 'ON' : 'OFF'}`, st.stay247 ? ButtonStyle.Success : ButtonStyle.Secondary, e('live')),
    btn('music:nowplaying', 'Refresh', ButtonStyle.Secondary, e('info')),
  )];
  const payload = panel(`${eText('mic')} ${announce ? 'Now Playing' : 'Now Playing'}`, lines, rows,
    { accent: THEME.vc, thumbnail: t.thumbnail || undefined, footer: 'Music · Lavalink · +help music' });
  return payload;
}

function progressText(pos, len, width = 18) {
  const filled = Math.max(0, Math.min(width, Math.round((pos / len) * width)));
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

function queuePayload(player) {
  const current = player.queue.current;
  const lines = [];
  if (current) lines.push(`${eText('start')} **Now:** [${String(current.title).slice(0, 70)}](${current.uri || ''}) \`${fmt(player.position)}/${fmt(current.length)}\``);
  if (!player.queue.size) lines.push('Queue khaali hai. `+play <song>` se add karo.');
  else {
    lines.push(...[...player.queue].slice(0, 15).map((t, i) => trackLine(t, i + 1)));
    if (player.queue.size > 15) lines.push(`-# aur ${player.queue.size - 15} tracks...`);
  }
  lines.push(`\n${eText('volume')} **${player.volume}%** · ${eText('refresh')} Loop **${player.loop}** · Total **${fmt(player.queue.durationLength)}**`);
  return ephemeral(`${eText('banlist')} Music Queue`, lines.join('\n'), [
    row(btn('music:skip', 'Skip', ButtonStyle.Primary, e('bolt')),
      btn('music:shuffle', 'Shuffle', ButtonStyle.Secondary, e('dice')),
      btn('music:clear', 'Clear', ButtonStyle.Danger, e('cleanup')),
      btn('music:loop', 'Loop', ButtonStyle.Secondary, e('refresh'))),
  ], { accent: THEME.vc });
}

/**
 * Fresh voice-channel lookup. ctx.member can be partial/stale (prefix message
 * member, raw interaction member, or a member cached before they joined VC),
 * jisme voice.channelId null aata hai jabki user VC me hota hai. Isliye:
 * member.voice -> guild.voiceStates cache -> members.fetch(force) ->
 * voice channels ke members scan, har step par fresh state.
 */
async function resolveVoiceId(ctx) {
  const userId = ctx.user?.id || ctx.member?.id;
  if (!userId || !ctx.guild) return null;
  const direct = ctx.member?.voice?.channelId
    || ctx.guild.voiceStates?.cache?.get(userId)?.channelId;
  if (direct) return direct;
  const fresh = await ctx.guild.members.fetch({ user: userId, force: true }).catch(() => null);
  if (fresh) {
    ctx.member = fresh;
    const id = fresh.voice?.channelId || ctx.guild.voiceStates?.cache?.get(userId)?.channelId;
    if (id) return id;
  }
  for (const ch of ctx.guild.channels.cache.values()) {
    if ((ch.isVoiceBased?.() || ch.type === 2 || ch.type === 13) && ch.members?.has?.(userId)) return ch.id;
  }
  return null;
}

async function ensurePlayer(ctx, { join = true } = {}) {
  const k = requireKazagumo();
  let player = k.getPlayer(ctx.guild.id);
  const voiceId = await resolveVoiceId(ctx);
  if (!player) {
    if (!join) return null;
    if (!voiceId) throw userError('Pehle voice channel join karo, phir `+play <song>` lagao.');
    player = await k.createPlayer({
      guildId: ctx.guild.id, voiceId, textId: ctx.channel.id, deaf: true, volume: 80,
    });
  } else {
    player.setTextChannel(ctx.channel.id);
    if (join && voiceId && player.voiceId !== voiceId) player.setVoiceChannel(voiceId);
  }
  return player;
}

function requirePlayer(ctx) {
  requireKazagumo();
  const player = kazagumo.getPlayer(ctx.guild.id);
  if (!player) throw userError('Music player active nahi hai. `+play <song>` se shuru karo.');
  return player;
}

async function requireSameVc(ctx, player) {
  const voiceId = await resolveVoiceId(ctx);
  if (!voiceId) throw userError('Pehle voice channel join karo.');
  if (player.voiceId && voiceId !== player.voiceId) {
    throw userError(`Tumhe bot wale VC (<#${player.voiceId}>) me hona chahiye.`);
  }
}

async function searchTracks(ctx, query) {
  const k = requireKazagumo();
  const result = await k.search(query, { requester: ctx.user }).catch((err) => {
    logger.error('music', `search failed: ${err.message}`, ctx.guild.id);
    throw userError('Lavalink node se search fail hua. Node online hai ya nahi check karo, phir try karo.');
  });
  if (!result.tracks.length) throw userError(`Kuch nahi mila: \`${query.slice(0, 80)}\``);
  return result;
}

async function playQuery(ctx, query) {
  const player = await ensurePlayer(ctx);
  await requireSameVc(ctx, player);
  const result = await searchTracks(ctx, query);
  if (result.type === 'PLAYLIST') {
    player.queue.add(result.tracks);
    if (!player.playing && !player.paused) await player.play();
    return ok(`${eText('banlist')} Playlist **${result.playlistName || 'Playlist'}** add ho gayi — **${result.tracks.length}** tracks queue me.`);
  }
  const track = result.tracks[0];
  player.queue.add(track);
  if (!player.playing && !player.paused) {
    await player.play();
    // Now-playing panel playerStart se EK hi message me aayega — yahan
    // payload return karne se duplicate embed banta tha, isliye sirf ok.
    return ok(`${eText('start')} Playing **[${String(track.title).slice(0, 80)}](${track.uri || ''})**`);
  }
  return ok(`${eText('join')} Queue me add: **[${String(track.title).slice(0, 80)}](${track.uri || ''})** \`${fmt(track.length)}\` · position **#${player.queue.size}**`);
}

async function autoplaySimilar(player, seed) {
  const k = requireKazagumo();
  const query = seed?.author ? `${seed.author} mix` : `${seed?.title || 'top hits'} similar`;
  const result = await k.search(query, { requester: seed?.requester }).catch(() => null);
  if (!result?.tracks?.length) return 0;
  const fresh = result.tracks.filter((t) => t.identifier !== seed.identifier).slice(0, 5);
  if (!fresh.length) return 0;
  player.queue.add(fresh);
  if (!player.playing && !player.paused) await player.play();
  return fresh.length;
}

/** Lavalink filter presets. Each returns a FilterOptions patch. */
const eq = (gains) => gains.map((gain, band) => ({ band, gain }));
const FILTERS = {
  '8d': { rotation: { rotationHz: 0.2 } },
  bass: { equalizer: eq([0.6, 0.55, 0.45, 0.3, 0.15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) },
  earrape: { volume: 3.0, equalizer: eq([0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9]), distortion: { sinScale: 1.5, cosScale: 1.5, scale: 1.2 } },
  electronic: { equalizer: eq([0.5, 0.4, 0.2, 0, -0.1, 0.1, 0.2, 0.3, 0.4, 0.5, 0.5, 0.4, 0.3, 0.2, 0.1]), tremolo: { frequency: 4, depth: 0.3 } },
  nightcore: { timescale: { speed: 1.25, pitch: 1.25, rate: 1.0 } },
  party: { equalizer: eq([0.5, 0.45, 0.3, 0.1, 0, 0.1, 0.2, 0.3, 0.35, 0.4, 0.4, 0.35, 0.3, 0.25, 0.2]), rotation: { rotationHz: 0.1 } },
  pop: { equalizer: eq([-0.1, 0.1, 0.25, 0.35, 0.3, 0.15, 0, 0, 0.1, 0.2, 0.3, 0.35, 0.3, 0.2, 0.1]) },
  radiomode: { equalizer: eq([-0.4, -0.2, 0.1, 0.3, 0.4, 0.45, 0.45, 0.4, 0.35, 0.3, 0.2, 0.1, -0.1, -0.3, -0.4]), lowPass: { smoothing: 8 } },
  rock: { equalizer: eq([0.45, 0.35, 0.2, 0.05, -0.1, -0.15, -0.05, 0.1, 0.25, 0.4, 0.45, 0.4, 0.35, 0.3, 0.25]) },
  singing: { karaoke: { level: 1.0, monoLevel: 1.0, filterBand: 220, filterWidth: 100 } },
  slowed: { timescale: { speed: 0.8, pitch: 0.85, rate: 1.0 } },
  soft: { lowPass: { smoothing: 25 }, equalizer: eq([0.1, 0.1, 0.05, 0, 0, 0, 0, 0, 0, -0.05, -0.1, -0.15, -0.2, -0.25, -0.3]) },
  speed: { timescale: { speed: 1.5, pitch: 1.0, rate: 1.0 } },
  treblebass: { equalizer: eq([0.55, 0.5, 0.35, 0.15, 0, -0.1, -0.1, 0, 0.1, 0.25, 0.4, 0.5, 0.55, 0.55, 0.5]) },
  vaporwave: { timescale: { speed: 0.85, pitch: 0.8, rate: 1.0 }, tremolo: { frequency: 2, depth: 0.4 } },
  enhance: { equalizer: eq([0.2, 0.15, 0.1, 0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.3, 0.25, 0.2, 0.15]), channelMix: { leftToLeft: 1, leftToRight: 0.15, rightToLeft: 0.15, rightToRight: 1 } },
  limiter: { volume: 0.8, lowPass: { smoothing: 12 }, equalizer: eq([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -0.1, -0.15]) },
  stabilizer: { channelMix: { leftToLeft: 0.5, leftToRight: 0.5, rightToLeft: 0.5, rightToRight: 0.5 }, lowPass: { smoothing: 6 } },
};

async function applyFilter(ctx, name) {
  const player = requirePlayer(ctx);
  await requireSameVc(ctx, player);
  const st = state(ctx.guild.id);
  if (name === 'filterreset') {
    await player.shoukaku.clearFilters();
    st.filters.clear();
    return ok(`${eText('cleanup')} Saare filters reset ho gaye.`);
  }
  if (name === 'filter') {
    const active = st.filters.size ? [...st.filters].join(', ') : 'none';
    return ephemeral(`${eText('palette')} Music Filters`, [
      `Active: **${active}**`,
      '',
      FILTER_COMMANDS.filter((f) => f !== 'filter').map((f) => `\`+${f}\``).join(' · '),
      '',
      'Filter toggle karne ke liye command chalao, `+filterreset` se sab clear.',
    ].join('\n'), [], { accent: THEME.vc });
  }
  const preset = FILTERS[name];
  if (!preset) throw userError(`Unknown filter \`${name}\`. \`+filter\` se list dekho.`);
  if (st.filters.has(name)) {
    st.filters.delete(name);
    await rebuildFilters(player, st);
    return ok(`${eText('palette')} Filter **${name}** OFF. Active: ${st.filters.size ? [...st.filters].join(', ') : 'none'}`);
  }
  st.filters.add(name);
  await rebuildFilters(player, st);
  return ok(`${eText('palette')} Filter **${name}** ON. Active: ${[...st.filters].join(', ')}`);
}

async function rebuildFilters(player, st) {
  const merged = {};
  for (const name of st.filters) Object.assign(merged, FILTERS[name]);
  if (!Object.keys(merged).length) return player.shoukaku.clearFilters();
  return player.shoukaku.setFilters(merged);
}

function parseSeek(input, lengthMs) {
  if (!input) return null;
  if (/^\d+$/.test(input)) return Number(input) * 1000;
  const parts = input.split(':').map(Number);
  if (parts.some(Number.isNaN) || parts.length > 3) return null;
  const sec = parts.reduce((a, n) => a * 60 + n, 0);
  const ms = sec * 1000;
  return lengthMs && ms > lengthMs ? null : ms;
}

async function handleCommand(ctx, rawCmd, args) {
  const cmd = ALIASES[rawCmd] || rawCmd;
  const query = args.join(' ').trim();
  const reply = ctx.reply;

  if (FILTER_COMMANDS.includes(cmd)) return reply(await applyFilter(ctx, cmd));

  switch (cmd) {
    case 'join': {
      const player = await ensurePlayer(ctx);
      return reply(ok(`${eText('join')} VC join kar liya <#${player.voiceId}>. \`+play <song>\` lagao.`));
    }
    case 'leave': {
      const player = requirePlayer(ctx);
      await requireSameVc(ctx, player);
      const st = state(ctx.guild.id);
      st.radio = false; st.autoplay = false; st.stay247 = false;
      st.filters.clear();
      if (st.emptyTimer) { clearTimeout(st.emptyTimer); st.emptyTimer = null; }
      await clearNowPlaying(ctx.guild.id).catch(() => {});
      await player.destroy();
      return reply(ok(`${eText('leave')} Music band, VC leave kar diya.`));
    }
    case 'rejoin': {
      const k = requireKazagumo();
      const voiceId = await resolveVoiceId(ctx);
      if (!voiceId) throw userError('Pehle voice channel join karo.');
      let player = k.getPlayer(ctx.guild.id);
      if (player) { player.setVoiceChannel(voiceId); player.setTextChannel(ctx.channel.id); }
      else player = await ensurePlayer(ctx);
      return reply(ok(`${eText('refresh')} VC rejoin kar liya <#${voiceId}>.`));
    }
    case 'play': {
      if (!query) {
        const player = requirePlayer(ctx);
        if (player.paused) { player.pause(false); return reply(ok(`${eText('start')} Resume ho gaya.`)); }
        throw userError('Song ka naam ya link do: `+play <song/link>`');
      }
      return reply(await playQuery(ctx, query));
    }
    case 'search': {
      if (!query) throw userError('Search query do: `+search <song>`');
      await ensurePlayer(ctx);
      const result = await searchTracks(ctx, query);
      const tracks = result.tracks.slice(0, 10);
      state(ctx.guild.id).searchResults = tracks;
      return reply(ephemeral(`${eText('info')} Search Results`,
        tracks.map((t, i) => trackLine(t, i + 1)).join('\n'),
        [selectRow('musicsearch', 'Play karne ke liye track chuno...',
          tracks.map((t, i) => ({
            value: String(i), label: String(t.title).slice(0, 100),
            description: `${t.author || 'Unknown'} · ${fmt(t.length)}`.slice(0, 100), emoji: e('mic'),
          })))],
        { accent: THEME.vc, footer: 'Select karte hi queue me add + play hoga' }));
    }
    case 'pause': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      if (player.paused) throw userError('Already paused hai. `+resume` karo.');
      player.pause(true);
      return reply(ok(`${eText('waiting')} Paused.`));
    }
    case 'resume': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      if (!player.paused) throw userError('Paused nahi hai, play ho raha hai.');
      player.pause(false);
      return reply(ok(`${eText('start')} Resume ho gaya.`));
    }
    case 'skip': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      if (!player.queue.current) throw userError('Skip karne ko kuch nahi hai.');
      const title = player.queue.current.title;
      player.skip();
      return reply(ok(`${eText('bolt')} Skipped **${String(title).slice(0, 70)}**.`));
    }
    case 'stop': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      player.queue.clear();
      state(ctx.guild.id).radio = false;
      state(ctx.guild.id).autoplay = false;
      player.skip();
      return reply(ok(`${eText('end')} Music stop, queue clear.${state(ctx.guild.id).stay247 ? ' 24/7 ON hai, VC me rahunga.' : ''}`));
    }
    case 'clear': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      const n = player.queue.size;
      player.queue.clear();
      return reply(ok(`${eText('cleanup')} Queue clear — **${n}** tracks hataye.`));
    }
    case 'queue': {
      const player = requirePlayer(ctx);
      return reply(queuePayload(player));
    }
    case 'nowplaying': {
      const player = requirePlayer(ctx);
      if (!player.queue.current) throw userError('Abhi kuch play nahi ho raha. `+play <song>` lagao.');
      player.setTextChannel(ctx.channel.id);
      await publishNowPlaying(player, player.queue.current);
      return reply(ok(`${eText('music')} Now-playing panel update ho gaya — duplicate nahi banega, ek hi message edit hota hai.`));
    }
    case 'autoplay': {
      const player = await ensurePlayer(ctx);
      await requireSameVc(ctx, player);
      const st = state(ctx.guild.id);
      const arg = (args[0] || '').toLowerCase();
      st.autoplay = arg === 'on' ? true : arg === 'off' ? false : !st.autoplay;
      if (st.autoplay && !player.queue.current && !player.queue.size) {
        const seed = player.queue.previous[player.queue.previous.length - 1];
        const added = await autoplaySimilar(player, seed || { title: query || 'top hindi hits', author: '' });
        if (!added) { st.autoplay = false; throw userError('Autoplay ke liye tracks nahi mile. `+play <song>` pehle lagao.'); }
      }
      if (player.queue.current) publishNowPlaying(player, player.queue.current).catch(() => {});
      return reply(ok(`${eText('refresh')} Autoplay **${st.autoplay ? 'ON' : 'OFF'}**.${st.autoplay ? ' Queue khatam hote hi similar gaane auto lagenge.' : ''}`));
    }
    case '247': {
      const player = await ensurePlayer(ctx);
      await requireSameVc(ctx, player);
      const st = state(ctx.guild.id);
      const arg = (args[0] || '').toLowerCase();
      st.stay247 = arg === 'on' ? true : arg === 'off' ? false : !st.stay247;
      if (st.stay247 && st.emptyTimer) { clearTimeout(st.emptyTimer); st.emptyTimer = null; }
      if (player.queue.current) publishNowPlaying(player, player.queue.current).catch(() => {});
      return reply(ok(`${eText('live')} 24/7 **${st.stay247 ? 'ON' : 'OFF'}**.${st.stay247 ? ` Bot <#${player.voiceId}> me hi rahega, queue khatam hone par bhi leave nahi karega.` : ' Queue khatam hone ke 2 minute baad bot leave karega.'}`));
    }
    case 'volume': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      if (!query) return reply(ok(`${eText('volume')} Volume **${player.volume}%** hai. \`+volume 0-150\` se badlo.`));
      const vol = Math.round(Number(query));
      if (!Number.isFinite(vol) || vol < 0 || vol > 150) throw userError('Volume 0 se 150 ke beech do.');
      await player.setVolume(vol);
      return reply(ok(`${eText('volume')} Volume **${vol}%** set ho gaya.`));
    }
    case 'loop': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      const mode = (args[0] || '').toLowerCase();
      const next = ['track', 'queue', 'none', 'off'].includes(mode)
        ? (mode === 'off' ? 'none' : mode)
        : (player.loop === 'none' ? 'track' : player.loop === 'track' ? 'queue' : 'none');
      player.setLoop(next);
      return reply(ok(`${eText('refresh')} Loop **${next}** ho gaya.`));
    }
    case 'shuffle': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      if (player.queue.size < 2) throw userError('Shuffle ke liye queue me kam se kam 2 tracks chahiye.');
      player.queue.shuffle();
      return reply(ok(`${eText('dice')} Queue shuffle ho gayi (${player.queue.size} tracks).`));
    }
    case 'seek': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      const current = player.queue.current;
      if (!current) throw userError('Abhi kuch play nahi ho raha.');
      if (!current.isSeekable) throw userError('Ye track seekable nahi hai (live stream?).');
      const ms = parseSeek(args[0], current.length);
      if (ms == null) throw userError('Time do: `+seek 90` ya `+seek 1:30`');
      await player.seek(ms / 1000);
      return reply(ok(`${eText('bolt')} Seek **${fmt(ms)}** par ho gaya.`));
    }
    case 'remove': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      const pos = Number(args[0]);
      if (!Number.isInteger(pos) || pos < 1 || pos > player.queue.size) {
        throw userError(`Queue position do 1-${player.queue.size}: \`+remove 2\``);
      }
      const removed = player.queue[pos - 1];
      player.queue.remove(pos - 1);
      return reply(ok(`${eText('cleanup')} Removed **${String(removed.title).slice(0, 70)}** (#${pos}).`));
    }
    case 'previous': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      const prev = player.getPrevious(true);
      if (!prev) throw userError('Previous track nahi hai.');
      if (player.queue.current) player.queue.add(player.queue.current);
      // play() with explicit track replaces current in Kazagumo
      await player.play(prev);
      return reply(ok(`${eText('leave')} Previous track: **[${String(prev.title).slice(0, 80)}](${prev.uri || ''})**`));
    }
    case 'replay': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      if (!player.queue.current) throw userError('Abhi kuch play nahi ho raha.');
      await player.seek(0);
      if (player.paused) player.pause(false);
      return reply(ok(`${eText('refresh')} Replay shuru se.`));
    }
    case 'grab': {
      const player = requirePlayer(ctx);
      const t = player.queue.current;
      if (!t) throw userError('Abhi kuch play nahi ho raha.');
      const payload = ephemeral(`${eText('mail')} Grabbed Track`,
        `**[${String(t.title).slice(0, 90)}](${t.uri || ''})**\n${eText('mic')} ${t.author || 'Unknown'} · \`${fmt(t.length)}\`\nServer: **${ctx.guild.name}**`,
        [], { accent: THEME.vc, thumbnail: t.thumbnail || undefined });
      const sent = await ctx.user.send(payload).then(() => true).catch(() => false);
      return reply(ok(sent
        ? `${eText('mail')} Track tumhare DM me bhej diya.`
        : `${eText('warning')} DM band hai, yahi le lo: **[${String(t.title).slice(0, 80)}](${t.uri || ''})**`));
    }
    case 'lyrics': {
      const player = kazagumo?.getPlayer(ctx.guild.id);
      const title = query || player?.queue.current?.title;
      if (!title) throw userError('Song ka naam do ya pehle kuch play karo: `+lyrics <song>`');
      const lyrics = await fetchLyrics(title, player?.queue.current?.author).catch(() => null);
      if (!lyrics) throw userError(`Lyrics nahi mile: \`${String(title).slice(0, 80)}\``);
      return reply(ephemeral(`${eText('status')} Lyrics — ${String(title).slice(0, 60)}`,
        lyrics.slice(0, 3800), [], { accent: THEME.vc, footer: 'Lyrics: lrclib.net' }));
    }
    case 'radio': {
      const player = await ensurePlayer(ctx);
      await requireSameVc(ctx, player);
      const st = state(ctx.guild.id);
      const arg = (args[0] || '').toLowerCase();
      st.radio = arg === 'on' ? true : arg === 'off' ? false : !st.radio;
      if (st.radio && !player.queue.current && !player.queue.size) {
        const seed = player.queue.previous[player.queue.previous.length - 1];
        const added = await autoplaySimilar(player, seed || { title: query || 'top hindi hits', author: '' });
        if (!added) { st.radio = false; throw userError('Radio ke liye tracks nahi mile. `+play <song>` pehle lagao.'); }
      }
      return reply(ok(`${eText('live')} Radio/autoplay **${st.radio ? 'ON' : 'OFF'}**.${st.radio ? ' Queue khatam hote hi similar gaane auto lagenge.' : ''}`));
    }
    case 'similar': {
      const player = requirePlayer(ctx); await requireSameVc(ctx, player);
      const seed = player.queue.current || player.queue.previous[player.queue.previous.length - 1];
      if (!seed) throw userError('Pehle kuch play karo, phir `+similar` similar gaane add karega.');
      const added = await autoplaySimilar(player, seed);
      if (!added) throw userError('Similar tracks nahi mile.');
      return reply(ok(`${eText('join')} **${added}** similar tracks queue me add ho gaye.`));
    }
    case 'sources': {
      const k = requireKazagumo();
      const node = [...k.shoukaku.nodes.values()][0];
      const stats = node?.stats;
      const info = node?.info;
      const sources = info?.sourceManagers?.length ? info.sourceManagers.join(', ') : 'youtube, soundcloud, spotify (plugin), http';
      return reply(ephemeral(`${eText('link')} Music Sources`, [
        `${eText('online')} Node **${NODE_NAME}** (${HOST}:${PORT}) — ${node ? 'connected' : 'offline'}`,
        `${eText('mic')} Sources: ${sources}`,
        info?.plugins?.length ? `${eText('setup')} Plugins: ${info.plugins.map((p) => p.name).join(', ')}` : '',
        stats ? `${eText('health')} Players **${stats.playingPlayers}/${stats.players}** · Uptime **${fmt(stats.uptime)}**` : '',
        '',
        'Search: `+play <song>` · Link: YouTube / Spotify / SoundCloud playlist bhi chalta hai.',
      ].filter(Boolean).join('\n'), [], { accent: THEME.vc }));
    }
    default:
      throw userError(`Unknown music command \`${cmd}\`.`);
  }
}

async function fetchLyrics(title, author) {
  const clean = String(title).replace(/\(.*?\)|\[.*?\]/g, '').trim();
  const params = new URLSearchParams({ track_name: clean });
  if (author) params.set('artist_name', author);
  const res = await fetch(`https://lrclib.net/api/get?${params}`, {
    headers: { 'User-Agent': 'DeadlineBot/2.0 (Discord music bot)' },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (res?.ok) {
    const data = await res.json().catch(() => null);
    if (data?.plainLyrics) return data.plainLyrics;
  }
  const search = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(clean)}`, {
    headers: { 'User-Agent': 'DeadlineBot/2.0 (Discord music bot)' },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!search?.ok) return null;
  const list = await search.json().catch(() => []);
  return list.find((x) => x.plainLyrics)?.plainLyrics || null;
}

/** Button/select handling for music panels. Returns true if handled. */
async function handleComponent(i) {
  const ctx = {
    guild: i.guild, member: i.member, user: i.user, channel: i.channel,
    source: 'component', reply: (payload) => i.reply(payload),
  };
  if (i.customId === 'musicsearch') {
    const tracks = state(i.guild.id).searchResults;
    const track = tracks[Number(i.values[0])];
    if (!track) { await i.reply(ephemeral(`${eText('warning')} Search Expired`, 'Dobara `+search` karo.', [], { accent: THEME.danger })); return true; }
    const player = await ensurePlayer(ctx);
    await requireSameVc(ctx, player);
    player.queue.add(track);
    if (!player.playing && !player.paused) await player.play();
    await i.update(ephemeral(`${eText('join')} Added`, `**[${String(track.title).slice(0, 80)}](${track.uri || ''})** queue me add ho gaya.`, [], { accent: THEME.vc }));
    return true;
  }
  if (!i.customId.startsWith('music:')) return false;
  const action = i.customId.slice('music:'.length);
  const player = requirePlayer(ctx);
  await requireSameVc(ctx, player);
  switch (action) {
    case 'pause': player.pause(!player.paused); break;
    case 'skip': player.skip(); break;
    case 'stop': player.queue.clear(); state(i.guild.id).radio = false; state(i.guild.id).autoplay = false; player.skip(); break;
    case 'autoplay': {
      const st = state(i.guild.id);
      st.autoplay = !st.autoplay;
      if (st.autoplay && !player.queue.current && !player.queue.size) {
        const seed = player.queue.previous[player.queue.previous.length - 1];
        const added = await autoplaySimilar(player, seed || { title: 'top hindi hits', author: '' }).catch(() => 0);
        if (!added) st.autoplay = false;
      }
      break;
    }
    case '247': {
      const st = state(i.guild.id);
      st.stay247 = !st.stay247;
      if (st.stay247 && st.emptyTimer) { clearTimeout(st.emptyTimer); st.emptyTimer = null; }
      break;
    }
    case 'nowplaying': break; // sirf panel refresh
    case 'clear': player.queue.clear(); break;
    case 'shuffle': if (player.queue.size > 1) player.queue.shuffle(); break;
    case 'loop': player.setLoop(player.loop === 'none' ? 'track' : player.loop === 'track' ? 'queue' : 'none'); break;
    case 'volume-up': await player.setVolume(Math.min(150, player.volume + 10)); break;
    case 'volume-down': await player.setVolume(Math.max(0, player.volume - 10)); break;
    case 'previous': {
      const prev = player.getPrevious(true);
      if (prev) await player.play(prev);
      break;
    }
    case 'leave': {
      const st = state(i.guild.id);
      st.radio = false; st.autoplay = false; st.stay247 = false;
      if (st.emptyTimer) { clearTimeout(st.emptyTimer); st.emptyTimer = null; }
      await clearNowPlaying(i.guild.id).catch(() => {});
      await player.destroy();
      await i.reply(ok(`${eText('leave')} Music band, VC leave kar diya.`));
      return true;
    }
    case 'queue':
      await i.reply(queuePayload(player));
      return true;
    default: return false;
  }
  // Refresh the panel in place; clicked message hi THE now-playing message hai.
  const st = state(i.guild.id);
  if (i.message?.id && i.channel?.id) {
    st.npChannelId = i.channel.id;
    st.npMessageId = i.message.id;
  }
  const current = kazagumo.getPlayer(i.guild.id)?.queue.current;
  if (current && i.message?.editable) {
    st.npTrackKey = trackKey(current);
    await i.update(nowPlayingPayload(player, current)).catch(() => i.reply(ok(`${eText('success')} Done.`)));
  } else if (i.message?.editable && (action === 'stop' || action === 'autoplay' || action === '247')) {
    await i.update(queueFinishedPayload(player)).catch(() => i.reply(ok(`${eText('success')} Done.`)));
  } else {
    await i.reply(ok(`${eText('success')} Done.`));
  }
  return true;
}

function status() {
  const node = kazagumo ? [...kazagumo.shoukaku.nodes.values()][0] : null;
  return {
    configured: Boolean(process.env.LAVALINK_PASSWORD),
    connected: Boolean(node),
    host: `${HOST}:${PORT}`,
    players: kazagumo ? kazagumo.players.size : 0,
  };
}

module.exports = {
  attach, handleCommand, handleComponent, isMusicCommand, status, resolveVoiceId,
  MUSIC_COMMANDS, FILTER_COMMANDS, FILTERS, fmt, parseSeek, publishNowPlaying, clearNowPlaying, state,
  get kazagumo() { return kazagumo; },
};
