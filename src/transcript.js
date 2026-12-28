'use strict';
/**
 * Ticket transcript -> single self-contained HTML file.
 * Dark Discord-style theme, avatars + custom-emoji images from Discord CDN,
 * responsive: PC gets a meta sidebar + wide column, mobile (<720px) gets
 * a single column with a compact sticky header. No external CSS/JS.
 */

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Discord markdown-lite on already-escaped text. */
function renderText(raw) {
  let s = esc(raw);
  // custom emoji <:name:id> / <a:name:id> -> CDN image
  s = s.replace(/&lt;(a?):(\w{2,32}):(\d+)&gt;/g, (m, anim, name, id) =>
    `<img class="emoji" alt=":${name}:" title=":${name}:" loading="lazy" `
    + `src="https://cdn.discordapp.com/emojis/${id}.${anim ? 'gif' : 'png'}?size=64">`);
  // mentions
  s = s.replace(/&lt;@!?(\d+)&gt;/g, '<span class="mention">@$1</span>');
  s = s.replace(/&lt;@&amp;(\d+)&gt;/g, '<span class="mention">@role:$1</span>');
  s = s.replace(/&lt;#(\d+)&gt;/g, '<span class="mention">#$1</span>');
  // code, bold, italic, strike, spoiler, links
  s = s.replace(/```([\s\S]*?)```/g, '<pre>$1</pre>');
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  s = s.replace(/\|\|([^|]+)\|\|/g, '<span class="spoiler">$1</span>');
  s = s.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" rel="noopener noreferrer" target="_blank">$1</a>');
  return s.replace(/\n/g, '<br>');
}

/** Pull readable text out of Components V2 payloads (panels). */
function componentText(components) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    const json = typeof node.toJSON === 'function' ? node.toJSON() : node;
    if (typeof json.content === 'string') out.push(json.content);
    if (typeof json.label === 'string' && json.type === 2) out.push(`[${json.label}]`);
    for (const key of ['components', 'items']) {
      if (Array.isArray(json[key])) json[key].forEach(walk);
    }
    if (json.accessory) walk(json.accessory);
  };
  (components || []).forEach(walk);
  return out.join('\n');
}

const fmtTime = (ts) => new Date(ts).toLocaleString('en-IN', {
  day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: true,
});

function messageHtml(m, grouped) {
  const author = m.author || {};
  const name = m.member?.displayName || author.username || author.tag || 'unknown';
  const avatar = author.displayAvatarURL?.({ size: 128 })
    || `https://cdn.discordapp.com/embed/avatars/${Number(author.id || 0) % 6}.png`;
  const botTag = author.bot ? '<span class="bottag">BOT</span>' : '';
  const parts = [];
  const body = m.content || componentText(m.components);
  if (body) parts.push(`<div class="content">${renderText(body)}</div>`);
  for (const embed of m.embeds || []) {
    const title = embed.title ? `<div class="embed-title">${renderText(embed.title)}</div>` : '';
    const desc = embed.description ? `<div>${renderText(embed.description)}</div>` : '';
    if (title || desc) parts.push(`<div class="embed">${title}${desc}</div>`);
  }
  for (const a of m.attachments?.values?.() || m.attachments || []) {
    const isImg = (a.contentType || '').startsWith('image/')
      || /\.(png|jpe?g|gif|webp)$/i.test(a.name || a.url || '');
    parts.push(isImg
      ? `<a href="${esc(a.url)}" target="_blank" rel="noopener"><img class="attachment" loading="lazy" src="${esc(a.url)}" alt="${esc(a.name || 'attachment')}"></a>`
      : `<div class="file"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name || a.url)}</a></div>`);
  }
  if (!parts.length) parts.push('<div class="content muted">[empty message]</div>');
  const head = grouped ? '' : `
      <div class="msg-head">
        <img class="avatar" src="${esc(avatar)}" alt="" loading="lazy">
        <span class="author">${esc(name)}</span>${botTag}
        <span class="time">${esc(fmtTime(m.createdTimestamp))}</span>
      </div>`;
  return `<article class="msg${grouped ? ' grouped' : ''}">${head}
      <div class="msg-body">${parts.join('\n')}</div>
    </article>`;
}

