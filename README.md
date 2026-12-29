# Deadline Clone Bot v2

![Node](https://img.shields.io/badge/node-%3E%3D18-green) ![discord.js](https://img.shields.io/badge/discord.js-v14-blue) ![Components V2](https://img.shields.io/badge/UI-Components%20V2-purple) ![License](https://img.shields.io/badge/license-MIT-lightgrey)

A **clean-room, original-code** Discord bot inspired by Deadline-style utility bots.
Not Deadline's source, not affiliated — reimplemented from observed behaviour.
All UI is **Discord Components V2** containers (no embeds), with **original
custom emoji tiles** on every button.

**Every command works 3 ways:** `/slash` · `+prefix` (also `$`) · `@Deadline command`

![Hosting](https://img.shields.io/badge/hosting-Docker%20%7C%20Render%20%7C%20Railway%20%7C%20Oracle-blue) ![J2C](https://img.shields.io/badge/voice-join--to--create-orange)
> Free hosting honest guide: [HOSTING.md](HOSTING.md) — Oracle Always Free is closest to 24/7; Render/Railway/Actions sleep or cap out.
## Features

| Area | What it does |
| --- | --- |
| Setup wizard | `/setup wizard` creates category + interface + drag + unmute + appeal-review + Create VC, posts all panels, idempotent |
| Control panels | Main panel, VC interface tile grid (emoji+label), drag, shop (select menu), leaderboard (medals+bars), AFK, appeal, game lobby, help categories |
| Custom emojis | 77 original PNG tiles in `assets/emojis/` (generator: `assets/generate_emojis.py`); auto-uploaded as **application emojis** on startup / `/setup emojis`, no unicode fallback — icons appear after upload |
| VC infra | Join-to-create, overwrite sync (lock/hide/permit/ban), rename/status/bitrate/limit cooldowns, claim + optional auto-transfer, ban/permit caps, per-guild name template `{user}`/`{username}`/`{count}`, category permission inheritance, boot + 5-min reconciliation (prune stale, schedule empty), empty-delete grace, user-select menus instead of typing IDs |
| Drag requests | Open VC = instant move; locked VC = owner Accept/Deny panel (60s expiry); `/denydrags` |
| AFK | `[AFK]` nickname, mention collection with jump links, welcome-back panel |
| Economy | Leaf drops, balances, leaderboard, shop temporary roles (auto-expire), special roles |
| Levels | Message XP (15-25, 60s cooldown) + voice XP (5/min, not alone/muted), rank card, level leaderboard, level-up announcements, role rewards per level |
| Invite tracker | Invite-use diffing on join, regular/fake/left/bonus counts, invite leaderboard, join log (needs Manage Server to fetch invites) |
| Games | Button tic-tac-toe, elimination lobby with host eliminate-select |
| Mute appeals | Mute Reason / Appeal / Unmute Me panel, staff review, claim-after-approve |
| Logger | Console + `logs/leafy-YYYY-MM-DD.log` (rotation, token redaction) + optional Discord log channel (`/setup logs #channel`) |
| Anti-ratelimit | Queue with bounded concurrency, per-key serialization, 429 `retry_after` + exponential backoff/jitter |
| Sharding | Optional `npm run start:shard` (ShardingManager, respawn) |
| Health | `/health` · `+health` · `@Deadline health` — uptime, ping, guilds, queue, emojis, memory |
| Errors | Global handlers, client/shard/rate-limit event logging, friendly error panels |

| Storage | Zero-dependency JSON database (`data.json`, atomic writes) |

## Setup

1. Create an application at <https://discord.com/developers/applications>,
   add a **Bot**, and copy its token and application (client) ID.
2. In the bot settings enable **Server Members Intent** and
   **Message Content Intent** (needed for `$` prefix commands, AFK and drops).
3. Invite the bot with scopes `bot` + `applications.commands` and permissions:
   Manage Channels, Manage Roles, Manage Server (invite tracker), Move Members, Mute Members, Send Messages,
   Embed Links, Read Message History. Put the bot's role **above** any
   shop/special roles it must assign.
4. Install and configure:

   ```bash
   npm install
   cp .env.example .env   # fill DISCORD_TOKEN and CLIENT_ID
   npm run deploy-commands
   npm start
   ```

   Set `GUILD_ID` in `.env` while testing so slash commands register instantly
   to one server; leave it empty for global registration.
5. In your server (as an admin) — one command builds everything:

   ```text
   /setup wizard
   ```

   Or the same via `+setup wizard` / `@Deadline setup wizard`.
   Tune later with `/setup config`, `/setup view`, `/setup emojis`, `/setup logs #channel`.

## ⌨Commands — slash, `+` prefix, `@mention` (all equivalent)

| Command | Slash | Prefix | Mention |
| --- | --- | --- | --- |
| Help / panel / health | `/help` `/panel` `/health` | `+help` `+panel` `+health` | `@Deadline help` |
| Setup (admin) | `/setup wizard\|view\|panel\|emojis\|config\|logs\|reset\|jtc\|appeals\|drops` | `+setup wizard` | `@Deadline setup wizard` |
| VC control | `/vc panel\|lock\|unlock\|hide\|unhide\|kick\|ban\|unban\|permit\|transfer\|rename\|status\|bitrate\|limit\|claim\|info\|banlist` | `+vc lock`, `+lock`, `+claim` | `@Deadline vc lock` |
| Drag | `/dragme @user` `/denydrags` | `+dragme @user` | `@Deadline dragme @user` |
| Leaves | `/balance` `/leaderboard` `/shop` | `+balance` `+lb` `+shop` | `@Deadline shop` |
| Utility/games | `/afk` `/tictactoe @user` `/hostgame` `/specialrole` `/appealpanel` | `+afk brb` `+ttt @user` | `@Deadline afk brb` |
| Levels + invites | `/rank` `/levels` `/levelroles` `/invites` `/inviteleaderboard` | `+rank` `+levels` `+invites` `+invitelb` | `@Deadline rank` |
| Levels/invites admin | `/levelconfig` `/inviteconfig` | `+levelroles add 5 @role` `+addxp @user 100` `+setlevel @user 5` `+invitebonus @user 3` | `@Deadline levelconfig view` |

`$` also works everywhere `+` does. `PREFIX` in `.env` adds a custom prefix.

## Configuration (`.env`)

| Variable | Purpose |
| --- | --- |
| `DISCORD_TOKEN` / `CLIENT_ID` | Bot token (secret) / application ID |
| `GUILD_ID` | Optional test guild for instant slash registration |
| `PREFIX` | Extra custom prefix (`+`, `$`, `@mention` always work) |
| `EMOJI_AUTO_UPLOAD` | `true` = upload application emojis on startup |
| `PANEL_BANNER_URL` | Optional banner image on main/VC panels |
| `LOG_LEVEL` / `LOG_CHANNEL_ID` | Logger level / Discord log channel |
| `QUEUE_CONCURRENCY` / `QUEUE_MAX_RETRIES` | Anti-ratelimit queue tuning |
| `TOTAL_SHARDS` | For `npm run start:shard` (`auto` or a number) |
| `JTC_*` / `APPEAL_CHANNEL_ID` / `DROP_*` | Defaults; per-server `/setup` overrides |

## Project layout

```text
src/index.js      Client, shared command core (slash/+/@), buttons/selects/modals
src/panels.js     All Components V2 panels (main, VC grid, shop, lobby, help…)
src/components.js Theme + container/button/select helpers
src/emojis.js     Custom emoji registry + application-emoji sync + fallback
src/setup.js      Setup wizard (category/interface/drag/unmute/review/JTC)
src/vc.js         Join-to-create, overwrite sync, cooldowns, claim/transfer/ban
src/features.js   Economy, shop, drops, games, lobby
src/logger.js     Console + file + Discord-channel logger (redaction)
src/queue.js      Anti-ratelimit queue with 429 backoff
src/shard.js      Optional ShardingManager entry
src/commands.js   Slash definitions   src/db.js  JSON DB + per-guild config
assets/emojis/    36 original PNG emoji tiles (+ generate_emojis.py)
test/smoke.js     Offline tests (no token needed)
```

## Testing

```bash
npm run check   # node --check every src file
npm test        # panels, emojis+sync (fake API), queue 429 retry, cooldowns, commands, db
npm run emojis  # regenerate PNG tiles (python3 + Pillow)
```

Live behaviour (voice moves, role assignment, unmute, real emoji upload)
needs a real bot token and a test server — it cannot be verified offline.

## Notes & limits

- VC panel Kick/Ban/Permit/Transfer buttons ask for a **user ID** in a modal
  (Discord modals cannot contain user selects). Slash commands take `@user` directly.
- VC status uses Discord's voice-status endpoint; very old clients may not show it.
- One process = one `data.json`. For large multi-server hosting, swap `src/db.js`
  for SQLite/Postgres behind the same interface.
- Keep the token only in `.env`. If it ever leaks, reset it in the developer portal.

## Run in GitHub Codespaces
1. Open this repo → Code → Codespaces → Create codespace.
2. In terminal: `cp .env.example .env`
3. Edit `.env`: set `DISCORD_TOKEN` (bot token only, no `Bot ` prefix) and `CLIENT_ID`. Never commit `.env`.
4. `npm install`
5. `npm run deploy-commands`
6. `npm start`  (or `node src/index.js`)
7. In Discord test server: `/setup wizard`, then `/health`.

Note: emoji PNGs are generated in Codespaces by postCreateCommand (assets/generate_emojis.py); if missing run `npm run emojis` after installing Pillow.
