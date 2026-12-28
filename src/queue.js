'use strict';
/**
 * Anti-ratelimit queue with backoff.
 *
 * Heavy Discord API work (channel creation, emoji uploads, overwrite
 * syncs, bulk role edits) goes through queue.run(fn, { key }):
 *  - bounded concurrency (QUEUE_CONCURRENCY, default 3)
 *  - same-key jobs run serially (e.g. per-channel overwrites)
 *  - HTTP 429 → wait retry_after (or exponential backoff + jitter), retry
 *  - other transient 5xx/network errors → backoff retry (max 3)
 *  - stats exposed for /health
 */
const logger = require('./logger');

const CONCURRENCY = Math.max(1, Number(process.env.QUEUE_CONCURRENCY || 3));
const MAX_RETRIES = Math.max(0, Number(process.env.QUEUE_MAX_RETRIES || 3));

let running = 0;
const waiting = [];
const keyChains = new Map();
const stats = { completed: 0, failed: 0, retried: 0, rateLimited: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (attempt) => Math.min(30000, 500 * 2 ** attempt) + Math.random() * 500;

function retryAfterMs(err) {
  const ra = err?.retryAfter ?? err?.rawError?.retry_after ?? err?.data?.retry_after;
  if (ra != null) return Number(ra) * 1000 + 250;
  return null;
}
const isRateLimit = (err) => err?.status === 429 || err?.code === 429 || retryAfterMs(err) != null;
const isTransient = (err) => isRateLimit(err)
  || [500, 502, 503, 504].includes(err?.status)
  || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_SOCKET'].includes(err?.code);

async function attempt(fn, label) {
  for (let i = 0; ; i += 1) {
    try {
      const out = await fn();
      stats.completed += 1;
      return out;
    } catch (err) {
      if (isRateLimit(err)) stats.rateLimited += 1;
      if (!isTransient(err) || i >= MAX_RETRIES) {
        stats.failed += 1;
        throw err;
      }
      stats.retried += 1;
      const wait = retryAfterMs(err) ?? backoff(i);
      logger.warn('queue', `${label} attempt ${i + 1} failed (${err.message}); retry in ${Math.round(wait)}ms`);
      await sleep(wait);
    }
  }
}

function pump() {
  while (running < CONCURRENCY && waiting.length) {
    const job = waiting.shift();
    running += 1;
    attempt(job.fn, job.label)
      .then(job.resolve, job.reject)
      .finally(() => { running -= 1; pump(); });
  }
}

/**
 * Queue a job. opts.key serializes jobs sharing the key;
 * opts.label is used in logs.
 */
function run(fn, opts = {}) {
  const label = opts.label || 'job';
  const enqueue = () => new Promise((resolve, reject) => {
    waiting.push({ fn, label, resolve, reject });
    pump();
  });
  if (!opts.key) return enqueue();
  const prev = keyChains.get(opts.key) || Promise.resolve();
  const next = prev.then(enqueue, enqueue);
  keyChains.set(opts.key, next.catch(() => {}));
  return next;
}

function queueStats() {
  return { running, waiting: waiting.length, concurrency: CONCURRENCY, ...stats };
}

module.exports = { run, queueStats, isRateLimit, backoff };
