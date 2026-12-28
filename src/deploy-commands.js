'use strict';
require('dotenv').config();
const { REST, Routes } = require('discord.js');
const { commands } = require('./commands');

async function main() {
  const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;
  if (!DISCORD_TOKEN || !CLIENT_ID) {
    console.error('Set DISCORD_TOKEN and CLIENT_ID in .env first.');
    process.exit(1);
  }
  const rest = new REST().setToken(DISCORD_TOKEN);
  const body = commands.map((c) => c.toJSON());
  const route = GUILD_ID
    ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID)
    : Routes.applicationCommands(CLIENT_ID);
  await rest.put(route, { body });
  console.log(`Registered ${body.length} slash commands ${GUILD_ID ? `to guild ${GUILD_ID}` : 'globally'}.`);
}

main().catch((err) => { console.error(err); process.exit(1); });
