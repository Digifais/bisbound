/* Battle.net and Discord for BiSbound: a Cloudflare Worker.
 *
 * BiSbound is a static site, so it can't keep a secret. This worker holds the keys and does three things: sign players
 * in with Battle.net, read the gear a WoW: Forever character is wearing, and run the BiSbound bot on Discord (see
 * Discord below). Once a day it also deletes Battle.net data that is past its expiry (see Clean-up below), and twice a
 * day it starts the Wowhead guide check on GitHub (see Guide check below), and every hour the roster refresh (see Roster
 * refresh below). Paste it into a Worker in the Cloudflare
 * dashboard and set:
 *   BLIZZARD_CLIENT_ID        your client's ID from https://develop.battle.net/access/clients
 *   BLIZZARD_CLIENT_SECRET    that client's secret (add it as a Secret, not as plain text)
 *   FIREBASE_SERVICE_ACCOUNT  the JSON key file of a Google service account in the Firebase project, pasted whole
 *                             (add it as a Secret). It only signs sign-in tokens; the account needs no roles.
 *   FIREBASE_WEB_API_KEY      the apiKey from the site's firebase-config.js (plain text: it's public by design), for the
 *                             clean-up's sign-in
 *   ALLOWED_ORIGINS           optional: sites allowed to use it, comma-separated (default https://bisbound.com and
 *                             https://digifais.github.io, the old address, which GitHub forwards to bisbound.com)
 *   GUILD_NAME, GUILD_REGION  optional: the one guild this site is for (default High Grade Slackers, eu)
 *   OFFICER_RANK              optional: in-game ranks up to this number are officers on the site (default 1: rank 0 is
 *                             the guild master, rank 1 the officers). Higher ranks are members.
 *   RAIDER_RANK               optional: in-game ranks up to this number are Raiders (default 2): they see the calendar's
 *                             Raiders-only events. Officers, the guild leader and the webmaster always do.
 *   DISCORD_APP_ID, DISCORD_PUBLIC_KEY   optional, for the Discord bot: the application's ID and public key (plain text)
 *   DISCORD_BOT_TOKEN         its bot's token (add it as a Secret)
 *   GITHUB_TOKEN              optional, for the guide check and the roster refresh: a GitHub fine-grained token for the bisbound repository
 *                             only, with one permission, Actions: Read and write (add it as a Secret)
 * The Blizzard client needs this worker's /callback address as a redirect URL, e.g.
 * https://bis-tracker-bnet.digifais.workers.dev/callback
 *
 * Sign-in: GET /login?to=<page of the site>  sends the player to Battle.net. Battle.net sends them back to /callback,
 * which asks Blizzard who they are and returns them to the page as <page>#bnet=<token>, or <page>#bnet-error=<reason>
 * (denied, blizzard, not-configured or signing). The token is a Firebase custom token for the user "bnet-<Battle.net
 * account id>", with the BattleTag as the claim "battletag"; it is valid for 5 minutes.
 * With /login?to=<page>&chars=1 the player is also asked for their WoW profile, and the address back gets
 * &chars=<base64url JSON>: the account's WoW: Forever characters [{ n: first name, s: surname, r: region, l: level,
 * c: class, ra: race, f: 'H' or 'A' }], or &chars=- when Blizzard shared none (the WoW profile wasn't allowed).
 *
 * Guild check: BiSbound is for one guild. At sign-in the worker looks up the guild of the account's WoW: Forever
 * characters in GUILD_REGION (the 10 highest), and the guild's roster for their rank. The sign-in token always carries
 * the claim gc: 2 (checked; 1 before Raiders-only events). For a member of the guild it also carries guild (the guild's
 * name), bis (owner for rank 0, officer up to OFFICER_RANK, member below), raid (true up to RAIDER_RANK: sees
 * Raiders-only events) and gchar (that character's name); when Battle.net didn't answer, gerr
 * (profile: no WoW profile shared, blizzard: no answer). firestore.rules only lets in sign-ins with the guild's name, for
 * 14 days. Battle.net only sees a guild change after the player logs out of the game.
 * GET /guild?region=eu&name=first-last  →  { name, id, guild: { name, id }, rank, members } for one character: to check
 * the setup (it's what the armory shows anyway). rank is null when the roster has no rank for it.
 *
 * Gear: GET /?region=eu&name=first-last, with the header Authorization: Bearer <Firebase ID token> of a player signed in
 * to BiSbound  →  { name, region, level, rank, avatar, talents, items: [{ slot, id, name, quality, icon, enchants: [effect ids] }] }
 * level is the character's level from its profile; rank its rank in the site's guild from the guild roster (0: the guild
 * master; Blizzard gives no rank names), null when it isn't in that guild or the roster doesn't say; avatar is the address of its portrait (its head, as Blizzard renders
 * it); talents are its talent sets [{ active, trees: [{ name, points, talents: [{ id, spell, name, rank }] }] }] (dual
 * spec: two sets): per tree the talents with points in them, as Blizzard names them (id: the talent's, spell: the spell
 * of the rank it has). Each is null if Blizzard has none.
 * quality is 0 (poor) to 5 (legendary); icon is the icon as Blizzard names it: a file name (e.g. inv_helmet_29), or for WoW: Forever the icon's number
 * (e.g. 133152, served at https://render.worldofwarcraft.com/icons/56/133152.jpg); null if Blizzard has none;
 * enchants are the permanent ones only (no weapon oils or other temporary ones).
 * Errors: 400 bad-request, 401 signin (no valid sign-in), 403 origin, 404 not-found (no such character, or its profile
 * isn't shared), 502 blizzard.
 *
 * Clean-up: Blizzard's API terms allow keeping Battle.net data 30 days at most. The site keeps a character's Battle.net
 * data in users/{uid}/bnet/{charId} with an expireAt (29 days after it was fetched) and deletes it itself when a player
 * opens the site. For players who don't come back, add a Cron Trigger to this worker (Settings -> Triggers -> Cron
 * Triggers, e.g. "0 4 * * *": every day at 04:00 UTC). It signs in to Firebase as the account "svc-bnet-cleanup" (claim
 * cleanup: true), which firestore.rules lets do two things only: list the bnet documents (their expireAt) and delete
 * the ones past it. It logs { seen, deleted, failed }; a run that fails shows as an error under the worker's past cron
 * events. It stays within the free plan's 50 requests a run: 6000 documents a day at most, the rest the next day.
 * With the Discord bot the Cron Trigger runs every 15 minutes instead ("0,15,30,45 * * * *"): the clean-up then runs on
 * the one at 04:00 UTC (a trigger once a day, at a set hour, still runs it each time).
 *
 * Guide check: GitHub's own schedule didn't start .github/workflows/guide-check.yml (it skipped every run on this new
 * repository), so the Cron Trigger asks GitHub to run it, once GITHUB_TOKEN is set: on the rounds at 04:15 and 16:15 UTC
 * of the one every 15 minutes (a trigger once a day starts it each time). A refused request (an expired token, say)
 * shows as an error under the worker's past cron events, and so does a token that expires within 14 days.
 *
 * Roster refresh: every hour, on the round at half past, the Cron Trigger also asks GitHub to run
 * .github/workflows/roster.yml (with GITHUB_TOKEN, as the guide check; a trigger once a day starts it each time). It
 * brings the guild roster's cards up to date from Battle.net (tools/roster-refresh.mjs). It signs in here with GitHub's
 * own sign-in for that workflow (an OIDC token for the audience "bisbound-roster", only from roster.yml on main of
 * Digifais/bisbound): POST /roster/token with the
 * header Authorization: Bearer <GitHub's token>  →  { idToken, project }, a Firebase sign-in as "svc-roster" (claim
 * roster: true), valid for an hour. firestore.rules lets that account read the guild's cards and, for a character whose
 * player didn't turn it off, read the character and update its Battle.net data and card. It then asks for gear here
 * like the site does. Needs nothing more than the Firebase settings above: no secret on GitHub.
 *
 * Discord: the BiSbound bot posts the guild's events in a channel, with buttons to sign up (Coming, Late, Tentative,
 * Bench, Absent), and keeps each post up to date: the line-up by role, bench, tentative and absent, as on the site.
 * Players link their Discord account to BiSbound once (the first button they click asks for it); for a linked player a
 * sign-up from Discord is saved as the player themself, so firestore.rules check it as on the site. It only signs up a
 * linked player whose last sign-in on the site is at most 14 days old (the rules' guild check).
 * Discord-only players: guild members who don't sign in to BiSbound (no Battle.net sign-in at all) can still sign up with
 * the buttons, once the officers' channel is set up (step 6). They click "Sign up without BiSbound" and give their
 * character's first and last name (and the others they raid with); the worker looks them up on Battle.net and files a
 * request (members/discord-<Discord id>, pending) that officers see on BiSbound (Guild → Manage) and in the officers'
 * channel, with Let in / Decline buttons for officers who linked their Discord account (and signed in on BiSbound within
 * 14 days). Letting in is written as the officer, so firestore.rules check they are one. Their sign-ups are written by
 * the bot, within narrow rules: only as one of the characters an officer let them in with, while the guild roster has
 * them. Each day at 04:45 UTC (and when one signs up after a day without) the worker checks the guild roster on
 * Battle.net: when none of their characters is on it they can't sign up any more (their entry and past sign-ups stay
 * until an officer removes them); with Raider rank or higher (RAIDER_RANK) they may sign up for Raiders-only events.
 * While it's off, that round asks Battle.net nothing and only deletes what Blizzard's 30 days ask (what a check found,
 * once 25 days old). /bisbound lets them delete their data, or link a BiSbound account (with a sign-in on the site at
 * most 14 days old), which moves their sign-ups for open events to it. No soft reserves, absences, notes or raid groups
 * from Discord for them. Officers can also plan events from Discord: add, change and cancel them (step 7).
 * Setting it up:
 *   1. https://discord.com/developers/applications: New Application, "BiSbound". Under Installation set Install Link to
 *      None; under Bot turn Public Bot off. Copy the Application ID and Public Key (General Information) and the bot's
 *      token (Bot: Reset Token) into the variables above.
 *   2. General Information: Interactions Endpoint URL = this worker's /discord address,
 *      e.g. https://bis-tracker-bnet.digifais.workers.dev/discord (Discord checks it right away: deploy the worker first).
 *   3. Open this worker's /discord/register address: it adds the commands (/bisbound, /bisbound-setup, /bisbound-event)
 *      and the class and spec icons (as the bot's emojis; the first time, it asks to be opened again for the rest), and
 *      links to adding the bot to your server. Open it again after a new version of this worker adds a command.
 *   4. In the channel for events, type /bisbound-setup (needs Manage Server). Options: ping (a role to mention when an
 *      event is posted), reminder (hours before sign-ups close: mention the linked players who haven't answered; 0 is
 *      off, default 24), start (minutes before the start: mention the line-up; 0 off, default 30), off (stop posting).
 *      Raiders-only events (the event form's switch) go in a channel of their own, which only Raiders and officers can
 *      see in Discord: type /bisbound-setup raiders:True there (ping: the role to mention there, e.g. @Raider;
 *      raiders:True off:True stops it). Without it, Raiders-only events aren't posted. When an event is switched to or
 *      from Raiders only, its post moves to the other channel. Who may sign up is the in-game rank (firestore.rules),
 *      not the Discord role: the channel only decides who sees the post.
 *   5. The Cron Trigger every 15 minutes (see Clean-up): it posts events 14 days ahead, closes sign-ups on the posts,
 *      sends the reminders and deletes them after the event; on the round at 04:45 UTC, the Discord-only players' roster
 *      check, and the officers' /bisbound-event previews that are over an hour old go.
 *   6. For Discord-only players: type /bisbound-setup officers:True in a private officers' channel (keep @everyone out):
 *      their requests come there, and the bot starts offering "Sign up without BiSbound". officers:True off:True turns
 *      it off (their data stays; they can't sign up while it's off; the requests posted in that channel are deleted).
 *   7. /bisbound-event (shown to members with Manage Events; let an officer role use it under Server Settings →
 *      Integrations): officers, the guild leader and the webmaster add, change and cancel events. BiSbound checks the
 *      rank as for Let in. Times are EU realm time (Europe/Paris). A private preview comes first. It is written as the
 *      officer, then posted at once when within the 14 days (only the first of the posts made at once mentions the
 *      role; later weeks are posted two weeks before each, with the mention as usual).
 * POST /discord: what players and officers click (Discord signs each request). GET /discord/register: step 3. From the site, with
 * the header Authorization: Bearer <Firebase ID token>: POST /discord/link { code } links the Discord account in a
 * "Link to BiSbound" button's code (the site's #dlink=<code>); without a code it renews the link after a sign-in. For a
 * Discord-only player it also moves their sign-ups for open events to the account and deletes the Discord-only entry
 * (the answer then has moved: [event ids], up to 16, and lost: how many open ones didn't move); with a sign-in older
 * than 14 days it refuses (403 stale) and moves nothing.
 * POST /discord/sync { eids: [event ids] }: the site changed these events or their sign-ups (answers 202 at once).
 * POST /discord/vouch { did, names?, main? }: an officer (signed in within 14 days) lets a Discord-only player in, or
 * changes their characters (1-5 first and last names; main: their main)  →  { ok, found: [{ name, cls, raider }],
 * missing, main }; 403 officer, 404 roster (none in the guild on Battle.net: missing) or gone (no such request), 409
 * taken (another Discord-only player has that character: name), 502 firestore or blizzard. With { did, act: declined |
 * removed | blocked, name? } instead (the site did that): the officers' notice says so, and a declined or removed
 * player's Blizzard ids go  →  { ok }; 409 state when the member document doesn't match.
 * Firestore, under guilds/{gid}: bot/config (settings; members can read it), bot/hook, bot/rhook and bot/ohook (the
 * webhooks of the channel for everyone, the Raider channel and the officers' channel: only the bot), bot/donly (only the
 * bot: the guild's Battle.net link and the Blizzard ids of Discord-only players' characters, for the roster check; an id
 * not found on the roster for 28 days is deleted, and one whose id went is looked up by name again; and notes, each
 * request's notice in the officers' channel with the webhook that posted it, which goes when the player deletes their
 * data or links an account, or at the daily check once their member document is gone or the feature is off; a webhook
 * stays while a notice needs it), bot/ev-<Discord id> (only the bot: an officer's unsaved /bisbound-event preview,
 * until added, saved or cancelled, or at a daily round (04:45 UTC) once it's an hour old: about a day at most),
 * dposts/{eid} (the post of each event) and dlinks/{Discord id} (whose
 * BiSbound account: { uid, name, dname, claims, seen }; a Discord-only player's: { uid: discord-<id>, kind: discord,
 * name, dname, last (the character and spec they last signed up with) }), and
 * members/discord-<id> (a Discord-only player: their request, then the characters an officer let them in with and what
 * the roster check found). The bot signs in as "svc-discord" (claim discord: true).
 */

const REGIONS = ['us', 'eu', 'kr', 'tw'];
const SITE = 'https://bisbound.com/';
const CACHE_MS = 5 * 60 * 1000; // the same character again within 5 minutes is answered from memory
const NAME_PART = /^[\p{L}]{2,24}$/u;
const QUALITY = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5, ARTIFACT: 6, HEIRLOOM: 7 };
// The guild this site is for: keep the name the same as in firestore.rules and firebase-config.js.
const GUILD = 'High Grade Slackers';
const GUILD_REGION = 'eu';
const GUILD_CHECKS = 10; // characters looked up at sign-in, highest level first: one request to Blizzard each

let token = null;        // { value, until } — one token per worker instance, renewed shortly before it expires
let signer = null;       // { email, key (a promise), project }: the service account that signs sign-in tokens
const recent = new Map(); // "region/name" → { at, status, body }
const icons = new Map();  // item id → icon file name: icons don't change, so each is asked for once per worker instance

export default {
  async fetch(req, env, ctx) {
    const allowed = String(env.ALLOWED_ORIGINS || 'https://bisbound.com,https://digifais.github.io').split(',').map(s => s.trim()).filter(Boolean);
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    // Sign-in pages are opened by the browser itself (no Origin header): they check the page they return to instead.
    const path = new URL(req.url).pathname;
    if (path === '/login' || path === '/callback') {
      if (req.method !== 'GET') return new Response(null, { status: 405 });
      return path === '/login' ? login(req, env, allowed) : callback(req, env, allowed);
    }

    // Discord: what players click (signed by Discord), and setting the bot up
    if (path === '/discord') return req.method === 'POST' ? interaction(req, env, ctx) : new Response(null, { status: 405 });
    if (path === '/discord/register') return req.method === 'GET' ? register(env) : new Response(null, { status: 405 });

    // the roster refresh on GitHub (no page, so no Origin): its Firebase sign-in
    if (path === '/roster/token') {
      if (req.method !== 'POST') return reply(405, { error: 'method' });
      try { const [st, out] = await rosterToken(env, req); return reply(st, out); } catch (e) {
        console.log('roster token:', String((e && e.message) || e));
        return reply(502, { error: 'firebase' });
      }
    }

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    // the site: link a Discord account, say what changed, or let a Discord-only player in
    if (path === '/discord/link' || path === '/discord/sync' || path === '/discord/vouch') {
      if (req.method !== 'POST') return reply(405, { error: 'method' });
      if (!allowed.includes(origin)) return reply(403, { error: 'origin' });
      if (!discordReady(env)) return reply(404, { error: 'not-configured' });
      const who = await signedInUser(env, req);
      if (!who) return reply(401, { error: 'signin' });
      let body = {};
      try { body = await req.json(); } catch { /* nothing sent */ }
      if (!body || typeof body !== 'object') body = {};
      if (path === '/discord/sync') {
        const eids = (Array.isArray(body.eids) ? body.eids : []).filter(x => typeof x === 'string' && /^[\w-]{1,100}$/.test(x)).slice(0, 12);
        for (const eid of eids) ctx.waitUntil(queueSync(env, eid));
        return reply(202, { ok: true });
      }
      if (path === '/discord/vouch') {
        try { const [st, out] = await vouchFromSite(env, who, body); return reply(st, out); } catch (e) {
          console.log('discord vouch:', String((e && e.message) || e));
          return reply(502, { error: e && e.blizzard ? 'blizzard' : 'firestore' });
        }
      }
      try { const [st, out] = await linkFromSite(env, who, body); return reply(st, out); } catch (e) {
        console.log('discord link:', String((e && e.message) || e));
        return reply(502, { error: 'firestore' });
      }
    }
    if (req.method !== 'GET') return reply(405, { error: 'method' });
    if (!allowed.includes(origin)) return reply(403, { error: 'origin' });

    const q = new URL(req.url).searchParams;
    const region = String(q.get('region') || '').toLowerCase();
    const parts = String(q.get('name') || '').trim().toLowerCase().split(/[\s-]+/).filter(Boolean);
    if (!REGIONS.includes(region) || parts.length !== 2 || !parts.every(p => NAME_PART.test(p))) return reply(400, { error: 'bad-request' });
    const slug = parts.join('-');

    if (path === '/guild') {
      if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET) return reply(502, { error: 'blizzard', detail: 'not-configured' });
      const [st, out] = await guildLookup(env, region, slug);
      return reply(st, out);
    }
    // Gear only for players signed in to BiSbound: the site sends its Firebase sign-in along.
    if (!(await signedInUser(env, req))) return reply(401, { error: 'signin' });

    const key = `${region}/${slug}`;
    const hit = recent.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return reply(hit.status, hit.body);

    if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET) return reply(502, { error: 'blizzard', detail: 'not-configured' });
    let bearer, res;
    try { bearer = await getToken(env); } catch { return reply(502, { error: 'blizzard', detail: 'token' }); } // wrong ID or secret
    try {
      res = await fetch(`https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(slug)}/equipment`
        + `?namespace=profile-forever-${region}&locale=en_US`, { headers: { Authorization: `Bearer ${bearer}` } });
    } catch {
      return reply(502, { error: 'blizzard', detail: 'unreachable' });
    }
    let status, body;
    if (res.status === 404) { status = 404; body = { error: 'not-found' }; }
    else if (!res.ok) {
      if (res.status === 401) token = null; // a token Blizzard no longer accepts: get a new one next time
      return reply(502, { error: 'blizzard', status: res.status });
    } else {
      const data = await res.json();
      const worn = (data.equipped_items || []).filter(e => e && e.item && e.item.id);
      const [found, profile] = await Promise.all([Promise.all(worn.map(e => iconOf(e, region, bearer))), profileOf(env, data, region, slug, bearer)]);
      status = 200;
      body = {
        name: data.character && data.character.name || null,
        region,
        level: profile.level,
        rank: profile.rank,
        avatar: profile.avatar,
        talents: profile.talents,
        items: worn.map((e, n) => ({
          slot: e.slot && e.slot.type || null,
          id: e.item.id,
          name: e.name || null,
          quality: e.quality && e.quality.type in QUALITY ? QUALITY[e.quality.type] : null,
          icon: found[n],
          enchants: (e.enchantments || []).filter(x => x && (!x.enchantment_slot || x.enchantment_slot.type === 'PERMANENT'))
            .map(x => x.enchantment_id).filter(Boolean),
        })),
      };
    }
    if (recent.size > 500) recent.clear();
    recent.set(key, { at: Date.now(), status, body });
    return reply(status, body);
  },

  // The Cron Trigger: once a day (a trigger at a set hour, or the 04:00 UTC run of one every 15 minutes) delete
  // Battle.net data past its expiry; at 04:15 and 16:15 UTC start the guide check on GitHub, and at half past every hour
  // the roster refresh; every 15 minutes the Discord bot's round, and at 04:45 UTC with it the Discord-only players'
  // roster check and the clean-up of old /bisbound-event drafts (a round that starts nothing on GitHub). A failed run
  // throws, so it shows as an error under the worker's past cron events (and in its logs).
  async scheduled(event, env) {
    const at = new Date(event.scheduledTime || Date.now());
    const daily = /^\d+$/.test(String(event.cron || '').trim().split(/\s+/)[1] || '');
    const errors = [];
    let github = 0; // requests used here, which the Discord round can't use
    const quarter = Math.floor(at.getUTCMinutes() / 15); // the round: 0 on the hour, 2 at half past
    const runs = [];
    if (daily || ([4, 16].includes(at.getUTCHours()) && quarter === 1)) runs.push(['guide check', 'guide-check.yml']);
    if (daily || quarter === 2) runs.push(['roster refresh', 'roster.yml']);
    if (env.GITHUB_TOKEN) for (const [what, file] of runs) {
      github++;
      try {
        const r = await startWorkflow(env, file);
        console.log(what, JSON.stringify(r));
        if (r.expires && r.expires - Date.now() < 14 * 864e5) errors.push(`${what}: the GitHub token expires ${new Date(r.expires).toISOString().slice(0, 10)}: make a new one`);
      } catch (e) { errors.push(`${what}: ${String((e && e.message) || e)}`); }
    }
    if (daily || (at.getUTCHours() === 4 && at.getUTCMinutes() < 15)) {
      try {
        const r = await cleanup(env);
        console.log('bnet clean-up', JSON.stringify(r));
        if (r.failed) errors.push(`bnet clean-up: ${r.failed} not deleted (${r.why})`);
      } catch (e) { errors.push(`bnet clean-up failed: ${String((e && e.message) || e)}`); }
    }
    if (!daily && discordReady(env)) {
      try {
        const check = at.getUTCHours() === 4 && quarter === 3;
        const c = await botCtx(env, check ? ['bot/donly', 'bot/ohook'] : []);
        let used = 0; // requests the roster check used, which the round can't use
        if (check && (c.cfg.donly || c.more[0])) { // (turned off: no roster check, but Blizzard's 30 days still hold for what's kept)
          try {
            const r = await dailyCheck(env, c, c.more[0], c.more[1], Date.now(), !!c.cfg.donly);
            used = r.used;
            if (c.cfg.donly) console.log(`discord-only: ${r.checked} checked, ${r.off} not on the roster`);
            if (r.error) errors.push(`discord-only check: ${r.error}`);
          } catch (e) { used = (e && e.used) || CHECK_MAX; errors.push(`discord-only check failed: ${noIds((e && e.message) || e)}`); }
        }
        if (check && 42 - github - used > 4) { // the officers' /bisbound-event drafts over an hour old (no room: tomorrow)
          used += 2;
          try { const n = await dropOldDrafts(c, Date.now()); if (n) console.log(`discord: ${n} old event drafts deleted`); } catch (e) { errors.push(`event drafts: ${noIds((e && e.message) || e)}`); }
        }
        const r = await syncAll(env, { ...c, left: Math.max(1, 42 - github - used) }); // (at least 1: none would mean syncAll's own 30)
        if (r.posted || r.synced || r.reminded || r.more) console.log('discord', JSON.stringify(r));
      } catch (e) { errors.push(`discord: ${String((e && e.message) || e)}`); }
    }
    if (errors.length) { console.log(errors.join('; ')); throw new Error(errors.join('; ')); }
  },
};

