'use strict';
/**
 * Optional sharding entry point.
 *   npm run start:shard        (or SHARDING=true node src/shard.js)
 * Plain `npm start` stays single-process — sharding only matters
 * around ~2,500 guilds, but wiring is ready. TOTAL_SHARDS=auto|n.
 */
require('dotenv').config();
const path = require('node:path');
const { ShardingManager } = require('discord.js');
const logger = require('./logger');

if (!process.env.DISCORD_TOKEN) {
  console.error('Missing DISCORD_TOKEN. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const total = process.env.TOTAL_SHARDS;
const manager = new ShardingManager(path.join(__dirname, 'index.js'), {
  token: process.env.DISCORD_TOKEN,
  totalShards: !total || total === 'auto' ? 'auto' : Number(total),
  respawn: true,
});

manager.on('shardCreate', (shard) => {
  logger.info('shard', `launched shard ${shard.id}`);
  shard.on('death', (proc) => logger.error('shard', `shard ${shard.id} died (exit ${proc?.exitCode}) — respawning`));
  shard.on('error', (err) => logger.error('shard', `shard ${shard.id} error: ${err.message}`));
});

manager.spawn({ timeout: 120000 })
  .then((shards) => logger.info('shard', `${shards.size} shard(s) online`))
  .catch((err) => {
    logger.error('shard', `spawn failed: ${err.message}`);
    process.exit(1);
  });
