'use strict';
/**
 * Automod — 75 rules, discord.js v14.
 *
 * Usage (wire in index.js messageCreate):
 *   const automod = require('./automod');
 *   const hit = await automod.checkMessage(client, message); // null = clean
 *
 * Per-guild config lives at db.guild(guildId).automod:
 *   { enabled: true, disabledRules: ['caps-ratio-70', ...] }
 * Missing config = enabled with all rules on. Guild owner and members with
 * Administrator / ManageGuild are exempt. Bots and DMs are ignored.
 *
 * Actions: 'warn' (notice only, message stays), 'delete' (message removed),
 * 'timeout' (message removed + member timed out for timeoutSec).
 * When several rules hit the same message, the most severe action wins
 * (timeout > delete > warn; ties go to the earlier rule in RULES).
 */
const { PermissionFlagsBits } = require('discord.js');
const db = require('./db');
const logger = require('./logger');
const { eText } = require('./emojis');

/* ------------------------------------------------------------------ rules */
// id, name, category, action, timeoutSec (0 unless action is 'timeout').
const RULES = [
  // spam — message rate / flood
  { id: 'spam-burst-3',        name: 'Spam burst (3 msgs / 2s)',        category: 'spam',       action: 'warn',    timeoutSec: 0 },
  { id: 'spam-burst-5',        name: 'Spam burst (5 msgs / 5s)',        category: 'spam',       action: 'delete',  timeoutSec: 0 },
  { id: 'spam-burst-8',        name: 'Spam burst (8 msgs / 10s)',       category: 'spam',       action: 'timeout', timeoutSec: 60 },
  { id: 'spam-burst-12',       name: 'Spam burst (12 msgs / 30s)',      category: 'spam',       action: 'timeout', timeoutSec: 300 },
  { id: 'spam-burst-20',       name: 'Spam burst (20 msgs / 60s)',      category: 'spam',       action: 'timeout', timeoutSec: 600 },
  { id: 'spam-channel-hop',    name: 'Channel hopping (3+ channels / 10s)', category: 'spam',   action: 'delete',  timeoutSec: 0 },
  { id: 'spam-newlines-10',    name: 'Newline flood (10+ lines)',        category: 'spam',       action: 'warn',    timeoutSec: 0 },
  { id: 'spam-newlines-25',    name: 'Newline flood (25+ lines)',        category: 'spam',       action: 'delete',  timeoutSec: 0 },
  { id: 'spam-word-flood-10',  name: 'Word flood (same word 10x)',       category: 'spam',       action: 'delete',  timeoutSec: 0 },
  { id: 'spam-word-flood-20',  name: 'Word flood (same word 20x)',       category: 'spam',       action: 'timeout', timeoutSec: 60 },
  // caps — shouting
  { id: 'caps-ratio-70',       name: 'Excessive caps (>70%)',            category: 'caps',       action: 'warn',    timeoutSec: 0 },
  { id: 'caps-ratio-85',       name: 'Excessive caps (>85%)',            category: 'caps',       action: 'delete',  timeoutSec: 0 },
  { id: 'caps-all-caps-20',    name: 'All caps (20+ letters)',           category: 'caps',       action: 'delete',  timeoutSec: 0 },
  { id: 'caps-long-word',      name: 'Long caps word (15+ chars)',       category: 'caps',       action: 'warn',    timeoutSec: 0 },
  { id: 'caps-ratio-60-long',  name: 'Caps wall (50+ letters, >60%)',    category: 'caps',       action: 'delete',  timeoutSec: 0 },
  { id: 'caps-word-run',       name: 'Caps word run (5+ in a row)',      category: 'caps',       action: 'delete',  timeoutSec: 0 },
  // links
  { id: 'link-shortener',      name: 'URL shortener link',               category: 'links',      action: 'delete',  timeoutSec: 0 },
  { id: 'link-many-3',         name: 'Too many links (3+)',              category: 'links',      action: 'delete',  timeoutSec: 0 },
  { id: 'link-many-5',         name: 'Too many links (5+)',              category: 'links',      action: 'timeout', timeoutSec: 60 },
  { id: 'link-suspicious-tld', name: 'Suspicious link domain',           category: 'links',      action: 'delete',  timeoutSec: 0 },
  { id: 'link-punycode',       name: 'Punycode (lookalike) domain',      category: 'links',      action: 'delete',  timeoutSec: 0 },
  { id: 'link-at-host',        name: 'Phishing link (@ in URL)',         category: 'links',      action: 'timeout', timeoutSec: 300 },
  { id: 'link-lookalike',      name: 'Discord/Steam lookalike domain',   category: 'links',      action: 'timeout', timeoutSec: 600 },
  { id: 'link-new-member',     name: 'Link from brand-new member',       category: 'links',      action: 'delete',  timeoutSec: 0 },
  { id: 'link-masked',         name: 'Masked markdown link',             category: 'links',      action: 'delete',  timeoutSec: 0 },
  { id: 'link-ip',             name: 'Raw IP address link',              category: 'links',      action: 'timeout', timeoutSec: 60 },
  // invites
  { id: 'invite-discord-gg',   name: 'Discord invite (discord.gg)',      category: 'invites',    action: 'delete',  timeoutSec: 0 },
  { id: 'invite-discord-com',  name: 'Discord invite (discord.com/invite)', category: 'invites', action: 'delete',  timeoutSec: 0 },
  { id: 'invite-other-platform', name: 'Other platform invite (Telegram/WhatsApp)', category: 'invites', action: 'delete', timeoutSec: 0 },
  { id: 'invite-obfuscated',   name: 'Obfuscated invite link',           category: 'invites',    action: 'timeout', timeoutSec: 60 },
  { id: 'invite-mass-ping',    name: 'Invite + mass ping',               category: 'invites',    action: 'timeout', timeoutSec: 300 },
  { id: 'invite-repeat',       name: 'Repeated invites (2 / 60s)',       category: 'invites',    action: 'timeout', timeoutSec: 300 },
  // mentions
  { id: 'mention-everyone',    name: '@everyone ping attempt',           category: 'mentions',   action: 'timeout', timeoutSec: 60 },
  { id: 'mention-here',        name: '@here ping attempt',               category: 'mentions',   action: 'timeout', timeoutSec: 60 },
  { id: 'mention-users-4',     name: 'Many mentions (4+ users)',         category: 'mentions',   action: 'warn',    timeoutSec: 0 },
  { id: 'mention-users-6',     name: 'Many mentions (6+ users)',         category: 'mentions',   action: 'delete',  timeoutSec: 0 },
  { id: 'mention-users-10',    name: 'Mass mentions (10+ users)',        category: 'mentions',   action: 'timeout', timeoutSec: 120 },
  { id: 'mention-roles-3',     name: 'Many role mentions (3+)',          category: 'mentions',   action: 'delete',  timeoutSec: 0 },
  { id: 'mention-same-user-3', name: 'Same user pinged 3+ times',        category: 'mentions',   action: 'delete',  timeoutSec: 0 },
  { id: 'mention-rate',        name: 'Mention spam (6+ mentions / 30s)', category: 'mentions',   action: 'timeout', timeoutSec: 60 },
  // badwords
  { id: 'badword-profanity-mild',   name: 'Mild profanity',              category: 'badwords',   action: 'warn',    timeoutSec: 0 },
  { id: 'badword-profanity-strong', name: 'Strong profanity',            category: 'badwords',   action: 'delete',  timeoutSec: 0 },
  { id: 'badword-slur',             name: 'Slur',                        category: 'badwords',   action: 'timeout', timeoutSec: 600 },
  { id: 'badword-hindi-mild',       name: 'Hindi gaali (mild)',          category: 'badwords',   action: 'warn',    timeoutSec: 0 },
  { id: 'badword-hindi-strong',     name: 'Hindi gaali (strong)',        category: 'badwords',   action: 'timeout', timeoutSec: 120 },
  { id: 'badword-explicit',         name: 'Explicit / adult content words', category: 'badwords', action: 'delete', timeoutSec: 0 },
  { id: 'badword-scam-nitro',       name: 'Free Nitro / Steam gift scam', category: 'badwords',  action: 'timeout', timeoutSec: 600 },
  { id: 'badword-scam-crypto',      name: 'Crypto giveaway scam',        category: 'badwords',   action: 'timeout', timeoutSec: 600 },
  { id: 'badword-selfharm',         name: 'Self-harm encouragement',     category: 'badwords',   action: 'timeout', timeoutSec: 300 },
  { id: 'badword-hate',             name: 'Hate / extremist phrase',     category: 'badwords',   action: 'timeout', timeoutSec: 600 },
  // repeat
  { id: 'repeat-duplicate-2',  name: 'Duplicate message (2x / 60s)',     category: 'repeat',     action: 'warn',    timeoutSec: 0 },
  { id: 'repeat-duplicate-3',  name: 'Duplicate message (3x / 60s)',     category: 'repeat',     action: 'delete',  timeoutSec: 0 },
  { id: 'repeat-duplicate-5',  name: 'Duplicate message (5x / 60s)',     category: 'repeat',     action: 'timeout', timeoutSec: 120 },
  { id: 'repeat-char-run-15',  name: 'Character flood (15+ same char)',  category: 'repeat',     action: 'warn',    timeoutSec: 0 },
  { id: 'repeat-char-run-30',  name: 'Character flood (30+ same char)',  category: 'repeat',     action: 'delete',  timeoutSec: 0 },
  { id: 'repeat-line-flood',   name: 'Repeated line flood (5+ lines)',   category: 'repeat',     action: 'delete',  timeoutSec: 0 },
  // emoji
  { id: 'emoji-many-8',        name: 'Too many emoji (8+)',              category: 'emoji',      action: 'warn',    timeoutSec: 0 },
  { id: 'emoji-many-15',       name: 'Too many emoji (15+)',             category: 'emoji',      action: 'delete',  timeoutSec: 0 },
  { id: 'emoji-many-25',       name: 'Emoji flood (25+)',                category: 'emoji',      action: 'timeout', timeoutSec: 60 },
  { id: 'emoji-custom-10',     name: 'Custom emoji flood (10+)',         category: 'emoji',      action: 'delete',  timeoutSec: 0 },
  { id: 'emoji-animated-5',    name: 'Animated emoji flood (5+)',        category: 'emoji',      action: 'delete',  timeoutSec: 0 },
  { id: 'emoji-ratio',         name: 'Mostly emoji message',             category: 'emoji',      action: 'delete',  timeoutSec: 0 },
  // zalgo / invisible text
  { id: 'zalgo-marks-10',      name: 'Zalgo text (10+ combining marks)', category: 'zalgo',      action: 'warn',    timeoutSec: 0 },
  { id: 'zalgo-marks-30',      name: 'Zalgo text (30+ combining marks)', category: 'zalgo',      action: 'delete',  timeoutSec: 0 },
  { id: 'zalgo-ratio',         name: 'Zalgo-heavy text (>30% marks)',    category: 'zalgo',      action: 'delete',  timeoutSec: 0 },
  { id: 'zalgo-invisible',     name: 'Invisible / bidi-control characters', category: 'zalgo',   action: 'delete',  timeoutSec: 0 },
  // owner ping
  { id: 'owner-ping',          name: 'Pinging the server owner',         category: 'owner-ping', action: 'timeout', timeoutSec: 60 },
  { id: 'owner-ping-mass',     name: 'Owner ping + mass ping',           category: 'owner-ping', action: 'timeout', timeoutSec: 300 },
  { id: 'owner-ping-repeat',   name: 'Repeated owner ping (2 / 5min)',   category: 'owner-ping', action: 'timeout', timeoutSec: 600 },
  // format / attachments
  { id: 'format-spoiler-flood',    name: 'Spoiler flood (5+)',          category: 'format',     action: 'delete',  timeoutSec: 0 },
  { id: 'format-codeblock-flood',  name: 'Code block flood (3+)',       category: 'format',     action: 'delete',  timeoutSec: 0 },
  { id: 'format-attachment-flood', name: 'Attachment flood (4+ files)', category: 'format',     action: 'delete',  timeoutSec: 0 },
  { id: 'format-attachment-rate',  name: 'Attachment spam (6+ / 30s)',  category: 'format',     action: 'timeout', timeoutSec: 60 },
  { id: 'format-everyone-role',    name: '@everyone role mention',      category: 'format',     action: 'timeout', timeoutSec: 60 },
  { id: 'format-markdown-flood',   name: 'Markdown formatting flood',   category: 'format',     action: 'warn',    timeoutSec: 0 },
];