// Ask GitHub to run a workflow of the repository on main (its workflow_dispatch): guide-check.yml or roster.yml.
async function startWorkflow(env, file) {
  const r = await fetch(`https://api.github.com/repos/Digifais/bisbound/actions/workflows/${file}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'bisbound-worker',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (r.status !== 204 && r.status !== 200) throw new Error(`GitHub answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const exp = Date.parse(r.headers.get('github-authentication-token-expiration') || ''); // e.g. "2027-12-12 16:00:00 UTC"
  return { started: true, expires: Number.isNaN(exp) ? null : exp };
}

const CLEANUP_UID = 'svc-bnet-cleanup';
const PAGE = 300;
const PAGES = 20; // a page costs two requests (list, delete); Cloudflare's free plan allows 50 per run
async function cleanup(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT || !env.FIREBASE_WEB_API_KEY) throw new Error('not configured: FIREBASE_SERVICE_ACCOUNT and FIREBASE_WEB_API_KEY');
  // sign in as the clean-up account: a custom token, swapped for an ID token, which Firestore checks against firestore.rules
  const custom = await customToken(env, CLEANUP_UID, { cleanup: true });
  const si = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: SITE }, // the web key may be limited to the site's address
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  if (!si.ok) throw new Error(`sign-in ${si.status} ${(await si.text()).slice(0, 300)}`);
  const { idToken } = await si.json();
  if (!signer.project) throw new Error('no project_id in FIREBASE_SERVICE_ACCOUNT');
  const auth = { Authorization: `Bearer ${idToken}` };
  const docs = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(signer.project)}/databases/(default)/documents`;
  const now = Date.now();
  let after = null, seen = 0, deleted = 0, failed = 0, more = false, why = null;
  for (let n = 0; ; n++) {
    if (n === PAGES) { more = true; break; } // the rest tomorrow
    // every users/{uid}/bnet document, only its expireAt, a page at a time
    const query = {
      from: [{ collectionId: 'bnet', allDescendants: true }],
      select: { fields: [{ fieldPath: 'expireAt' }] },
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: PAGE,
      ...(after ? { startAt: { values: [{ referenceValue: after }], before: false } } : {}),
    };
    const res = await fetch(`${docs}:runQuery`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: query }) });
    if (!res.ok) throw new Error(`list ${res.status} ${(await res.text()).slice(0, 300)}`);
    const page = (await res.json()).map(x => x && x.document).filter(Boolean);
    seen += page.length;
    const gone = page.filter(d => Date.parse(((d.fields || {}).expireAt || {}).timestampValue || '') < now).map(d => d.name);
    if (gone.length) {
      // the page's expired ones in one request, all or none: if the rules refuse one (say its player opened the site
      // just now and it was refreshed), the page waits for the next run
      const cm = await fetch(`${docs}:commit`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: gone.map(name => ({ delete: name })) }) });
      if (cm.ok) deleted += gone.length;
      else { failed += gone.length; why = `delete ${cm.status} ${(await cm.text()).slice(0, 300)}`; }
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1].name;
  }
  return { seen, deleted, failed, ...(more ? { more } : {}), ...(why ? { why } : {}) };
}

// An item's icon, from the media link Blizzard puts on each item. The link is only followed to Blizzard's own API,
// because the token goes with it. Anything that goes wrong gives null: the gear still syncs, just without that icon.
async function iconOf(e, region, bearer) {
  const id = e.item.id;
  if (icons.has(id)) return icons.get(id);
  const url = blizzardUrl(e.media && e.media.key && e.media.key.href, region, '/data/wow/media/item/');
  if (!url) return null;
  try {
    const data = await blizzardJson(url, bearer);
    if (!data) return null;
    const asset = (data.assets || []).find(a => a && a.key === 'icon');
    const m = asset && /\/([a-z0-9_-]+)\.(?:jpg|png)$/i.exec(String(asset.value || ''));
    if (!m) return null;
    if (icons.size > 5000) icons.clear();
    icons.set(id, m[1].toLowerCase());
    return m[1].toLowerCase();
  } catch {
    return null;
  }
}

// Only Blizzard's own API gets the token: anything else, or a path outside the character API, isn't followed.
function blizzardUrl(href, region, path) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && url.hostname === `${region}.api.blizzard.com` && url.pathname.startsWith(path) ? url : null;
  } catch { return null; }
}
async function blizzardJson(url, bearer) {
  try {
    const res = await fetch(url.href, { headers: { Authorization: `Bearer ${bearer}` } });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// The character's level, guild rank and portrait. The level and guild are on its profile page (linked from the equipment
// page); the portrait on its character-media page, next to the equipment page or else linked from the profile. Only an
// image on Blizzard's render server is passed on. Anything that goes wrong gives null for that part.
async function profileOf(env, data, region, slug, bearer) {
  const base = `https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(slug)}`;
  const link = blizzardUrl(data.character && data.character.key && data.character.key.href, region, '/profile/wow/character/')
    || new URL(`${base}?namespace=profile-forever-${region}&locale=en_US`);
  const [summary, direct, specs] = await Promise.all([
    blizzardJson(link, bearer),
    blizzardJson(new URL(`${base}/character-media?namespace=profile-forever-${region}&locale=en_US`), bearer),
    blizzardJson(new URL(`${base}/specializations?namespace=profile-forever-${region}&locale=en_US`), bearer),
  ]);
  const m = !direct && summary && blizzardUrl(summary.media && summary.media.href, region, '/profile/wow/character/');
  const [media, rank] = await Promise.all([m ? blizzardJson(m, bearer) : direct, guildRankOf(env, summary, region, bearer)]);
  const level = summary && Number.isInteger(summary.level) && summary.level > 0 && summary.level <= 100 ? summary.level : null;
  const assets = media && Array.isArray(media.assets) ? media.assets : [];
  const pick = (assets.find(a => a && a.key === 'avatar') || {}).value || (media && media.avatar_url) || null; // avatar_url: the older shape
  let avatar = null;
  try {
    const url = new URL(pick);
    if (url.protocol === 'https:' && url.hostname === 'render.worldofwarcraft.com' && /\.(jpe?g|png)$/i.test(url.pathname)) avatar = url.href;
  } catch { /* no portrait */ }
  return { level, rank, avatar, talents: talentsOf(specs) };
}

// A character's rank in the site's guild (0: the guild master), from the guild's roster: null when it's in another guild
// or none, or the roster doesn't have it. The roster is kept 10 minutes, as the roster refresh asks for every character
// on BiSbound's roster in a row.
const rosters = new Map(); // the guild's link → { at, list }
const ROSTER_MS = 10 * 60 * 1000;
async function guildRankOf(env, s, region, bearer) {
  const g = s && s.guild;
  if (!g || s.id == null || region !== guildRegion(env) || !sameName(g.name, guildName(env))) return null;
  const list = await rosterByHref(env, bearer, g.key && g.key.href);
  if (!list) return null;
  const r = (list.find(x => x.id === s.id) || {}).rank;
  return Number.isInteger(r) && r >= 0 && r <= 9 ? r : null;
}
// The guild's roster from its link (in the guild's region), kept ROSTER_MS; null when Blizzard has none.
const rosterFresh = href => { const hit = rosters.get(href); return !!hit && Date.now() - hit.at <= ROSTER_MS; };
async function rosterByHref(env, bearer, href) {
  if (!href) return null;
  if (!rosterFresh(href)) {
    const list = await rosterOf({ key: { href } }, guildRegion(env), bearer);
    if (!list) return null;
    if (rosters.size > 20) rosters.clear();
    rosters.set(href, { at: Date.now(), list });
  }
  return rosters.get(href).list;
}

// Talent sets, small: which set is active, the points in each tree and the talents that have points. Names come as
// text, or per language.
function talentsOf(d) {
  if (!d || !Array.isArray(d.specialization_groups)) return null;
  const word = v => (typeof v === 'string' ? v : v && typeof v === 'object' ? (typeof v.name === 'string' ? v.name : word(v.name)) || v.en_US || v.en_GB || null : null);
  const num = v => (Number.isInteger(v) && v > 0 ? v : null);
  const talent = t => {
    if (!t || typeof t !== 'object') return null;
    const tip = t.spell_tooltip && t.spell_tooltip.spell, sp = tip || t.spell || null;
    const rank = num(t.talent_rank) || num(t.rank);
    const name = String(word(sp) || word(t.talent) || '').slice(0, 40);
    return rank && (name || num(sp && sp.id)) ? { id: num(t.talent && t.talent.id) || num(t.id), spell: num(sp && sp.id), name, rank: Math.min(rank, 9) } : null;
  };
  const groups = d.specialization_groups.slice(0, 2).map(g => ({
    active: !!(g && g.is_active),
    trees: ((g && g.specializations) || []).slice(0, 3).map(x => ({
      name: String(word(x.specialization_name) || word(x.specialization) || '').slice(0, 30),
      points: Number.isInteger(x.spent_points) ? x.spent_points : (x.talents || []).reduce((n, t) => n + (Number(t && t.talent_rank) || 1), 0),
      talents: (Array.isArray(x.talents) ? x.talents : []).slice(0, 40).map(talent).filter(Boolean),
    })).filter(t => t.name),
  })).filter(g => g.trees.length);
  return groups.length ? groups : null;
}

async function getToken(env) {
  if (token && Date.now() < token.until) return token.value;
  const res = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + btoa(`${env.BLIZZARD_CLIENT_ID}:${env.BLIZZARD_CLIENT_SECRET}`),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw blizzardError('token ' + res.status);
  const t = await res.json();
  token = { value: t.access_token, until: Date.now() + Math.max(60, (t.expires_in || 3600) - 300) * 1000 };
  return token.value;
}


/* ---------- sign in with Battle.net ---------- */
const SIGNIN_MS = 10 * 60 * 1000; // from clicking "Sign in" to coming back from Battle.net
const FIREBASE_AUD = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
const COOKIE = 'bnet_signin';
const enc = s => new TextEncoder().encode(s);
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const callbackUrl = req => new URL('/callback', req.url).href;

// The page to go back to: only a page of one of the allowed sites.
function returnTo(raw, allowed) {
  try {
    const u = new URL(raw);
    if (!allowed.includes(u.origin)) return null;
    u.hash = '';
    return u.href;
  } catch { return null; }
}
const stateKey = env => crypto.subtle.importKey('raw', enc('bnet-signin-state:' + env.BLIZZARD_CLIENT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const page = (status, text) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>BiSbound sign-in</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem">${text}</body>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
const back = (to, hash) => new Response(null, { status: 302, headers: {
  Location: `${to}#${hash}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'Set-Cookie': `${COOKIE}=; Max-Age=0; Path=/callback; Secure; HttpOnly; SameSite=Lax`,
} });
const AGAIN = 'Go back to BiSbound and click "Sign in with Battle.net" again.';

// Step 1: off to Battle.net. The state carries the page to return to, signed so it can't be changed on the way, and a
// random number that must match a cookie in this browser: a sign-in can only finish in the browser that started it.
async function login(req, env, allowed) {
  const lq = new URL(req.url).searchParams;
  const to = returnTo(lq.get('to'), allowed);
  const chars = lq.get('chars') === '1';
  if (!to) return page(400, `This sign-in link doesn't come from BiSbound. ${AGAIN}`);
  if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET || !env.FIREBASE_SERVICE_ACCOUNT) return back(to, 'bnet-error=not-configured');
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const body = b64url(enc(JSON.stringify({ to, n: nonce, t: Date.now(), ...(chars ? { c: 1 } : {}) })));
  const sig = b64url(await crypto.subtle.sign('HMAC', await stateKey(env), enc(body)));
  const auth = new URL('https://oauth.battle.net/authorize');
  // the WoW profile always: the guild check needs the account's characters
  auth.search = new URLSearchParams({ response_type: 'code', client_id: env.BLIZZARD_CLIENT_ID, redirect_uri: callbackUrl(req), scope: 'openid wow.profile', state: `${body}.${sig}` });
  return new Response(null, { status: 302, headers: {
    Location: auth.href, 'Cache-Control': 'no-store',
    'Set-Cookie': `${COOKIE}=${nonce}; Max-Age=${SIGNIN_MS / 1000}; Path=/callback; Secure; HttpOnly; SameSite=Lax`,
  } });
}

// Step 2: back from Battle.net. Ask Blizzard who signed in, and send them back with a token for Firebase.
async function callback(req, env, allowed) {
  const q = new URL(req.url).searchParams;
  const [body, sig] = String(q.get('state') || '').split('.');
  let st = null;
  try {
    if (body && sig && await crypto.subtle.verify('HMAC', await stateKey(env), unb64(sig), enc(body))) st = JSON.parse(new TextDecoder().decode(unb64(body)));
  } catch { st = null; }
  const cookie = /(?:^|;\s*)bnet_signin=([\w-]+)/.exec(req.headers.get('Cookie') || '');
  const to = st && returnTo(st.to, allowed);
  if (!to || !cookie || cookie[1] !== st.n || !(Date.now() - st.t < SIGNIN_MS)) {
    return page(400, `This sign-in took too long, or was started in another browser. ${AGAIN}`);
  }
  if (q.get('error') || !q.get('code')) return back(to, 'bnet-error=denied'); // the player said no on Battle.net's page

  let who, access;
  try {
    const tr = await fetch('https://oauth.battle.net/token', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + btoa(`${env.BLIZZARD_CLIENT_ID}:${env.BLIZZARD_CLIENT_SECRET}`), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: callbackUrl(req) }),
    });
    if (!tr.ok) throw new Error('token ' + tr.status);
    access = (await tr.json()).access_token;
    const ur = await fetch('https://oauth.battle.net/userinfo', { headers: { Authorization: `Bearer ${access}` } });
    if (!ur.ok) throw new Error('userinfo ' + ur.status);
    who = await ur.json();
  } catch { return back(to, 'bnet-error=blizzard'); }
  const id = String(who && (who.id != null ? who.id : who.sub) || '');
  if (!/^\d{1,20}$/.test(id)) return back(to, 'bnet-error=blizzard');
  const tag = who && typeof who.battletag === 'string' && who.battletag.length <= 40 ? who.battletag : null;
  const list = await foreverChars(access);
  let gm;
  try { gm = await guildCheck(env, list); } catch (e) { console.log('guild check failed:', String((e && e.message) || e)); gm = { gerr: 'blizzard' }; }
  if (gm.gerr) console.log('guild check:', gm.gerr);
  let token;
  try { token = await customToken(env, 'bnet-' + id, { ...(tag ? { battletag: tag } : {}), gc: 2, ...gm }); } catch { return back(to, 'bnet-error=signing'); }
  if (!st.c) return back(to, 'bnet=' + token);
  const shown = list && list.map(({ h, id: _, ...c }) => c); // the links and ids were for the guild check only
  return back(to, `bnet=${token}&chars=${shown ? b64url(enc(JSON.stringify(shown))) : '-'}`);
}

// Is the player in the site's guild? Looks up the account's characters in the guild's region (highest level first) and
// the guild's roster for their rank. {} when not, { gerr } when Battle.net didn't answer, else the claims to add.
const sameName = (a, b) => typeof a === 'string' && a.trim().replace(/\s+/g, ' ').toLowerCase() === String(b).trim().replace(/\s+/g, ' ').toLowerCase();
const guildName = env => String(env.GUILD_NAME || GUILD).trim().replace(/\s+/g, ' '); // also the claim: must match firestore.rules exactly
const guildRegion = env => String(env.GUILD_REGION || GUILD_REGION).trim().toLowerCase();
async function guildCheck(env, list) {
  if (!list) return { gerr: 'profile' };
  const name = guildName(env), region = guildRegion(env);
  const officerRank = /^\d{1,2}$/.test(String(env.OFFICER_RANK || '').trim()) ? Number(env.OFFICER_RANK) : 1;
  const mine = list.filter(c => c.r === region && c.h).sort((a, b) => b.l - a.l).slice(0, GUILD_CHECKS);
  if (!mine.length) return {};
  let bearer;
  try { bearer = await getToken(env); } catch { return { gerr: 'blizzard' }; }
  const sums = await Promise.all(mine.map(c => blizzardJson(blizzardUrl(c.h, region, '/profile/wow/character/'), bearer)));
  if (!sums.some(Boolean)) return { gerr: 'blizzard' };
  const hits = mine.map((c, i) => ({ c, s: sums[i] })).filter(x => x.s && x.s.guild && sameName(x.s.guild.name, name));
  if (!hits.length) return {};
  const roster = await rosterOf(hits[0].s.guild, region, bearer);
  if (!roster) console.log('guild check: no roster, rank unknown');
  let best = null;
  for (const h of hits) {
    const m = roster && roster.find(x => x.id === h.s.id);
    const rank = m && m.rank != null ? m.rank : 99; // not on the roster (yet): a member
    if (!best || rank < best.rank) best = { rank, c: h.c };
  }
  const bis = best.rank === 0 ? 'owner' : best.rank <= officerRank ? 'officer' : 'member';
  return { guild: name, bis, raid: best.rank <= raiderRank(env), gchar: `${best.c.n} ${best.c.s}`.slice(0, 40) };
}
// In-game ranks up to this number are Raiders (RAIDER_RANK, default 2); the officers' and the leader's are lower numbers.
const raiderRank = env => (/^\d{1,2}$/.test(String(env.RAIDER_RANK || '').trim()) ? Number(env.RAIDER_RANK) : 2);
const blizzardError = what => Object.assign(new Error(`blizzard ${what}`), { blizzard: true });

// A guild's roster [{ id, name, rank }] from the guild a character summary names; null when Blizzard has none.
async function rosterOf(g, region, bearer) {
  const gurl = blizzardUrl(g && g.key && g.key.href, region, '/data/wow/guild/');
  if (!gurl) return null;
  const direct = new URL(gurl.href);
  direct.pathname = direct.pathname.replace(/\/+$/, '') + '/roster';
  let r = await blizzardJson(direct, bearer);
  if (!r || !Array.isArray(r.members)) { // not next to the guild: follow the guild's own link
    const gd = await blizzardJson(gurl, bearer);
    const link = blizzardUrl(gd && gd.roster && gd.roster.href, region, '/data/wow/guild/');
    r = link && link.href !== direct.href ? await blizzardJson(link, bearer) : null;
  }
  if (!r || !Array.isArray(r.members)) return null;
  return r.members.map(m => ({ id: m && m.character && m.character.id, name: m && m.character && m.character.name, rank: m && Number.isInteger(m.rank) ? m.rank : null }))
    .filter(m => m.id != null);
}

// A typed character name, 'First Last' or 'first-last' (as GET / takes it): { slug, n: the name capitalised }, or null
// when it isn't a first and last name (or is longer than a name may be on the site).
function charName(raw) {
  const parts = String(raw || '').trim().toLowerCase().split(/[\s-]+/).filter(Boolean);
  if (parts.length !== 2 || !parts.every(p => NAME_PART.test(p))) return null;
  const n = parts.map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
  return n.length <= 40 ? { slug: parts.join('-'), n } : null;
}
const CLASS_IDS = { 1: 'warrior', 2: 'paladin', 3: 'hunter', 4: 'rogue', 5: 'priest', 7: 'shaman', 8: 'mage', 9: 'warlock', 11: 'druid' };
// One character by name, in the guild's region: { id, n: its name, c: its class, guild }, or null when Blizzard has no
// such character. Throws when Blizzard doesn't answer, so "not found" is never a guess.
async function findChar(env, bearer, name) {
  const p = charName(name);
  if (!p) return null;
  const region = guildRegion(env);
  let r;
  try {
    r = await fetch(`https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(p.slug)}?namespace=profile-forever-${region}&locale=en_US`,
      { headers: { Authorization: `Bearer ${bearer}` } });
  } catch { throw blizzardError('unreachable'); }
  if (r.status === 404) return null;
  if (!r.ok) { if (r.status === 401) token = null; throw blizzardError(r.status); }
  const s = await r.json().catch(() => null);
  if (!s || s.id == null) return null;
  const k = s.character_class || s.playable_class || {};
  let c = typeof k.name === 'string' ? k.name.toLowerCase().replace(/\s+/g, '') : '';
  if (!CLASSES.includes(c)) c = CLASS_IDS[k.id] || null;
  const n = typeof s.name === 'string' && typeof s.surname === 'string' && s.name && s.surname ? `${s.name} ${s.surname}` : p.n;
  return { id: s.id, n: n.slice(0, 40), c, guild: s.guild || null };
}
// Is it in the site's guild (with a class the site knows)? And the guild's Battle.net link, from its summary.
const inGuildChar = (env, f) => !!(f && f.c && f.guild && sameName(f.guild.name, guildName(env)));
const guildHref = (env, f) => { const u = blizzardUrl(f && f.guild && f.guild.key && f.guild.key.href, guildRegion(env), '/data/wow/guild/'); return u ? u.href : null; };

// GET /guild: one character's guild and rank, to check the setup.
async function guildLookup(env, region, slug) {
  let bearer;
  try { bearer = await getToken(env); } catch { return [502, { error: 'blizzard', detail: 'token' }]; }
  const s = await blizzardJson(new URL(`https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(slug)}?namespace=profile-forever-${region}&locale=en_US`), bearer);
  if (!s) return [404, { error: 'not-found' }];
  const g = s.guild || null;
  const roster = g ? await rosterOf(g, region, bearer) : null;
  const m = roster && roster.find(x => x.id === s.id);
  return [200, { name: s.name || null, id: s.id ?? null, guild: g ? { name: g.name || null, id: g.id ?? null } : null, rank: m ? m.rank : null, members: roster ? roster.length : null }];
}

// The player's Firebase sign-in (an ID token from the site), checked against Google's public keys: its payload, or null.
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwks = null; // { keys: Map kid → CryptoKey, until, at }
async function googleKey(kid) {
  const now = Date.now();
  if (!jwks || now > jwks.until || (!jwks.keys.has(kid) && now - jwks.at > 60e3)) {
    const res = await fetch(JWKS_URL);
    if (res.ok) {
      const age = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
      const data = await res.json();
      const keys = new Map();
      for (const k of data.keys || []) {
        try { keys.set(k.kid, await crypto.subtle.importKey('jwk', k, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])); } catch { /* not a signing key */ }
      }
      jwks = { keys, at: now, until: now + Math.min(Number(age && age[1]) || 3600, 86400) * 1000 };
    }
  }
  return (jwks && jwks.keys.get(kid)) || null;
}
async function signedInUser(env, req) {
  const m = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) return null;
  try {
    const project = loadSigner(env).project;
    const head = JSON.parse(new TextDecoder().decode(unb64(m[1])));
    const body = JSON.parse(new TextDecoder().decode(unb64(m[2])));
    const now = Date.now() / 1000;
    if (head.alg !== 'RS256' || !project || body.aud !== project || body.iss !== `https://securetoken.google.com/${project}`
      || !(body.exp > now) || !(body.iat < now + 300) || typeof body.sub !== 'string' || !body.sub) return null;
    const key = await googleKey(head.kid);
    return key && await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64(m[3]), enc(`${m[1]}.${m[2]}`)) ? body : null;
  } catch { return null; }
}

// The account's WoW: Forever characters, for the site's character picker. Only characters Blizzard files under
// WoW: Forever count (the namespace on their link is profile-forever-<region>), never retail or Classic ones.
// null when no region shared anything (the player didn't allow their WoW profile, or Blizzard didn't answer).
async function foreverChars(bearer) {
  const answers = await Promise.all(REGIONS.map(async region => {
    try {
      const res = await fetch(`https://${region}.api.blizzard.com/profile/user/wow?namespace=profile-forever-${region}&locale=en_US`,
        { headers: { Authorization: `Bearer ${bearer}` } });
      if (res.status === 404) return { region, chars: [] }; // no WoW: Forever characters in this region
      if (!res.ok) return null;
      const data = await res.json();
      return { region, chars: (data.wow_accounts || []).flatMap(a => (a && a.characters) || []) };
    } catch { return null; }
  }));
  if (!answers.some(Boolean)) return null;
  const text = (v, max) => (typeof v === 'string' && v && v.length <= max ? v : null);
  const out = [];
  for (const a of answers.filter(Boolean)) for (const c of a.chars) {
    let ns = null;
    try { ns = new URL(c.character.href).searchParams.get('namespace'); } catch { /* no link: not counted */ }
    if (ns !== `profile-forever-${a.region}`) continue;
    const n = text(c.name, 24), sur = text(c.surname, 24);
    const cls = text(c.playable_class && c.playable_class.name, 30), race = text(c.playable_race && c.playable_race.name, 30);
    if (!n || !sur || !cls || !race) continue;
    out.push({ n, s: sur, r: a.region, l: Number.isInteger(c.level) ? c.level : 0, c: cls, ra: race, f: c.faction && c.faction.type === 'ALLIANCE' ? 'A' : 'H',
      h: c.character.href, id: c.id }); // h and id: for the guild check, not sent to the site
  }
  return out.slice(0, 60);
}

// A Firebase custom token: a JWT signed by the service account, which Firebase accepts as "this is user <uid>".
function loadSigner(env) {
  if (!signer) {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
    if (!sa.client_email) throw new Error('no client_email');
    const der = unb64(String(sa.private_key || '').replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''));
    // the key as a promise: imported once; a key that fails to import is tried again next time
    const key = crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']).catch(e => { signer = null; throw e; });
    signer = { email: sa.client_email, project: sa.project_id || null, key };
  }
  return signer;
}
// The roster refresh's sign-in: GitHub's OIDC token for the workflow, checked against GitHub's public keys, gets a
// Firebase sign-in as svc-roster. Only the roster workflow (roster.yml) on main of this repository gets one.
const GH_ISSUER = 'https://token.actions.githubusercontent.com';
const ROSTER = { uid: 'svc-roster', aud: 'bisbound-roster', repo: 'Digifais/bisbound', workflow: 'Digifais/bisbound/.github/workflows/roster.yml@refs/heads/main' };
let ghKeys = null; // { keys: Map kid → CryptoKey, until, at }
async function githubKey(kid) {
  const now = Date.now();
  if (!ghKeys || now > ghKeys.until || (!ghKeys.keys.has(kid) && now - ghKeys.at > 60e3)) {
    const res = await fetch(`${GH_ISSUER}/.well-known/jwks`);
    if (res.ok) {
      const keys = new Map();
      for (const k of (await res.json()).keys || []) {
        try { keys.set(k.kid, await crypto.subtle.importKey('jwk', { kty: k.kty, n: k.n, e: k.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])); } catch { /* not a signing key */ }
      }
      ghKeys = { keys, at: now, until: now + 3600e3 };
    }
  }
  return (ghKeys && ghKeys.keys.get(kid)) || null;
}
async function rosterToken(env, req) {
  const m = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) return [401, { error: 'signin' }];
  let head, body;
  try { head = JSON.parse(new TextDecoder().decode(unb64(m[1]))); body = JSON.parse(new TextDecoder().decode(unb64(m[2]))); } catch { return [401, { error: 'signin' }]; }
  const now = Date.now() / 1000;
  if (head.alg !== 'RS256' || body.iss !== GH_ISSUER || body.aud !== ROSTER.aud || !(body.exp > now) || !(body.iat < now + 300)) return [401, { error: 'signin' }];
  const key = await githubKey(head.kid);
  if (!key || !(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64(m[3]), enc(`${m[1]}.${m[2]}`)))) return [401, { error: 'signin' }];
  if (body.repository !== ROSTER.repo || body.ref !== 'refs/heads/main' || body.workflow_ref !== ROSTER.workflow) return [403, { error: 'workflow' }];
  if (!env.FIREBASE_SERVICE_ACCOUNT || !env.FIREBASE_WEB_API_KEY) return [404, { error: 'not-configured' }];
  return [200, { idToken: await idTokenFor(env, ROSTER.uid, { roster: true }), project: loadSigner(env).project }];
}
async function customToken(env, uid, claims) {
  const key = await loadSigner(env).key;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = b64url(enc(JSON.stringify({ iss: signer.email, sub: signer.email, aud: FIREBASE_AUD, iat: now, exp: now + 300, uid, ...(claims ? { claims } : {}) })));
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc(`${head}.${body}`)));
  return `${head}.${body}.${sig}`;
}


// ─── Discord ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// The BiSbound bot. Discord sends what players click (interactions) to POST /discord; the bot posts in the channel through
// a webhook it made there (/bisbound-setup), so it needs no connection of its own to Discord. In Firestore it reads and
// writes as "svc-discord" (claim discord: true). A linked player's sign-up from Discord is saved as the player themself:
// their Firebase sign-in, made here, so firestore.rules checks it as if they used the site. A Discord-only player has no
// sign-in: the bot writes their sign-ups, within the rules' narrow "Discord-only" branches.

const DISCORD_API = 'https://discord.com/api/v10';
const BOT_UID = 'svc-discord';
const DAY = 864e5;
const LINK_MS = 14 * DAY;          // a link signs its player up while their last BiSbound sign-in is this recent (the rules' 14 days)
const LINK_CODE_MS = 30 * 60e3;    // how long a "Link to BiSbound" button works
const POST_AHEAD = 14 * DAY;       // events are posted this long before they start
// Cloudflare's free plan allows 50 requests a run: a post or redraw costs about 4, a reminder up to 8
const COST = { sync: 4, r1: 8, r2: 6 };
const TZ = 'Europe/Paris';         // the guild's days (absences are whole days), EU server time
const APPROVED = ['member', 'officer', 'owner', 'webmaster'];
const CMD_ME = 'bisbound', CMD_SETUP = 'bisbound-setup', CMD_EVENT = 'bisbound-event';
// keep these the same as in app.js
const SU_STATUS = { yes: 'Coming', late: 'Late', maybe: 'Tentative', bench: 'Bench', no: 'Absent' };
const SU_IN = ['yes', 'late'];
const EV_TYPES = { raid: ['Raid', 0xff8000], dungeon: ['Dungeon', 0x3d9bff], pvp: ['PvP', 0xff4d4d], boss: ['World boss', 0xb048f8], meeting: ['Guild meeting', 0x3fdc5a], other: ['Other', 0xa89f8c] };
const CLASSES = ['warrior', 'paladin', 'hunter', 'rogue', 'priest', 'shaman', 'mage', 'warlock', 'druid'];
// the specs' icons, as in data.js
const SPEC_ICONS = {
  'warrior-arms': 'ability_warrior_savageblow', 'warrior-fury': 'ability_warrior_innerrage', 'warrior-protection': 'ability_warrior_defensivestance',
  'paladin-holy': 'spell_holy_holybolt', 'paladin-protection': 'spell_holy_devotionaura', 'paladin-retribution': 'spell_holy_auraoflight',
  'hunter-beast-mastery': 'ability_hunter_beasttaming', 'hunter-marksmanship': 'ability_marksmanship', 'hunter-survival': 'ability_hunter_swiftstrike',
  'rogue-assassination': 'ability_rogue_eviscerate', 'rogue-combat': 'ability_backstab', 'rogue-subtlety': 'ability_stealth',
  'priest-discipline': 'spell_holy_wordfortitude', 'priest-holy': 'spell_holy_guardianspirit', 'priest-shadow': 'spell_shadow_shadowform',
  'shaman-elemental': 'spell_nature_lightning', 'shaman-enhancement': 'spell_nature_lightningshield', 'shaman-restoration': 'spell_nature_magicimmunity',
  'mage-arcane': 'spell_holy_magicalsentry', 'mage-fire': 'spell_fire_firebolt02', 'mage-frost': 'spell_frost_frostbolt02',
  'warlock-affliction': 'spell_shadow_deathcoil', 'warlock-demonology': 'spell_shadow_metamorphosis', 'warlock-destruction': 'spell_shadow_rainoffire',
  'druid-balance': 'spell_nature_starfall', 'druid-feral-dps': 'ability_druid_catform', 'druid-feral-tank': 'ability_racial_bearform', 'druid-restoration': 'spell_nature_healingtouch',
};
// The bot's emoji for a class or spec (bis_priest, bs_prshadow). Short: a post spells each one out, and a column
// holds 1024 characters.
const emojiName = key => (key.includes('-') ? `bs_${key.slice(0, 2)}${key.split('-').slice(1).join('').slice(0, 6)}` : `bis_${key}`);
const TANKS = new Set(['warrior-protection', 'paladin-protection', 'druid-feral-tank']);
const HEALERS = new Set(['paladin-holy', 'priest-discipline', 'priest-holy', 'shaman-restoration', 'druid-restoration']);
const MELEE = new Set(['warrior-arms', 'warrior-fury', 'paladin-retribution', 'rogue-assassination', 'rogue-combat', 'rogue-subtlety', 'shaman-enhancement', 'druid-feral-dps', 'hunter-survival']);
const roleOf = (cls, spec) => (TANKS.has(`${cls}-${spec}`) ? 'tank' : HEALERS.has(`${cls}-${spec}`) ? 'healer' : 'dps');
const specName = s => ({ 'feral-dps': 'Feral (cat)', 'feral-tank': 'Feral (bear)' }[s] || String(s || '').split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '));
const discordReady = env => !!(env.DISCORD_APP_ID && env.DISCORD_PUBLIC_KEY && env.DISCORD_BOT_TOKEN && env.FIREBASE_SERVICE_ACCOUNT && env.FIREBASE_WEB_API_KEY);
const closesAt = ev => ev.start - (Number(ev.close) || 0) * 36e5;
const evEnd = ev => ev.start + (Number(ev.dur) || 0) * 6e4;
const sec = ms => Math.floor(ms / 1000);
const nameOf = u => String((u && (u.global_name || u.username)) || 'someone').slice(0, 40);
const evUrl = eid => `${SITE}#guild/calendar/${encodeURIComponent(eid)}`;
const jumpUrl = (hook, post) => `https://discord.com/channels/${hook.server}/${hook.channel}/${post.msg}`;
const dayOf = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const hex = h => Uint8Array.from(String(h).match(/../g) || [], b => parseInt(b, 16));
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

// A Firebase sign-in (an ID token) for any account, from a custom token: kept until shortly before it expires.
const idTokens = new Map(); // uid + claims → { tok, until }
async function idTokenFor(env, uid, claims) {
  const key = uid + JSON.stringify(claims || {});
  const hit = idTokens.get(key);
  if (hit && Date.now() < hit.until) return hit.tok;
  const custom = await customToken(env, uid, claims);
  const si = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: SITE }, // the web key may be limited to the site's address
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  if (!si.ok) throw new Error(`sign-in ${si.status} ${(await si.text()).slice(0, 300)}`);
  const { idToken, expiresIn } = await si.json();
  if (idTokens.size > 300) idTokens.clear();
  idTokens.set(key, { tok: idToken, until: Date.now() + (Number(expiresIn) || 3600) * 1000 - 5 * 60e3 });
  return idToken;
}

