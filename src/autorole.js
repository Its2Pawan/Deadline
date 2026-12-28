'use strict';
/** Autorole: naya member join par auto role. cfg.autorole = { roleId, botRoleId } */
const db = require('./db');

async function onJoin(member) {
  const cfg = db.guild(member.guild.id);
  const a = cfg.autorole;
  if (!a) return;
  const roleId = member.user.bot ? (a.botRoleId || a.roleId) : a.roleId;
  if (!roleId) return;
  const role = member.guild.roles.cache.get(roleId);
  if (!role || role.managed) return;
  await member.roles.add(role, 'Autorole').catch(() => {});
}

function attach(client) {
  client.on('guildMemberAdd', (m) => onJoin(m).catch(() => {}));
}

module.exports = { attach, onJoin };