/* ------------------------------------------------------------- word lists */
// Matched after normalization (lowercase, leetspeak folded, repeated letters
// collapsed), so "fuuuck" / "fvck"-style padding still hits the base word.
const WORDS = {
  mild: ['damn', 'crap', 'piss', 'wtf', 'stfu', 'dumbass', 'jackass'],
  strong: ['fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dickhead', 'motherfucker',
    'bullshit', 'whore', 'slut', 'pussy', 'cock', 'wanker', 'prick'],
  slur: ['nigger', 'nigga', 'faggot', 'retard', 'tranny', 'chink', 'spic', 'kike', 'wetback'],
  hindiMild: ['sala', 'saala', 'kamina', 'kamine', 'nalayak', 'bewakoof', 'gadha',
    'ullu', 'kutta', 'kutte', 'pagal', 'besharam'],
  hindiStrong: ['madarchod', 'behenchod', 'bhenchod', 'chutiya', 'chutiye', 'gaandu',
    'gandu', 'randi', 'bhosdike', 'bhosdi', 'lund', 'lawde', 'lavde', 'haramzada',
    'harami', 'jhaantu', 'tatti'],
  explicit: ['porn', 'pornhub', 'xvideos', 'xnxx', 'nudes', 'onlyfans', 'hentai', 'xxx'],
};
const PHRASES = {
  scamNitro: ['free nitro', 'nitro free', 'nitro giveaway', 'claim your nitro',
    'steam gift', 'free steam gift', 'discord nitro free', 'nitro generator'],
  scamCrypto: ['crypto giveaway', 'double your bitcoin', 'double your btc',
    'free bitcoin', 'free btc', 'free ethereum', 'claim airdrop', 'send btc get'],
  selfHarm: ['kys', 'kill yourself', 'hang yourself', 'go die', 'end your life', 'neck yourself'],
  hate: ['white power', 'heil hitler', 'gas the jews', 'death to all', 'kill all'],
};