// Firestore over its REST API, signed in as someone: firestore.rules decide, as for the site.
const OPS = { '==': 'EQUAL', '>=': 'GREATER_THAN_OR_EQUAL', '>': 'GREATER_THAN', '<=': 'LESS_THAN_OR_EQUAL', '<': 'LESS_THAN' };
function fromValue(v) {
  if (!v || 'nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  return null;
}
const fromFields = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, fromValue(v)]));
function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: toFields(v) } };
}
const toFields = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, toValue(v)]));
async function firestore(env, uid, claims) {
  const tok = await idTokenFor(env, uid, claims);
  if (!loadSigner(env).project) throw new Error('no project_id in FIREBASE_SERVICE_ACCOUNT');
  const root = `projects/${encodeURIComponent(signer.project)}/databases/(default)/documents`;
  const base = `https://firestore.googleapis.com/v1/${root}`;
  const headers = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };
  // (ut: when it last changed, Firestore's updateTime, for a commit's precondition; spreads and JSON leave it out)
  const doc = d => Object.defineProperty({ id: d.name.slice(d.name.lastIndexOf('/') + 1), ...fromFields(d.fields) }, 'ut', { value: d.updateTime || null });
  // e.status: the HTTP status; e.code: Firestore's (ALREADY_EXISTS, FAILED_PRECONDITION, NOT_FOUND, PERMISSION_DENIED…)
  const fail = async (what, r) => {
    const text = await r.text();
    let code = null;
    try { code = JSON.parse(text).error.status || null; } catch { /* not Firestore's JSON */ }
    const e = new Error(`${what}: ${r.status} ${text.slice(0, 200)}`);
    e.status = r.status;
    e.code = (typeof code === 'string' && code) || { 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 409: 'ALREADY_EXISTS' }[r.status] || null;
    throw e;
  };
  // a write's precondition: ut (only if it hasn't changed since), or exists (true: only if it's there; false: only if not)
  const pre = w => (w.ut ? { currentDocument: { updateTime: w.ut } } : w.exists === true ? { currentDocument: { exists: true } }
    : w.exists === false ? { currentDocument: { exists: false } } : {});
  const call = (url, init) => fetch(url, { headers, ...init });
  return {
    async get(path) {
      const r = await call(`${base}/${path}`);
      if (r.status === 404) return null;
      if (!r.ok) await fail(`get ${path}`, r);
      return doc(await r.json());
    },
    // several documents in one request, in order; null for each one that isn't there
    async getAll(paths) {
      if (!paths.length) return [];
      const r = await call(`${base}:batchGet`, { method: 'POST', body: JSON.stringify({ documents: paths.map(p => `${root}/${p}`) }) });
      if (!r.ok) await fail('batchGet', r);
      const found = new Map();
      for (const x of await r.json()) if (x.found) found.set(x.found.name.slice(x.found.name.indexOf('/documents/') + 11), doc(x.found));
      return paths.map(p => found.get(p) || null);
    },
    async query(parent, coll, where = [], limit = 500) {
      const filters = where.map(([f, op, v]) => ({ fieldFilter: { field: { fieldPath: f }, op: OPS[op], value: toValue(v) } }));
      const q = { from: [{ collectionId: coll }], limit, ...(filters.length ? { where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } } } : {}) };
      const r = await call(`${base}/${parent}:runQuery`, { method: 'POST', body: JSON.stringify({ structuredQuery: q }) });
      if (!r.ok) await fail(`query ${coll}`, r);
      return (await r.json()).filter(x => x && x.document).map(x => doc(x.document));
    },
    // the whole document; with merge only the fields given; with mask only these field paths (one in the mask but not
    // in data is deleted)
    async set(path, data, { merge = false, mask = null } = {}) {
      const paths = mask || (merge ? Object.keys(data) : null);
      const q = paths ? '?' + paths.map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&') : '';
      const r = await call(`${base}/${path}${q}`, { method: 'PATCH', body: JSON.stringify({ fields: toFields(data) }) });
      if (!r.ok) await fail(`set ${path}`, r);
    },
    // several writes in one request, all or none: { del: path, ut? }, or { path, data, mask?, exists?, ut? } (exists
    // true: only if the document is there, false: only if it isn't; ut: only if it's unchanged since it was read).
    // → each write's new updateTime (null for a delete)
    async commit(writes) {
      if (!writes.length) return [];
      const body = { writes: writes.map(w => (w.del ? { delete: `${root}/${w.del}`, ...pre(w) } : {
        update: { name: `${root}/${w.path}`, fields: toFields(w.data) },
        ...(w.mask ? { updateMask: { fieldPaths: w.mask } } : {}),
        ...pre(w),
      })) };
      const r = await call(`${base}:commit`, { method: 'POST', body: JSON.stringify(body) });
      if (!r.ok) await fail('commit', r);
      const out = await r.json().catch(() => ({}));
      return writes.map((w, k) => (!w.del && out && Array.isArray(out.writeResults) && out.writeResults[k] && out.writeResults[k].updateTime) || null);
    },
    // only if it isn't there yet: false when it is
    async create(parent, coll, id, data) {
      const r = await call(`${base}/${parent}/${coll}?documentId=${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ fields: toFields(data) }) });
      if (r.status === 409) return false;
      if (!r.ok) await fail(`create ${coll}/${id}`, r);
      return true;
    },
    async del(path) {
      const r = await call(`${base}/${path}`, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) await fail(`delete ${path}`, r);
    },
  };
}

// The bot's view: its Firestore, the site's guild, its settings and webhook (and any other documents asked for).
let siteGid = null;
async function botDb(env) { // (only its Firestore and the site's guild)
  const bot = await firestore(env, BOT_UID, { discord: true });
  if (!siteGid) { const c = await bot.get('site/config'); siteGid = c && c.gid; }
  if (!siteGid) throw new Error('site/config has no gid: open BiSbound as the webmaster first');
  return { bot, g: `guilds/${siteGid}` };
}
async function botCtx(env, more = []) {
  const { bot, g } = await botDb(env);
  const [cfg, hook, rhook, ...rest] = await bot.getAll([`${g}/bot/config`, `${g}/bot/hook`, `${g}/bot/rhook`, ...more.map(p => `${g}/${p}`)]);
  return { bot, g, cfg: cfg || {}, hook, rhook, more: rest };
}
// Where an event's post goes: the Raider channel for a Raiders-only event (none without one), else the channel for everyone
const hookOf = (c, ev) => (ev && ev.raiders ? c.rhook : c.hook) || null;
const hookById = (c, id) => [c.hook, c.rhook].find(h => h && h.id === id) || null;
// Does a Discord link's player see Raiders-only events? As firestore.rules isRaider(), from the claims of their last
// sign-in; a Discord-only player (m: their member document) while the roster check gives them Raider rank.
const WEBMASTER = 'bnet-131962126'; // firestore.rules isWebmaster()
const raiderLink = (l, m) => !!l && (isDiscordUid(l.uid) ? !!m && m.status === 'member' && m.raid === true && m.until > Date.now()
  : l.uid === WEBMASTER || (l.claims && (l.claims.raid === true || ['owner', 'officer'].includes(l.claims.bis))));

// Discord's API. A webhook's own address needs no bot token. Asked to slow down, it waits once. run: a budget that
// counts it (2: the call and the one retry).
async function dapi(env, method, path, body, bot = true, run = null) {
  if (run) run.left -= 2;
  for (let n = 0; ; n++) {
    const r = await fetch(DISCORD_API + path, {
      method,
      headers: {
        ...(bot ? { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` } : {}),
        'User-Agent': 'DiscordBot (https://bisbound.com, 1)',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (r.status !== 429 || n) return r;
    const j = await r.json().catch(() => ({}));
    await sleep(Math.min(5000, 1000 * (Number(j.retry_after) || 1)));
  }
}
const hookUrl = (hook, msg) => `/webhooks/${hook.id}/${hook.token}${msg ? `/messages/${msg}` : ''}`;