function buildTranscriptHtml({ guild, channel, rec, closedById, messages, closedAt = Date.now(), capped = false }) {
  const pad = (n) => String(n || 0).padStart(4, '0');
  let lastAuthor = null;
  let lastAt = 0;
  const rows = messages.map((m) => {
    const grouped = m.author?.id === lastAuthor && m.createdTimestamp - lastAt < 5 * 60 * 1000;
    lastAuthor = m.author?.id;
    lastAt = m.createdTimestamp;
    return messageHtml(m, grouped);
  }).join('\n');
  const meta = [
    ['Server', guild?.name || '-'],
    ['Channel', `#${channel?.name || '-'} (${channel?.id || '-'})`],
    ['Opened by', rec?.userId || '-'],
    ['Claimed by', rec?.claimedBy || 'nobody'],
    ['Closed by', closedById || '-'],
    ['Opened', rec?.openedAt ? fmtTime(rec.openedAt) : '-'],
    ['Closed', fmtTime(closedAt)],
    ['Messages', `${messages.length}${capped ? ' (capped)' : ''}`],
  ].map(([k, v]) => `<div class="meta-row"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ticket #${pad(rec?.number)} transcript — ${esc(guild?.name || '')}</title>
<style>
  :root{--bg:#1e1f22;--panel:#2b2d31;--panel2:#313338;--text:#dbdee1;--muted:#949ba4;
    --accent:#5865f2;--green:#57f287;--border:#3f4147}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);
    font:15px/1.55 "gg sans","Segoe UI",system-ui,-apple-system,sans-serif}
  a{color:#00a8fc;text-decoration:none;word-break:break-all}
  a:hover{text-decoration:underline}
  header{position:sticky;top:0;z-index:5;background:rgba(30,31,34,.94);
    backdrop-filter:blur(8px);border-bottom:1px solid var(--border);
    padding:14px 20px;display:flex;gap:12px;align-items:center}
  header h1{font-size:18px;margin:0}
  header .sub{color:var(--muted);font-size:13px}
  .layout{display:grid;grid-template-columns:300px minmax(0,1fr);gap:20px;
    max-width:1180px;margin:0 auto;padding:20px}
  aside{background:var(--panel);border:1px solid var(--border);border-radius:14px;
    padding:16px;height:fit-content;position:sticky;top:84px}
  aside h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:0 0 12px}
  .meta-row{display:flex;justify-content:space-between;gap:14px;padding:7px 0;
    border-bottom:1px solid var(--border);font-size:13px}
  .meta-row:last-child{border-bottom:0}
  .meta-row span{color:var(--muted)} .meta-row strong{text-align:right;word-break:break-word}
  main{background:var(--panel2);border:1px solid var(--border);border-radius:14px;
    padding:10px 18px 18px;min-width:0}
  .msg{padding:10px 6px 2px;border-radius:8px}
  .msg:hover{background:rgba(255,255,255,.025)}
  .msg.grouped{padding-top:0}
  .msg-head{display:flex;align-items:center;gap:10px;margin-bottom:2px}
  .avatar{width:40px;height:40px;border-radius:50%;flex:0 0 auto;background:var(--panel)}
  .author{font-weight:700;color:#fff}
  .bottag{background:var(--accent);color:#fff;font-size:10px;font-weight:700;
    border-radius:4px;padding:1px 5px}
  .time{color:var(--muted);font-size:12px}
  .msg-body{margin-left:50px;overflow-wrap:anywhere}
  .content{white-space:normal}
  .muted{color:var(--muted)}
  .emoji{width:22px;height:22px;vertical-align:-6px;object-fit:contain}
  .mention{background:rgba(88,101,242,.3);border-radius:4px;padding:0 4px;color:#c9cdfb}
  code{background:#1e1f22;border-radius:4px;padding:1px 5px;font-size:.92em}
  pre{background:#1e1f22;border-radius:8px;padding:12px;overflow-x:auto}
  .spoiler{background:#1e1f22;border-radius:4px;padding:0 4px}
  .embed{border-left:4px solid var(--accent);background:var(--panel);
    border-radius:8px;padding:10px 14px;margin:8px 0;max-width:560px}
  .embed-title{font-weight:700;color:#fff;margin-bottom:4px}
  .attachment{max-width:min(480px,100%);max-height:420px;border-radius:10px;
    margin:8px 0;display:block}
  .file{background:var(--panel);border:1px solid var(--border);border-radius:8px;
    padding:10px 14px;margin:8px 0}
  footer{max-width:1180px;margin:0 auto;padding:0 20px 26px;color:var(--muted);font-size:12px}
  /* Mobile view: single column, compact header/meta, smaller avatars */
  @media (max-width:720px){
    header{padding:10px 14px} header h1{font-size:16px} header .sub{display:none}
    .layout{grid-template-columns:minmax(0,1fr);gap:12px;padding:12px}
    aside{position:static;order:2;padding:12px 14px}
    main{order:1;padding:6px 10px 14px;border-radius:12px}
    .avatar{width:32px;height:32px}
    .msg-body{margin-left:42px}
    .time{font-size:11px}
    .attachment{max-height:300px}
    footer{padding:0 12px 20px}
  }
  @media print{header,aside{display:none}.layout{grid-template-columns:1fr}
    body{background:#fff;color:#111}main{border:0}}
</style>
</head>
<body>
<header>
  <div>
    <h1>Ticket #${pad(rec?.number)} transcript</h1>
    <div class="sub">${esc(guild?.name || '')} · #${esc(channel?.name || '')} · ${messages.length} messages</div>
  </div>
</header>
<div class="layout">
  <aside><h2>Ticket details</h2>${meta}</aside>
  <main>${rows || '<p class="muted">No messages in this ticket.</p>'}</main>
</div>
<footer>Generated by Deadline · ${esc(fmtTime(closedAt))} · Custom emoji and avatars load from Discord CDN.</footer>
</body>
</html>`;
}

module.exports = { buildTranscriptHtml, renderText, componentText, esc };