/* ---------------------------------------------------------------- helpers */
const collapse = (s) => s.replace(/(.)\1+/g, '$1'); // fuuuck -> fuck, asshole -> ashole
function normalize(text) {
  return text.toLowerCase()
    .replace(/[@4]/g, 'a').replace(/0/g, 'o').replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e').replace(/[5$]/g, 's').replace(/7/g, 't');
}
const tokenSet = (norm) => new Set(
  norm.split(/[^a-z]+/).filter(Boolean).map(collapse),
);
const wordHit = (tokens, list) => list.some((w) => tokens.has(collapse(w)));
function phraseHit(norm, list) {
  const flat = ` ${norm.split(/[^a-z]+/).filter(Boolean).map(collapse).join(' ')} `;
  return list.some((p) => flat.includes(` ${p.split(' ').map(collapse).join(' ')} `));
}

const LINK_RE = /https?:\/\/[^\s<>()[\]]+|www\.[^\s<>()[\]]+/gi;
const SHORTENER_RE = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|rb\.gy|cutt\.ly|is\.gd|v\.gd|rebrand\.ly|shorturl\.at|s\.id|ow\.ly|buff\.ly)\//i;
const INVITE_GG_RE = /(discord\.gg|discord\.io|discord\.me|discord\.li)\/[a-z0-9-]+/i;
const INVITE_COM_RE = /(discord\.com|discordapp\.com)\/invite\/[a-z0-9-]+/i;
const INVITE_OTHER_RE = /\b(t\.me|telegram\.me|chat\.whatsapp\.com|wa\.me\/|join\.skype\.com)\//i;
const INVITE_OBFUSCATED_RE = /d[\s._-]*i[\s._-]*s[\s._-]*c[\s._-]*o[\s._-]*r[\s._-]*d\s*(?:\.|dot)\s*(?:gg|com)/i;
const SUSPICIOUS_TLD_RE = /\.(xyz|top|click|zip|mov|tk|ml|cf|gq|buzz|quest|rest|fit|loan|win|bid|stream|download|racing|review|science|party|trade|webcam|accountant|faith|cricket|date|men|work)([/:?#]|$)/i;
const LEGIT_HOSTS = ['discord.com', 'discord.gg', 'discordapp.com', 'discord.media',
  'steamcommunity.com', 'steampowered.com', 'store.steampowered.com'];

function hostOf(link) {
  try { return new URL(link.startsWith('www.') ? `https://${link}` : link).hostname.toLowerCase(); }
  catch { return ''; }
}

/* ------------------------------------------------- per-user message history */
// key `${guildId}:${userId}` -> [{ t, channelId, content, mentions, attachments, invite, ownerPing }]
const history = new Map();
const HISTORY_MS = 5 * 60 * 1000; // longest window (owner-ping-repeat)
function record(key, entry, now) {
  let list = history.get(key);
  if (!list) { list = []; history.set(key, list); }
  list.push(entry);
  while (list.length && now - list[0].t > HISTORY_MS) list.shift();
  if (history.size > 5000) { // bound memory on huge servers
    for (const [k, v] of history) if (!v.length || now - v[v.length - 1].t > HISTORY_MS) history.delete(k);
  }
  return list;
}
const inWindow = (list, now, ms) => list.filter((e) => now - e.t <= ms);

/* ------------------------------------------------------------------- tests */
// Each test gets the precomputed context `c` and returns true on a hit.
const TESTS = {
  'spam-burst-3': (c) => inWindow(c.hist, c.now, 2000).length >= 3,
  'spam-burst-5': (c) => inWindow(c.hist, c.now, 5000).length >= 5,
  'spam-burst-8': (c) => inWindow(c.hist, c.now, 10000).length >= 8,
  'spam-burst-12': (c) => inWindow(c.hist, c.now, 30000).length >= 12,
  'spam-burst-20': (c) => inWindow(c.hist, c.now, 60000).length >= 20,
  'spam-channel-hop': (c) => new Set(inWindow(c.hist, c.now, 10000).map((e) => e.channelId)).size >= 3,
  'spam-newlines-10': (c) => c.newlines >= 10,
  'spam-newlines-25': (c) => c.newlines >= 25,
  'spam-word-flood-10': (c) => c.maxWordRepeat >= 10,
  'spam-word-flood-20': (c) => c.maxWordRepeat >= 20,

  'caps-ratio-70': (c) => c.letters >= 10 && c.capsRatio > 0.7,
  'caps-ratio-85': (c) => c.letters >= 10 && c.capsRatio > 0.85,
  'caps-all-caps-20': (c) => c.letters >= 20 && c.capsRatio === 1,
  'caps-long-word': (c) => /[A-Z]{15,}/.test(c.content),
  'caps-ratio-60-long': (c) => c.letters >= 50 && c.capsRatio > 0.6,
  'caps-word-run': (c) => /(?:\b[A-Z]{3,}\b[\s,.!?]*){5,}/.test(c.content),

  'link-shortener': (c) => SHORTENER_RE.test(c.content),
  'link-many-3': (c) => c.links.length >= 3,
  'link-many-5': (c) => c.links.length >= 5,
  'link-suspicious-tld': (c) => c.hosts.some((h) => SUSPICIOUS_TLD_RE.test(h)),
  'link-punycode': (c) => c.hosts.some((h) => h.includes('xn--')),
  'link-at-host': (c) => c.links.some((l) => /^https?:\/\/[^/\s]*@/i.test(l)),
  'link-lookalike': (c) => c.hosts.some((h) => h
    && !LEGIT_HOSTS.some((legit) => h === legit || h.endsWith(`.${legit}`))
    && /(discord|steam|nitro)/.test(h)),
  'link-new-member': (c) => c.links.length > 0 && c.memberAgeMs != null && c.memberAgeMs < 10 * 60 * 1000,
  'link-masked': (c) => /\[[^\]]+\]\(\s*https?:\/\/[^)\s]+\)/i.test(c.content),
  'link-ip': (c) => c.hosts.some((h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h)),

  'invite-discord-gg': (c) => INVITE_GG_RE.test(c.content),
  'invite-discord-com': (c) => INVITE_COM_RE.test(c.content),
  'invite-other-platform': (c) => INVITE_OTHER_RE.test(c.content),
  'invite-obfuscated': (c) => INVITE_OBFUSCATED_RE.test(c.content)
    && !INVITE_GG_RE.test(c.content) && !INVITE_COM_RE.test(c.content),
  'invite-mass-ping': (c) => c.hasInvite && c.massPing,
  'invite-repeat': (c) => c.hasInvite
    && inWindow(c.hist, c.now, 60000).filter((e) => e.invite).length >= 2,

  'mention-everyone': (c) => c.content.includes('@everyone'),
  'mention-here': (c) => c.content.includes('@here'),
  'mention-users-4': (c) => c.userMentions >= 4,
  'mention-users-6': (c) => c.userMentions >= 6,
  'mention-users-10': (c) => c.userMentions >= 10,
  'mention-roles-3': (c) => c.roleMentions >= 3,
  'mention-same-user-3': (c) => c.maxSameMention >= 3,
  'mention-rate': (c) => inWindow(c.hist, c.now, 30000)
    .reduce((sum, e) => sum + e.mentions, 0) >= 6,

  'badword-profanity-mild': (c) => wordHit(c.tokens, WORDS.mild),
  'badword-profanity-strong': (c) => wordHit(c.tokens, WORDS.strong),
  'badword-slur': (c) => wordHit(c.tokens, WORDS.slur),
  'badword-hindi-mild': (c) => wordHit(c.tokens, WORDS.hindiMild),
  'badword-hindi-strong': (c) => wordHit(c.tokens, WORDS.hindiStrong),
  'badword-explicit': (c) => wordHit(c.tokens, WORDS.explicit),
  'badword-scam-nitro': (c) => phraseHit(c.norm, PHRASES.scamNitro),
  'badword-scam-crypto': (c) => phraseHit(c.norm, PHRASES.scamCrypto),
  'badword-selfharm': (c) => phraseHit(c.norm, PHRASES.selfHarm),
  'badword-hate': (c) => phraseHit(c.norm, PHRASES.hate),

  'repeat-duplicate-2': (c) => c.duplicates >= 2,
  'repeat-duplicate-3': (c) => c.duplicates >= 3,
  'repeat-duplicate-5': (c) => c.duplicates >= 5,
  'repeat-char-run-15': (c) => /(.)\1{14,}/s.test(c.content),
  'repeat-char-run-30': (c) => /(.)\1{29,}/s.test(c.content),
  'repeat-line-flood': (c) => c.maxLineRepeat >= 5,

  'emoji-many-8': (c) => c.emojiTotal >= 8,
  'emoji-many-15': (c) => c.emojiTotal >= 15,
  'emoji-many-25': (c) => c.emojiTotal >= 25,
  'emoji-custom-10': (c) => c.customEmoji >= 10,
  'emoji-animated-5': (c) => c.animatedEmoji >= 5,
  'emoji-ratio': (c) => c.nonSpace >= 10 && c.emojiTotal / c.nonSpace > 0.5,

  'zalgo-marks-10': (c) => c.combining > 10,
  'zalgo-marks-30': (c) => c.combining > 30,
  'zalgo-ratio': (c) => c.combining > 5 && c.content.length > 0
    && c.combining / c.content.length > 0.3,
  'zalgo-invisible': (c) => c.invisible > 5,

  'owner-ping': (c) => c.ownerPing,
  'owner-ping-mass': (c) => c.ownerPing && c.massPing,
  'owner-ping-repeat': (c) => c.ownerPing
    && inWindow(c.hist, c.now, HISTORY_MS).filter((e) => e.ownerPing).length >= 2,

  'format-spoiler-flood': (c) => (c.content.match(/\|\|[^|]+\|\|/g) || []).length >= 5,
  'format-codeblock-flood': (c) => (c.content.match(/```/g) || []).length >= 6, // 3 blocks = 6 fences
  'format-attachment-flood': (c) => c.attachments >= 4,
  'format-attachment-rate': (c) => inWindow(c.hist, c.now, 30000)
    .reduce((sum, e) => sum + e.attachments, 0) >= 6,
  'format-everyone-role': (c) => c.content.includes(`<@&${c.guildId}>`),
  'format-markdown-flood': (c) => (c.content.match(/(\*\*|__|~~|\|\|)/g) || []).length >= 16,
};

/* ----------------------------------------------------------------- actions */
const SEVERITY = { warn: 1, delete: 2, timeout: 3 };
// Notice throttle so a spam burst doesn't turn into a notice burst.
const noticeAt = new Map();
async function notify(message, rule, now) {
  const key = `${message.guild.id}:${message.author.id}:${rule.id}`;
  if (now - (noticeAt.get(key) || 0) < 10000) return;
  noticeAt.set(key, now);
  const verb = rule.action === 'timeout'
    ? `timed out for ${rule.timeoutSec}s`
    : rule.action === 'delete' ? 'message deleted' : 'warning';
  const sent = await message.channel.send(
    `${eText('warning')} <@${message.author.id}> Automod: **${rule.name}** — ${verb}.`,
  ).catch(() => null);
  if (sent) setTimeout(() => sent.delete().catch(() => {}), 6000).unref?.();
}

async function applyAction(client, message, rule, now) {
  const me = message.guild.members.me;
  if (rule.action !== 'warn' && me?.permissions.has(PermissionFlagsBits.ManageMessages)) {
    await message.delete().catch(() => {});
  }
  if (rule.action === 'timeout' && message.member?.moderatable
    && me?.permissions.has(PermissionFlagsBits.ModerateMembers)) {
    await message.member.timeout(rule.timeoutSec * 1000, `Automod: ${rule.name}`)
      .catch((err) => logger.warn('automod', `timeout failed: ${err.message}`, message.guild.id));
  }
  await notify(message, rule, now);
  logger.warn('automod',
    `${rule.id} (${rule.action}) user=${message.author.id} channel=${message.channel.id}`,
    message.guild.id);
}

/* -------------------------------------------------------------------- main */
/**
 * Check one message against all enabled rules.
 * Returns the matched rule object, or null when clean / exempt / disabled.
 */
async function checkMessage(client, message) {
  if (!message?.guild || !message.author || message.author.bot || message.system) return null;
  const { guild, member } = message;
  if (!member) return null;

  const cfg = db.guild(guild.id);
  const automod = (cfg.automod && typeof cfg.automod === 'object')
    ? cfg.automod : { enabled: true, disabledRules: [] };
  if (automod.enabled === false) return null;
  const disabled = new Set(Array.isArray(automod.disabledRules) ? automod.disabledRules : []);

  // Owner + admins exempt.
  if (message.author.id === guild.ownerId) return null;
  if (member.permissions.has(PermissionFlagsBits.Administrator)
    || member.permissions.has(PermissionFlagsBits.ManageGuild)) return null;

  const content = message.content || '';
  const now = Date.now();
  const links = content.match(LINK_RE) || [];
  const mentionIds = [...content.matchAll(/<@!?(\d+)>/g)].map((m) => m[1]);
  const mentionCounts = {};
  for (const id of mentionIds) mentionCounts[id] = (mentionCounts[id] || 0) + 1;
  const ownerPing = mentionIds.includes(guild.ownerId);
  const hasInvite = INVITE_GG_RE.test(content) || INVITE_COM_RE.test(content)
    || INVITE_OTHER_RE.test(content) || INVITE_OBFUSCATED_RE.test(content);
  const attachments = message.attachments?.size || 0;

  const hist = record(`${guild.id}:${message.author.id}`, {
    t: now, channelId: message.channel.id,
    content: content.trim().toLowerCase(),
    mentions: mentionIds.length, attachments, invite: hasInvite, ownerPing,
  }, now);

  // Precompute everything the tests need, once.
  const letters = (content.match(/[A-Za-z]/g) || []).length;
  const caps = (content.match(/[A-Z]/g) || []).length;
  const words = content.toLowerCase().split(/\s+/).filter(Boolean);
  const wordCounts = {};
  for (const w of words) wordCounts[w] = (wordCounts[w] || 0) + 1;
  const lineCounts = {};
  for (const line of content.split('\n')) {
    const key = line.trim().toLowerCase();
    if (key) lineCounts[key] = (lineCounts[key] || 0) + 1;
  }
  const customEmoji = (content.match(/<a?:\w+:\d+>/g) || []).length;
  const unicodeEmoji = (content.match(/\p{Extended_Pictographic}/gu) || []).length;
  const norm = normalize(content);
  const trimmed = content.trim().toLowerCase();

  const ctx = {
    content, norm, tokens: tokenSet(norm), now, hist,
    guildId: guild.id,
    links, hosts: links.map(hostOf),
    newlines: (content.match(/\n/g) || []).length,
    maxWordRepeat: Math.max(0, ...Object.values(wordCounts)),
    maxLineRepeat: Math.max(0, ...Object.values(lineCounts)),
    letters, capsRatio: letters ? caps / letters : 0,
    userMentions: new Set(mentionIds).size,
    roleMentions: (content.match(/<@&\d+>/g) || []).length,
    maxSameMention: Math.max(0, ...Object.values(mentionCounts)),
    massPing: content.includes('@everyone') || content.includes('@here'),
    ownerPing, hasInvite, attachments,
    memberAgeMs: member.joinedTimestamp ? now - member.joinedTimestamp : null,
    duplicates: trimmed
      ? inWindow(hist, now, 60000).filter((e) => e.content === trimmed).length : 0,
    customEmoji,
    animatedEmoji: (content.match(/<a:\w+:\d+>/g) || []).length,
    emojiTotal: unicodeEmoji + customEmoji,
    nonSpace: content.replace(/\s/g, '').length,
    combining: (content.match(/[\u0300-\u036f\u0483-\u0489\u20d0-\u20ff\ufe20-\ufe2f]/g) || []).length,
    invisible: (content.match(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g) || []).length,
  };

  let best = null;
  for (const rule of RULES) {
    if (disabled.has(rule.id)) continue;
    let hit = false;
    try { hit = Boolean(TESTS[rule.id]?.(ctx)); } catch { hit = false; }
    if (hit && (!best
      || SEVERITY[rule.action] > SEVERITY[best.action]
      || (rule.action === best.action && rule.timeoutSec > best.timeoutSec))) best = rule;
  }
  if (!best) return null;
  await applyAction(client, message, best, now);
  return best;
}

module.exports = { RULES, checkMessage };

/* ------------------------------------------------- Discord native AutoMod */
/**
 * Server-side AutoModeration rules (Discord API), created on startup /
 * setup / `+automod setup`. Discord caps per guild: Keyword x6, Spam x1,
 * KeywordPreset x1, MentionSpam x1, MemberProfile x1 — we create the
 * full allowed set (10 rules), idempotent by name ("Deadline · ...").
 * Existing rules are reused (re-enabled if disabled); slots already
 * taken by other rules surface in `failed`, never crash the bot.
 * Timeout action is only allowed on Keyword/MentionSpam triggers.
 */
const {
  AutoModerationRuleTriggerType, AutoModerationRuleEventType,
  AutoModerationActionType, AutoModerationRuleKeywordPresetType,
} = require('discord.js');

const NATIVE_PREFIX = 'Deadline · ';
const wild = (list) => list.map((w) => `*${w}*`);

function nativeRuleSpecs(alertChannelId) {
  const block = (customMessage) => ({
    type: AutoModerationActionType.BlockMessage,
    metadata: { customMessage },
  });
  const alert = alertChannelId
    ? [{ type: AutoModerationActionType.SendAlertMessage, metadata: { channel: alertChannelId } }]
    : [];
  const timeout = (seconds) => ({
    type: AutoModerationActionType.Timeout, metadata: { durationSeconds: seconds },
  });
  const keyword = (name, triggerMetadata, actions) => ({
    name: NATIVE_PREFIX + name,
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerType: AutoModerationRuleTriggerType.Keyword,
    triggerMetadata, actions, enabled: true,
  });
  return [
    keyword('No invites', {
      regexPatterns: [
        '(discord\\.gg|discord\\.io|discord\\.me|discord\\.li)/[a-z0-9-]+',
        '(discord\\.com|discordapp\\.com)/invite/[a-z0-9-]+',
        '(t\\.me|telegram\\.me|chat\\.whatsapp\\.com)/[a-z0-9_+-]+',
      ],
    }, [block('Server invites are not allowed here.'), ...alert]),
    keyword('Scam links', {
      keywordFilter: [...PHRASES.scamNitro, ...PHRASES.scamCrypto].map((p) => `*${p}*`),
    }, [block('That looks like a scam. Message blocked.'), timeout(600), ...alert]),
    keyword('Suspicious links', {
      regexPatterns: [
        '\\b(bit\\.ly|tinyurl\\.com|t\\.co|goo\\.gl|rb\\.gy|cutt\\.ly|is\\.gd|ow\\.ly|buff\\.ly)/',
        'https?://\\d{1,3}(\\.\\d{1,3}){3}',
        'https?://[^\\s/]*xn--',
        'https?://[^\\s/]*(discord|steam|nitro)[^\\s/]*\\.(xyz|top|click|zip|tk|ml|buzz|quest|win|bid)',
      ],
    }, [block('Suspicious link blocked.'), ...alert]),
    keyword('Strong language', {
      keywordFilter: [...wild(WORDS.strong), ...wild(WORDS.hindiStrong), ...wild(WORDS.explicit)],
    }, [block('Watch your language.'), ...alert]),
    keyword('Harmful phrases', {
      keywordFilter: [...PHRASES.selfHarm, ...PHRASES.hate].map((p) => `*${p}*`),
    }, [block('That message is not allowed here.'), timeout(300), ...alert]),
    keyword('Slurs', {
      keywordFilter: wild(WORDS.slur),
    }, [block('Slurs are not allowed here.'), timeout(600), ...alert]),
    {
      name: `${NATIVE_PREFIX}Spam`,
      eventType: AutoModerationRuleEventType.MessageSend,
      triggerType: AutoModerationRuleTriggerType.Spam,
      triggerMetadata: {},
      actions: [block('Spam detected. Slow down.'), ...alert],
      enabled: true,
    },
    {
      name: `${NATIVE_PREFIX}Mention spam`,
      eventType: AutoModerationRuleEventType.MessageSend,
      triggerType: AutoModerationRuleTriggerType.MentionSpam,
      triggerMetadata: { mentionTotalLimit: 5, mentionRaidProtectionEnabled: true },
      actions: [block('Too many mentions in one message.'), timeout(60), ...alert],
      enabled: true,
    },
    {
      name: `${NATIVE_PREFIX}Keyword preset`,
      eventType: AutoModerationRuleEventType.MessageSend,
      triggerType: AutoModerationRuleTriggerType.KeywordPreset,
      triggerMetadata: {
        presets: [
          AutoModerationRuleKeywordPresetType.Profanity,
          AutoModerationRuleKeywordPresetType.SexualContent,
          AutoModerationRuleKeywordPresetType.Slurs,
        ],
      },
      actions: [block('That message was blocked by AutoMod.'), ...alert],
      enabled: true,
    },
    {
      name: `${NATIVE_PREFIX}Member profile`,
      eventType: AutoModerationRuleEventType.MemberUpdate,
      triggerType: AutoModerationRuleTriggerType.MemberProfile,
      triggerMetadata: {
        keywordFilter: [...wild(WORDS.strong), ...wild(WORDS.hindiStrong),
          ...PHRASES.scamNitro.map((p) => `*${p}*`)],
      },
      actions: [{ type: AutoModerationActionType.BlockMemberInteraction }],
      enabled: true,
    },
  ];
}

/**
 * Create/reuse the native rules for one guild. Never throws.
 * Returns { created, reused, failed: [{name, error}], skipped? }.
 */
async function ensureNativeRules(guild, cfg = {}) {
  const result = { created: 0, reused: 0, failed: [] };
  if (process.env.AUTOMOD_NATIVE === 'false') {
    result.skipped = 'AUTOMOD_NATIVE=false';
    return result;
  }
  if (cfg.automod?.enabled === false) {
    result.skipped = 'automod disabled for guild';
    return result;
  }
  if (!guild?.autoModerationRules) {
    result.failed.push({ name: '*', error: 'autoModerationRules unavailable' });
    return result;
  }
  if (!guild.members?.me?.permissions?.has(PermissionFlagsBits.ManageGuild)) {
    result.failed.push({ name: '*', error: 'missing Manage Server permission' });
    return result;
  }
  let existing;
  try {
    existing = await guild.autoModerationRules.fetch();
  } catch (err) {
    result.failed.push({ name: '*', error: `fetch failed: ${err.message}` });
    return result;
  }
  const byName = new Map([...existing.values()].map((r) => [r.name, r]));
  const alertChannelId = cfg.logChannelId || cfg.automod?.logChannelId || null;
  for (const spec of nativeRuleSpecs(alertChannelId)) {
    const found = byName.get(spec.name);
    if (found) {
      if (!found.enabled) {
        await found.edit({ enabled: true, reason: 'Deadline automod setup' })
          .catch((err) => result.failed.push({ name: spec.name, error: err.message }));
      }
      result.reused += 1;
      continue;
    }
    try {
      await guild.autoModerationRules.create({
        ...spec,
        exemptChannels: alertChannelId ? [alertChannelId] : [],
        reason: 'Deadline automod setup',
      });
      result.created += 1;
    } catch (err) {
      // Slot limit reached / validation: report, keep going.
      result.failed.push({ name: spec.name, error: err.message });
    }
  }
  logger.info('automod',
    `native rules guild=${guild.id} created=${result.created} reused=${result.reused} failed=${result.failed.length}`,
    guild.id);
  return result;
}

module.exports.ensureNativeRules = ensureNativeRules;
module.exports.nativeRuleSpecs = nativeRuleSpecs;