// Is this request from Discord? Each one is signed with the application's key (Ed25519).
let discordKey = null;
async function fromDiscord(env, req, body) {
  const sig = req.headers.get('X-Signature-Ed25519') || '', ts = req.headers.get('X-Signature-Timestamp') || '';
  if (!/^[0-9a-f]{128}$/i.test(sig) || !/^\d{1,12}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  for (const alg of [{ name: 'Ed25519' }, { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' }]) {
    try {
      if (!discordKey) discordKey = { alg, key: await crypto.subtle.importKey('raw', hex(env.DISCORD_PUBLIC_KEY), alg, false, ['verify']) };
      return await crypto.subtle.verify(discordKey.alg, discordKey.key, hex(sig), enc(ts + body));
    } catch { discordKey = null; }
  }
  return false;
}

// "Link to BiSbound": a signed code with the Discord account in it, for bisbound.com/#dlink=<code>. The site shows who it
// is for, the player confirms, and the site hands it back (POST /discord/link) with their sign-in.
const linkKey = async env => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc('bisbound-discord-link:' + env.DISCORD_BOT_TOKEN)),
  { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
async function linkCode(env, user) {
  const body = b64url(enc(JSON.stringify({ d: user.id, n: nameOf(user), e: Date.now() + LINK_CODE_MS })));
  return `${body}.${b64url(await crypto.subtle.sign('HMAC', await linkKey(env), enc(body)))}`;
}
async function readLinkCode(env, code) {
  const m = /^([\w-]{10,600})\.([\w-]{43})$/.exec(String(code || ''));
  if (!m) return null;
  try {
    if (!(await crypto.subtle.verify('HMAC', await linkKey(env), unb64(m[2]), enc(m[1])))) return null;
    const x = JSON.parse(new TextDecoder().decode(unb64(m[1])));
    return x && /^\d{5,25}$/.test(x.d) && typeof x.n === 'string' && x.e > Date.now() ? x : null;
  } catch { return null; }
}

// ── What players click ──
async function interaction(req, env, ctx) {
  const body = await req.text();
  if (!discordReady(env) || !(await fromDiscord(env, req, body))) return new Response('invalid request signature', { status: 401 });
  let i;
  try { i = JSON.parse(body); } catch { return new Response(null, { status: 400 }); }
  if (i.type === 1) return dreply({ type: 1 }); // Discord checking the address
  const user = (i.member && i.member.user) || i.user || {};
  // suggestions while typing a command's option: only choices, at once (Discord takes no other answer)
  if (i.type === 4) {
    const choices = i.data && i.data.name === CMD_EVENT ? await eventChoices(env, i, user) : [];
    return dreply({ type: 8, data: { choices } });
  }
  if (i.type === 2 && i.data) {
    if (i.data.name === CMD_SETUP) return later(env, ctx, i, () => setupCommand(env, i, user));
    if (i.data.name === CMD_ME) return later(env, ctx, i, () => meCommand(env, user));
    if (i.data.name === CMD_EVENT) return later(env, ctx, i, () => eventCommand(env, i, user));
  }
  // the "Sign up without BiSbound" form, sent
  if (i.type === 5 && i.data && i.data.custom_id === 'dm') return later(env, ctx, i, () => requestDiscord(env, i, user));
  // /bisbound-event's Change form, sent: the preview it came from changes
  const cm = i.type === 5 && i.data && /^ev:cm:([a-z0-9]{12})$/.exec(String(i.data.custom_id || ''));
  if (cm) return later(env, ctx, i, () => changeSent(env, i, user, cm[1]), true);
  if (i.type === 3 && i.data) {
    const id = String(i.data.custom_id || '');
    if (id === 'dq') return dreply(DQ_MODAL); // the form, at once
    // /bisbound-event's buttons, on its private previews and answers
    if (id.startsWith('ev:')) {
      const p = /^ev:(ok|ch|no):([a-z0-9]{12})$/.exec(id), fx = /^ev:fx:([\w-]{1,60})$/.exec(id), dx = /^ev:dx:([\w-]{1,60}):([0-9a-z]{1,12})$/.exec(id);
      if (p && p[1] === 'ok') return later(env, ctx, i, () => okClicked(env, i, user, p[2]), true);
      if (p && p[1] === 'ch') return dreply(changeModal(i, p[2])); // the form, at once
      if (p && p[1] === 'no') return later(env, ctx, i, () => previewCancelled(env, user, p[2]), true);
      if (fx) return later(env, ctx, i, () => finishClicked(env, i, user, fx[1]), true);
      if (dx) return later(env, ctx, i, () => cancelEvent(env, i, user, dx[1], dx[2]), true);
      if (id === 'ev:dk') return dreply({ type: 7, data: { content: 'Kept: nothing changed.', embeds: [], components: [] } });
    }
    // Let in / Decline on the officers' notice: the answer only the officer sees; the notice changes when it acted
    const v = /^v([ax]):(\d{5,25})$/.exec(id);
    if (v) return later(env, ctx, i, () => officerAct(env, i, user, v[2], v[1] === 'a'));
    // /bisbound's "Delete my data" for a Discord-only player: asks first, then the answer replaces that message
    if (id === 'fg:ask') {
      return dreply({ type: 7, data: { content: 'Delete your sign-ups, characters and Discord link from BiSbound? This can\'t be undone. (If an officer blocked you, the block stays.)',
        components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Delete my data', custom_id: 'fg:yes' }] }], allowed_mentions: { parse: [] } } });
    }
    if (id === 'fg:yes') return later(env, ctx, i, () => forget(env, user), true);
    const [kind, eid, status] = id.split(':');
    if (/^[\w-]{1,100}$/.test(eid || '') && SU_STATUS[status]) {
      // a button on a post: the answer comes as a message only they see; the character menu changes that message
      if (kind === 'su') return later(env, ctx, i, () => signUp(env, user, eid, status));
      if (kind === 'ch') return later(env, ctx, i, () => signUp(env, user, eid, status, (i.data.values || [])[0]), true);
    }
  }
  return dreply({ type: 4, data: { content: 'BiSbound doesn\'t know this one (an old button?).', flags: 64 } });
}
const dreply = x => new Response(JSON.stringify(x), { headers: { 'Content-Type': 'application/json' } });
// Answer within Discord's 3 seconds ("thinking…", only they see it), then do the work and put the answer in its place.
// The work may return null (no answer: a double click's twin, which the other click answers), or { followup: true, … }
// for a new message only they see, below (so a preview or an answer they still need stays as it is).
function later(env, ctx, i, work, update = false) {
  ctx.waitUntil((async () => {
    let out;
    try { out = await work(); } catch (e) {
      console.log('discord:', noIds((e && e.stack) || e));
      out = { content: 'Something went wrong on BiSbound\'s side. Try again in a minute, or use the site.', components: [siteRow()] };
    }
    if (out === null) return;
    const { followup, ...msg } = out;
    if (typeof msg.content === 'string' && msg.content.length > 2000) msg.content = `${msg.content.slice(0, 1999)}…`; // Discord's limit
    const r = followup
      ? await dapi(env, 'POST', `/webhooks/${env.DISCORD_APP_ID}/${i.token}`, { content: '', components: [], allowed_mentions: { parse: [] }, ...msg, flags: 64 }, false)
      : await dapi(env, 'PATCH', `/webhooks/${env.DISCORD_APP_ID}/${i.token}/messages/@original`,
        { content: '', embeds: [], components: [], allowed_mentions: { parse: [] }, ...msg }, false);
    if (!r.ok) console.log('discord answer:', r.status, noIds((await r.text()).slice(0, 300)));
  })());
  return dreply(update ? { type: 6 } : { type: 5, data: { flags: 64 } });
}
const siteRow = eid => ({ type: 1, components: [{ type: 2, style: 5, label: 'Open BiSbound', url: eid ? evUrl(eid) : SITE }] });
const keepsButton = () => ({ type: 2, style: 5, label: 'What BiSbound keeps', url: PRIVACY });
// "Link to BiSbound"; with Discord-only sign-ups on (cfg.donly), also "Sign up without BiSbound".
async function linkAnswer(env, user, why, cfg) {
  const donly = !!(cfg && cfg.on && cfg.donly);
  const row = [{ type: 2, style: 5, label: 'Link to BiSbound', url: `${SITE}#dlink=${await linkCode(env, user)}` }];
  if (donly) row.push({ type: 2, style: 2, label: 'Sign up without BiSbound', custom_id: 'dq' }, keepsButton());
  return {
    content: `${why}\n${donly ? '"Link to BiSbound"' : 'The button'} opens BiSbound, where you sign in (if you aren't already) and confirm it's you. You do this once.`
      + (donly ? '\nNo BiSbound account? Sign up without one: an officer lets you in, then the buttons here work for you.' : ''),
    components: [{ type: 1, components: row }],
  };
}

// A sign-up button (or the character menu after it).
async function signUp(env, user, eid, status, choice) {
  const c0 = await botCtx(env, [`dlinks/${user.id}`]);
  const { g, cfg, more: [link] } = c0;
  if (!cfg.on) return { content: 'Signing up from Discord is off. Sign up on BiSbound.', components: [siteRow(eid)] };
  if (link && isDiscordUid(link.uid)) return signUpDiscord(env, c0, user, link, eid, status, choice);
  if (!link) return linkAnswer(env, user, 'First link your Discord account to your BiSbound account, then click the button again.', cfg);
  if (Date.now() - (link.seen || 0) > LINK_MS) {
    return { content: 'Your last sign-in on BiSbound is more than 14 days ago. Open BiSbound and sign in (it checks you\'re still in the guild), then click again.', components: [siteRow(eid)] };
  }
  // from here as the player: the rules check it like a sign-up on the site
  const me = await firestore(env, link.uid, link.claims || {});
  const member = await me.get(`${g}/members/${link.uid}`);
  if (!member || !APPROVED.includes(member.status)) return { content: 'BiSbound doesn\'t let you in at the moment (not in the guild, or not approved yet).', components: [siteRow()] };
  let ev;
  try { ev = await me.get(`${g}/events/${eid}`); } catch (e) {
    // a Raiders-only event, and the player isn't a Raider (by their in-game rank at their last sign-in)
    if (e.status === 403) return { content: 'This event is for Raiders only. Just made Raider in the game? Sign in on BiSbound again, then click again.', components: [siteRow()] };
    throw e;
  }
  if (!ev) return { content: 'This event isn\'t on the calendar any more.' };
  const [was, cards] = await Promise.all([me.get(`${g}/signups/${eid}_${link.uid}`), me.query(g, 'chars', [['uid', '==', link.uid]])]);
  if (!ev.signup) return { content: `**${ev.title}** has no sign-ups.`, components: [siteRow(eid)] };
  if (Date.now() >= closesAt(ev)) return { content: `Sign-ups for **${ev.title}** are closed.`, components: [siteRow(eid)] };
  const options = cards.sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .flatMap(c => [[c, c.spec, '0'], ...(c.spec2 && c.spec2 !== c.spec ? [[c, c.spec2, '1']] : [])]).slice(0, 25);
  if (!options.length) return { content: 'You have no characters in the guild on BiSbound yet: add one there first.', components: [siteRow()] };
  let pick = null;
  if (choice) {
    const [cid, off] = String(choice).split('|');
    pick = options.find(([c, , o]) => c.charId === cid && o === off) || null;
    if (!pick) return { content: 'That character isn\'t on BiSbound any more. Click the button again.' };
  } else if (was) {
    pick = options.find(([c, s]) => c.charId === was.charId && s === was.spec) || options.find(([c]) => c.charId === was.charId) || null;
  }
  if (!pick && (options.length === 1 || status === 'no')) pick = options[0];
  if (!pick) {
    return { content: `**${ev.title}** <t:${sec(ev.start)}:f>: which character${status === 'no' ? '' : ' do you bring'}?`, components: [charMenu(eid, status, options, 'Pick a character')] };
  }
  const [c, spec] = pick;
  const sits = s => s !== 'no' && s !== 'maybe';
  if (!(was && was.status === status && was.charId === c.charId && was.spec === spec)) {
    // the same document the site saves (app.js saveSignup)
    const doc = {
      eid, uid: link.uid, name: member.name, charId: c.charId, char: c.name, cls: c.cls, spec, role: roleOf(c.cls, spec),
      status, note: (was && was.note) || '', raiders: !!ev.raiders,
      pick: was && was.pick && sits(was.status) && sits(status) && was.charId === c.charId && was.spec === spec ? was.pick : '',
      at: was && was.at && (was.status === status || (SU_IN.includes(was.status) && SU_IN.includes(status))) ? was.at : Date.now(),
    };
    try { await me.set(`${g}/signups/${eid}_${link.uid}`, doc); } catch (e) {
      if (e.status === 403) return { content: 'BiSbound didn\'t take it: sign-ups may have just closed. Try on the site.', components: [siteRow(eid)] };
      throw e;
    }
  }
  return signedUp(env, c0, link.uid, eid, ev, undefined, status, c, spec, options, true);
}
// The answer after a sign-up: the post shows it now, and where that puts them (and, with more than one option, a menu
// to bring another character). site: with the "Open BiSbound" button (not for Discord-only players).
async function signedUp(env, c0, uid, eid, ev, post, status, c, spec, options, site) {
  const done = await syncEvent(env, c0, eid, { ev, post });
  const sus = (done && done.sus) || await c0.bot.query(c0.g, 'signups', [['eid', '==', eid]]);
  const mine = sus.find(x => x.uid === uid);
  const lu = lineupOf(ev, sus);
  let word = SU_STATUS[status], extra = '';
  if (mine && status !== 'no') {
    if (lu.raid.includes(mine)) word = SU_IN.includes(status) ? SU_STATUS[status] : 'Coming';
    else if (status !== 'maybe' && status !== 'bench') { word = 'Bench'; extra = mine.pick === 'bench' ? ' An officer put you on the bench.' : ' The raid is full: you move up when a spot opens.'; }
  }
  const out = {
    content: `**${ev.title}** <t:${sec(ev.start)}:f>: **${word}**${status === 'no' ? '' : ` as ${c.name} (${specName(spec)})`}.${extra}`,
    components: [],
  };
  if (options.length > 1 && status !== 'no') out.components.push(charMenu(eid, status, options, 'Bring another character'));
  if (site) out.components.push(siteRow(eid));
  return out;
}
function charMenu(eid, status, options, placeholder) {
  return {
    type: 1, components: [{
      type: 3, custom_id: `ch:${eid}:${status}`, placeholder,
      options: options.map(([c, s, o]) => ({ label: clip(`${c.name} · ${specName(s)}`, 100), value: `${c.charId}|${o}`, description: clip(`${c.cls.charAt(0).toUpperCase() + c.cls.slice(1)}${o === '1' ? ', off spec' : ''}`, 100) })),
    }],
  };
}

// /bisbound: your link, and the next events with your answer.
async function meCommand(env, user) {
  const c = await botCtx(env, [`dlinks/${user.id}`, `members/discord-${user.id}`]);
  const { bot, g, cfg, more: [link0, dm] } = c;
  const m = dm && dm.via === 'discord' ? dm : null; // a Discord-only player's member document
  const link = link0 || (m ? { id: String(user.id), uid: m.id } : null); // (an officer may have removed only the link)
  if (!link) return linkAnswer(env, user, 'Link your Discord account to your BiSbound account, to sign up for events with the buttons here.', cfg);
  const donly = isDiscordUid(link.uid);
  if (donly && !m) return linkAnswer(env, user, 'BiSbound has no request from you any more.', cfg);
  const now = Date.now();
  // the next events (for a Discord-only player only once let in)
  const lines = [];
  if (!donly || m.status === 'member') {
    const evs = await bot.query(g, 'events', [['start', '>=', now]]);
    // (a Discord-only player answers Raiders-only events only with the buttons, so only when the bot posts them)
    const next = evs.filter(e => e.signup && e.start - now < POST_AHEAD && (!e.raiders || (raiderLink(link, m) && (!donly || c.rhook)))).sort((a, b) => a.start - b.start).slice(0, 8);
    const got = await bot.getAll(next.flatMap(e => [`${g}/signups/${e.id}_${link.uid}`, `${g}/dposts/${e.id}`]));
    lines.push(...next.map((e, n) => {
      const s = got[2 * n], p = got[2 * n + 1];
      const hook = hookOf(c, e);
      const where = p && p.msg && !p.gone && hook && p.hook === hook.id ? jumpUrl(hook, p) : evUrl(e.id);
      return `[${clip(e.title, 60)}](${where}) <t:${sec(e.start)}:f>: ${s ? `**${SU_STATUS[s.status] || s.status}**` : now < closesAt(e) ? 'not answered' : 'sign-ups closed'}`;
    }));
  }
  // the events, as many as fit in Discord's 2000 characters with the rest of the answer (room: what the rest leaves)
  const eventsIn = room => {
    const out = [];
    for (const l of lines) { if ([...out, l].join('\n').length + 2 > room) break; out.push(l); }
    return `\n\n${out.length ? out.join('\n') + (out.length < lines.length ? '\n…' : '') : lines.length ? '…' : 'No events with sign-ups in the next two weeks.'}`;
  };
  if (donly) {
    const onRoster = m.until > now;
    const chars = Object.entries(m.chars || {}).sort(([, a], [, b]) => (b.n === m.name) - (a.n === m.name) || String(a.n).localeCompare(String(b.n)))
      .map(([cid, x]) => `${x.n} (${clsName(x.c)}${(m.gone || []).includes(cid) ? ', not on the roster' : ''})`);
    const head = m.status === 'pending' ? `Waiting for an officer to let you in, as ${(m.ask || []).join(', ') || 'your characters'}.`
      : m.status === 'blocked' ? 'An officer hasn\'t let you in.'
      : `Signing up through Discord as **${m.name}**: ${chars.join(', ')}.`
        + (!onRoster ? `\n**Not on the guild roster right now:** none of your characters is in ${guildName(env)} on Battle.net (it only sees a guild change after you log out of the game). Ask an officer if that's wrong.`
          : m.raid ? ' Raider rank on the guild roster.' : '');
    const canLink = m.status !== 'blocked';
    const pre = head + (cfg.donly ? '' : '\nSigning up from Discord without BiSbound is off at the moment.');
    const post = canLink ? '\n\nGot a BiSbound account now? "Link to BiSbound" links it: your sign-ups for events still open move to it.' : '';
    return {
      content: pre + (m.status === 'member' ? eventsIn(1990 - pre.length - post.length) : '') + post,
      components: [{ type: 1, components: [
        ...(canLink ? [{ type: 2, style: 5, label: 'Link to BiSbound', url: `${SITE}#dlink=${await linkCode(env, user)}` }] : []),
        { type: 2, style: 4, label: 'Delete my data from BiSbound', custom_id: 'fg:ask' }, keepsButton(),
      ] }],
    };
  }
  const stale = now - (link.seen || 0) > LINK_MS;
  const pre = `Linked to BiSbound as **${link.name}**. To unlink, go to Settings on BiSbound.`
    + (stale ? '\n**Your last sign-in on BiSbound is more than 14 days ago:** open the site once to keep signing up from here.' : '');
  return {
    content: pre + eventsIn(1990 - pre.length),
    components: [siteRow()],
  };
}

// /bisbound-setup in a channel: BiSbound posts its events there.
async function setupCommand(env, i, user) {
  if (!i.guild_id || !i.member || (BigInt(i.member.permissions || 0) & 32n) === 0n) return { content: 'Only someone with Manage Server can do this.' };
  const opts = Object.fromEntries(((i.data && i.data.options) || []).map(o => [o.name, o.value]));
  const c = await botCtx(env, ['bot/ohook']);
  c.ohook = c.more[0];
  const { bot, g, cfg } = c;
  if (cfg.on && cfg.server && cfg.server !== i.guild_id) return { content: 'BiSbound already posts in another Discord server. Run `/bisbound-setup off:True` there first.' };
  if (opts.raiders && opts.officers) return { content: 'One at a time: `raiders:True` (the Raider channel) or `officers:True` (the officers\' channel).' };
  if (opts.officers) return officerSetup(env, i, user, c, opts);
  if (opts.raiders) return raiderSetup(env, i, user, c, opts);
  if (opts.off) {
    await bot.set(`${g}/bot/config`, { on: false, by: nameOf(user), at: Date.now() }, { merge: true });
    return { content: 'BiSbound stopped posting events. Its posts stay, without updates; their buttons no longer sign anyone up. Run `/bisbound-setup` to start again.' };
  }
  const ch = i.channel || {};
  if (![0, 5].includes(ch.type)) return { content: 'Run this in a text channel: BiSbound posts events in the channel where you run it.' };
  if (c.rhook && c.rhook.channel === i.channel_id) return { content: 'This is the channel for Raiders-only events. Run `/bisbound-setup` (without raiders) in the channel everyone sees.' };
  if (cfg.donly && cfg.ochannel === i.channel_id) return { content: 'This is the officers\' channel. Run `/bisbound-setup` (without officers) in the channel everyone sees.' };
  let hook = c.hook && c.hook.channel === i.channel_id ? c.hook : null;
  if (hook && !(await dapi(env, 'GET', hookUrl(hook), undefined, false)).ok) hook = null; // deleted in Discord
  if (!hook) {
    const r = await dapi(env, 'POST', `/channels/${i.channel_id}/webhooks`, { name: 'BiSbound' });
    if (r.status === 403) return { content: 'BiSbound can\'t post here: give it the **Manage Webhooks** permission in this channel, then run this again.' };
    if (!r.ok) throw new Error(`webhook ${r.status} ${(await r.text()).slice(0, 300)}`);
    const w = await r.json();
    hook = { id: w.id, token: w.token, channel: i.channel_id, server: i.guild_id };
    await bot.set(`${g}/bot/hook`, hook);
    if (c.hook && c.hook.id !== hook.id) await dapi(env, 'DELETE', hookUrl(c.hook), undefined, false).catch(() => {}); // the old channel's
  }
  const conf = {
    on: true, server: i.guild_id, channel: i.channel_id, chName: String(ch.name || '').slice(0, 100),
    role: opts.ping ? String(opts.ping) : '', remind: Number.isInteger(opts.reminder) ? opts.reminder : 24, start: Number.isInteger(opts.start) ? opts.start : 30,
    by: nameOf(user), at: Date.now(),
  };
  await bot.set(`${g}/bot/config`, conf, { merge: true });
  const n = await syncAll(env, { ...c, cfg: { ...cfg, ...conf }, hook, left: 22 }, true); // what this run has left after the above
  const say = [
    `Done: BiSbound posts events in this channel, ${POST_AHEAD / DAY} days before they start${n.posted ? ` (${n.posted} posted now${n.more ? ', the rest within 15 minutes' : ''})` : ''}.`,
    conf.role ? `A new event mentions <@&${conf.role}> (if pings don't come through, let BiSbound mention that role, or make it mentionable).` : 'New events mention no one (option ping: a role to mention).',
    conf.remind ? `${conf.remind} hours before sign-ups close, it mentions the linked players who haven't answered yet (option reminder, 0 is off).` : 'No reminder before sign-ups close (option reminder).',
    conf.start ? `${conf.start} minutes before the start, it mentions the line-up (option start, 0 is off).` : 'No reminder at the start (option start).',
    'Run this again to change it: options you leave out go back to these defaults.',
  ];
  return { content: say.join('\n') };
}
// /bisbound-setup raiders:True: this channel gets the Raiders-only events. Only Raiders and officers should see it in
// Discord; who may sign up is the in-game rank either way (firestore.rules).
async function raiderSetup(env, i, user, c, opts) {
  const { bot, g, cfg } = c;
  if (opts.off) {
    await bot.set(`${g}/bot/config`, { rchannel: '', rchName: '', rrole: '', by: nameOf(user), at: Date.now() }, { merge: true });
    if (c.rhook) {
      await bot.del(`${g}/bot/rhook`);
      await dapi(env, 'DELETE', hookUrl(c.rhook), undefined, false).catch(() => {});
    }
    return { content: 'BiSbound no longer posts Raiders-only events. Its posts in the Raider channel stay, without updates. Run `/bisbound-setup raiders:True` in a channel to start again.' };
  }
  if (!cfg.on || !c.hook) return { content: 'First set up the channel for everyone\'s events: run `/bisbound-setup` there. Then run this in the Raider channel.' };
  const ch = i.channel || {};
  if (![0, 5].includes(ch.type)) return { content: 'Run this in a text channel: BiSbound posts the Raiders-only events in the channel where you run it.' };
  if (i.channel_id === cfg.channel) return { content: 'This is the channel everyone sees. Raiders-only events need a channel of their own that only Raiders and officers can see: run this there.' };
  if (cfg.donly && cfg.ochannel === i.channel_id) return { content: 'This is the officers\' channel. Raiders-only events need a channel of their own: run this there.' };
  const made = await channelHook(env, i, c, c.rhook, 'rhook');
  if (made.answer) return made.answer;
  const hook = made.hook;
  const open = await openChannel(env, i);
  const conf = { rchannel: i.channel_id, rchName: String(ch.name || '').slice(0, 100), rrole: opts.ping ? String(opts.ping) : '', by: nameOf(user), at: Date.now() };
  await bot.set(`${g}/bot/config`, conf, { merge: true });
  const n = await syncAll(env, { ...c, cfg: { ...cfg, ...conf }, rhook: hook, left: 20 }, true); // what this run has left after the above
  const say = [
    `Done: BiSbound posts Raiders-only events in this channel, ${POST_AHEAD / DAY} days before they start${n.posted ? ` (${n.posted} posted or moved now${n.more ? ', the rest within 15 minutes' : ''})` : ''}. When an event is switched to or from Raiders only, its post moves.`,
    conf.rrole ? `A new one mentions <@&${conf.rrole}>.` : 'New ones mention no one (option ping: a role to mention here, e.g. your Raider role).',
    open ? '**Check who can see this channel:** it doesn\'t keep @everyone out (View Channel). Only Raiders and officers should see it: everyone who can see these posts can read them, even if only Raiders can sign up.'
      : 'Only who can see this channel sees these posts. Who may sign up is their rank in the game, not the Discord role.',
    'Reminders follow the settings of the channel for everyone. Run this again to change the ping; `raiders:True off:True` stops it.',
  ];
  return { content: say.join('\n') };
}
// The bot's webhook in this channel (bot/<doc>): the one it has, or a new one (the old channel's goes). { hook } or
// { answer } when Discord doesn't let it.
async function channelHook(env, i, c, old, doc, keepOld = false) {
  let hook = old && old.channel === i.channel_id ? old : null;
  if (hook && !(await dapi(env, 'GET', hookUrl(hook), undefined, false)).ok) hook = null; // deleted in Discord
  if (hook) return { hook };
  const r = await dapi(env, 'POST', `/channels/${i.channel_id}/webhooks`, { name: 'BiSbound' });
  if (r.status === 403) return { answer: { content: 'BiSbound can\'t post here: give it the **Manage Webhooks** permission in this channel, then run this again.' } };
  if (!r.ok) throw new Error(`webhook ${r.status} ${(await r.text()).slice(0, 300)}`);
  const w = await r.json();
  hook = { id: w.id, token: w.token, channel: i.channel_id, server: i.guild_id };
  await c.bot.set(`${c.g}/bot/${doc}`, hook);
  if (old && old.id !== hook.id && !keepOld) await dapi(env, 'DELETE', hookUrl(old), undefined, false).catch(() => {}); // the old channel's
  return { hook };
}
// Who sees this channel: does it let @everyone in (the server's default role has the server's own id)? null: unknown.
async function openChannel(env, i) {
  const cr = await dapi(env, 'GET', `/channels/${i.channel_id}`);
  if (!cr.ok) return null;
  const chan = await cr.json().catch(() => ({}));
  return !(chan.permission_overwrites || []).some(o => o && o.id === i.guild_id && (BigInt(o.deny || 0) & 1024n)); // 1024: View Channel
}
// /bisbound-setup officers:True: this channel gets the requests to sign up from Discord without BiSbound (with Let in /
// Decline buttons), and the bot starts offering it. Only officers should see it.
async function officerSetup(env, i, user, c, opts) {
  const { bot, g, cfg } = c;
  if (opts.off) {
    await bot.set(`${g}/bot/config`, { donly: false, ochannel: '', ochName: '', by: nameOf(user), at: Date.now() }, { merge: true });
    // the requests posted in the officers' channel go: 15 now (within the 50 requests, also if Discord asks it to wait),
    // the rest (and any Discord didn't let it delete) at the daily check; each webhook goes once none of them needs it
    const donly = await bot.get(`${g}/bot/donly`);
    const notes = (donly && donly.notes) || {};
    const d = await dropNotes(env, notes, Object.keys(notes).slice(0, 15), null, c.ohook ? [c.ohook] : []);
    if (d.paths.length) await bot.set(`${g}/bot/donly`, d.data, { mask: d.paths });
    if (c.ohook) await bot.del(`${g}/bot/ohook`);
    const left = Object.keys(notes).length - d.n + d.kept;
    return { content: 'Signing up from Discord without BiSbound is off: the bot no longer offers it, and Discord-only players can\'t sign up while it\'s off (their entries and sign-ups stay). '
      + (left > 0 ? `The requests it posted in the officers' channel are being deleted (${left} left for the next days).` : 'The requests it posted in the officers\' channel are deleted.')
      + ' Run `/bisbound-setup officers:True` in the officers\' channel to turn it on again.' };
  }
  if (!cfg.on || !c.hook) return { content: 'First set up the channel for everyone\'s events: run `/bisbound-setup` there. Then run this in the officers\' channel.' };
  const ch = i.channel || {};
  if (![0, 5].includes(ch.type)) return { content: 'Run this in a text channel: BiSbound posts the requests in the channel where you run it.' };
  if (i.channel_id === cfg.channel) return { content: 'This is the channel everyone sees. The requests need a channel of their own that only officers can see: run this there.' };
  if (c.rhook && c.rhook.channel === i.channel_id) return { content: 'This is the channel for Raiders-only events. The requests need a channel of their own that only officers can see: run this there.' };
  // another channel: the old webhook stays while notices it posted need it (dropNotes deletes it after)
  const notes = c.ohook ? ((await bot.get(`${g}/bot/donly`)) || {}).notes || {} : {};
  const made = await channelHook(env, i, c, c.ohook, 'ohook', Object.values(notes).some(n => n && n.h === c.ohook.id));
  if (made.answer) return made.answer;
  const open = await openChannel(env, i);
  await bot.set(`${g}/bot/config`, { donly: true, ochannel: i.channel_id, ochName: String(ch.name || '').slice(0, 100), by: nameOf(user), at: Date.now() }, { merge: true });
  const say = [
    'Done: requests to sign up from Discord without BiSbound come here, with Let in / Decline buttons for officers who linked their Discord account on BiSbound. They also show on BiSbound under Guild → Manage.',
    'Turned on: the bot now offers "Sign up without BiSbound". Players give their character\'s name; BiSbound checks it\'s in the guild on Battle.net, and checks the guild roster each day.',
    open ? '**Check who can see this channel:** it doesn\'t keep @everyone out (View Channel). Only officers should see it: the requests show players\' Discord accounts and characters.'
      : 'Only who can see this channel sees the requests.',
    '`officers:True off:True` turns it off.',
  ];
  return { content: say.join('\n') };
}

// ── Discord-only players ──
// Guild members without a BiSbound account. They ask with the "Sign up without BiSbound" form (their characters'
// names), an officer lets them in (on BiSbound, or with the buttons in the officers' channel), and from then on the bot
// writes their sign-ups. Their member document is members/discord-<Discord id>; the Blizzard ids of their characters
// are only in bot/donly (the bot's own), for the roster check.
const DONLY_MS = 14 * DAY;   // signing up works this long after the roster check last found one of their characters
const RID_MS = 28 * DAY - 2 * 36e5; // a Blizzard id the roster check hasn't found for this long is deleted (Blizzard's 30
                                     // days: the 28th day's check deletes it, or the next day's if that one fails)
const GHREF_MS = 25 * DAY;   // the guild's Battle.net link is looked up again after this long
const CHECK_MAX = 30;        // the requests the daily roster check counts as used when it can't say (it fails early)
const PRIVACY = `${SITE}privacy.html`;
const isDiscordUid = uid => /^discord-\d{5,25}$/.test(String(uid || ''));
const ridPath = did => `rid.\`${did}\``; // one player's entry in bot/donly's rid (an all-digits key needs the backquotes)
const clsName = c => (c ? c.charAt(0).toUpperCase() + c.slice(1) : 'class unknown');
const md = s => String(s).replace(/[\\*_`~|>[\]]/g, '\\$&'); // a Discord name, shown as it is
const noIds = s => String(s).replace(/\d{5,}/g, '#');       // an error for the logs, without Discord or Blizzard ids
const canon = v => (v && typeof v === 'object' && !Array.isArray(v) ? `{${Object.keys(v).sort().map(k => `${k}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
const NO_BNET = { content: 'Battle.net didn\'t answer. Try again in a few minutes.' };
// A character's id in members/discord-<id>.chars: the worker's own ('d' and 6 letters or digits), never Blizzard's. The
// same player and name always give the same id, so two officers letting someone in at once write the same ids (in the
// member document and in bot/donly).
async function cidOf(did, name, taken) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc(`${did}:${String(name).toLowerCase()}`)));
  for (let k = 0; k + 6 <= h.length; k += 6) {
    const id = 'd' + Array.from(h.slice(k, k + 6), b => (b % 36).toString(36)).join('');
    if (!taken.has(id)) return id;
  }
  for (;;) {
    const id = 'd' + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => (b % 36).toString(36)).join('');
    if (!taken.has(id)) return id;
  }
}
// The officers' notice of a player's request, in bot/donly's notes under their Discord id: { m: the message, h and t:
// the webhook it was posted with (an earlier officers' channel's, maybe), which is the only way to edit or delete it}.
// One Discord didn't let the bot delete is kept under "<id>~<message>" (its own key: none overwrites another) with n,
// the tries so far, and the daily check tries again (NOTE_TRIES in all).
const notePath = key => `notes.\`${key}\``;
const noteOf = (hook, m) => ({ m: String(m), h: hook.id, t: hook.token });
const NOTE_TRIES = 7;
const notesOf = (notes, did) => Object.keys(notes || {}).filter(k => k === did || k.startsWith(`${did}~`)); // one player's
const noteHook = n => (n && n.h && n.t ? { id: n.h, token: n.t } : null);
// The webhook that posted this message (one of the notices in notes), else the officers' channel's.
const hookFor = (notes, msg, ohook) => noteHook(Object.values(notes || {}).find(n => n && n.m === String(msg))) || ohook;
// The bot's writes, a few commits at a time: Firestore lets the rules of one commit read at most 20 documents, and a
// member document costs them up to 2, a sign-up 1 (the bot's own documents none). In order; returns how many commits.
const readsOf = w => { const p = w.del || w.path; return p.includes('/members/') ? 2 : p.includes('/signups/') ? 1 : 0; };
async function commitParts(bot, writes, t = null) {
  let part = [], reads = 0, n = 0;
  const send = async () => { if (t) t.n++; await bot.commit(part); n++; part = []; reads = 0; };
  for (const w of writes) {
    if (part.length && (reads + readsOf(w) > 18 || part.length >= 400)) await send();
    part.push(w); reads += readsOf(w);
  }
  if (part.length) await send();
  return n;
}
// Delete one officers' notice. false when Discord should be asked again later (a 404: already gone, or its webhook is).
async function dropNotice(env, n) {
  const hook = noteHook(n);
  if (!hook || !n.m) return true;
  const r = await dapi(env, 'DELETE', hookUrl(hook, n.m), undefined, false).catch(() => null);
  if (r && !r.ok && r.status !== 404) console.log('discord officers\' notice:', r.status);
  return !!r && (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 429));
}
// Delete these notices (keys of bot/donly's notes, from notes as read): the deleted ones go from notes; one Discord
// didn't let it delete is kept for another try (under "<id>~<message>"), NOTE_TRIES in all. A webhook no notice needs any
// more is deleted too (a webhook's messages can't be deleted without it, so it stays until then), except keep (the
// officers' channel's, while it's on); also: webhooks to delete as soon as nothing needs them. { data, paths } for
// bot/donly (set with mask: paths), used (requests, at most), n (notices tried) and kept (kept for another try).
async function dropNotes(env, notes, keys, keep = null, also = []) {
  const data = {}, paths = new Set(), out = new Set();
  let used = 0, kept = 0;
  for (const k of keys) {
    const n = notes[k];
    if (!n || out.has(k)) continue;
    used += 2; // (Discord may ask it to wait once)
    out.add(k); paths.add(notePath(k));
    if (await dropNotice(env, n)) continue;
    const tries = (Number(n.n) || 0) + 1;
    if (tries >= NOTE_TRIES) { console.log(`discord officers' notice: not deleted after ${tries} tries, given up`); continue; }
    const again = `${String(k).split('~')[0]}~${n.m}`;
    (data.notes = data.notes || {})[again] = { ...n, n: tries };
    paths.add(notePath(again)); kept++;
  }
  const need = new Set([...Object.entries(notes).filter(([k]) => !out.has(k)).map(([, n]) => n && n.h), ...Object.values(data.notes || {}).map(n => n.h)]);
  const hooks = new Map([...[...out].map(k => noteHook(notes[k])), ...also].filter(Boolean).map(h => [h.id, h]));
  for (const h of hooks.values()) {
    if (need.has(h.id) || (keep && keep.id === h.id)) continue;
    used += 2;
    await dapi(env, 'DELETE', hookUrl(h), undefined, false).catch(() => {});
  }
  return { data, paths: [...paths], used, n: out.size, kept };
}
// Typed names: [{ slug, n }] (each once, at most 5), and the ones that aren't a first and last name.
function namesOf(list) {
  const seen = new Set(), ok = [], bad = [];
  for (const raw of list.map(s => String(s == null ? '' : s).trim()).filter(Boolean)) {
    const p = charName(raw);
    if (!p) bad.push(clip(raw, 40));
    else if (!seen.has(p.slug)) { seen.add(p.slug); ok.push(p); }
  }
  return { ok: ok.slice(0, 5), bad: bad.slice(0, 5) };
}
// The claims of a site sign-in that firestore.rules look at, to act as that player.
function claimsOf(who) {
  const claims = {};
  if (typeof who.guild === 'string') claims.guild = who.guild;
  if (typeof who.bis === 'string') claims.bis = who.bis;
  if (typeof who.raid === 'boolean') claims.raid = who.raid;
  return claims;
}

// The "Sign up without BiSbound" button (dq) opens this form; sending it (dm) files the request.
const DQ_MODAL = { type: 9, data: { custom_id: 'dm', title: 'Sign up without BiSbound', components: [
  { type: 1, components: [{ type: 4, custom_id: 'main', label: 'Your character (first and last name)', style: 1, min_length: 3, max_length: 40, required: true, placeholder: 'Your character in the guild, as in the game: First Last' }] },
  { type: 1, components: [{ type: 4, custom_id: 'alts', label: 'Other characters you raid with', style: 1, max_length: 120, required: false, placeholder: 'First Last, First Last' }] },
] } };
// What a form sent: { custom_id: value }, from Labels (type 18) and from the older action rows alike.
function modalVals(i) {
  const vals = {};
  for (const row of (i.data && i.data.components) || []) {
    for (const x of (row && (row.components || (row.component ? [row.component] : []))) || []) if (x && x.custom_id) vals[x.custom_id] = String(x.value || '');
  }
  return vals;
}
// The request: their characters in the guild on Battle.net, a pending member document, and a notice in the officers'
// channel with Let in / Decline. Characters not in the guild aren't kept.
async function requestDiscord(env, i, user) {
  const did = String(user.id || '');
  if (!/^\d{5,25}$/.test(did)) return { content: 'BiSbound doesn\'t know this Discord account.' };
  const c = await botCtx(env, [`dlinks/${did}`, `members/discord-${did}`, 'bot/donly', 'bot/ohook']);
  const { bot, g, cfg, more: [link, m, donly, ohook] } = c;
  if (!cfg.on || !cfg.donly) return { content: 'Signing up from Discord without BiSbound is off.' };
  if (i.guild_id !== cfg.server) return { content: 'Ask in the guild\'s Discord server.' };
  if (link && !isDiscordUid(link.uid)) return { content: 'Your Discord account is linked to your BiSbound account already: the buttons work for you.' };
  const uid = `discord-${did}`, now = Date.now();
  if (m) {
    // asked before (if an officer removed only their link, it comes back)
    if (!link && m.via === 'discord' && m.status !== 'blocked') await bot.set(`${g}/dlinks/${did}`, { uid, kind: 'discord', name: m.name, dname: nameOf(user), at: now });
    return { content: m.status === 'pending' ? 'You asked already: an officer lets you in.' : m.status === 'member' ? 'You\'re in already: the buttons work for you.' : 'An officer hasn\'t let you in.' };
  }
  const vals = modalVals(i);
  const { ok: names, bad } = namesOf([vals.main, ...String(vals.alts || '').split(/[,;\n]+/)]);
  const badLine = bad.length ? `\nNot a first and last name: ${bad.map(b => `"${md(b)}"`).join(', ')}.` : '';
  if (!names.length) return { content: `Give your character's first and last name, as in the game.${badLine}` };
  let got;
  try {
    const bearer = await getToken(env);
    got = await Promise.all(names.map(p => findChar(env, bearer, p.slug)));
  } catch { return NO_BNET; }
  const found = got.filter(f => inGuildChar(env, f));
  const notIn = names.filter((p, k) => !inGuildChar(env, got[k])).map(p => p.n);
  if (!found.length) return { content: `None of these is in ${guildName(env)} on Battle.net: check the first and last name. Battle.net only sees a guild change after you log out of the game. Nothing was kept.${badLine}` };
  if (!(await bot.create(g, 'members', uid, { name: nameOf(user), status: 'pending', via: 'discord', ask: found.map(f => f.n), joinedAt: now }))) {
    return { content: 'You asked already: an officer lets you in.' };
  }
  // the notice of a request of theirs from before (declined, say) goes
  const notes = (donly && donly.notes) || {};
  const dropped = notes[did] ? await dropNotes(env, notes, [did], ohook) : { data: {}, paths: [] };
  let note = null;
  if (ohook) {
    const made = sec(Number((BigInt(did) >> 22n) + 1420070400000n)); // a Discord id carries when the account was made
    const joined = Date.parse((i.member && i.member.joined_at) || '');
    const r = await dapi(env, 'POST', `${hookUrl(ohook)}?wait=true`, {
      content: `**${md(nameOf(user))}** (<@${did}>) asks to sign up from Discord without BiSbound, as: `
        + found.map(f => `**${f.n}** (${clsName(f.c)})`).join(' · ')
        + `\nDiscord account made <t:${made}:D>${Number.isNaN(joined) ? '' : `, in this server since <t:${sec(joined)}:D>`}.`,
      components: [{ type: 1, components: [
        { type: 2, style: 3, label: 'Let in', custom_id: `va:${did}` },
        { type: 2, style: 4, label: 'Decline', custom_id: `vx:${did}` },
        { type: 2, style: 5, label: 'Manage on BiSbound', url: `${SITE}#guild/manage` },
      ] }],
      username: 'BiSbound', avatar_url: `${SITE}icon-192.png`, allowed_mentions: { parse: [] },
    }, false);
    const id = r.ok ? String((await r.json().catch(() => ({}))).id || '') : '';
    if (id) note = noteOf(ohook, id);
    else console.log('discord officers\' notice:', r.status);
  }
  // bot/donly: the guild's Battle.net link (for the roster check) and the notice (so it can be edited and deleted later)
  const href = guildHref(env, found[0]), dset = { ...dropped.data }, dmask = [...dropped.paths];
  if (href && ((donly || {}).ghref !== href || !(now - ((donly || {}).gat || 0) < DAY))) { Object.assign(dset, { ghref: href, gat: now }); dmask.push('ghref', 'gat'); }
  if (note) { dset.notes = { ...(dset.notes || {}), [did]: note }; if (!dmask.includes(notePath(did))) dmask.push(notePath(did)); }
  if (dmask.length) await bot.set(`${g}/bot/donly`, dset, { mask: dmask });
  await bot.set(`${g}/dlinks/${did}`, { uid, kind: 'discord', name: nameOf(user), dname: nameOf(user), at: now });
  return {
    content: `Asked the officers to let you in as ${found.map(f => `${f.n} (${clsName(f.c)})`).join(', ')}. You'll be able to sign up with the buttons once they do.`
      + (notIn.length ? `\nNot in ${guildName(env)} on Battle.net, so left out: ${notIn.join(', ')}.` : '') + badLine
      + '\nBiSbound keeps your Discord account and name, the characters you play and your sign-ups; the guild sees them on BiSbound and in these posts. Changed your mind? Type /bisbound.',
    components: [{ type: 1, components: [keepsButton()] }],
  };
}

// A sign-up button (or the character menu after it) for a Discord-only player: the bot writes it, as one of the
// characters an officer let them in with, while the roster check finds them.
async function signUpDiscord(env, c0, user, link, eid, status, choice) {
  const { bot, g, cfg } = c0;
  const uid = link.uid, now = Date.now();
  const [m0, ev, was, post] = await bot.getAll([`${g}/members/${uid}`, `${g}/events/${eid}`, `${g}/signups/${eid}_${uid}`, `${g}/dposts/${eid}`]);
  if (!cfg.donly) return { content: 'Signing up from Discord without BiSbound is off. Ask an officer.' };
  if (!m0 || m0.via !== 'discord') return linkAnswer(env, user, 'BiSbound has no request from you any more. Link your Discord account to your BiSbound account, or ask to sign up without one.', cfg);
  if (m0.status === 'pending') return { content: 'An officer hasn\'t let you in yet.' };
  if (m0.status !== 'member') return { content: 'An officer hasn\'t let you in.' };
  let m = m0;
  // no roster check for a day, or none of their characters on the roster: one now (at most once an hour)
  if (!(now - (m.chk || 0) < DAY) || (!(m.until > now) && !(now - (m.chk || 0) < 36e5))) {
    try {
      const r = await checkMembers(env, c0, [m], await bot.get(`${g}/bot/donly`), now);
      if (r.error) console.log('discord-only check:', r.error); else m = r.members[0] || m;
    } catch (e) { console.log('discord-only check failed:', noIds((e && e.message) || e)); }
  }
  if (!(m.until > now)) return { content: `None of your characters is in ${guildName(env)} on the guild roster right now (Battle.net only sees a guild change after you log out of the game). Ask an officer if that's wrong.` };
  if (!ev) return { content: 'This event isn\'t on the calendar any more.' };
  if (!ev.signup) return { content: `**${ev.title}** has no sign-ups.` };
  if (now >= closesAt(ev)) return { content: `Sign-ups for **${ev.title}** are closed.` };
  if (ev.raiders && !m.raid) return { content: 'This event is for Raiders only: none of your characters has Raider rank or higher on the guild roster.' };
  const options = discordOptions(m);
  if (!options.length) return { content: 'None of your characters is on the guild roster right now. Ask an officer.' };
  const find = v => { const [cid, spec] = String(v || '').split('|'); return options.find(([c, s]) => c.charId === cid && s === spec) || null; };
  let pick = null;
  if (choice) {
    pick = find(choice);
    if (!pick) return { content: 'You can\'t sign up with that character any more. Click the button again.' };
  } else pick = (was && find(`${was.charId}|${was.spec}`)) || find(link.last) || (options.length === 1 || status === 'no' ? options[0] : null);
  if (!pick) {
    return { content: `**${ev.title}** <t:${sec(ev.start)}:f>: which character${status === 'no' ? '' : ' do you bring'}?`, components: [charMenu(eid, status, options, 'Pick a character and spec')] };
  }
  const [c, spec] = pick;
  const sits = s => s !== 'no' && s !== 'maybe';
  if (!(was && was.status === status && was.charId === c.charId && was.spec === spec && was.name === m.name && was.char === c.name && was.raiders === !!ev.raiders)) {
    // the same document as signUp's (app.js saveSignup)
    const doc = {
      eid, uid, name: m.name, charId: c.charId, char: c.name, cls: c.cls, spec, role: roleOf(c.cls, spec),
      status, note: (was && was.note) || '', raiders: !!ev.raiders,
      pick: was && was.pick && sits(was.status) && sits(status) && was.charId === c.charId && was.spec === spec ? was.pick : '',
      at: was && was.at && (was.status === status || (SU_IN.includes(was.status) && SU_IN.includes(status))) ? was.at : Date.now(),
    };
    try { await bot.set(`${g}/signups/${eid}_${uid}`, doc); } catch (e) {
      if (e.status === 403) return { content: 'BiSbound didn\'t take it: sign-ups may have just closed.' };
      throw e;
    }
  }
  const last = `${c.charId}|${spec}`;
  if (link.last !== last) await bot.commit([{ path: `${g}/dlinks/${link.id}`, data: { last }, mask: ['last'], exists: true }]).catch(() => {}); // (not if it just went)
  return signedUp(env, c0, uid, eid, ev, post, status, c, spec, options, false);
}
// What a Discord-only player can sign up as: each character the roster has (their main first) with each spec of its
// class, as charMenu takes them: [{ charId, name, cls }, spec, spec] (the menu's value: cid|spec).
function discordOptions(m) {
  const gone = new Set(m.gone || []);
  return Object.entries(m.chars || {}).filter(([cid, x]) => !gone.has(cid) && x && CLASSES.includes(x.c))
    .sort(([, a], [, b]) => (b.n === m.name) - (a.n === m.name) || String(a.n).localeCompare(String(b.n)))
    .flatMap(([cid, x]) => Object.keys(SPEC_ICONS).filter(k => k.startsWith(`${x.c}-`)).map(k => k.slice(x.c.length + 1))
      .map(spec => [{ charId: cid, name: x.n, cls: x.c }, spec, spec]))
    .slice(0, 25);
}

// Let a Discord-only player in, or change their characters: for POST /discord/vouch (the site's Manage tab) and the Let
// in button in the officers' channel. officer: { uid, claims, name }. names: 1-5 (else the ones they asked with, or
// their characters now); main: their main, if found. The member document is written as the officer (firestore.rules
// check they are one), then the bot checks the roster for them right away. { found, missing, main } or { error }.
async function vouch(env, c, officer, did, names, main, { pre = null, note = '' } = {}) {
  const { bot, g } = c;
  const uid = `discord-${did}`, now = Date.now();
  const [m, link, donly, ohook] = pre || await bot.getAll([`${g}/members/${uid}`, `${g}/dlinks/${did}`, `${g}/bot/donly`, `${g}/bot/ohook`]);
  if (!m || m.via !== 'discord' || !['pending', 'member'].includes(m.status) || !link || link.uid !== uid) return { error: 'gone' };
  const old = m.chars || {};
  const { ok, bad } = namesOf(names && names.length ? names : m.status === 'pending' ? m.ask || [] : Object.values(old).map(x => x && x.n));
  const bearer = await getToken(env);
  const got = await Promise.all(ok.map(p => findChar(env, bearer, p.slug)));
  const missing = [...ok.filter((p, k) => !inGuildChar(env, got[k])).map(p => p.n), ...bad];
  const hits = got.filter((f, k) => inGuildChar(env, f) && got.findIndex(x => x && x.id === f.id) === k); // each character once
  if (!hits.length) return { error: 'roster', missing };
  // a character signs up for one Discord-only player only
  for (const o of await bot.query(g, 'members', [['via', '==', 'discord']])) {
    const dup = o.id !== uid && Object.values(o.chars || {}).find(x => x && hits.some(f => sameName(f.n, x.n)));
    if (dup) return { error: 'taken', name: dup.n };
  }
  const mp = charName(main);
  const first = (mp && hits.find(f => sameName(f.n, mp.n))) || hits[0];
  hits.sort((a, b) => (b === first) - (a === first));
  // a character let in before keeps its id (so its sign-ups still match); a new one gets one
  const chars = {}, ids = {}, taken = new Set(Object.keys(old));
  for (const f of hits) {
    const cid = Object.keys(old).find(k => old[k] && sameName(old[k].n, f.n)) || await cidOf(did, f.n, taken);
    taken.add(cid);
    chars[cid] = { n: f.n, c: f.c };
    ids[cid] = f.id;
  }
  // at: when they were let in (a change of characters later keeps it; by is who changed them last)
  const doc = { name: first.n, status: 'member', via: 'discord', joinedAt: m.joinedAt, chars, by: officer.uid, at: m.status === 'member' && m.at ? m.at : now, raid: false, until: 0, gone: [], chk: 0 };
  try { await (await firestore(env, officer.uid, officer.claims || {})).set(`${g}/members/${uid}`, doc); } catch (e) {
    if (e.status === 403) return { error: 'officer' };
    throw e;
  }
  const r = await checkMembers(env, c, [{ ...doc, id: uid }], donly, now, { ids: { [did]: ids }, href: guildHref(env, first) });
  if (r.error) console.log('discord-only check:', r.error);
  const rr = raiderRank(env);
  const found = hits.map(f => { const k = r.ranks && r.ranks.get(f.id); return { name: f.n, cls: f.c, raider: Number.isInteger(k) && k <= rr }; });
  // (only if the link is still there: they may have deleted their data just now)
  await bot.commit([{ path: `${g}/dlinks/${did}`, data: { name: first.n }, mask: ['name'], exists: true }]).catch(() => {});
  // the officers' notice says so (not when an officer changes the characters of someone let in before)
  const nn = ((donly || {}).notes || {})[did];
  const msg = note || (nn && nn.m);
  const hk = msg && hookFor((donly || {}).notes, msg, ohook);
  if (m.status === 'pending' && msg && hk) {
    const pr = await dapi(env, 'PATCH', hookUrl(hk, msg), {
      content: `**${md(link.dname || m.name)}** (<@${did}>): let in by **${md(officer.name || 'an officer')}** as ${found.map(x => `**${x.name}** (${clsName(x.cls)})`).join(' · ')}.`,
      components: [], allowed_mentions: { parse: [] },
    }, false);
    if (!pr.ok) console.log('discord officers\' notice:', pr.status);
  }
  return { found, missing, main: first.n };
}
// POST /discord/vouch's officer: the webmaster, or an officer or the guild leader by a sign-in at most 14 days old, and
// their member document. { uid, claims, name }, or null.
async function siteOfficer(env, c, who) {
  const fresh = Date.now() - (Number(who.auth_time) || 0) * 1000 <= LINK_MS;
  if (who.sub !== WEBMASTER && !(who.guild === guildName(env) && ['officer', 'owner'].includes(who.bis) && fresh)) return null;
  const m = await c.bot.get(`${c.g}/members/${who.sub}`);
  if (!m || !['officer', 'owner', 'webmaster'].includes(m.status)) return null;
  return { uid: who.sub, claims: claimsOf(who), name: m.name };
}
// POST /discord/vouch { did, names?, main? }, or { did, act, name? } after an officer declined, removed or blocked them
async function vouchFromSite(env, who, body) {
  const did = String(body.did || ''), names = body.names;
  if (body.act !== undefined) {
    if (!/^\d{5,25}$/.test(did) || !['declined', 'removed', 'blocked'].includes(body.act) || (body.name !== undefined && typeof body.name !== 'string')) return [400, { error: 'bad-request' }];
    const c = await botCtx(env);
    const officer = await siteOfficer(env, c, who);
    if (!officer) return [403, { error: 'officer' }];
    return goneFromSite(env, c, officer, did, body.act, String(body.name || ''));
  }
  if (!/^\d{5,25}$/.test(did) || (body.main !== undefined && typeof body.main !== 'string')
    || (names !== undefined && (!Array.isArray(names) || !names.length || names.length > 5 || !names.every(n => typeof n === 'string' && n.length <= 60)))) {
    return [400, { error: 'bad-request' }];
  }
  const c = await botCtx(env);
  const officer = await siteOfficer(env, c, who);
  if (!officer) return [403, { error: 'officer' }];
  const r = await vouch(env, c, officer, did, names, body.main);
  if (r.error === 'gone') return [404, { error: 'gone' }];
  if (r.error === 'roster') return [404, { error: 'roster', missing: r.missing }];
  if (r.error === 'taken') return [409, { error: 'taken', name: r.name }];
  if (r.error === 'officer') return [403, { error: 'officer' }];
  return [200, { ok: true, found: r.found, missing: r.missing, main: r.main }];
}
// An officer declined, removed or blocked a Discord-only player on the site: the officers' notice says so (the daily
// check deletes it later, a blocked player's when they delete their data), and a declined or removed player's Blizzard
// ids go now. 409 state when the member document doesn't match (still there; not blocked).
async function goneFromSite(env, c, officer, did, act, name) {
  const { bot, g } = c;
  const [m, donly, ohook] = await bot.getAll([`${g}/members/discord-${did}`, `${g}/bot/donly`, `${g}/bot/ohook`]);
  if (act === 'blocked' ? !(m && m.via === 'discord' && m.status === 'blocked') : !!m) return [409, { error: 'state' }];
  if (act !== 'blocked' && donly && donly.rid && donly.rid[did]) await bot.set(`${g}/bot/donly`, {}, { mask: [ridPath(did)] });
  const n = ((donly || {}).notes || {})[did];
  const hk = n && n.m && hookFor(donly.notes, n.m, ohook);
  if (hk) {
    const who = `**${md(clip(String((m && m.name) || name || 'Someone'), 40))}** (<@${did}>)`;
    const r = await dapi(env, 'PATCH', hookUrl(hk, n.m), { content: `${who}: ${act} by **${md(officer.name || 'an officer')}** on BiSbound.`, components: [], allowed_mentions: { parse: [] } }, false);
    if (!r.ok) console.log('discord officers\' notice:', r.status);
  }
  return [200, { ok: true }];
}
// Let in (va) / Decline (vx) on the officers' notice. Only for an officer who linked their Discord account to BiSbound
// and signed in there within 14 days. The answer only they see; when it acted, the notice says so for everyone.
async function officerAct(env, i, user, did, approve) {
  const c = await botCtx(env, [`dlinks/${user.id}`, `members/discord-${did}`, `dlinks/${did}`, 'bot/donly', 'bot/ohook']);
  const { bot, g, cfg, more: [ol, m, link, donly, ohook] } = c;
  const no = { content: 'Only an officer who linked their Discord account to BiSbound (and signed in there within 14 days) can do this.' };
  if (!cfg.server || i.guild_id !== cfg.server || !ol || !String(ol.uid).startsWith('bnet-') || !(Date.now() - (ol.seen || 0) <= LINK_MS)
    || !(ol.uid === WEBMASTER || ['officer', 'owner'].includes((ol.claims || {}).bis))) return no;
  const om = await bot.get(`${g}/members/${ol.uid}`);
  if (!om || !['officer', 'owner', 'webmaster'].includes(om.status)) return no;
  const officer = { uid: ol.uid, claims: ol.claims || {}, name: om.name };
  const msg = i.message && i.message.id;
  const who = `**${md((link && link.dname) || (m && m.name) || 'Someone')}** (<@${did}>)`;
  const hk = msg && hookFor((donly || {}).notes, msg, ohook);
  const notice = async text => {
    if (!hk || !msg) return;
    const r = await dapi(env, 'PATCH', hookUrl(hk, msg), { content: `${who}: ${text}`, components: [], allowed_mentions: { parse: [] } }, false);
    if (!r.ok) console.log('discord officers\' notice:', r.status);
  };
  const gone = 'This request is gone (declined, or they withdrew it).';
  const notOfficer = { content: 'BiSbound didn\'t take you as an officer: sign in on BiSbound again, then click again.' };
  if (!m || m.via !== 'discord') { await notice(gone.charAt(0).toLowerCase() + gone.slice(1)); return { content: gone }; }
  if (m.status === 'member') { await notice('already let in.'); return { content: approve ? 'Already let in.' : 'They\'re in already: remove them on BiSbound (Guild → Manage).' }; }
  if (m.status === 'blocked') { await notice('blocked by an officer on BiSbound.'); return { content: 'An officer blocked them on BiSbound.' }; }
  if (approve) {
    // still asking, but their Discord link was removed: sending the form again brings it back
    if (!link || link.uid !== `discord-${did}`) return { content: 'Their Discord link to BiSbound is gone: ask them to click "Sign up without BiSbound" and send the form again.' };
    const r = await vouch(env, c, officer, did, null, null, { pre: [m, link, donly, ohook], note: msg });
    if (r.error === 'gone') { await notice(gone.charAt(0).toLowerCase() + gone.slice(1)); return { content: gone }; }
    if (r.error === 'roster') return { content: `None of their characters is in ${guildName(env)} on Battle.net right now (${r.missing.join(', ')}). Let them in with other characters on BiSbound (Guild → Manage).` };
    if (r.error === 'taken') return { content: `${r.name} already signs up through Discord for someone else. Let them in with other characters on BiSbound (Guild → Manage).` };
    if (r.error) return notOfficer;
    return { content: `Let in as ${r.found.map(x => `**${x.name}** (${clsName(x.cls)}${x.raider ? ', Raider rank on the roster' : ''})`).join(' · ')}.`
      + (r.missing.length ? ` Not in ${guildName(env)} on Battle.net, so left out: ${r.missing.join(', ')}.` : '') };
  }
  // Decline: their request goes (as the officer), and their link and ids (as the bot)
  try { await (await firestore(env, officer.uid, officer.claims)).del(`${g}/members/discord-${did}`); } catch (e) {
    if (e.status === 403) return notOfficer;
    throw e;
  }
  if (link && link.uid === `discord-${did}`) await bot.del(`${g}/dlinks/${did}`);
  if (donly && donly.rid && donly.rid[did]) await bot.set(`${g}/bot/donly`, {}, { mask: [ridPath(did)] });
  await notice(`declined by **${md(officer.name || 'an officer')}**.`);
  return { content: 'Declined: their request is deleted.' };
}

// The roster check: which of their characters the guild roster on Battle.net has (by the Blizzard ids in bot/donly).
// raid: one of them has Raider rank or higher; until: signing up works until then (14 days on), 0 when none is on it;
// gone: the ones it doesn't have; chk: when. One commit, with only those four fields, for whoever changed (or wasn't
// checked for 20 hours). bot/donly: f (last found) of each id; an id not found for 28 days is deleted, and with all (the
// daily check, which has every Discord-only member document) so is the entry of anyone who isn't there any more.
// ids ({ did: { cid: Blizzard id } }) and href (the guild's link) are what was just found. When the roster can't be
// read nothing else changes, and error says so. { checked, off, used (requests, at most), ranks, members, error }.
async function checkMembers(env, c, members, donly, now, opts = {}) {
  const t = { n: 0 }; // the requests it used, at most (the round's budget), also when it throws
  try { return await checkRun(env, c, members, donly, now, opts, t); } catch (e) {
    if (e && typeof e === 'object') e.used = t.n + 1;
    throw e;
  }
}
async function checkRun(env, c, members, donly, now, { all = false, ids = {}, href = null, roster: look = true, ohook = null }, t) {
  const { bot, g } = c;
  const was = (donly && donly.rid) || {};
  const rid = JSON.parse(JSON.stringify(was));
  for (const [did, x] of Object.entries(ids)) rid[did] = Object.fromEntries(Object.entries(x).map(([cid, id]) => [cid, { id, f: now }]));
  const ghref0 = (donly && donly.ghref) || null, gat0 = (donly && donly.gat) || 0;
  let ghref = href || ghref0, gat = href ? now : gat0;
  const list = members.filter(m => m && m.via === 'discord' && m.status === 'member' && isDiscordUid(m.id));
  let roster = null, error = null, turn = null;
  if (list.length && look) {
    let bearer = null;
    try {
      t.n++;
      bearer = await getToken(env);
      const read = h => { if (!rosterFresh(h)) t.n += 3; return rosterByHref(env, bearer, h); };
      if (ghref && now - gat <= GHREF_MS) roster = await read(ghref);
      // not read (or not confirmed for 25 days): the guild again, from the main of a player the roster had last time
      for (const m of [...list].sort((a, b) => (b.until || 0) - (a.until || 0)).slice(0, roster ? 0 : 2)) {
        t.n++;
        const f = await findChar(env, bearer, m.name);
        const h = inGuildChar(env, f) && guildHref(env, f);
        if (!h) continue;
        ghref = h; gat = now;
        roster = await read(h);
        break;
      }
      if (!roster) error = 'the guild roster on Battle.net can\'t be read';
    } catch (e) { error = noIds((e && e.message) || e); roster = null; }
    // a character whose Blizzard id was deleted (28 days without finding it on the roster, or with the check off) is
    // looked up by name again, and counts once the roster has it. Signing up: all of that player's (5 at most). The daily
    // check: 6 names at most, one per player, from two groups in turn: the players it finds none of (up to 4 names, so
    // those who left the guild without being removed can't hold up the rest) and those missing only some characters.
    // Within a group each run takes the next players (all come up within a few days), and each time a player comes up
    // it takes their next character (their main first). bot/donly's turn counts the runs.
    if (roster) {
      const on = new Set(roster.map(x => x.id)), runs = Number((donly && donly.turn) || 0);
      const missing = m => Object.entries(m.chars || {}).filter(([cid, x]) => x && x.n && !(rid[m.id.slice(8)] || {})[cid])
        .sort(([, a], [, b]) => (b.n === m.name) - (a.n === m.name) || String(a.n).localeCompare(String(b.n)));
      // k of the group, the next in turn: the a-th visit overall is player a % L on their round a / L (their character)
      const next = (grp, k) => Array.from({ length: Math.min(k, grp.length) }, (_, j) => {
        const a = runs * k + j, [m, x] = grp[a % grp.length], [cid, c] = x[Math.floor(a / grp.length) % x.length];
        return [m.id.slice(8), cid, c.n];
      });
      let want;
      if (!all) want = list.flatMap(m => missing(m).slice(0, 5).map(([cid, x]) => [m.id.slice(8), cid, x.n]));
      else {
        const ps = list.map(m => [m, missing(m)]).filter(([, x]) => x.length);
        const none = ([m]) => !Object.values(rid[m.id.slice(8)] || {}).some(x => x && on.has(x.id));
        const A = ps.filter(none), B = ps.filter(p => !none(p));
        const ka = Math.min(A.length, B.length ? 4 : 6), kb = Math.min(B.length, 6 - ka);
        want = [...next(A, ka), ...next(B, kb)];
      }
      if (all && want.length) turn = runs + 1;
      for (const [did, cid, n] of want) {
        t.n++;
        let f;
        try { f = await findChar(env, bearer, n); } catch { break; } // Battle.net doesn't answer: next time
        if (inGuildChar(env, f) && on.has(f.id)) rid[did] = { ...(rid[did] || {}), [cid]: { id: f.id, f: now } };
      }
    }
  }
  const ranks = roster ? new Map(roster.map(x => [x.id, x.rank])) : null;
  const rr = raiderRank(env), writes = [], out = [];
  let off = 0;
  const MASK = ['raid', 'until', 'gone', 'chk'];
  // what an earlier check found (from Battle.net) goes when the player is blocked, and once it's 25 days old when there's
  // no check (signing up without BiSbound is off, or Battle.net doesn't answer): Blizzard's 30 days
  for (const m of members.filter(m => m && m.via === 'discord' && m.status === 'blocked' && isDiscordUid(m.id))) {
    if (m.raid || (m.gone || []).length || m.until) writes.push({ path: `${g}/members/${m.id}`, data: { raid: false, until: 0, gone: [], chk: 0 }, mask: MASK, exists: true });
  }
  for (const m of list) {
    if (!ranks) {
      if (!(now - (m.chk || 0) < GHREF_MS) && (m.raid || (m.gone || []).length || m.until)) {
        writes.push({ path: `${g}/members/${m.id}`, data: { raid: false, until: 0, gone: [], chk: 0 }, mask: MASK, exists: true });
        out.push({ ...m, raid: false, until: 0, gone: [], chk: 0 });
      } else out.push(m);
      continue;
    }
    const did = m.id.slice(8), mine = rid[did] || {}, cids = Object.keys(m.chars || {}).sort();
    const found = cids.filter(cid => mine[cid] && ranks.has(mine[cid].id));
    const raid = found.some(cid => { const r = ranks.get(mine[cid].id); return Number.isInteger(r) && r <= rr; });
    const until = found.length ? now + DONLY_MS : 0;
    const gone = cids.filter(cid => !found.includes(cid));
    if (!found.length) off++;
    rid[did] = Object.fromEntries(cids.filter(cid => mine[cid]).map(cid => [cid, { id: mine[cid].id, f: found.includes(cid) ? now : mine[cid].f }]));
    // (one player's check, when they sign up or are let in: always, so it runs at most once an hour for them)
    if (!all || m.raid !== raid || canon([...(m.gone || [])].sort()) !== canon(gone) || (m.until > now) !== (until > 0) || !(now - (m.chk || 0) < 20 * 36e5)) {
      writes.push({ path: `${g}/members/${m.id}`, data: { raid, until, gone, chk: now }, mask: MASK, exists: true });
    }
    out.push({ ...m, raid, until, gone, chk: now });
  }
  // Blizzard's 30 days: ids not found for 28 days go, and (daily) the entries of players who aren't there any more; the
  // guild's link too when nothing confirmed it for 28 days
  const here = new Set(members.filter(m => m && isDiscordUid(m.id)).map(m => m.id.slice(8)));
  for (const did of Object.keys(rid)) {
    const e = rid[did] && typeof rid[did] === 'object' ? rid[did] : {};
    for (const [cid, x] of Object.entries(e)) if (!(x && now - (Number(x.f) || 0) <= RID_MS)) delete e[cid];
    if ((all && !here.has(did)) || !Object.keys(e).length) delete rid[did];
  }
  if (ghref && !(now - gat <= RID_MS)) { ghref = null; gat = 0; }
  // bot/donly: only the entries that changed (so one player's request never overwrites another's)
  const changed = [...new Set([...Object.keys(was), ...Object.keys(rid)])].filter(d => canon(was[d]) !== canon(rid[d]));
  const keep = changed.filter(d => rid[d]);
  const data = keep.length ? { rid: Object.fromEntries(keep.map(d => [d, rid[d]])) } : {};
  const paths = changed.map(ridPath);
  if (ghref !== ghref0 || gat !== gat0) { if (ghref) Object.assign(data, { ghref, gat }); paths.push('ghref', 'gat'); } // (none: both deleted)
  if (turn !== null) { data.turn = turn; paths.push('turn'); }
  // (daily) the officers' notices of players who aren't there any more (declined, removed), and those Discord didn't let
  // it delete before; with signing up without BiSbound off, every notice (and the webhooks once none needs them). 5 a day.
  if (all) {
    const notes = (donly && donly.notes) || {};
    // (new ones first, then those tried the fewest times)
    const keys = Object.keys(notes).filter(k => !look || !here.has(k))
      .sort((a, b) => (Number((notes[a] || {}).n) || 0) - (Number((notes[b] || {}).n) || 0)).slice(0, 5);
    if (keys.length) {
      const d = await dropNotes(env, notes, keys, look ? ohook : null);
      t.n += d.used;
      if (d.data.notes) data.notes = d.data.notes;
      paths.push(...d.paths);
    }
  }
  // first (so a refused member write never keeps Blizzard ids past their 28 days), then the member documents
  if (paths.length) { t.n++; await bot.set(`${g}/bot/donly`, data, { mask: paths }); }
  if (writes.length) await commitParts(bot, writes, t);
  return { checked: ranks ? list.length : 0, off, used: t.n, ranks, members: out, error };
}
// The daily roster check (04:45 UTC): every Discord-only player. With signing up without BiSbound off (look false) it
// asks Battle.net nothing, and only deletes what Blizzard's 30 days ask.
async function dailyCheck(env, c, donly, ohook, now, look = true) {
  let members;
  try { members = await c.bot.query(c.g, 'members', [['via', '==', 'discord']]); } catch (e) { if (e && typeof e === 'object') e.used = 1; throw e; }
  try {
    const r = await checkMembers(env, c, members, donly, now, { all: true, roster: look, ohook });
    return { ...r, used: r.used + 1 };
  } catch (e) { if (e && typeof e === 'object') e.used = (e.used || CHECK_MAX) + 1; throw e; }
}

// "Delete my data" (/bisbound) for a Discord-only player: their sign-ups, their member document (an officer's block
// stays) and link in one commit, then the Blizzard ids of their characters. Their events' posts are redrawn by the next
// round (dirty).
async function forget(env, user) {
  const did = String(user.id || '');
  const c = await botCtx(env, [`dlinks/${did}`, `members/discord-${did}`, 'bot/donly', 'bot/ohook']);
  const { bot, g, more: [link, dm, donly, ohook] } = c;
  if (link && !isDiscordUid(link.uid)) return { content: 'Your Discord account is linked to your BiSbound account: unlink it or delete your data under Settings on BiSbound.' };
  const m = dm && dm.via === 'discord' ? dm : null;
  if (!link && !m) return { content: 'BiSbound has nothing from this Discord account.' };
  const uid = `discord-${did}`, now = Date.now();
  const [sus, posts] = await Promise.all([bot.query(g, 'signups', [['uid', '==', uid]]), bot.query(g, 'dposts', [['start', '>=', now - DAY]])]);
  const mine = new Set(sus.map(s => s.eid));
  const writes = [
    ...sus.map(s => ({ del: `${g}/signups/${s.id}` })),
    // last: if a part fails, the link is still there to try again
    ...posts.filter(p => mine.has(p.id) && p.msg && !p.gone).map(p => ({ path: `${g}/dposts/${p.id}`, data: { dirty: true }, mask: ['dirty'], exists: true })),
    ...(m && m.status !== 'blocked' ? [{ del: `${g}/members/${uid}` }] : []),
    ...(link ? [{ del: `${g}/dlinks/${did}` }] : []),
  ];
  await commitParts(bot, writes);
  await forgetBotData(env, c, did, donly, ohook);
  return { content: m && m.status === 'blocked'
    ? `Done: BiSbound deleted your sign-ups and Discord link. An officer's block stays, with ${m.chars && Object.keys(m.chars).length ? 'the name and characters you were let in with' : 'your Discord name and the characters you asked with'}, until an officer lifts it.`
    : 'Done: BiSbound deleted your sign-ups, characters and Discord link.' };
}
// The rest of a Discord-only player's data, which only the bot keeps: the Blizzard ids of their characters, and the
// officers' notice of their request.
async function forgetBotData(env, c, did, donly, ohook) {
  const notes = (donly && donly.notes) || {};
  const d = await dropNotes(env, notes, notesOf(notes, did), ohook);
  const mask = [...(donly && donly.rid && donly.rid[did] ? [ridPath(did)] : []), ...d.paths];
  if (mask.length) await c.bot.set(`${c.g}/bot/donly`, d.data, { mask });
}

// ── Events from Discord ──
// /bisbound-event create, edit and delete: officers, the guild leader and the webmaster plan the calendar from Discord.
// The rank is checked as for Let in (discordOfficer). Each change shows first in a private preview (its draft is the
// bot's, below); the event and what goes with it are then written as the officer, so firestore.rules check it as on
// the site, and the bot posts or updates the post itself (only it writes dposts). Dates and times are EU realm time
// (Europe/Paris). A run counts its requests in run.left (from EV_RUN, under Cloudflare's 50; a Discord call counts 2,
// as dapi may ask again once) and leaves what's optional (posts, fixes) for later when they run out.
// keep these the same as data.js: RAIDS (name and size), DUNGEONS (the INSTANCES of kind dungeon)
const RAIDS = [{ name: 'Hyjal Summit', size: 20 }, { name: 'Barrow Deeps', size: 10 }, { name: "Onyxia's Lair", size: 40 }];
const DUNGEONS = ['Lower Blackrock Spire', 'Upper Blackrock Spire', 'Blackrock Depths', 'Stratholme', 'Scholomance', 'Dire Maul North', 'Dire Maul East', 'Dire Maul West', 'Dire Maul', 'Blackmaw Hold', "The Shaper's Terrace"];
// keep these the same as app.js (renderEventForm's lists, CLOSE_OPTS, closeLabel, clampInt, srOf, hrOf, normRaid, raidOf)
const DURS = [60, 90, 120, 150, 180, 210, 240, 300, 360];
const SIZES = [0, 5, 10, 20, 25, 40];
const CLOSE_OPTS = [0, 1, 2, 4, 12, 24, 48];
const REPEATS = [1, 2, 3, 4, 6, 8, 12];
const closeLabel = h => (!h ? 'at the start' : h < 24 ? `${h} hour${h > 1 ? 's' : ''} before` : `${h / 24} day${h > 24 ? 's' : ''} before`);
const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, parseInt(v, 10) || 0));
const srOf = e => (Number.isInteger(e.sr) ? e.sr : e.type === 'raid' ? 2 : 0);
const hrOf = e => (Array.isArray(e.hr) ? e.hr.filter(Number.isInteger) : []);
const normRaid = s => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\bthe\s+/g, '').replace(/\s+/g, ' ').trim();
const raidOf = e => RAIDS.find(r => normRaid(e.title).includes(normRaid(r.name))) || null; // (its Soft reserve tab's loot)
const raidNamed = title => RAIDS.find(r => r.name.toLowerCase() === String(title).trim().toLowerCase()) || null; // (fills in the size)
const DRAFT_MS = 36e5;   // a preview works this long (Change renews it)
const EV_RUN = 40;       // the requests one /bisbound-event run may make
const EV_KEYS = ['title', 'type', 'start', 'dur', 'notes', 'signup', 'size', 'tanks', 'healers', 'close', 'sr', 'raiders'];
const upFirst = t => t.charAt(0).toUpperCase() + t.slice(1);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const chan = hook => `<#${hook.channel}>`;
const didOf = user => (/^\d{5,25}$/.test(String((user && user.id) || '')) ? String(user.id) : null);
const NO_DID = { content: 'BiSbound doesn\'t know this Discord account.' };
const NO_OFFICER = { content: 'BiSbound didn\'t take you as an officer: sign in on BiSbound again, then try again.' };
const STALE = { followup: true, content: 'This preview was used, or replaced by a newer one. Run /bisbound-event again.' };
const openButton = eid => ({ type: 2, style: 5, label: 'Open on BiSbound', url: evUrl(eid) });

// The command, for register(). Its choices are the event form's. Manage Events only hides it from the others in
// Discord's list (admins can show it to an officer role under Server Settings → Integrations): BiSbound checks the rank.
function eventCmd() {
  const durName = m => (m === 60 ? '1 hour' : `${m % 60 ? (m / 60).toFixed(1) : m / 60} hours`);
  const choices = {
    type: Object.entries(EV_TYPES).map(([value, [name]]) => ({ name, value })),
    length: DURS.map(value => ({ name: durName(value), value })),
    repeat: REPEATS.map(value => ({ name: value === 1 ? 'Just once' : `Weekly, ${value} times`, value })),
    size: SIZES.map(value => ({ name: value ? `${value} players` : 'No limit', value })),
    close: CLOSE_OPTS.map(value => ({ name: upFirst(closeLabel(value)), value })),
    sr: [0, 1, 2, 3].map(value => ({ name: value ? `${value} per player` : 'Off', value })),
  };
  // [name, option type, limits, create's description, edit's (none: not in edit)]
  const fields = [
    ['title', 3, { min_length: 1, max_length: 60, autocomplete: true }, 'Its name, e.g. Onyxia\'s Lair (a raid\'s name also sets the group size)', 'New name, e.g. Onyxia\'s Lair'],
    ['date', 3, { max_length: 30, autocomplete: true }, 'The day, EU realm time (Paris): 2026-12-23, 23/12, fri or tomorrow', 'New day, EU realm time (Paris): 2026-12-23, 23/12 or fri'],
    ['time', 3, { max_length: 10, autocomplete: true }, 'Start, EU realm time (Paris), e.g. 20:00 (the default)', 'New start, EU realm time (Paris), e.g. 21:00'],
    ['type', 3, { choices: choices.type }, 'Default: Raid', 'What kind of event'],
    ['length', 4, { choices: choices.length }, 'How long (default 3 hours)', 'How long'],
    ['repeat', 4, { choices: choices.repeat }, 'Weekly, same day and time (default just once)', null],
    ['notes', 3, { max_length: 1000 }, 'Where to meet, what to bring, loot rules (Change on the preview: more lines)', 'Where to meet, what to bring, loot rules'],
    ['signups', 5, {}, 'Members sign up for it (default True)', 'Members sign up for it'],
    ['raiders', 5, {}, 'Raiders only: only Raiders and officers see it and sign up (default False)', 'Raiders only: only Raiders and officers see it and sign up'],
    ['size', 4, { choices: choices.size }, 'Group size (default: the raid\'s size, else no limit)', 'Group size'],
    ['close', 4, { choices: choices.close }, 'When sign-ups close (default at the start)', 'When sign-ups close'],
    ['tanks', 4, { min_value: 0, max_value: 20 }, 'Tank spots (default 0: no limit)', 'Tank spots, 0 for no limit'],
    ['healers', 4, { min_value: 0, max_value: 20 }, 'Healer spots (default 0: no limit)', 'Healer spots, 0 for no limit'],
    ['soft-reserves', 4, { choices: choices.sr }, 'Soft reserves per player (default 2)', 'Soft reserves per player'],
  ];
  const event = { type: 3, name: 'event', description: 'The event: type part of its name or date', required: true, max_length: 100, autocomplete: true };
  return {
    name: CMD_EVENT, type: 1, contexts: [0], integration_types: [0],
    description: 'Officers: add, change or cancel events on the BiSbound calendar',
    default_member_permissions: '8589934592', // Manage Events (1 << 33). It only hides the command; BiSbound checks the rank.
    options: [
      { type: 1, name: 'create', description: 'Add an event: you see a private preview first',
        options: fields.map(([name, type, limits, description], k) => ({ type, name, description, ...(k < 2 ? { required: true } : {}), ...limits })) },
      { type: 1, name: 'edit', description: 'Change an event: you see a private preview first. What you leave out stays.',
        options: [event, ...fields.filter(f => f[4]).map(([name, type, limits, , desc]) => ({ type, name, description: `${desc} (leave out: unchanged)`, ...limits }))] },
      { type: 1, name: 'delete', description: 'Cancel an event, with its sign-ups, soft reserves and raid groups (asks first)', options: [event] },
    ],
  };
}

// ── realm time ──
const PARIS = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const pad2 = n => String(n).padStart(2, '0');
const ymdOf = p => `${p.y}-${pad2(p.mo)}-${pad2(p.d)}`;
const hmOf = p => `${pad2(p.h)}:${pad2(p.mi)}`;
const weekdayOf = (y, mo, d) => new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
const dayAfter = (p, n) => { const x = new Date(Date.UTC(p.y, p.mo - 1, p.d + n)); return { y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate() }; };
// 'Wed 23 Dec 2026' (without the year: 'Wed 23 Dec')
const dayName = (p, year = true) => `${upFirst(WEEKDAYS[weekdayOf(p.y, p.mo, p.d)].slice(0, 3))} ${p.d} ${upFirst(MONTHS[p.mo - 1].slice(0, 3))}${year ? ` ${p.y}` : ''}`;
// A moment in realm time: { y, mo, d, h, mi }
function parisParts(ms) {
  const p = Object.fromEntries(PARIS.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute) };
}
// Realm time to a moment: the wall clock less realm time's offset from UTC, worked out twice (the second time at the
// first guess, which gets summer time right), then checked back. null for a time that doesn't exist (the hour the
// clocks skip in March); of the hour that comes twice in October, the second (winter time).
function parisMs(y, mo, d, h, mi) {
  const off = t => { const p = parisParts(t); return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(t / 6e4) * 6e4; };
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let t = wall - off(wall);
  t = wall - off(t);
  const p = parisParts(t);
  return p.y === y && p.mo === mo && p.d === d && p.h === h && p.mi === mi ? t : null;
}
const gapText = (p, t) => `${hmOf(t)} doesn't exist on ${dayName(p).slice(4)} in realm time (the clocks go forward).`;
// A typed day: { y, mo, d }, { bad: why } (its weekday is another), or null. 2026-12-23; 23/12, 23-12 or 23.12 (the day
// first), also with /26 or /2026; 23 Dec, Dec 23rd, Wed 23 December 2026; today, tonight, tomorrow; a weekday (fri,
// this friday, next friday: the first one from today on; next friday on a Friday: a week on). Without a year: this
// year's, or next year's once it's past.
function parseDate(raw, now = Date.now()) {
  const s = String(raw == null ? '' : raw).toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  if (!s) return null;
  const t = parisParts(now);
  const dated = (y, mo, d) => { const x = new Date(Date.UTC(y, mo - 1, d)); return y >= 2000 && y <= 2100 && x.getUTCMonth() === mo - 1 && x.getUTCDate() === d ? { y, mo, d } : null; };
  const noYear = (mo, d) => dated(mo < t.mo || (mo === t.mo && d < t.d) ? t.y + 1 : t.y, mo, d);
  const wdOf = w => (w.length >= 3 ? WEEKDAYS.findIndex(x => x.startsWith(w)) : -1);
  const monOf = w => (w.length >= 3 ? MONTHS.findIndex(x => x.startsWith(w)) : -1);
  const num = w => { const x = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(w); return x ? Number(x[1]) : null; };
  const plain = str => {
    let m;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(str))) return dated(Number(m[1]), Number(m[2]), Number(m[3]));
    if ((m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(str))) {
      return m[3] ? dated(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[2]), Number(m[1])) : noYear(Number(m[2]), Number(m[1]));
    }
    const w = str.split(' ').filter(x => x !== 'of' && x !== 'the');
    if (w.length < 2 || w.length > 3) return null;
    let d = null, mo = -1;
    if (num(w[0]) !== null && monOf(w[1]) >= 0) { d = num(w[0]); mo = monOf(w[1]) + 1; }
    else if (monOf(w[0]) >= 0 && num(w[1]) !== null) { mo = monOf(w[0]) + 1; d = num(w[1]); }
    if (d === null) return null;
    if (w.length === 3) return /^\d{4}$/.test(w[2]) ? dated(Number(w[2]), mo, d) : null;
    return noYear(mo, d);
  };
  if (s === 'today' || s === 'tonight') return dayAfter(t, 0);
  if (s === 'tomorrow') return dayAfter(t, 1);
  const words = s.split(' ');
  const alone = words.filter(w => w !== 'next' && w !== 'this');
  if (alone.length === 1 && wdOf(alone[0]) >= 0) {
    const diff = (wdOf(alone[0]) - weekdayOf(t.y, t.mo, t.d) + 7) % 7;
    return dayAfter(t, diff || (words.includes('next') ? 7 : 0));
  }
  // a weekday, then the date: they must agree
  if (words.length > 1 && wdOf(words[0]) >= 0) {
    const p = plain(words.slice(1).join(' '));
    if (!p) return null;
    const wd = weekdayOf(p.y, p.mo, p.d);
    return wd === wdOf(words[0]) ? p : { bad: `${dayName(p).slice(4)} is a ${upFirst(WEEKDAYS[wd])}.` };
  }
  return plain(s);
}
// A typed time: { h, mi }, or null. 20:00, 20.30, 20h30, 20h, 2030, 20, 8pm, 8:30 pm, noon, midnight.
function parseTime(raw) {
  const s = String(raw == null ? '' : raw).toLowerCase().replace(/\s+/g, '').replace(/([ap])\.?m\.?$/, '$1m');
  if (s === 'noon') return { h: 12, mi: 0 };
  if (s === 'midnight') return { h: 0, mi: 0 };
  const m = /^(\d{1,2})(?:[:.h](\d{2}))?h?(am|pm)?$/.exec(s) || /^(\d{1,2})(\d{2})(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = m[2] ? Number(m[2]) : 0;
  if (mi > 59) return null;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3] === 'pm' ? 12 : 0); } else if (h > 23) return null;
  return { h, mi };
}
// Each week's start of a weekly series: the same realm time each week, also across summer time (as the site's
// new Date(y, mo - 1, d + 7k, h, mi) does in the officer's own time). { starts }, or { bad } for a week whose time
// doesn't exist.
function weekStarts(start, n) {
  const p = parisParts(start), starts = [start];
  for (let k = 1; k < n; k++) {
    const day = dayAfter(p, 7 * k), t = parisMs(day.y, day.mo, day.d, p.h, p.mi);
    if (t === null) return { bad: gapText(day, p) };
    starts.push(t);
  }
  return { starts };
}
const dateBad = s => `Couldn't read the date "${md(clip(String(s == null ? '' : s), 40))}": try 2026-12-23, 23/12 or fri.`;
const timeBad = s => `Couldn't read the time "${md(clip(String(s == null ? '' : s), 20))}": try 20:00, 20.30 or 8pm.`;

// ── the event ──
// An event as the site's form shows it (and saves it): its fields, each within the form's limits.
function evNorm(e) {
  const sr = srOf(e);
  return {
    title: String(e.title || '').trim().slice(0, 60), type: EV_TYPES[e.type] ? e.type : 'other', start: Number(e.start) || 0,
    dur: clampInt(e.dur, 15, 1440) || 180, notes: String(e.notes || '').trim().slice(0, 1000), signup: !!e.signup,
    size: clampInt(e.size, 0, 100), tanks: clampInt(e.tanks, 0, 20), healers: clampInt(e.healers, 0, 20),
    close: CLOSE_OPTS.includes(Number(e.close)) ? Number(e.close) : 0, sr: [0, 1, 2, 3].includes(sr) ? sr : 0, raiders: e.raiders === true,
  };
}
// The event the options describe: a new one with the site's defaults (create: a raid at 20:00 for 3 hours, sign-ups on,
// 2 soft reserves), or old with the options given on top (edit, and a preview's Change). A raid's name fills in its size
// when none is given (old: only while its size is no limit, or was filled in that way: auto), as the site's form does.
// weeks: how many weeks (create: the repeat option). { ev, n, auto, bad: [what couldn't be read] }.
function evFrom(o, old, { now = Date.now(), auto = false, weeks = 1 } = {}) {
  const bad = [];
  const ev = old ? { ...old } : { title: '', type: 'raid', start: 0, dur: 180, notes: '', signup: true, size: 0, tanks: 0, healers: 0, close: 0, sr: 2, raiders: false };
  if (o.title !== undefined || !old) {
    const t = String(o.title == null ? '' : o.title).trim().slice(0, 60);
    if (!t) bad.push('The title can\'t be empty.');
    else {
      if (o.size === undefined && t !== ev.title && (!old || old.size === 0 || auto)) { const r = raidNamed(t); if (r) { ev.size = r.size; auto = true; } }
      ev.title = t;
    }
  }
  if (o.type !== undefined && EV_TYPES[o.type]) ev.type = o.type;
  if (o.length !== undefined) ev.dur = clampInt(o.length, 15, 1440);
  if (o.notes !== undefined) ev.notes = String(o.notes == null ? '' : o.notes).trim().slice(0, 1000);
  if (typeof o.signups === 'boolean') ev.signup = o.signups;
  if (typeof o.raiders === 'boolean') ev.raiders = o.raiders;
  if (o.size !== undefined) { ev.size = clampInt(o.size, 0, 100); auto = false; }
  if (o.close !== undefined) ev.close = CLOSE_OPTS.includes(o.close) ? o.close : 0;
  for (const [k, label] of [['tanks', 'Tank spots'], ['healers', 'Healer spots']]) {
    if (o[k] === undefined) continue;
    if (Number.isInteger(o[k]) && o[k] >= 0 && o[k] <= 20) ev[k] = o[k]; else bad.push(`${label}: a whole number from 0 to 20.`);
  }
  if (o['soft-reserves'] !== undefined) ev.sr = [0, 1, 2, 3].includes(o['soft-reserves']) ? o['soft-reserves'] : 0;
  // the start: the day and the time given, the rest as it was (a new event: 20:00)
  const was = old ? parisParts(old.start) : null;
  let day = was, hm = was || { h: 20, mi: 0 };
  if (o.date !== undefined || !old) {
    const p = parseDate(o.date, now);
    if (!p) bad.push(dateBad(o.date)); else if (p.bad) bad.push(p.bad); else day = p;
  }
  if (o.time !== undefined) { const p = parseTime(o.time); if (!p) bad.push(timeBad(o.time)); else hm = p; }
  const n = old ? weeks : REPEATS.includes(o.repeat) ? o.repeat : clampInt(o.repeat, 1, 12) || 1;
  if (!bad.length && (o.date !== undefined || o.time !== undefined || !old)) {
    // (unchanged: the same moment, also in October's hour that comes twice)
    if (old && day.y === was.y && day.mo === was.mo && day.d === was.d && hm.h === was.h && hm.mi === was.mi) ev.start = old.start;
    else {
      const t = parisMs(day.y, day.mo, day.d, hm.h, hm.mi);
      if (t === null) bad.push(gapText(day, hm)); else ev.start = t;
    }
  }
  if (!bad.length && n > 1) { const w = weekStarts(ev.start, n); if (w.bad) bad.push(w.bad); }
  return { ev, n, auto, bad };
}

// ── who ──
// Is this Discord account an officer's, the guild leader's or the webmaster's? As for Let in: a link to a BiSbound
// account (not a Discord-only one) whose last sign-in on the site is at most 14 days old and gives that rank (its
// claims), in the guild's Discord server; and (om: their member document, which the bot reads) the same rank on
// BiSbound, as the rules' rankGives compares them. Without om only the link is checked. null when it passes, else why
// not: setup, server, link, rank, stale or changed.
function officerWhy(env, cfg, i, ol, om) {
  if (!cfg.server) return 'setup';
  if (i.guild_id !== cfg.server) return 'server';
  if (!ol) return 'link';
  if (!String(ol.uid || '').startsWith('bnet-')) return 'rank';
  if (!(Date.now() - (Number(ol.seen) || 0) <= LINK_MS)) return 'stale';
  const web = ol.uid === WEBMASTER, cl = ol.claims || {};
  if (!web && !(cl.guild === guildName(env) && ['officer', 'owner'].includes(cl.bis))) return 'rank';
  if (om === undefined) return null;
  if (!om || !['officer', 'owner', 'webmaster'].includes(om.status) || om.status !== (web ? 'webmaster' : cl.bis)) return 'changed';
  return null;
}
// The officer behind this interaction: { officer: { uid, claims, name } } or { answer } (om: their member document,
// read here when not given). Everything they change is then written as them (officerDb), so the rules check it again.
async function discordOfficer(env, c, i, user, ol, om) {
  let why = officerWhy(env, c.cfg, i, ol);
  if (!why) {
    if (om === undefined) om = await c.bot.get(`${c.g}/members/${ol.uid}`);
    why = officerWhy(env, c.cfg, i, ol, om);
  }
  if (!why) return { officer: { uid: ol.uid, claims: ol.claims || {}, name: om.name } };
  if (why === 'link') return { answer: await linkAnswer(env, user, 'Link your Discord account to BiSbound first (this is for officers).', null) };
  return { answer: {
    setup: { content: 'Set up the bot first: /bisbound-setup.' },
    server: { content: 'Use this in the guild\'s Discord server.' },
    rank: { content: 'Only officers, the guild leader and the webmaster can do this.' },
    stale: { content: 'Your last sign-in on BiSbound is more than 14 days ago. Open BiSbound and sign in, then try again.', components: [siteRow()] },
    changed: { content: 'Your rank on BiSbound changed: sign in there again, then try again.' },
  }[why] };
}
// A Firestore client that counts its requests in run.left
const counted = (fs, run) => Object.fromEntries(Object.entries(fs).map(([k, f]) => [k, (...a) => { run.left--; return f(...a); }]));
// The bot's view for /bisbound-event: botCtx with the caller's link (ol) and these documents (more), counted in run
async function evCtx(env, did, more, run) {
  const c = await botCtx(env, [`dlinks/${did}`, ...more]);
  run.left -= 3; // (cold: the bot's sign-in, site/config and the batch)
  return { ...c, bot: counted(c.bot, run), run, ol: c.more[0], more: c.more.slice(1) };
}
// Firestore as the officer (a sign-in of its own, kept for the hour), counted in run
async function officerDb(env, officer, run) { run.left--; return counted(await firestore(env, officer.uid, officer.claims), run); }

// ── drafts ──
// An officer's preview, guilds/{gid}/bot/ev-<Discord id>: only the bot reads and writes it. One per Discord account: a
// new preview replaces it, so an older one goes stale. { evd: true, k: create | edit, n (the preview's 12-letter
// nonce, in its buttons), by (the officer's uid), made (when the preview was made), exp (an hour on; Change renews it,
// up to 3 hours after made), ev (the event: title, type, start, dur, notes, signup, size, tanks, healers, close, sr,
// raiders), auto (its size came from a raid's name, so another raid's name changes it), busy (when an Add to calendar
// or Save click took it: for a minute no other click acts on it; 0 once that click is done and the draft stays) };
// create also: ids (a new event id per week, made with the preview, so the events are made once however often Add to
// calendar is clicked); edit also: eid, old (the event as the preview found it, as evNorm gives it), ph (the webhook
// its post is under, '' when not posted), hr (how many hard reserves it has). An update or delete is a commit with the
// updateTime it was read with, so a run never overwrites or deletes a newer preview's.
const draftPath = (c, did) => `${c.g}/bot/ev-${did}`;
const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => (b % 36).toString(36)).join('');
const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => ID_CHARS[b % 62]).join(''); // as Firestore's own
const ID_LIKE = /^[A-Za-z0-9]{20}$/; // an event id, as the site and newId make them
const draftData = ({ id, ...d }) => d; // (the document as read, without its id)
const changedSince = e => !!e && ['FAILED_PRECONDITION', 'NOT_FOUND'].includes(e.code);
const BUSY_MS = 60e3;     // a click that took a draft (busy) keeps it this long at most, also when its run died
const DRAFT_MAX = 3 * 36e5; // Change renews a draft up to this long after its preview was made
const busyNow = d => Date.now() - (Number(d.busy) || 0) < BUSY_MS;
// Delete a draft as it was read: not if it changed since (a newer preview's)
const dropRead = (bot, path, d) => bot.commit([{ del: path, ut: d.ut }]).catch(e => { if (!changedSince(e)) throw e; });
// The same once the event is written: an error doesn't stop the answer (the daily round deletes what's left)
const dropLate = (bot, path, d) => dropRead(bot, path, d).catch(e => console.log('discord event draft:', noIds((e && e.message) || e)));
// The draft a click on preview n needs: { draft }, or { answer } (another preview's, or none: a note below; over an
// hour old: it goes, and so do the preview's buttons)
async function draftFor(c, did, d, n) {
  if (!d || !d.evd || d.n !== n) return { answer: STALE };
  if (!(Date.now() < d.exp)) {
    await dropRead(c.bot, draftPath(c, did), d);
    return { answer: { content: 'This preview is more than an hour old. Run /bisbound-event again.' } };
  }
  return { draft: d };
}
// The ids of a create draft's weeks that are on the calendar already (only once an Add to calendar click took it: busy
// is set; one read)
async function addedOf(c, d) {
  if (d.k !== 'create' || !('busy' in d) || !Array.isArray(d.ids) || !d.ids.length) return [];
  return (await c.bot.getAll(d.ids.map(id => `${c.g}/events/${id}`))).filter(Boolean).map(e => e.id);
}
const onCalendar = (k, n) => `${k === n ? (n === 1 ? 'it\'s' : `all ${n} weeks are`) : `${k} of ${n} weeks are`} on the calendar already`;
// Cancel on a preview: its draft goes (not a newer preview's). A click acting on it right now answers instead. A create
// draft with weeks on the calendar already says so: they stay.
async function previewCancelled(env, user, n) {
  const did = didOf(user);
  if (!did) return { followup: true, ...NO_DID };
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [`bot/ev-${did}`], run);
  const d = c.more[0];
  if (!d || !d.evd) return { content: 'Nothing to cancel: this preview was already used or cancelled, or it expired.' };
  if (d.n !== n) return STALE;
  if (busyNow(d)) return null;
  const added = await addedOf(c, d), k = added.length;
  try { await c.bot.commit([{ del: draftPath(c, did), ut: d.ut }]); } catch (e) { if (changedSince(e)) return null; throw e; }
  if (!k) return { content: 'Not saved: nothing changed.' };
  const all = d.ids.length, title = md(String((d.ev && d.ev.title) || ''));
  const text = all === 1 ? `**${title}** is on the calendar already: it stays. To cancel it, use /bisbound-event delete.`
    : `${upFirst(onCalendar(k, all))}: they stay${k < all ? `, the other ${all - k} aren't added` : ''}. To cancel one, use /bisbound-event delete.`;
  return { content: text, components: [{ type: 1, components: [openButton(added[0])] }] };
}
// The daily round (04:45 UTC): drafts over an hour old, of previews nobody added, saved or cancelled. How many went.
async function dropOldDrafts(c, now) {
  const old = (await c.bot.query(c.g, 'bot', [['evd', '==', true]])).filter(d => !(now < d.exp)).slice(0, 400);
  if (!old.length) return 0;
  try { await c.bot.commit(old.map(d => ({ del: `${c.g}/bot/${d.id}`, ut: d.ut }))); } catch (e) { if (changedSince(e)) return 0; throw e; }
  return old.length;
}

