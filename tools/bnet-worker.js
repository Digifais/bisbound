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
 * Players link their Discord account to BiSbound once (the first button they click asks for it); a sign-up from Discord
 * is saved as the player themself, so firestore.rules check it as on the site. It only signs up a player whose last
 * sign-in on the site is at most 14 days old (the rules' guild check). Setting it up:
 *   1. https://discord.com/developers/applications: New Application, "BiSbound". Under Installation set Install Link to
 *      None; under Bot turn Public Bot off. Copy the Application ID and Public Key (General Information) and the bot's
 *      token (Bot: Reset Token) into the variables above.
 *   2. General Information: Interactions Endpoint URL = this worker's /discord address,
 *      e.g. https://bis-tracker-bnet.digifais.workers.dev/discord (Discord checks it right away: deploy the worker first).
 *   3. Open this worker's /discord/register address: it adds the commands and the class and spec icons (as the bot's
 *      emojis; the first time, it asks to be opened again for the rest), and links to adding the bot to your server.
 *   4. In the channel for events, type /bisbound-setup (needs Manage Server). Options: ping (a role to mention when an
 *      event is posted), reminder (hours before sign-ups close: mention the linked players who haven't answered; 0 is
 *      off, default 24), start (minutes before the start: mention the line-up; 0 off, default 30), off (stop posting).
 *      Raiders-only events (the event form's switch) go in a channel of their own, which only Raiders and officers can
 *      see in Discord: type /bisbound-setup raiders:True there (ping: the role to mention there, e.g. @Raider;
 *      raiders:True off:True stops it). Without it, Raiders-only events aren't posted. When an event is switched to or
 *      from Raiders only, its post moves to the other channel. Who may sign up is the in-game rank (firestore.rules),
 *      not the Discord role: the channel only decides who sees the post.
 *   5. The Cron Trigger every 15 minutes (see Clean-up): it posts events 14 days ahead, closes sign-ups on the posts,
 *      sends the reminders and deletes them after the event.
 * POST /discord: what players click (Discord signs each request). GET /discord/register: step 3. From the site, with
 * the header Authorization: Bearer <Firebase ID token>: POST /discord/link { code } links the Discord account in a
 * "Link to BiSbound" button's code (the site's #dlink=<code>); without a code it renews the link after a sign-in.
 * POST /discord/sync { eids: [event ids] }: the site changed these events or their sign-ups (answers 202 at once).
 * Firestore, under guilds/{gid}: bot/config (settings; members can read it), bot/hook and bot/rhook (the webhooks of
 * the channel for everyone and the Raider channel: only the bot),
 * dposts/{eid} (the post of each event) and dlinks/{Discord id} (whose BiSbound account: { uid, name, dname, claims,
 * seen }). The bot signs in as "svc-discord" (claim discord: true).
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
    // the site: link a Discord account, or say what changed
    if (path === '/discord/link' || path === '/discord/sync') {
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
  // the roster refresh; every 15 minutes the Discord bot's round. A failed run throws, so it shows as an error under the worker's past cron events (and in its logs).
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
        const c = await botCtx(env);
        const r = await syncAll(env, { ...c, left: 42 - github });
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
  const key = (g.key && g.key.href) || String(g.id);
  let hit = rosters.get(key);
  if (!hit || Date.now() - hit.at > ROSTER_MS) {
    const list = await rosterOf(g, region, bearer);
    if (!list) return null;
    if (rosters.size > 20) rosters.clear();
    hit = { at: Date.now(), list };
    rosters.set(key, hit);
  }
  const r = (hit.list.find(x => x.id === s.id) || {}).rank;
  return Number.isInteger(r) && r >= 0 && r <= 9 ? r : null;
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
  if (!res.ok) throw new Error('token ' + res.status);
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
  const raiderRank = /^\d{1,2}$/.test(String(env.RAIDER_RANK || '').trim()) ? Number(env.RAIDER_RANK) : 2;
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
  return { guild: name, bis, raid: best.rank <= raiderRank, gchar: `${best.c.n} ${best.c.s}`.slice(0, 40) };
}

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
// writes as "svc-discord" (claim discord: true), and a sign-up from Discord is saved as the player themself: their
// Firebase sign-in, made here, so firestore.rules checks it as if they used the site.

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
const CMD_ME = 'bisbound', CMD_SETUP = 'bisbound-setup';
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
  const doc = d => ({ id: d.name.slice(d.name.lastIndexOf('/') + 1), ...fromFields(d.fields) });
  const fail = async (what, r) => { const e = new Error(`${what}: ${r.status} ${(await r.text()).slice(0, 200)}`); e.status = r.status; throw e; };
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
    // the whole document; with merge only the fields given
    async set(path, data, { merge = false } = {}) {
      const mask = merge ? '?' + Object.keys(data).map(k => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&') : '';
      const r = await call(`${base}/${path}${mask}`, { method: 'PATCH', body: JSON.stringify({ fields: toFields(data) }) });
      if (!r.ok) await fail(`set ${path}`, r);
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
async function botCtx(env, more = []) {
  const bot = await firestore(env, BOT_UID, { discord: true });
  if (!siteGid) { const c = await bot.get('site/config'); siteGid = c && c.gid; }
  if (!siteGid) throw new Error('site/config has no gid: open BiSbound as the webmaster first');
  const g = `guilds/${siteGid}`;
  const [cfg, hook, rhook, ...rest] = await bot.getAll([`${g}/bot/config`, `${g}/bot/hook`, `${g}/bot/rhook`, ...more.map(p => `${g}/${p}`)]);
  return { bot, g, cfg: cfg || {}, hook, rhook, more: rest };
}
// Where an event's post goes: the Raider channel for a Raiders-only event (none without one), else the channel for everyone
const hookOf = (c, ev) => (ev && ev.raiders ? c.rhook : c.hook) || null;
const hookById = (c, id) => [c.hook, c.rhook].find(h => h && h.id === id) || null;
// Does a Discord link's player see Raiders-only events? As firestore.rules isRaider(), from the claims of their last sign-in.
const WEBMASTER = 'bnet-131962126'; // firestore.rules isWebmaster()
const raiderLink = l => !!l && (l.uid === WEBMASTER || (l.claims && (l.claims.raid === true || ['owner', 'officer'].includes(l.claims.bis))));

// Discord's API. A webhook's own address needs no bot token. Asked to slow down, it waits once.
async function dapi(env, method, path, body, bot = true) {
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
  if (i.type === 2 && i.data) {
    if (i.data.name === CMD_SETUP) return later(env, ctx, i, () => setupCommand(env, i, user));
    if (i.data.name === CMD_ME) return later(env, ctx, i, () => meCommand(env, user));
  }
  if (i.type === 3 && i.data) {
    const [kind, eid, status] = String(i.data.custom_id || '').split(':');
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
function later(env, ctx, i, work, update = false) {
  ctx.waitUntil((async () => {
    let out;
    try { out = await work(); } catch (e) {
      console.log('discord:', String((e && e.stack) || e));
      out = { content: 'Something went wrong on BiSbound\'s side. Try again in a minute, or use the site.', components: [siteRow()] };
    }
    const r = await dapi(env, 'PATCH', `/webhooks/${env.DISCORD_APP_ID}/${i.token}/messages/@original`,
      { content: '', embeds: [], components: [], allowed_mentions: { parse: [] }, ...out }, false);
    if (!r.ok) console.log('discord answer:', r.status, (await r.text()).slice(0, 300));
  })());
  return dreply(update ? { type: 6 } : { type: 5, data: { flags: 64 } });
}
const siteRow = eid => ({ type: 1, components: [{ type: 2, style: 5, label: 'Open BiSbound', url: eid ? evUrl(eid) : SITE }] });
async function linkAnswer(env, user, why) {
  return {
    content: `${why}\nThe button opens BiSbound, where you sign in (if you aren't already) and confirm it's you. You do this once.`,
    components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Link to BiSbound', url: `${SITE}#dlink=${await linkCode(env, user)}` }] }],
  };
}

// A sign-up button (or the character menu after it).
async function signUp(env, user, eid, status, choice) {
  const c0 = await botCtx(env, [`dlinks/${user.id}`]);
  const { g, cfg, more: [link] } = c0;
  if (!cfg.on) return { content: 'Signing up from Discord is off. Sign up on BiSbound.', components: [siteRow(eid)] };
  if (!link) return linkAnswer(env, user, 'First link your Discord account to your BiSbound account, then click the button again.');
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
  // the post shows it now; and where that puts them
  const done = await syncEvent(env, c0, eid, { ev });
  const sus = (done && done.sus) || await c0.bot.query(g, 'signups', [['eid', '==', eid]]);
  const mine = sus.find(x => x.uid === link.uid);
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
  out.components.push(siteRow(eid));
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
  const c = await botCtx(env, [`dlinks/${user.id}`]);
  const { bot, g, cfg, more: [link] } = c;
  if (!link) return linkAnswer(env, user, 'Link your Discord account to your BiSbound account, to sign up for events with the buttons here.');
  const now = Date.now();
  const evs = await bot.query(g, 'events', [['start', '>=', now]]);
  const next = evs.filter(e => e.signup && e.start - now < POST_AHEAD && (!e.raiders || raiderLink(link))).sort((a, b) => a.start - b.start).slice(0, 8);
  const got = await bot.getAll(next.flatMap(e => [`${g}/signups/${e.id}_${link.uid}`, `${g}/dposts/${e.id}`]));
  const lines = next.map((e, n) => {
    const s = got[2 * n], p = got[2 * n + 1];
    const hook = hookOf(c, e);
    const where = p && p.msg && !p.gone && hook && p.hook === hook.id ? jumpUrl(hook, p) : evUrl(e.id);
    return `[${e.title}](${where}) <t:${sec(e.start)}:f>: ${s ? `**${SU_STATUS[s.status] || s.status}**` : now < closesAt(e) ? 'not answered' : 'sign-ups closed'}`;
  });
  const stale = now - (link.seen || 0) > LINK_MS;
  return {
    content: `Linked to BiSbound as **${link.name}**. To unlink, go to Settings on BiSbound.`
      + (stale ? '\n**Your last sign-in on BiSbound is more than 14 days ago:** open the site once to keep signing up from here.' : '')
      + `\n\n${lines.length ? lines.join('\n') : 'No events with sign-ups in the next two weeks.'}`,
    components: [siteRow()],
  };
}

// /bisbound-setup in a channel: BiSbound posts its events there.
async function setupCommand(env, i, user) {
  if (!i.guild_id || !i.member || (BigInt(i.member.permissions || 0) & 32n) === 0n) return { content: 'Only someone with Manage Server can do this.' };
  const opts = Object.fromEntries(((i.data && i.data.options) || []).map(o => [o.name, o.value]));
  const c = await botCtx(env);
  const { bot, g, cfg } = c;
  if (cfg.on && cfg.server && cfg.server !== i.guild_id) return { content: 'BiSbound already posts in another Discord server. Run `/bisbound-setup off:True` there first.' };
  if (opts.raiders) return raiderSetup(env, i, user, c, opts);
  if (opts.off) {
    await bot.set(`${g}/bot/config`, { on: false, by: nameOf(user), at: Date.now() }, { merge: true });
    return { content: 'BiSbound stopped posting events. Its posts stay, without updates; their buttons no longer sign anyone up. Run `/bisbound-setup` to start again.' };
  }
  const ch = i.channel || {};
  if (![0, 5].includes(ch.type)) return { content: 'Run this in a text channel: BiSbound posts events in the channel where you run it.' };
  if (c.rhook && c.rhook.channel === i.channel_id) return { content: 'This is the channel for Raiders-only events. Run `/bisbound-setup` (without raiders) in the channel everyone sees.' };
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
  let hook = c.rhook && c.rhook.channel === i.channel_id ? c.rhook : null;
  if (hook && !(await dapi(env, 'GET', hookUrl(hook), undefined, false)).ok) hook = null; // deleted in Discord
  if (!hook) {
    const r = await dapi(env, 'POST', `/channels/${i.channel_id}/webhooks`, { name: 'BiSbound' });
    if (r.status === 403) return { content: 'BiSbound can\'t post here: give it the **Manage Webhooks** permission in this channel, then run this again.' };
    if (!r.ok) throw new Error(`webhook ${r.status} ${(await r.text()).slice(0, 300)}`);
    const w = await r.json();
    hook = { id: w.id, token: w.token, channel: i.channel_id, server: i.guild_id };
    await bot.set(`${g}/bot/rhook`, hook);
    if (c.rhook && c.rhook.id !== hook.id) await dapi(env, 'DELETE', hookUrl(c.rhook), undefined, false).catch(() => {}); // the old Raider channel's
  }
  // who sees this channel: does it keep @everyone out (the server's default role has the server's own id)?
  let open = null;
  const cr = await dapi(env, 'GET', `/channels/${i.channel_id}`);
  if (cr.ok) {
    const chan = await cr.json().catch(() => ({}));
    open = !(chan.permission_overwrites || []).some(o => o && o.id === i.guild_id && (BigInt(o.deny || 0) & 1024n)); // 1024: View Channel
  }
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

// Post an event, or bring its post up to date. Returns { ev, sus } (sus null when nothing was read), or null when the
// event is gone. dposts/{eid}: { msg, hook, start, at, hash, open, role, gone, r1, r2, rm }. The post goes in the
// channel hookOf gives: when that changes (the event became Raiders only, or for everyone), it moves there.
async function syncEvent(env, c, eid, { ev, post, quiet = false } = {}) {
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
      const r = await dapi(env, 'DELETE', hookUrl(live, id), undefined, false);
      if (!r.ok && r.status !== 404) throw new Error(`move ${r.status} ${(await r.text()).slice(0, 200)}`);
    }
    await bot.del(`${g}/${path}`);
    post = null;
  }
  if (!hook) return ev ? { ev, sus: null } : null; // a Raiders-only event without a Raider channel: not posted
  const mine = post && post.msg && post.hook === hook.id && !post.gone;
  if (!ev) { // cancelled: the post says so
    if (mine) {
      const r = await dapi(env, 'PATCH', hookUrl(hook, post.msg), { ...cancelledPost(post), allowed_mentions: { parse: [] } }, false);
      if (!r.ok && r.status !== 404) throw new Error(`edit ${r.status} ${(await r.text()).slice(0, 200)}`);
      await bot.set(`${g}/${path}`, { gone: true, upd: now }, { merge: true });
    }
    return null;
  }
  if (post && post.gone && post.hook === hook.id) return { ev, sus: null }; // deleted in Discord: left alone
  if (!mine && (now > evEnd(ev) || ev.start - now > POST_AHEAD)) return { ev, sus: null }; // not (yet) posted
  const sus = ev.signup ? await bot.query(g, 'signups', [['eid', '==', eid]]) : [];
  const raiderPost = !!c.rhook && hook.id === c.rhook.id;
  const role = mine ? post.role || '' : (!quiet && (raiderPost ? cfg.rrole : cfg.role)) || ''; // the Raider channel has its own ping
  const msg = postOf(ev, sus, eid, cfg, role, now);
  const hash = await digest(JSON.stringify(msg));
  const open = msg.components.length > 1;
  if (mine) {
    if (post.hash === hash) return { ev, sus };
    const r = await dapi(env, 'PATCH', hookUrl(hook, post.msg), { ...msg, allowed_mentions: { parse: [] } }, false);
    if (r.status === 404) { // the post (or the webhook) was deleted in Discord
      const why = await r.json().catch(() => ({}));
      if (why.code === 10015) await bot.del(`${g}/bot/${raiderPost ? 'rhook' : 'hook'}`); // the webhook: nothing posts there until /bisbound-setup again
      else await bot.set(`${g}/${path}`, { gone: true, upd: now }, { merge: true });
      return { ev, sus };
    }
    if (!r.ok) throw new Error(`edit ${r.status} ${(await r.text()).slice(0, 200)}`);
    await bot.set(`${g}/${path}`, { hash, open, start: ev.start, upd: now }, { merge: true });
    return { ev, sus };
  }
  // a new post: claim it first, so two runs at once don't both post it
  if (!post) { if (!(await bot.create(g, 'dposts', eid, { at: now, start: ev.start, msg: '', hook: hook.id }))) return { ev, sus }; }
  else if (!post.msg && post.hook === hook.id && now - (post.at || 0) < 60e3) return { ev, sus }; // being posted right now
  const r = await dapi(env, 'POST', `${hookUrl(hook)}?wait=true`, {
    ...msg, username: 'BiSbound', avatar_url: `${SITE}icon-192.png`, allowed_mentions: { parse: [], roles: role ? [role] : [] },
  }, false);
  if (!r.ok) {
    const text = (await r.text()).slice(0, 200);
    await bot.del(`${g}/${path}`).catch(() => {});
    if (r.status === 404) await bot.del(`${g}/bot/${raiderPost ? 'rhook' : 'hook'}`).catch(() => {});
    throw new Error(`post ${r.status} ${text}`);
  }
  const m = await r.json();
  await bot.set(`${g}/${path}`, { msg: m.id, hook: hook.id, start: ev.start, at: now, upd: now, hash, open, role, gone: false, r1: 0, r2: 0, rm: [] });
  return { ev, sus, posted: true };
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
    const due = moved || (!!hook && (mine ? post.open !== open : !(post && post.gone && post.hook === hook.id) && now < evEnd(ev) && ev.start - now <= POST_AHEAD));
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

// Reminders, each once: before sign-ups close (the linked players who haven't answered) and at the start (the line-up).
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
    const ok = new Set(members.filter(m => APPROVED.includes(m.status)).map(m => m.id));
    const answered = new Set(sus.map(x => x.uid));
    const day = dayOf(ev.start);
    const off = new Set(away.filter(a => (a.list || []).some(r => r && r.from <= day && day <= r.to)).map(a => a.id));
    users = links.filter(l => ok.has(l.uid) && !answered.has(l.uid) && !off.has(l.uid) && (!ev.raiders || raiderLink(l))).map(l => l.id).slice(0, 80);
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
  const claims = {};
  if (typeof who.guild === 'string') claims.guild = who.guild;
  if (typeof who.bis === 'string') claims.bis = who.bis;
  if (typeof who.raid === 'boolean') claims.raid = who.raid;
  const seen = (Number(who.auth_time) || 0) * 1000;
  const mine = await c.bot.query(c.g, 'dlinks', [['uid', '==', uid]]);
  if (body.code) {
    const x = await readLinkCode(env, body.code);
    if (!x) return [400, { error: 'code' }]; // old or not ours
    const m = await c.bot.get(`${c.g}/members/${uid}`);
    if (!m || !APPROVED.includes(m.status)) return [403, { error: 'member' }];
    for (const l of mine) if (l.id !== x.d) await c.bot.del(`${c.g}/dlinks/${l.id}`); // one Discord account each
    await c.bot.set(`${c.g}/dlinks/${x.d}`, { uid, name: m.name, dname: x.n, claims, seen, at: Date.now() });
    return [200, { ok: true, dname: x.n }];
  }
  for (const l of mine) if (seen > (l.seen || 0)) await c.bot.set(`${c.g}/dlinks/${l.id}`, { seen, claims }, { merge: true });
  return [200, { links: mine.map(l => ({ dname: l.dname || '' })) }];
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
        { type: 5, name: 'off', description: 'Stop posting events (with raiders: stop posting Raiders-only events)' },
        { type: 5, name: 'raiders', description: 'Make this the channel for Raiders-only events (only Raiders and officers should see it)' },
      ],
    },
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
  return out(200, `<h1>BiSbound on Discord</h1><p>Commands registered: <b>/${CMD_ME}</b> and <b>/${CMD_SETUP}</b>. Class and spec icons: ${Object.keys(emoji).length} of ${want.length}.${note}</p>
<p>Next: <a href="${invite}">add the bot to your Discord server</a> (it asks for View Channels and Manage Webhooks). Then type <b>/${CMD_SETUP}</b> in the channel for events.</p>`);
}