// ── the preview ──
const onOff = v => (v ? 'on' : 'off');
const sizeText = n => (n ? `${n} players` : 'no limit');
const spotsText = n => (n ? String(n) : 'no limit');
const srText = n => (n ? `${n} per player` : 'off');
// What an edit changes, with the site form's names
function changesOf(old, ev) {
  const out = [];
  if (old.title !== ev.title) out.push(`Title "${md(old.title)}" → "${md(ev.title)}"`);
  if (old.type !== ev.type) out.push(`Type ${EV_TYPES[old.type][0]} → ${EV_TYPES[ev.type][0]}`);
  if (old.start !== ev.start) out.push(`Start <t:${sec(old.start)}:f> → <t:${sec(ev.start)}:f> (${hmOf(parisParts(ev.start))} realm time)`);
  if (old.dur !== ev.dur) out.push(`Length ${durText(old.dur)} → ${durText(ev.dur)}`);
  if (old.notes !== ev.notes) out.push(!old.notes ? 'Notes added' : !ev.notes ? 'Notes removed' : 'Notes changed');
  if (old.signup !== ev.signup) out.push(`Sign-ups ${onOff(old.signup)} → ${onOff(ev.signup)}`);
  if (old.raiders !== ev.raiders) out.push(`Raiders only ${onOff(old.raiders)} → ${onOff(ev.raiders)}`);
  if (old.size !== ev.size) out.push(`Group size ${sizeText(old.size)} → ${sizeText(ev.size)}`);
  if (old.close !== ev.close) out.push(`Sign-ups close ${closeLabel(old.close)} → ${closeLabel(ev.close)}`);
  if (old.tanks !== ev.tanks) out.push(`Tank spots ${spotsText(old.tanks)} → ${spotsText(ev.tanks)}`);
  if (old.healers !== ev.healers) out.push(`Healer spots ${spotsText(old.healers)} → ${spotsText(ev.healers)}`);
  if (old.sr !== ev.sr) out.push(`Soft reserves ${srText(old.sr)} → ${srText(ev.sr)}`);
  return out;
}
const roleOf2 = (c, ev) => (ev.raiders ? c.cfg.rrole : c.cfg.role) || '';
const pingOf = (c, ev) => (roleOf2(c, ev) ? `, mentioning <@&${roleOf2(c, ev)}>` : '');
const NO_RAIDER_CHANNEL = 'Raiders only: not posted (no Raider channel: /bisbound-setup raiders:True).';
// Where a new event's posts go (a create preview)
function postPlan(c, ev, starts, now) {
  const hook = hookOf(c, ev);
  if (!c.cfg.on || !(c.hook || c.rhook)) return 'not posted: the bot is off.';
  if (!hook) return ev.raiders ? NO_RAIDER_CHANNEL : 'not posted: the bot is off.';
  const ping = pingOf(c, ev);
  const soon = starts.filter(s => now <= evEnd({ ...ev, start: s }) && s - now <= POST_AHEAD).length;
  if (starts.length === 1) {
    if (now > evEnd(ev)) return 'not posted: it\'s over.';
    return soon ? `goes in ${chan(hook)} now${ping}.` : `goes in ${chan(hook)} on <t:${sec(ev.start - POST_AHEAD)}:D>, two weeks before.`;
  }
  const role = roleOf2(c, ev), firstPing = role ? ` (the first mentioning <@&${role}>)` : '';
  if (!soon) return `each goes in ${chan(hook)} two weeks before it starts.`;
  if (soon === starts.length) return `all go in ${chan(hook)} now${firstPing}.`;
  return soon === 1 ? `the first goes in ${chan(hook)} now${ping}, the rest two weeks before each.`
    : `the first ${soon} go in ${chan(hook)} now${firstPing}, the rest two weeks before each.`;
}
// What happens to an event's post when an edit is saved (ph: the webhook it's under now)
function postFate(c, ev, ph, now) {
  const live = ph ? hookById(c, ph) : null, hook = hookOf(c, ev);
  if (!c.cfg.on || !(c.hook || c.rhook)) return live ? `Its post in ${chan(live)} stays as it is: the bot is off.` : 'Not posted: the bot is off.';
  const soon = now <= evEnd(ev) && ev.start - now <= POST_AHEAD, on = `on <t:${sec(ev.start - POST_AHEAD)}:D>`;
  if (live && hook && live.id === hook.id) return `Its post in ${chan(live)} is updated.`;
  if (live && !hook) return `Its post in ${chan(live)} is deleted: no Raider channel.`;
  if (live) return soon ? `Its post moves to ${chan(hook)} as a new post${pingOf(c, ev)}.` : `Its post in ${chan(live)} is deleted: it goes in ${chan(hook)} ${on}.`;
  if (!hook) return ev.raiders ? upFirst(NO_RAIDER_CHANNEL) : 'Not posted: the bot is off.';
  if (now > evEnd(ev)) return 'Not posted: it\'s over.';
  return soon ? `Goes in ${chan(hook)} now${pingOf(c, ev)}.` : `Not posted yet: it goes in ${chan(hook)} ${on}.`;
}
// A preview, only the officer sees it: what will be saved, the post as players will see it, and the buttons. d: the
// draft; sus: the event's sign-ups (edit); same: events with the same name on those days (create); warn: a first line;
// part: some of its weeks are on the calendar already (create), so only Add to calendar stays.
function renderPreview(c, d, { sus = [], same = [], warn = '', part = false } = {}) {
  const ev = d.ev, now = Date.now(), create = d.k === 'create';
  part = part && create;
  const starts = create ? weekStarts(ev.start, d.ids.length).starts || [ev.start] : [ev.start];
  const s = sec(ev.start), lines = [];
  if (warn) lines.push(warn);
  if (!part) lines.push(create ? '**Preview** (only you see it). Nothing is saved until you click Add to calendar.' : '**Edit preview** (only you see it). Nothing changes until you click Save.');
  const changes = create ? [] : changesOf(d.old, ev);
  if (!create) lines.push(changes.length ? `**Changes:** ${changes.join(' · ')}` : '**No changes yet:** give options to /bisbound-event edit, or click Change.');
  lines.push(`**Starts** ${hmOf(parisParts(ev.start))} realm time (Paris): <t:${s}:F> your time, <t:${s}:R>.`);
  if (starts.length > 1) lines.push(`**Weekly, ${starts.length} times:** ${starts.map(x => `<t:${sec(x)}:D>`).join(', ')}`);
  lines.push(`**Sign-ups:** ${[...(ev.signup ? [`close ${closeLabel(ev.close)}`, ev.sr ? `${plural(ev.sr, 'soft reserve')} each` : 'no soft reserves'] : ['off']), ...(ev.raiders ? ['Raiders only'] : [])].join(' · ')}`);
  lines.push(create ? `**Discord:** ${postPlan(c, ev, starts, now)}` : postFate(c, ev, d.ph, now));
  if (ev.start < now) lines.push('**In the past.**');
  else if (ev.signup && now >= closesAt(ev)) lines.push('**Sign-ups are closed already.**');
  if (ev.type === 'raid' && ev.signup && ev.sr > 0 && !raidOf(ev)) lines.push(`**No Soft reserve tab:** the title names no raid (${RAIDS.map(r => r.name).join(', ')}).`);
  if (!create && !d.old.raiders && ev.raiders) lines.push('**Players already signed up stay in the line-up, also those who aren\'t Raiders.**');
  if (!create && d.hr > 0 && raidOf(d.old) !== raidOf(ev)) lines.push(`**Its ${plural(d.hr, 'hard reserve')} ${d.hr === 1 ? 'stays: change it' : 'stay: change them'} on the site.**`);
  if (same.length) lines.push(`**Already on the calendar that day:** ${same.slice(0, 3).map(e => `${md(clip(String(e.title), 60))} <t:${sec(e.start)}:f>`).join(', ')}`);
  const embed = postOf(ev, sus, create ? d.ids[0] : d.eid, c.cfg, '', now).embeds[0];
  if (create) delete embed.url;
  return {
    content: lines.join('\n'),
    embeds: [embed],
    components: [{ type: 1, components: [
      { type: 2, style: 3, label: create ? 'Add to calendar' : 'Save', custom_id: `ev:ok:${d.n}`, ...(create || changes.length ? {} : { disabled: true }) },
      ...(part ? [] : [
        { type: 2, style: 2, label: 'Change title, time or notes', custom_id: `ev:ch:${d.n}` },
        { type: 2, style: 2, label: 'Cancel', custom_id: `ev:no:${d.n}` },
      ]),
    ] }],
  };
}
// Events with the same name (as the site finds a raid in a title) on the same realm days as a new event's weeks
async function sameDay(c, d) {
  const starts = weekStarts(d.ev.start, d.ids.length).starts || [d.ev.start];
  const first = parisParts(starts[0]), last = dayAfter(parisParts(starts[starts.length - 1]), 1);
  const from = parisMs(first.y, first.mo, first.d, 0, 0) || starts[0] - DAY, to = parisMs(last.y, last.mo, last.d, 0, 0) || starts[starts.length - 1] + DAY;
  const days = new Set(starts.map(dayOf)), name = normRaid(d.ev.title);
  const evs = await c.bot.query(c.g, 'events', [['start', '>=', from], ['start', '<', to]]);
  return evs.filter(e => !d.ids.includes(e.id) && days.has(dayOf(e.start)) && normRaid(e.title) === name).sort((a, b) => a.start - b.start);
}

// ── /bisbound-event ──
const PICK_EVENT = { content: 'Pick the event from the list: start typing its name or date.' };
// No such event: gone, for an event's id; else text typed without picking from the list
const notFound = eid => (ID_LIKE.test(eid) ? { content: 'That event isn\'t on the calendar any more.' } : PICK_EVENT);
// The command: create or edit (a preview), or delete (it asks first).
async function eventCommand(env, i, user) {
  const did = didOf(user);
  if (!did) return NO_DID;
  const sub = ((i.data && i.data.options) || [])[0] || {};
  const o = Object.fromEntries((sub.options || []).map(x => [x.name, x.value]));
  if (sub.name === 'create') return createPreview(env, i, user, did, o);
  if (sub.name !== 'edit' && sub.name !== 'delete') return { content: 'BiSbound doesn\'t know this one.' };
  // (Discord doesn't hold an option to its suggestions: the event is checked again)
  const eid = String(o.event == null ? '' : o.event);
  if (!/^[\w-]{1,60}$/.test(eid)) return PICK_EVENT;
  return sub.name === 'edit' ? editPreview(env, i, user, did, eid, o) : deletePrompt(env, i, user, did, eid);
}
// create: the preview of the new event (and its weeks), and its draft
async function createPreview(env, i, user, did, o) {
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [], run);
  const who = await discordOfficer(env, c, i, user, c.ol);
  if (who.answer) return who.answer;
  const now = Date.now(), r = evFrom(o, null, { now });
  if (r.bad.length) return { content: `${r.bad.join('\n')}\nNothing was saved: run /bisbound-event create again.` };
  const d = { evd: true, k: 'create', n: nonce(), by: who.officer.uid, made: now, exp: now + DRAFT_MS, ev: r.ev, auto: r.auto, ids: Array.from({ length: r.n }, newId) };
  const same = await sameDay(c, d);
  await c.bot.set(draftPath(c, did), d);
  return renderPreview(c, d, { same });
}
// edit: the preview of the event with the options given on top, and its draft
async function editPreview(env, i, user, did, eid, o) {
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [`events/${eid}`, `dposts/${eid}`], run);
  const [cur, post] = c.more;
  const who = await discordOfficer(env, c, i, user, c.ol);
  if (who.answer) return who.answer;
  if (!cur) return notFound(eid);
  const now = Date.now(), old = evNorm(cur), r = evFrom(o, old, { now });
  if (r.bad.length) return { content: `${r.bad.join('\n')}\nNothing was saved: run /bisbound-event edit again.` };
  const live = post && post.msg && !post.gone ? hookById(c, post.hook) : null;
  const d = { evd: true, k: 'edit', n: nonce(), by: who.officer.uid, made: now, exp: now + DRAFT_MS, ev: r.ev, auto: r.auto, eid, old, ph: live ? live.id : '', hr: hrOf(cur).length };
  const sus = r.ev.signup ? await c.bot.query(c.g, 'signups', [['eid', '==', eid]]) : [];
  await c.bot.set(draftPath(c, did), d);
  return renderPreview(c, d, { sus });
}
// The Change button: a form with the preview's title, date, time and notes. It must open at once (no read fits in
// Discord's 3 seconds), so they come from the preview's embed: its title, its time stamp (the start), and its
// description up to the date line (the notes, as postOf puts them first). Without those: why not.
function changeModal(i, n) {
  const e = i.message && Array.isArray(i.message.embeds) ? i.message.embeds[0] : null;
  const start = e ? Date.parse(e.timestamp || '') : NaN, desc = e ? String(e.description || '') : '';
  const no = { type: 4, data: { content: 'This preview can\'t be changed: run /bisbound-event again.', flags: 64 } };
  if (!e || typeof e.title !== 'string' || !e.title || Number.isNaN(start)) return no;
  let notes = '';
  if (!desc.startsWith('\u{1F5D3}️ <t:')) {
    const k = desc.lastIndexOf(`\n\n\u{1F5D3}️ <t:${sec(start)}:D>`);
    if (k < 0) return no; // (never a form without its notes: sending it would clear them)
    notes = desc.slice(0, k);
  }
  const p = parisParts(start);
  const input = (custom_id, style, max_length, required, value, more = {}) => ({ type: 4, custom_id, style, max_length, required, ...more, ...(value ? { value } : {}) });
  return { type: 9, data: { custom_id: `ev:cm:${n}`, title: 'Title, date, time and notes', components: [
    { type: 18, label: 'Title', component: input('title', 1, 60, true, e.title.slice(0, 60), { min_length: 1 }) },
    { type: 18, label: 'Date', description: 'EU realm time (Paris): 2026-12-23, 23/12 or fri', component: input('date', 1, 30, true, ymdOf(p)) },
    { type: 18, label: 'Start', description: 'EU realm time (Paris), e.g. 20:00', component: input('time', 1, 10, true, hmOf(p)) },
    { type: 18, label: 'Notes', description: 'Where to meet, what to bring, loot rules…', component: input('notes', 2, 1000, false, notes.slice(0, 1000)) },
  ] } };
}
// The Change form, sent: the draft and the preview change (what couldn't be read is said, and nothing changes). Only
// for the officer who made the preview, while they still are one (it shows the line-up and same-day events).
async function changeSent(env, i, user, n) {
  const did = didOf(user);
  if (!did) return { followup: true, ...NO_DID };
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [`bot/ev-${did}`], run);
  const got = await draftFor(c, did, c.more[0], n);
  if (got.answer) return got.answer;
  const d0 = got.draft, v = modalVals(i);
  if (officerWhy(env, c.cfg, i, c.ol)) return { followup: true, ...(await discordOfficer(env, c, i, user, c.ol)).answer };
  if (c.ol.uid !== d0.by) return STALE; // (their Discord account was linked to another BiSbound account since)
  // (an Add to calendar or Save click is at work: it answers; a form isn't a double click, so say why it's dropped)
  if (busyNow(d0)) return { followup: true, content: 'Your last click on this preview is still at work, so this change wasn\'t made. Try again in a minute.' };
  const added = await addedOf(c, d0), k = added.length, all = d0.k === 'create' ? d0.ids.length : 1;
  if (k) { // (a mixed series otherwise: the rest of the weeks are made from the draft as it is)
    return renderPreview(c, d0, { part: true, warn: `**Not changed:** ${onCalendar(k, all)}. Click Add to calendar to ${k < all ? 'add the rest' : 'finish'}.` });
  }
  const r = evFrom({ title: v.title, date: v.date, time: v.time, notes: v.notes }, d0.ev, { auto: !!d0.auto, weeks: d0.k === 'create' ? d0.ids.length : 1 });
  let d = d0;
  if (!r.bad.length) {
    const made = Number(d0.made) || d0.exp - DRAFT_MS; // (a draft from before made: its last renewal)
    d = { ...draftData(d0), made, ev: r.ev, auto: r.auto, exp: Math.min(Date.now() + DRAFT_MS, made + DRAFT_MAX) };
    try { await c.bot.commit([{ path: draftPath(c, did), data: d, ut: d0.ut }]); } catch (e) { if (changedSince(e)) return STALE; throw e; }
  }
  const more = d.k === 'create' ? { same: await sameDay(c, d) } : { sus: d.ev.signup ? await c.bot.query(c.g, 'signups', [['eid', '==', d.eid]]) : [] };
  const bad = r.bad.join(' ');
  return renderPreview(c, d, { ...more, warn: bad ? `**Not changed:** ${bad.charAt(0).toLowerCase()}${bad.slice(1)}` : '' });
}
// Add to calendar (create) or Save (edit) on a preview
async function okClicked(env, i, user, n) {
  const did = didOf(user);
  if (!did) return { followup: true, ...NO_DID };
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [`bot/ev-${did}`], run);
  const got = await draftFor(c, did, c.more[0], n);
  if (got.answer) return got.answer;
  const d0 = got.draft;
  if (officerWhy(env, c.cfg, i, c.ol)) return { followup: true, ...(await discordOfficer(env, c, i, user, c.ol)).answer };
  if (c.ol.uid !== d0.by) return STALE; // (their Discord account was linked to another BiSbound account since)
  // only one click acts on a draft: it takes it (busy, only if unchanged since read); a double click's twin says nothing
  if (busyNow(d0)) return null;
  const path = draftPath(c, did);
  let ut;
  try { [ut] = await c.bot.commit([{ path, data: { busy: Date.now() }, mask: ['busy'], ut: d0.ut }]); } catch (e) { if (changedSince(e)) return null; throw e; }
  const d = Object.defineProperty({ ...d0 }, 'ut', { value: ut }); // (the draft as now: its delete needs this updateTime)
  // the draft stays for another click: free it again (if that fails, busy runs out after a minute)
  const keep = async out => {
    await c.bot.commit([{ path, data: { busy: 0 }, mask: ['busy'], ...(ut ? { ut } : { exists: true }) }]).catch(e => { if (!changedSince(e)) console.log('discord event draft:', noIds(e.message || e)); });
    return out;
  };
  try { return await (d.k === 'create' ? addEvents(env, i, user, c, did, d, keep) : saveEvent(env, i, user, c, did, d, keep)); } catch (e) { await keep(); throw e; } // (an error before the event was written)
}
// Add to calendar: each week's event, as the officer, with its id from the draft and only if it isn't there yet (so the
// events are made once). Then the posts of the ones within the two weeks (only the first mentions the role), and the
// draft goes. keep: for an answer that leaves the draft for another click (once the events are written, nothing
// throws: the answer says what was done).
async function addEvents(env, i, user, c, did, d, keep) {
  const { bot, g, run } = c, now = Date.now(), k0 = d.ids.length;
  const w = weekStarts(d.ev.start, k0);
  if (w.bad) throw new Error('a week without its start'); // (checked when the preview was made)
  const got = await bot.getAll([`${g}/members/${c.ol.uid}`, ...d.ids.map(id => `${g}/events/${id}`), ...d.ids.map(id => `${g}/dposts/${id}`)]);
  const had = got.slice(1, 1 + k0), posts = got.slice(1 + k0);
  const who = await discordOfficer(env, c, i, user, c.ol, got[0]);
  if (who.answer) return keep({ followup: true, ...who.answer });
  const me = await officerDb(env, who.officer, run);
  const evs = d.ids.map((id, k) => had[k] || { ...d.ev, start: w.starts[k], by: who.officer.uid, at: now });
  const todo = d.ids.map((id, k) => k).filter(k => !had[k]);
  let done;
  try {
    done = (await officerCommits(me, todo.map(k => ({ path: `${g}/events/${d.ids[k]}`, data: evs[k], exists: false })), run, 3, who.officer.uid)).done;
  } catch (e) {
    // (only another click on this preview makes these ids: it answers)
    if (['ALREADY_EXISTS', 'FAILED_PRECONDITION'].includes(e.code)) return null;
    if (!e.done) { if (e.status === 403) return keep({ followup: true, ...NO_OFFICER }); throw e; }
    console.log('discord event add:', noIds(e.message || e));
    done = e.done;
  }
  const made = new Set(todo.slice(0, done));
  if (done < todo.length) { // (the same ids: another click adds only the rest; nothing else to click, or the series mixes)
    return keep(renderPreview(c, d, { part: true, warn: `**Added ${k0 - todo.length + done} of ${k0} weeks.** BiSbound didn't take the rest: click Add to calendar again.` }));
  }
  // the posts: the ones within the two weeks now (the others two weeks before each, by the round every 15 minutes)
  const hook = c.cfg.on ? hookOf(c, d.ev) : null;
  let first = null, posted = 0, failed = null, late = 0;
  if (hook) {
    for (let k = 0; k < k0; k++) {
      const p = posts[k], ev = evs[k];
      if ((p && p.msg && !p.gone) || now > evEnd(ev) || ev.start - now > POST_AHEAD) continue;
      if (run.left < (made.has(k) ? 4 : 5) + 3) { late++; continue; }
      try {
        const r = await syncEvent(env, c, d.ids[k], { ev, post: p || null, sus: made.has(k) ? [] : null, quiet: posted > 0 });
        if (r && r.posted) { posted++; first = first || r; }
      } catch (e) { console.log('discord event post:', noIds(e.message || e)); failed = failed || e; }
    }
  }
  evCache.list = null;
  await dropLate(bot, draftPath(c, did), d);
  // the answer
  const s = w.starts[0];
  const lines = [];
  if (k0 === 1) {
    let where = '';
    if (posted) where = ` Posted in ${chan(first.hook)}.`;
    else if (!c.cfg.on || !(c.hook || c.rhook)) where = ' Not posted: the bot is off.';
    else if (!hook) where = d.ev.raiders ? ' Not posted: Raiders-only events need /bisbound-setup raiders:True.' : ' Not posted: the bot is off.';
    else if (now > evEnd(evs[0])) where = ' Not posted: it\'s over.';
    else if (s - now > POST_AHEAD) where = ` It's posted in ${chan(hook)} on <t:${sec(s - POST_AHEAD)}:D>.`;
    else if (late) where = ` It's posted in ${chan(hook)} within 15 minutes.`;
    lines.push(`Added: **${md(d.ev.title)}**, <t:${sec(s)}:F>.${where}`);
  } else {
    let where;
    if (!c.cfg.on || !(c.hook || c.rhook)) where = 'not posted: the bot is off.';
    else if (!hook) where = d.ev.raiders ? 'not posted: Raiders-only events need /bisbound-setup raiders:True.' : 'not posted: the bot is off.';
    else if (posted === k0) where = `all posted in ${chan(hook)}.`;
    else if (posted) where = `the first ${posted === 1 ? '' : `${posted} `}posted in ${chan(hook)}, the rest two weeks before each.`;
    else where = `each is posted in ${chan(hook)} two weeks before.`;
    lines.push(`${k0} weekly events added (${w.starts.map(x => `<t:${sec(x)}:D>`).join(', ')}): ${where}`);
  }
  if (failed) lines.push(/^post 404/.test(failed.message) ? 'Discord didn\'t take the post: the bot\'s webhook is gone: run /bisbound-setup in that channel again.'
    : 'Discord didn\'t take the post: the bot tries again within 15 minutes.');
  const buttons = [...(first ? [{ type: 2, style: 5, label: 'To the post', url: jumpUrl(first.hook, first) }] : []), openButton(d.ids[0])];
  return { content: lines.join('\n'), components: [{ type: 1, components: buttons }] };
}
// Save: only what the preview changed, on top of the event as it is now (another officer's change to anything else
// stays), as the officer and only if it hasn't changed since it was read (once more after a fresh read). The whole
// document, as the site's form writes it (its hard reserves kept). Then the post, and with a Raiders-only switch the
// sign-ups, soft reserves and raid groups follow (Finish does the rest when the run's budget runs out). keep: for an
// answer that leaves the draft for another click. Once the event is written nothing throws: what failed after it is
// left to the round every 15 minutes (the post) or Finish (the switch), and the answer says so.
async function saveEvent(env, i, user, c, did, d, keep) {
  const { bot, g, run } = c, eid = d.eid, path = `${g}/events/${eid}`;
  const got = await bot.getAll([`${g}/members/${c.ol.uid}`, path, `${g}/dposts/${eid}`]);
  let cur = got[1];
  const post = got[2];
  const who = await discordOfficer(env, c, i, user, c.ol, got[0]);
  if (who.answer) return keep({ followup: true, ...who.answer });
  const gone = async () => {
    await dropLate(bot, draftPath(c, did), d);
    return { content: `**${md(d.ev.title)}** isn't on the calendar any more. Nothing was saved.`, components: [{ type: 1, components: [openButton(eid)] }] };
  };
  if (!cur) return gone();
  const patch = Object.fromEntries(EV_KEYS.filter(k => d.ev[k] !== d.old[k]).map(k => [k, d.ev[k]]));
  if (!Object.keys(patch).length) return keep({ followup: true, content: 'Nothing to save.' });
  const me = await officerDb(env, who.officer, run);
  let doc, theirs;
  for (let tries = 0; ; tries++) {
    const base = evNorm(cur);
    theirs = EV_KEYS.some(k => !(k in patch) && base[k] !== d.old[k]);
    doc = { ...base, ...patch, ...(hrOf(cur).length ? { hr: hrOf(cur) } : {}), by: cur.by || who.officer.uid, at: Date.now() };
    try { await me.commit([{ path, data: doc, ...(cur.ut ? { ut: cur.ut } : { exists: true }) }]); break; } catch (e) {
      if (e.status === 403) return keep({ followup: true, ...NO_OFFICER });
      if (!changedSince(e)) throw e;
      if (tries) return keep({ followup: true, content: 'This event changed on BiSbound just now. Nothing was saved: click Save again.' });
      cur = await bot.get(path);
      if (!cur) return gone();
    }
  }
  const switched = cur.raiders !== doc.raiders; // (an event from before Raiders-only events counts as switched, as on the site)
  let sus = [];
  if (doc.signup || switched) {
    try { sus = await bot.query(g, 'signups', [['eid', '==', eid]]); } catch (e) { console.log('discord event sign-ups:', noIds(e.message || e)); sus = null; }
  }
  // the post: updated, moved to the other channel, posted, or later by the round every 15 minutes
  const live = post && post.msg && !post.gone ? hookById(c, post.hook) : null, hook = hookOf(c, doc), now = Date.now();
  const on = !!c.cfg.on && !!(c.hook || c.rhook);
  let r = null, late = false, marked = true;
  if (on) {
    const rm = live && Array.isArray(post.rm) ? post.rm.length : 0;
    const cost = live && (!hook || live.id !== hook.id) ? 2 * (1 + rm) + 1 + (hook ? 4 : 0) : live ? 3 : 4;
    if (sus && run.left >= cost + 3 + (switched ? 3 : 0)) { // (then the fixes' two reads and a commit, the draft and the answer)
      try { r = await syncEvent(env, c, eid, { ev: doc, post: post || null, sus }); } catch (e) { console.log('discord event post:', noIds(e.message || e)); late = true; }
    } else late = true;
    // (the round redraws it, and redoes a move or a new post)
    if (late && live) marked = await bot.commit([{ path: `${g}/dposts/${eid}`, data: { dirty: true }, mask: ['dirty'], exists: true }]).then(() => true, () => false);
  }
  // (sign-ups not read: Finish reads them again)
  const left = !switched ? 0 : sus ? (await raidersFollow(me, c, eid, doc.raiders, sus, run, 3, who.officer.uid)).left : null;
  evCache.list = null;
  await dropLate(bot, draftPath(c, did), d);
  const due = !!hook && now <= evEnd(doc) && doc.start - now <= POST_AHEAD, when = hook ? `on <t:${sec(doc.start - POST_AHEAD)}:D>` : '';
  let said = '';
  if (!on) said = '';
  else if (late) said = live ? (marked ? 'The post updates within 15 minutes.' : 'The post shows the old details until its next update.') : due ? `It's posted in ${chan(hook)} within 15 minutes.` : '';
  else if (live && hook && live.id === hook.id) said = `Its post in ${chan(live)} is updated.`;
  else if (live && hook) said = r && (r.posted || r.away) ? `Its post moved to ${chan(hook)}.` : `Its post in ${chan(live)} is removed${due || now > evEnd(doc) ? '' : `: it goes in ${chan(hook)} ${when}`}.`;
  else if (live) said = `Its post in ${chan(live)} is removed: Raiders-only events need /bisbound-setup raiders:True.`;
  else if (r && r.posted) said = `Posted in ${chan(hook)}.`;
  else if (hook && doc.start - now > POST_AHEAD) said = `It's posted in ${chan(hook)} ${when}.`;
  else if (!hook && doc.raiders) said = 'Not posted: Raiders-only events need /bisbound-setup raiders:True.';
  const lines = [`Saved: **${md(doc.title)}**, <t:${sec(doc.start)}:F>.${said ? ` ${said}` : ''}`];
  if (theirs) lines.push('Someone changed this event on BiSbound after your preview: their changes stay, yours are on top.');
  const follow = left === null || left > 0;
  if (follow) lines.push(followLine(left, doc.raiders));
  return { content: lines.join('\n'), components: [{ type: 1, components: [...(follow ? [finishButton(eid)] : []), openButton(eid)] }] };
}
// n: how many still have to follow (null: not known)
const followLine = (n, v) => `${n === null ? 'Sign-ups and reserves' : plural(n, 'sign-up or reserve')} still ${n === 1 ? 'has' : 'have'} to follow ${v ? 'Raiders only' : 'the switch'}: click Finish, or ${n === 1 ? 'it follows' : 'they follow'} the next time an officer opens BiSbound.`;
const finishButton = eid => ({ type: 2, style: 2, label: 'Finish', custom_id: `ev:fx:${eid}` });

// The rules' reads of one officer write, counted as Firebase's batched-write example counts them (each call once per
// write, exists() and get() of one document apart, those of a commit's writes added up; 20 at most a commit). isOfficer()
// reads the officer's member document twice (exists, get). A delete or an event: 2. A raid group's raiders: 4 (and its
// event, twice). A sign-up's raiders: 5 (signupFields' event twice, isMember twice, discordSignup's member document of
// its player; raidersFix reads nothing new). A soft reserve's raiders: 3 (its event once more), but 5 for the officer's
// own (ownReserve comes first, and reads the event and their sign-up, exists and get).
function ruleReads(w, uid) {
  const p = w.del || w.path;
  if (w.del || p.includes('/events/')) return 2;
  if (p.includes('/comps/')) return 4;
  if (p.includes('/signups/')) return 5;
  if (p.includes('/reserves/')) return p.endsWith(`_${uid}`) ? 5 : 3;
  return 2;
}
// Officer writes, in order, a few commits at a time: at most 18 of those rule reads and 400 writes each (9 events or
// deletes, 3 sign-ups' raiders, 6 soft reserves' or 4 raid groups'), while the run's budget keeps tail (the requests
// what comes after needs). The bot's commitParts counts for the bot's own rules. { done, left }: writes sent, and not.
// A refused commit throws, with e.done.
async function officerCommits(me, writes, run, tail, uid) {
  let done = 0;
  while (done < writes.length) {
    let k = done, reads = 0;
    while (k < writes.length && k - done < 400 && (k === done || reads + ruleReads(writes[k], uid) <= 18)) reads += ruleReads(writes[k++], uid);
    if (run.left - 1 < tail) break;
    try { await me.commit(writes.slice(done, k)); } catch (e) { if (e && typeof e === 'object') e.done = done; throw e; }
    done = k;
  }
  return { done, left: writes.length - done };
}
// A Raiders-only switch: the event's raid groups, sign-ups and soft reserves take its raiders, as the site's raidersOf
// does, only the ones that differ, as the officer (the rules' raidersFix; only if they're still there). Always after the
// event's own commit: the rules of a commit see the event as it was before it. While the run's budget lasts (keeping
// tail); { left }: how many are still to do (the site's fixRaiders, on any officer's page, does them too).
async function raidersFollow(me, c, eid, v, sus, run, tail, uid) {
  const { g } = c, fix = path => ({ path, data: { raiders: v }, mask: ['raiders'], exists: true });
  const mine = sus.filter(s => s.raiders !== v);
  if (run.left - 2 - 1 < tail) return { left: mine.length + 1 }; // (no room to read the rest: some are left at least)
  let comp, rs;
  try { [comp, rs] = await Promise.all([me.get(`${g}/comps/${eid}`), me.query(g, 'reserves', [['eid', '==', eid]])]); } catch (e) {
    console.log('discord event raiders:', noIds(e.message || e));
    return { left: mine.length + 1 }; // (as above)
  }
  const writes = [
    ...(comp && comp.raiders !== v ? [fix(`${g}/comps/${eid}`)] : []),
    ...mine.map(s => fix(`${g}/signups/${s.id}`)),
    ...rs.filter(x => x.raiders !== v).map(x => fix(`${g}/reserves/${x.id}`)),
  ];
  try { return { left: (await officerCommits(me, writes, run, tail, uid)).left }; } catch (e) {
    console.log('discord event raiders:', noIds(e.message || e));
    return { left: writes.length - (e.done || 0) };
  }
}
// Finish (after a Raiders-only switch): the rest of its sign-ups, soft reserves and raid groups follow
async function finishClicked(env, i, user, eid) {
  const did = didOf(user);
  if (!did) return { followup: true, ...NO_DID };
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [`events/${eid}`], run);
  const [cur] = c.more;
  const who = await discordOfficer(env, c, i, user, c.ol);
  if (who.answer) return { followup: true, ...who.answer };
  if (!cur) return { content: 'This event isn\'t on the calendar any more.' };
  const me = await officerDb(env, who.officer, run), v = cur.raiders === true;
  const sus = await c.bot.query(c.g, 'signups', [['eid', '==', eid]]);
  const { left } = await raidersFollow(me, c, eid, v, sus, run, 2, who.officer.uid);
  if (left) return { content: followLine(left, v), components: [{ type: 1, components: [finishButton(eid), openButton(eid)] }] };
  return { content: `All sign-ups, soft reserves and raid groups of **${md(cur.title)}** ${v ? 'follow Raiders only now' : 'are for everyone now, like the event'}.`,
    components: [{ type: 1, components: [openButton(eid)] }] };
}
// delete: what goes, and a button to confirm (no draft: the button carries the event and its start)
async function deletePrompt(env, i, user, did, eid) {
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [`events/${eid}`, `dposts/${eid}`], run);
  const [cur, post] = c.more;
  const who = await discordOfficer(env, c, i, user, c.ol);
  if (who.answer) return who.answer;
  if (!cur) return notFound(eid);
  return cancelAsk(c, eid, cur, post, (await c.bot.query(c.g, 'signups', [['eid', '==', eid]])).length);
}
// (more: what a cancel that stopped partway deleted already; then no Keep it, as those are gone)
function cancelAsk(c, eid, ev, post, n, more = '') {
  const live = c.cfg.on && post && post.msg && !post.gone ? hookById(c, post.hook) : null;
  return {
    content: `Cancel **${md(ev.title)}**, <t:${sec(ev.start)}:F>? It goes from the calendar with its ${plural(n, 'sign-up')}, their soft reserves and the raid groups`
      + `${live ? `, and its post in ${chan(live)} says it's cancelled` : ''}. This can't be undone.${more}`,
    components: [{ type: 1, components: [
      { type: 2, style: 4, label: 'Cancel the event', custom_id: `ev:dx:${eid}:${sec(ev.start).toString(36)}` },
      ...(more ? [] : [{ type: 2, style: 2, label: 'Keep it', custom_id: 'ev:dk' }]),
    ] }],
  };
}
// Cancel the event: as the site's Cancel event, as the officer: its sign-ups (Discord-only players' too), its raid groups,
// its soft reserves, and the event last (so a run that stops early leaves nothing without its event: clicking again
// finishes it). What was made meanwhile goes after; then the post says it's cancelled. s: its start when asked (base 36).
async function cancelEvent(env, i, user, eid, s) {
  const did = didOf(user);
  if (!did) return { followup: true, ...NO_DID };
  const run = { left: EV_RUN };
  const c = await evCtx(env, did, [`events/${eid}`, `dposts/${eid}`], run);
  const { bot, g } = c, [cur, post] = c.more;
  const who = await discordOfficer(env, c, i, user, c.ol);
  if (who.answer) return { followup: true, ...who.answer };
  const live = c.cfg.on && post && post.msg && !post.gone ? hookById(c, post.hook) : null;
  if (!cur) { // (cancelled already: its post says so, if it doesn't yet)
    if (live) await syncEvent(env, c, eid, { ev: null, post }).catch(e => console.log('discord event cancel:', noIds(e.message || e)));
    return { content: 'This event is cancelled: it\'s off the calendar.' };
  }
  if (sec(cur.start).toString(36) !== s) return { content: `This event moved to <t:${sec(cur.start)}:F> after you asked. Nothing was cancelled: run /bisbound-event delete again.` };
  const me = await officerDb(env, who.officer, run);
  const [sus, rs] = await Promise.all([bot.query(g, 'signups', [['eid', '==', eid]]), me.query(g, 'reserves', [['eid', '==', eid]])]);
  const kids = (a, b) => [...a.map(x => ({ del: `${g}/signups/${x.id}` })), { del: `${g}/comps/${eid}` }, ...b.map(x => ({ del: `${g}/reserves/${x.id}` }))];
  const writes = [...kids(sus, rs), { del: `${g}/events/${eid}` }];
  let done;
  try { done = (await officerCommits(me, writes, run, 8, who.officer.uid)).done; } catch (e) {
    if (e.status === 403 && !e.done) return { followup: true, ...NO_OFFICER };
    console.log('discord event cancel:', noIds(e.message || e));
    done = e.done || 0;
  }
  if (done < writes.length) { // the event stays: clicking again finishes it
    const all = sus.length + rs.length;
    return cancelAsk(c, eid, cur, post, sus.length, `\n\nDeleted ${Math.min(all, done > sus.length ? done - 1 : done)} of ${all} sign-ups and reserves. Click Cancel the event again to finish.`);
  }
  let n = sus.length, m = rs.length;
  try { // made while it went (none can be made now: a sign-up and a soft reserve need their event)
    const [sus2, rs2] = await Promise.all([bot.query(g, 'signups', [['eid', '==', eid]]), me.query(g, 'reserves', [['eid', '==', eid]])]);
    if (sus2.length || rs2.length) { await officerCommits(me, kids(sus2, rs2), run, 5, who.officer.uid); n += sus2.length; m += rs2.length; }
  } catch (e) { console.log('discord event cancel:', noIds(e.message || e)); }
  let said = '';
  if (live) {
    try { await syncEvent(env, c, eid, { ev: null, post }); said = ' Its post says it\'s cancelled.'; } catch (e) {
      console.log('discord event cancel:', noIds(e.message || e));
      said = ' Its post says so within 15 minutes.';
    }
  }
  evCache.list = null;
  return { content: `Cancelled: **${md(cur.title)}**, <t:${sec(cur.start)}:F>. ${plural(n, 'sign-up')} and ${plural(m, 'soft reserve')} went with it.${said}` };
}

// ── suggestions while typing ──
// Every answer comes at once: title, date and time from lists (no request); the event (edit, delete) from the calendar,
// only for those discordOfficer lets in (it shows Raiders-only events' names), raced against Discord's 3 seconds.
const evCache = { list: null, at: 0 }; // the calendar from yesterday on, for 30 seconds (this instance's own changes clear it)
const evVerdicts = new Map();          // Discord id and server → { ok, until }: may they see it (for a minute)
const TIMES = ['20:00', '19:00', '19:30', '20:30', '21:00', '18:00', '18:30', '21:30', '22:00'];
async function eventChoices(env, i, user) {
  try {
    const sub = ((i.data && i.data.options) || [])[0] || {}, opts = sub.options || [];
    const f = opts.find(o => o && o.focused);
    if (!f) return [];
    const typed = String(f.value == null ? '' : f.value).trim(), low = typed.toLowerCase(), now = Date.now();
    if (f.name === 'title') {
      const type = (opts.find(o => o.name === 'type') || {}).value || 'raid';
      const list = type === 'raid' ? RAIDS.map(r => ({ name: `${r.name} · ${r.size} players`, value: r.name })) : type === 'dungeon' ? DUNGEONS.map(x => ({ name: x, value: x })) : [];
      const own = typed.slice(0, 60);
      return [...(own && !list.some(x => x.value.toLowerCase() === own.toLowerCase()) ? [{ name: own, value: own }] : []),
        ...list.filter(x => x.name.toLowerCase().includes(low))].slice(0, 25);
    }
    if (f.name === 'date') {
      const t = parisParts(now), out = [], p = typed ? parseDate(typed, now) : null;
      if (p && !p.bad) out.push({ name: dayName(p), value: ymdOf(p) });
      for (let k = 0; k < 25; k++) {
        const x = dayAfter(t, k), name = `${['Today, ', 'Tomorrow, '][k] || ''}${dayName(x, x.y !== t.y)}`, value = ymdOf(x);
        if (name.toLowerCase().includes(low) && !out.some(y => y.value === value)) out.push({ name, value });
      }
      return out.slice(0, 25);
    }
    if (f.name === 'time') {
      const p = typed ? parseTime(typed) : null;
      return [...new Set([...(p ? [hmOf(p)] : []), ...TIMES.filter(x => x.startsWith(typed))])].map(x => ({ name: x, value: x }));
    }
    if (f.name === 'event') return await Promise.race([eventList(env, i, user, low, now).catch(() => []), sleep(2200).then(() => [])]);
  } catch (e) { console.log('discord event choices:', noIds((e && e.message) || e)); }
  return [];
}
async function eventList(env, i, user, low, now) {
  const did = didOf(user);
  if (!did) return [];
  const key = `${did}:${i.guild_id}`, v = evVerdicts.get(key);
  let ok = v && now < v.until ? v.ok : null;
  const fresh = !!evCache.list && now - evCache.at < 30e3;
  if (ok === null) {
    const c = await botCtx(env, [`dlinks/${did}`]), ol = c.more[0], why = officerWhy(env, c.cfg, i, ol);
    const [om, evs] = await Promise.all([why ? null : c.bot.get(`${c.g}/members/${ol.uid}`), why || fresh ? null : c.bot.query(c.g, 'events', [['start', '>=', now - DAY]])]);
    ok = !why && !officerWhy(env, c.cfg, i, ol, om);
    if (evVerdicts.size > 200) evVerdicts.clear();
    evVerdicts.set(key, { ok, until: now + 60e3 });
    if (evs) Object.assign(evCache, { list: evs, at: now });
  } else if (ok && !fresh) {
    const { bot, g } = await botDb(env);
    Object.assign(evCache, { list: await bot.query(g, 'events', [['start', '>=', now - DAY]]), at: now });
  }
  if (!ok) return [];
  const words = low.split(/\s+/).filter(Boolean);
  const typed = low ? parseDate(low, now) : null, day = typed && !typed.bad ? ymdOf(typed) : ''; // (a date as the date option takes it: that day's events too)
  return (evCache.list || []).filter(e => /^[\w-]{1,60}$/.test(e.id) && typeof e.start === 'number').sort((a, b) => a.start - b.start)
    .map(e => { const p = parisParts(e.start); return { name: `${dayName(p, false)} ${hmOf(p)} · ${clip(String(e.title || ''), 60) || 'Event'}${e.raiders ? ' · Raiders only' : ''}`, value: e.id, day: ymdOf(p) }; })
    .filter(x => x.day === day || words.every(w => x.name.toLowerCase().includes(w))).slice(0, 25).map(({ name, value }) => ({ name, value }));
}

// ── The posts ──
// The line-up, as the site works it out (app.js lineup), from the sign-ups.
function lineupOf(ev, sus) {
  const all = [...sus].sort((a, b) => (a.at || 0) - (b.at || 0));
  const order = new Map(all.filter(x => x.status !== 'no').map((x, n) => [x.uid, n + 1]));
  const size = ev.size || Infinity;
  const cap = { tank: ev.tanks || Infinity, healer: ev.healers || Infinity, dps: ev.size ? Math.max(0, ev.size - (ev.tanks || 0) - (ev.healers || 0)) : Infinity };
  const n = { tank: 0, healer: 0, dps: 0 };
  const raid = [], bench = [], tent = [], absent = [];
  const take = x => { raid.push(x); n[x.role] = (n[x.role] || 0) + 1; };
  const held = x => x.pick === 'confirmed' || x.pick === 'noshow';
  const wants = all.filter(x => x.status !== 'no' && x.pick !== 'bench' && (SU_IN.includes(x.status) || held(x)));
  wants.filter(held).forEach(take);
  for (const x of wants) {
    if (held(x)) continue;
    if ((n[x.role] || 0) < (cap[x.role] || Infinity) && raid.length < size) take(x); else bench.push({ x, why: 'full' });
  }
  for (const x of all) {
    if (raid.includes(x) || bench.some(b => b.x === x)) continue;
    if (x.status === 'no') absent.push(x);
    else if (x.status === 'maybe') tent.push(x);
    else bench.push({ x, why: x.pick === 'bench' ? 'officer' : 'self' });
  }
  const num = x => order.get(x.uid) || 0;
  raid.sort((a, b) => num(a) - num(b));
  bench.sort((a, b) => (a.why !== 'full') - (b.why !== 'full') || num(a.x) - num(b.x));
  return { raid, bench: bench.map(b => b.x), tent, absent, n, cap };
}
function durText(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min';
}
// The post's message: Discord's own time stamps show each player their own time.
function postOf(ev, sus, eid, cfg, role, now = Date.now()) {
  const [typeName, color] = EV_TYPES[ev.type] || EV_TYPES.other;
  const open = !!ev.signup && now < closesAt(ev);
  const emo = cfg.emoji || {};
  const who = x => { const ic = emo[`${x.cls}-${x.spec}`] || emo[x.cls]; return `${ic ? ic + ' ' : ''}${x.char}${x.status === 'late' ? ' *(late)*' : ''}`; };
  const list = (xs, sep, max) => {
    let out = '';
    for (let k = 0; k < xs.length; k++) {
      const next = (out ? sep : '') + who(xs[k]);
      if (out.length + next.length > max - 20) return `${out}${sep}… ${xs.length - k} more`;
      out += next;
    }
    return out || '—';
  };
  // the date, the time from start to end and the countdown, each with its icon, in each reader's own time
  const s = sec(ev.start), dur = Number(ev.dur) || 0;
  const time = `<t:${s}:t>${dur > 0 && dur < 1440 ? ` – <t:${s + dur * 60}:t>` : dur ? ` · ${durText(dur)}` : ''}`;
  const desc = [[`\u{1F5D3}\uFE0F <t:${s}:D>`, `\u23F0 ${time}`, `\u23F3 <t:${s}:R>`].join('\u2003')];
  if (ev.notes) desc.unshift(clip(String(ev.notes), 1500), ''); // the notes first, under the event's name
  const lu = ev.signup ? lineupOf(ev, sus) : null;
  if (lu) {
    desc.push('', [`\u{1F465} **${lu.raid.length}**${ev.size ? `/${ev.size}` : ''}`,
      open ? `\u{1F4DD} sign-ups close <t:${sec(closesAt(ev))}:R>` : '\u{1F512} sign-ups are closed'].join('\u2003'));
  }
  if (lu) desc.push('\u200b'); // an empty line above the roster (Discord drops empty lines at the end: an invisible character keeps it)
  const title = clip(String(ev.title), 250), footer = open ? 'Sign up with the buttons, or on BiSbound' : 'BiSbound';
  let fields = [];
  if (lu) {
    // three columns: the tanks with the healers under them, melee, ranged
    const capTxt = k => (Number.isFinite(lu.cap[k]) && lu.cap[k] > 0 ? `/${lu.cap[k]}` : '');
    const of = k => lu.raid.filter(x => x.role === k);
    const tanks = of('tank'), heals = of('healer'), melee = of('dps').filter(x => MELEE.has(`${x.cls}-${x.spec}`));
    const ranged = of('dps').filter(x => !melee.includes(x));
    const make = max => {
      const t = list(tanks, '\n', max / 2), hHead = `**Healers (${heals.length}${capTxt('healer')})**`;
      return [
        { name: `Tanks (${tanks.length}${capTxt('tank')})`, value: `${t}\n\n${hHead}\n${list(heals, '\n', max - t.length - hHead.length - 3)}`, inline: true },
        { name: `Melee (${melee.length})`, value: list(melee, '\n', max), inline: true },
        { name: `Ranged (${ranged.length})`, value: list(ranged, '\n', max), inline: true },
        ...[[lu.bench, 'Bench'], [lu.tent, 'Tentative'], [lu.absent, 'Absent']].filter(([xs]) => xs.length)
          .map(([xs, label]) => ({ name: `${label} (${xs.length})`, value: list(xs, ', ', max), inline: false })),
      ];
    };
    // Discord takes at most 6000 characters in a post: a long one shortens its lists until it fits
    const room = 5900 - desc.join('\n').length - title.length - typeName.length - footer.length;
    for (const max of [1024, 640, 400, 240, 120]) {
      fields = make(max);
      if (fields.reduce((n, f) => n + f.name.length + f.value.length, 0) <= room) break;
    }
  }
  const rows = [];
  if (open) {
    rows.push({ type: 1, components: [['yes', 3], ['late', 2], ['maybe', 2], ['bench', 2], ['no', 4]]
      .map(([s, style]) => ({ type: 2, style, label: SU_STATUS[s], custom_id: `su:${eid}:${s}` })) });
  }
  rows.push({ type: 1, components: [{ type: 2, style: 5, label: 'Open on BiSbound', url: evUrl(eid) }] });
  return {
    content: role ? `<@&${role}>` : '',
    embeds: [{
      author: { name: typeName }, title, url: evUrl(eid), color,
      description: desc.join('\n'), fields,
      footer: { text: footer },
      timestamp: new Date(ev.start).toISOString(),
    }],
    components: rows,
  };
}
const cancelledPost = post => ({
  content: post.role ? `<@&${post.role}>` : '',
  embeds: [{ title: 'This event was cancelled', description: 'It is no longer on the BiSbound calendar.', color: 0x5c5c5c }],
  components: [],
});
const digest = async s => b64url(await crypto.subtle.digest('SHA-1', enc(s)));

// Post an event, or bring its post up to date. Returns { ev, sus } (sus null when nothing was read; msg and hook: its
// post's message and webhook, when it has one; posted: posted just now; away: another run is moving it), or null when
// the event is gone.
// dposts/{eid}: { msg, hook, start, at, hash, open, role, gone, r1, r2, rm }. The post goes in the channel hookOf gives:
// when that changes (the event became Raiders only, or for everyone), it moves there. sus: its sign-ups, when the caller
// has them already; c.run: a budget that counts its Discord calls (/bisbound-event's, whose c.bot counts the rest).
async function syncEvent(env, c, eid, { ev, post, quiet = false, sus: given = null } = {}) {
  const { bot, g, cfg } = c;
  if (!cfg.on || !(c.hook || c.rhook)) return ev ? { ev, sus: null } : null;
  const path = `dposts/${eid}`;
  if (ev === undefined && post === undefined) [ev, post] = await bot.getAll([`${g}/events/${eid}`, `${g}/${path}`]);
  else if (ev === undefined) ev = await bot.get(`${g}/events/${eid}`);
  else if (post === undefined) post = await bot.get(`${g}/${path}`);
  const now = Date.now();
  const live = post && post.msg && !post.gone ? hookById(c, post.hook) : null; // the webhook its post is under
  const hook = ev ? hookOf(c, ev) : live;
  if (ev && live && (!hook || live.id !== hook.id)) {
    // in the wrong channel: the post and its reminders go (a Raiders-only event never stays where everyone sees it)
    for (const id of [post.msg, ...(Array.isArray(post.rm) ? post.rm : [])]) {
      const r = await dapi(env, 'DELETE', hookUrl(live, id), undefined, false, c.run);
      if (!r.ok && r.status !== 404) throw new Error(`move ${r.status} ${(await r.text()).slice(0, 200)}`);
    }
    // only the dposts read (once more if only a redraw changed it): one gone or for another message is another run's,
    // which moved the post already (so it isn't posted twice)
    if (post.ut) {
      for (let p = post, k = 0; ; k++) {
        try { await bot.commit([{ del: `${g}/${path}`, ut: p.ut }]); break; } catch (e) {
          if (!changedSince(e)) throw e;
          p = k ? null : await bot.get(`${g}/${path}`);
          if (!p || !p.ut || p.msg !== post.msg || p.hook !== post.hook) return { ev, sus: null, away: true };
        }
      }
    } else await bot.del(`${g}/${path}`);
    post = null;
  }
  if (!hook) return ev ? { ev, sus: null } : null; // a Raiders-only event without a Raider channel: not posted
  const mine = post && post.msg && post.hook === hook.id && !post.gone;
  if (!ev) { // cancelled: the post says so
    if (mine) {
      const r = await dapi(env, 'PATCH', hookUrl(hook, post.msg), { ...cancelledPost(post), allowed_mentions: { parse: [] } }, false, c.run);
      if (!r.ok && r.status !== 404) throw new Error(`edit ${r.status} ${(await r.text()).slice(0, 200)}`);
      await bot.set(`${g}/${path}`, { gone: true, upd: now, dirty: false }, { merge: true });
    }
    return null;
  }
  if (post && post.gone && post.hook === hook.id) return { ev, sus: null }; // deleted in Discord: left alone
  if (!mine && (now > evEnd(ev) || ev.start - now > POST_AHEAD)) return { ev, sus: null }; // not (yet) posted
  const sus = ev.signup ? given || await bot.query(g, 'signups', [['eid', '==', eid]]) : [];
  const raiderPost = !!c.rhook && hook.id === c.rhook.id;
  const role = mine ? post.role || '' : (!quiet && (raiderPost ? cfg.rrole : cfg.role)) || ''; // the Raider channel has its own ping
  const msg = postOf(ev, sus, eid, cfg, role, now);
  const hash = await digest(JSON.stringify(msg));
  const open = msg.components.length > 1;
  if (mine) {
    if (post.hash === hash) { // unchanged (one marked dirty is done too)
      if (post.dirty) await bot.set(`${g}/${path}`, { dirty: false }, { merge: true });
      return { ev, sus, msg: post.msg, hook };
    }
    const r = await dapi(env, 'PATCH', hookUrl(hook, post.msg), { ...msg, allowed_mentions: { parse: [] } }, false, c.run);
    if (r.status === 404) { // the post (or the webhook) was deleted in Discord
      const why = await r.json().catch(() => ({}));
      if (why.code === 10015) await bot.del(`${g}/bot/${raiderPost ? 'rhook' : 'hook'}`); // the webhook: nothing posts there until /bisbound-setup again
      else await bot.set(`${g}/${path}`, { gone: true, upd: now, dirty: false }, { merge: true });
      return { ev, sus };
    }
    if (!r.ok) throw new Error(`edit ${r.status} ${(await r.text()).slice(0, 200)}`);
    await bot.set(`${g}/${path}`, { hash, open, start: ev.start, upd: now, dirty: false }, { merge: true });
    return { ev, sus, msg: post.msg, hook };
  }
  // a new post: claim it first, so two runs at once don't both post it
  if (!post) { if (!(await bot.create(g, 'dposts', eid, { at: now, start: ev.start, msg: '', hook: hook.id }))) return { ev, sus }; }
  else if (!post.msg && post.hook === hook.id && now - (post.at || 0) < 60e3) return { ev, sus }; // being posted right now
  const r = await dapi(env, 'POST', `${hookUrl(hook)}?wait=true`, {
    ...msg, username: 'BiSbound', avatar_url: `${SITE}icon-192.png`, allowed_mentions: { parse: [], roles: role ? [role] : [] },
  }, false, c.run);
  if (!r.ok) {
    const text = (await r.text()).slice(0, 200);
    await bot.del(`${g}/${path}`).catch(() => {});
    if (r.status === 404) await bot.del(`${g}/bot/${raiderPost ? 'rhook' : 'hook'}`).catch(() => {});
    throw new Error(`post ${r.status} ${text}`);
  }
  const m = await r.json();
  await bot.set(`${g}/${path}`, { msg: m.id, hook: hook.id, start: ev.start, at: now, upd: now, hash, open, role, gone: false, r1: 0, r2: 0, rm: [], dirty: false });
  return { ev, sus, posted: true, msg: m.id, hook };
}

// Every event from yesterday on: post the new ones, redraw when sign-ups close, cancel the gone ones, remind.
async function syncAll(env, c, quiet = false) {
  const { bot, g, cfg } = c;
  const out = { posted: 0, synced: 0, reminded: 0, more: false };
  if (!cfg.on || !(c.hook || c.rhook)) return { ...out, off: true };
  const now = Date.now();
  const [evs, posts] = await Promise.all([
    bot.query(g, 'events', [['start', '>=', now - DAY]]),
    bot.query(g, 'dposts', [['start', '>=', now - DAY]]),
  ]);
  const byId = new Map(posts.map(p => [p.id, p]));
  if (!(c.left > 0)) c.left = 30;
  for (const ev of evs.sort((a, b) => a.start - b.start)) {
    const post = byId.get(ev.id) || null;
    byId.delete(ev.id);
    const hook = hookOf(c, ev);
    const live = post && post.msg && !post.gone ? hookById(c, post.hook) : null;
    const moved = !!live && (!hook || live.id !== hook.id); // its post is in the other channel
    const mine = !!hook && !moved && post && post.msg && post.hook === hook.id && !post.gone;
    const open = !!ev.signup && now < closesAt(ev);
    // due: in the wrong channel, sign-ups opened or closed, marked dirty (sign-ups deleted in bulk), or not posted yet
    const due = moved || (!!hook && (mine ? post.open !== open || !!post.dirty : !(post && post.gone && post.hook === hook.id) && now < evEnd(ev) && ev.start - now <= POST_AHEAD));
    if (due) {
      const cost = COST.sync + (moved ? 2 + (Array.isArray(post.rm) ? post.rm.length : 0) : 0);
      if (c.left < cost) { out.more = true; continue; }
      c.left -= cost;
      const r = await syncEvent(env, c, ev.id, { ev, post, quiet });
      if (r && r.posted) out.posted++; else out.synced++;
    }
    if (mine && !quiet) out.reminded += await remind(env, c, ev, post, now);
  }
  for (const post of byId.values()) { // the event is gone (the site's message about it didn't come through)
    if (post.msg && hookById(c, post.hook) && !post.gone && c.left >= 2) { c.left -= 2; await syncEvent(env, c, post.id, { ev: null, post }); out.synced++; }
  }
  return out;
}

// Reminders, each once: before sign-ups close (the linked players, and the Discord-only players who can sign up, who
// haven't answered) and at the start (the line-up).
// When the event is over, they're deleted again.
async function remind(env, c, ev, post, now) {
  const { bot, g, cfg } = c;
  const hook = hookOf(c, ev);
  if (!hook) return 0;
  const path = `${g}/dposts/${ev.id}`;
  const rm = Array.isArray(post.rm) ? post.rm : [];
  if (now > evEnd(ev)) {
    if (!rm.length || c.left < rm.length + 1) return 0;
    c.left -= rm.length + 1;
    for (const id of rm) await dapi(env, 'DELETE', hookUrl(hook, id), undefined, false);
    await bot.set(path, { rm: [] }, { merge: true });
    return 0;
  }
  if (!ev.signup) return 0;
  const close = closesAt(ev);
  const r1 = cfg.remind > 0 && !post.r1 && now < close && now >= close - cfg.remind * 36e5 && now - (post.at || 0) > 30 * 60e3;
  const r2 = cfg.start > 0 && !post.r2 && now < ev.start && now >= ev.start - cfg.start * 60e3;
  if (!r1 && !r2) return 0;
  const which = r1 ? 'r1' : 'r2';
  if (c.left < COST[which]) return 0; // next time
  c.left -= COST[which];
  await bot.set(path, { [which]: now }, { merge: true }); // once, also if posting it fails
  const [links, sus] = await Promise.all([bot.query(g, 'dlinks'), bot.query(g, 'signups', [['eid', '==', ev.id]])]);
  const did = new Map(links.map(l => [l.uid, l.id]));
  const jump = `[To the event](${jumpUrl(hook, post)})`;
  let text, users;
  if (r1) {
    const [members, away] = await Promise.all([bot.query(g, 'members'), bot.query(g, 'away')]);
    const byId = new Map(members.map(m => [m.id, m]));
    // in the guild here; a Discord-only player only while let in, the bot takes their sign-ups and the roster has them
    const ok = l => {
      const m = byId.get(l.uid);
      if (!m || !APPROVED.includes(m.status)) return false;
      return !isDiscordUid(l.uid) || (!!cfg.donly && m.via === 'discord' && m.status === 'member' && m.until > now);
    };
    const answered = new Set(sus.map(x => x.uid));
    const day = dayOf(ev.start);
    const off = new Set(away.filter(a => (a.list || []).some(r => r && r.from <= day && day <= r.to)).map(a => a.id));
    users = links.filter(l => ok(l) && !answered.has(l.uid) && !off.has(l.uid) && (!ev.raiders || raiderLink(l, byId.get(l.uid)))).map(l => l.id).slice(0, 80);
    if (!users.length) return 0;
    text = `**${ev.title}** <t:${sec(ev.start)}:f>: sign-ups close <t:${sec(close)}:R>. Not answered yet: ${users.map(u => `<@${u}>`).join(' ')}\n${jump}`;
  } else {
    const lu = lineupOf(ev, sus);
    if (!lu.raid.length) return 0;
    users = lu.raid.map(x => did.get(x.uid)).filter(Boolean).slice(0, 80);
    const names = lu.raid.map(x => (did.get(x.uid) ? `<@${did.get(x.uid)}>` : `**${x.char}**`));
    text = clip(`**${ev.title}** at <t:${sec(ev.start)}:t> (<t:${sec(ev.start)}:R>). Line-up: ${names.join(' ')}`, 1900) + `\n${jump}`;
  }
  const r = await dapi(env, 'POST', `${hookUrl(hook)}?wait=true`, { content: text, username: 'BiSbound', avatar_url: `${SITE}icon-192.png`, allowed_mentions: { parse: [], users } }, false);
  if (!r.ok) throw new Error(`reminder ${r.status} ${(await r.text()).slice(0, 200)}`);
  const m = await r.json();
  await bot.set(path, { rm: [...rm, m.id].slice(-5) }, { merge: true });
  return 1;
}

// ── From the site ──
// POST /discord/link { code }: link the Discord account in the code to the signed-in player. Without a code: a fresh
// sign-in on the site keeps their link going (and says which Discord account it is).
async function linkFromSite(env, who, body) {
  const c = await botCtx(env);
  const uid = who.sub;
  const claims = claimsOf(who);
  const seen = (Number(who.auth_time) || 0) * 1000;
  const mine = await c.bot.query(c.g, 'dlinks', [['uid', '==', uid]]);
  if (body.code) {
    const x = await readLinkCode(env, body.code);
    if (!x) return [400, { error: 'code' }]; // old or not ours
    const [m, was, dm, donly, ohook] = await c.bot.getAll([`${c.g}/members/${uid}`, `${c.g}/dlinks/${x.d}`, `${c.g}/members/discord-${x.d}`, `${c.g}/bot/donly`, `${c.g}/bot/ohook`]);
    if (!m || !APPROVED.includes(m.status)) return [403, { error: 'member' }];
    // it signed up from Discord without BiSbound until now: that moves to the account, which signs up as the player (so
    // only with a sign-in the rules still take: at most 14 days old)
    const move = (was && was.uid === `discord-${x.d}`) || (dm && dm.via === 'discord');
    if (move && Date.now() - seen > LINK_MS) return [403, { error: 'stale' }];
    const mv = move ? await moveDiscordOnly(env, c, x.d, uid, claims, m, dm && dm.via === 'discord' ? dm : null, donly, ohook, was) : null;
    for (const l of mine) if (l.id !== x.d) await c.bot.del(`${c.g}/dlinks/${l.id}`); // one Discord account each
    await c.bot.set(`${c.g}/dlinks/${x.d}`, { uid, name: m.name, dname: x.n, claims, seen, at: Date.now() });
    return [200, { ok: true, dname: x.n, ...(mv ? { moved: mv.moved, lost: mv.lost } : {}) }];
  }
  for (const l of mine) if (seen > (l.seen || 0)) await c.bot.set(`${c.g}/dlinks/${l.id}`, { seen, claims }, { merge: true });
  return [200, { links: mine.map(l => ({ dname: l.dname || '' })) }];
}
// A Discord-only player links a BiSbound account: their sign-ups for events still open that they haven't answered on
// the site are made again as the player (so the rules check them as on the site; one the account may not make, say a
// Raiders-only event, is left out), at most 16; then every Discord-only sign-up, the entry (an officer's block stays),
// the officers' notice and the Blizzard ids go. The events' posts are redrawn by the next round (dirty). Returns
// { moved: the events moved, lost: how many open ones didn't move (over 16, or the rules refused) }.
async function moveDiscordOnly(env, c, did, uid, claims, m, dm, donly, ohook, link) {
  const { bot, g } = c;
  const old = `discord-${did}`, now = Date.now();
  const [sus, evs] = await Promise.all([bot.query(g, 'signups', [['uid', '==', old]]), bot.query(g, 'events', [['start', '>=', now - DAY]])]);
  const open = new Map(evs.filter(e => e.signup && now < closesAt(e)).map(e => [e.id, e]));
  const soon = evs.filter(e => sus.some(s => s.eid === e.id));
  const got = await bot.getAll(soon.flatMap(e => [`${g}/signups/${e.id}_${uid}`, `${g}/dposts/${e.id}`]));
  const mineAt = new Map(soon.map((e, n) => [e.id, { own: got[2 * n], post: got[2 * n + 1] }]));
  const want = sus.filter(s => open.has(s.eid) && !mineAt.get(s.eid).own), todo = want.slice(0, 16);
  const moved = [];
  if (todo.length) {
    const me = await firestore(env, uid, claims);
    for (const s of todo) {
      const doc = { eid: s.eid, uid, name: m.name, charId: s.charId, char: s.char, cls: s.cls, spec: s.spec, role: s.role, status: s.status, note: s.note || '', raiders: !!open.get(s.eid).raiders, pick: '', at: now };
      try { if (await me.create(g, 'signups', `${s.eid}_${uid}`, doc)) moved.push(s.eid); } catch (e) { if (e.status !== 403) throw e; }
    }
  }
  const writes = [
    ...sus.map(s => ({ del: `${g}/signups/${s.id}` })),
    ...soon.map(e => mineAt.get(e.id).post).filter(p => p && p.msg && !p.gone).map(p => ({ path: `${g}/dposts/${p.id}`, data: { dirty: true }, mask: ['dirty'], exists: true })),
    ...(dm && dm.status !== 'blocked' ? [{ del: `${g}/members/${old}` }] : []),
  ];
  await commitParts(bot, writes);
  await forgetBotData(env, c, did, donly, ohook);
  return { moved, lost: want.length - moved.length }; // lost: open ones that didn't move (over 16, or the rules refused)
}
// POST /discord/sync { eids }: the site changed these events or their sign-ups. One run per event at a time; changes
// that come in meanwhile make it run once more after.
const syncing = new Map(); // eid → { again, done }
function queueSync(env, eid) {
  const s = syncing.get(eid);
  if (s) { s.again = true; return s.done; }
  const st = { again: false };
  st.done = (async () => {
    try {
      do { st.again = false; await syncEvent(env, await botCtx(env), eid); } while (st.again);
    } catch (e) { console.log('discord sync', eid, String((e && e.message) || e)); } finally { syncing.delete(eid); }
  })();
  syncing.set(eid, st);
  return st.done;
}

// GET /discord/register: the commands, and the class and spec icons as the bot's emojis. Opened while setting up.
let registeredAt = 0;
async function register(env) {
  const out = (code, html) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>BiSbound on Discord</title><body style="font:16px/1.5 system-ui;max-width:40rem;margin:2rem auto;padding:0 1rem">${html}`,
    { status: code, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  if (!discordReady(env)) return out(500, '<p>Set DISCORD_APP_ID, DISCORD_PUBLIC_KEY and DISCORD_BOT_TOKEN (and the Firebase ones) on the worker first.</p>');
  if (Date.now() - registeredAt < 30e3) return out(429, '<p>Just done. Try again in half a minute.</p>');
  registeredAt = Date.now();
  const app = env.DISCORD_APP_ID;
  const cmds = [
    { name: CMD_ME, type: 1, description: 'Link your Discord account to BiSbound, and see your next events', contexts: [0], integration_types: [0] },
    {
      name: CMD_SETUP, type: 1, description: 'Post BiSbound\'s events in this channel (run it again to change the settings)', contexts: [0], integration_types: [0],
      default_member_permissions: '32', // Manage Server
      options: [
        { type: 8, name: 'ping', description: 'A role to mention when a new event is posted (default: none)' },
        { type: 4, name: 'reminder', description: 'Hours before sign-ups close: mention who hasn\'t answered (0: off; default 24)', min_value: 0, max_value: 72 },
        { type: 4, name: 'start', description: 'Minutes before the start: mention the line-up (0: off; default 30)', min_value: 0, max_value: 180 },
        { type: 5, name: 'off', description: 'Stop posting events (with raiders: Raiders-only events; with officers: signing up without BiSbound)' },
        { type: 5, name: 'raiders', description: 'Make this the channel for Raiders-only events (only Raiders and officers should see it)' },
        { type: 5, name: 'officers', description: 'Make this the officers\' channel: requests to sign up without BiSbound come here (turns that on)' },
      ],
    },
    eventCmd(), // /bisbound-event (Events from Discord)
  ];
  const r = await dapi(env, 'PUT', `/applications/${app}/commands`, cmds);
  if (!r.ok) return out(502, `<p>Discord didn't take the commands (${r.status}). Check DISCORD_APP_ID and DISCORD_BOT_TOKEN.</p>`);
  // The class and spec icons as the bot's emojis. Discord keeps them, so only the missing ones are added, at most 20 a
  // run (two requests each, and Cloudflare allows 50 a run): the first time, this page asks to be opened again.
  const want = [...CLASSES.map(c => [c, `classicon_${c}`]), ...Object.entries(SPEC_ICONS)];
  const emoji = {};
  let added = 0, stop = '';
  try {
    const have = await dapi(env, 'GET', `/applications/${app}/emojis`);
    if (!have.ok) throw new Error(`Discord didn't list the emojis (${have.status})`);
    const items = (await have.json()).items || [];
    for (const [key, icon] of want) {
      const name = emojiName(key);
      let e = items.find(x => x.name === name);
      if (!e && !stop && added < 20) {
        added++;
        const img = await fetch(`https://wow.zamimg.com/images/wow/icons/large/${icon}.jpg`);
        if (img.ok) {
          const data = `data:image/jpeg;base64,${btoa(String.fromCharCode(...new Uint8Array(await img.arrayBuffer())))}`;
          const add = await dapi(env, 'POST', `/applications/${app}/emojis`, { name, image: data });
          if (add.ok) e = await add.json(); else stop = `Discord didn't take ${name} (${add.status})`;
        }
      }
      if (e) emoji[key] = `<:${e.name}:${e.id}>`;
    }
    const { bot, g } = await botCtx(env);
    await bot.set(`${g}/bot/config`, { emoji }, { merge: true });
  } catch (e) { stop = String((e && e.message) || e).slice(0, 200); }
  const left = want.length - Object.keys(emoji).length;
  const note = left ? ` ${left} still to add${stop ? ` (${stop})` : ''}: open this page again in a minute.` : stop ? ` (${stop})` : '';
  const invite = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(app)}&scope=bot+applications.commands&permissions=536871936`;
  return out(200, `<h1>BiSbound on Discord</h1><p>Commands registered: <b>/${CMD_ME}</b>, <b>/${CMD_SETUP}</b> and <b>/${CMD_EVENT}</b>. Class and spec icons: ${Object.keys(emoji).length} of ${want.length}.${note}</p>
<p>Next: <a href="${invite}">add the bot to your Discord server</a> (it asks for View Channels and Manage Webhooks). Then type <b>/${CMD_SETUP}</b> in the channel for events.</p>
<p>For players without a BiSbound account: type <b>/${CMD_SETUP} officers:True</b> in a private officers' channel. Their requests to sign up from Discord come there, with Let in / Decline buttons.</p>
<p><b>/${CMD_EVENT}</b>: officers, the guild leader and the webmaster add, change and cancel calendar events. Discord shows it to members with Manage Events; to let your officer role use it without that, go to Server Settings → Integrations → BiSbound.</p>`);
}
