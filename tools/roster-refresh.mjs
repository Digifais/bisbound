#!/usr/bin/env node
/* The guild roster, kept up to date without its players: every hour (.github/workflows/roster.yml, which the Worker
   starts at half past), every character on the roster whose player didn't turn it off (Settings → Guild
   roster) is brought up to date, as the site would do for them:
     1. Battle.net is asked what the character wears (through the Worker, tools/bnet-worker.js, like the site's sync);
     2. that gear is ticked on the character's lists, as the sync button does (core.js tickWorn), and saved as the
        character's Battle.net data (users/{uid}/bnet/{charId}, which the site ticks on its own when the player comes back);
     3. its card on the roster (BiS %, upgrades, enchants) is worked out again with today's gear lists (core.js cardOf)
        and saved when it changed.
   The player's own character document isn't changed: the site ticks the same gear when they open it, so both agree.
   It signs in through the Worker with GitHub's sign-in for this workflow (POST /roster/token): no secret here.
   Needs Node 20 or newer. Run by hand: node tools/roster-refresh.mjs (only works inside that workflow on GitHub).
   For a test, these point it elsewhere: ROSTER_ID_TOKEN (a Firebase sign-in to use), ROSTER_PROJECT, ROSTER_WORKER
   (the Worker's address), ROSTER_FIRESTORE (Firestore's REST address).
   The repository is public, and so is this job's log: it says how many characters it updated, never which ones (no
   names, no account ids). The site shows each card's last update to the guild instead. */
import { readFileSync, appendFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url);
const read = f => readFileSync(new URL(f, ROOT), 'utf8');
// the site's own lists and maths: data.js, gear.js, meta.js, loot.js and core.js, as the page loads them
const CORE = vm.runInNewContext(['data.js', 'gear.js', 'meta.js', 'loot.js', 'core.js'].map(read).join('\n;\n') + '\n;CORE', {}, { filename: 'bisbound' });
const WORKER = process.env.ROSTER_WORKER || (/const BNET_URL = '([^']+)'/.exec(read('app.js')) || [])[1];
const FIRESTORE = process.env.ROSTER_FIRESTORE || 'https://firestore.googleapis.com/v1';
const SITE = 'https://bisbound.com'; // the Worker answers this site's address
const KEEP = 29 * 864e5;              // Battle.net data: a day under Blizzard's 30 (the site's BNET_KEEP)
const PAUSE = 400;                    // between characters: Battle.net in no hurry
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

/* ---------- signing in ---------- */
let auth = null; // { idToken, project, at }
async function signIn() {
  if (process.env.ROSTER_ID_TOKEN) return { idToken: process.env.ROSTER_ID_TOKEN, project: process.env.ROSTER_PROJECT, at: Date.now() };
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL, req = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !req) throw new Error('No GitHub sign-in: this runs in .github/workflows/roster.yml, which needs "permissions: id-token: write".');
  const gh = await fetch(`${url}&audience=bisbound-roster`, { headers: { Authorization: `Bearer ${req}` } });
  if (!gh.ok) throw new Error(`GitHub's sign-in: ${gh.status} ${(await gh.text()).slice(0, 200)}`);
  const r = await fetch(new URL('roster/token', WORKER), { method: 'POST', headers: { Authorization: `Bearer ${(await gh.json()).value}` } });
  const out = await r.json().catch(() => ({}));
  if (r.status === 405) throw new Error('The Worker has no /roster/token yet: paste the new tools/bnet-worker.js into Cloudflare.');
  if (!r.ok || !out.idToken || !out.project) throw new Error(`The Worker's sign-in: ${r.status} ${JSON.stringify(out).slice(0, 200)}`);
  return { idToken: out.idToken, project: out.project, at: Date.now() };
}
// a sign-in lasts an hour, the Worker's at least 5 minutes: a fresh one every 4
async function token() {
  if (!auth || Date.now() - auth.at > 4 * 60e3) auth = await signIn();
  return auth.idToken;
}

/* ---------- Firestore over its REST API: firestore.rules decide, as for the site ---------- */
const docsUrl = () => `${FIRESTORE}/projects/${encodeURIComponent(auth.project)}/databases/(default)/documents`;
const pathOf = parts => parts.map(encodeURIComponent).join('/');
function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: v.length ? { values: v.map(toValue) } : {} };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, toValue(x)])) } };
}
function fromValue(v) {
  if (!v || 'nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields);
  return null;
}
const fromFields = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, fromValue(v)]));
async function fs(method, parts, { body, query = '' } = {}) {
  const res = await fetch(`${docsUrl()}/${pathOf(parts)}${query}`, {
    method, headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (method === 'GET' && res.status === 404) return null;
  if (!res.ok) {
    // the log is public: the kind of document and Firestore's reason, not whose it is
    const why = await res.json().then(x => (x && x.error && x.error.status) || '', () => '');
    throw new Error(`Firestore ${method} ${parts.map((x, i) => (i % 2 ? '…' : x)).join('/')}: ${res.status} ${why}`.trim());
  }
  return res.json();
}
const getDoc = async parts => { const d = await fs('GET', parts); return d && fromFields(d.fields); };
const setDoc = (parts, data, query = '') => fs('PATCH', parts, { body: { fields: toValue(data).mapValue.fields }, query });

/* ---------- one character ---------- */
// → 'off', 'gone', 'noname', 'hidden' (not on Battle.net), 'same', 'updated'; throws when something failed
async function refresh(gid, cid, card) {
  if (card.auto === false) return 'off';
  const owner = card.uid, charId = card.charId;
  if (typeof owner !== 'string' || typeof charId !== 'string' || cid !== `${owner}_${charId}`) return 'gone';
  const doc = await getDoc(['users', owner, 'characters', charId]);
  if (!doc || typeof doc.data !== 'string') return 'gone'; // deleted: the site takes its card away
  const c = CORE.migrateChar(JSON.parse(doc.data), charId);
  c.updatedAt = Number(doc.updatedAt) || c.updatedAt;
  const name = CORE.bnetName(c);
  if (!CORE.bnetNameOk(name)) return 'noname';
  const res = await fetch(`${WORKER}?region=${encodeURIComponent(c.region)}&name=${encodeURIComponent(name.toLowerCase().replace(/ /g, '-'))}`,
    { headers: { Authorization: `Bearer ${await token()}`, Origin: SITE } });
  let hidden = false;
  if (res.status === 404) {
    // gone, or no longer shared: Blizzard's terms say delete what came from it (the site does the same)
    await fs('DELETE', ['users', owner, 'bnet', charId]);
    hidden = true;
  } else if (!res.ok) {
    const why = await res.json().then(x => [x.error, x.detail, x.status].filter(Boolean).join(' '), () => '');
    throw new Error(`Battle.net, through the Worker: ${res.status} ${why}`.trim());
  } else {
    const b = CORE.bnetData(await res.json(), Date.now());
    Object.assign(c, b, { bnetAt: b.worn.at });
    CORE.tickWorn(c, c.worn.items);
    await setDoc(['users', owner, 'bnet', charId], {
      data: JSON.stringify({ at: b.worn.at, worn: b.worn, avatar: b.avatar, level: b.level, rank: b.rank }),
      expireAt: new Date(b.worn.at + KEEP),
    });
  }
  const fresh = { ...CORE.cardOf(c, owner), auto: true, by: 'roster' }; // by: the site shows it was updated from Battle.net
  if (CORE.cardKey(fresh) === CORE.cardKey(card)) return hidden ? 'hidden' : 'same';
  // only a card that is still there: a player who left in the meantime stays gone
  await setDoc(['guilds', gid, 'chars', cid], fresh, '?currentDocument.exists=true');
  return hidden ? 'hidden' : 'updated';
}

/* ---------- the roster ---------- */
async function main() {
  if (!WORKER) throw new Error('No Worker address (BNET_URL in app.js).');
  await token();
  const site = await getDoc(['site', 'config']);
  const gid = site && site.gid;
  if (!gid) throw new Error('No guild yet (site/config).');
  const cards = [];
  let page = '';
  do {
    const r = await fs('GET', ['guilds', gid, 'chars'], { query: `?pageSize=300${page ? `&pageToken=${encodeURIComponent(page)}` : ''}` });
    for (const d of (r && r.documents) || []) cards.push([d.name.split('/').pop(), fromFields(d.fields)]);
    page = r && r.nextPageToken;
  } while (page);

  const count = { updated: 0, same: 0, off: 0, hidden: 0, noname: 0, gone: 0, failed: 0 };
  const failed = [];
  for (const [n, [cid, card]] of cards.entries()) {
    try { count[await refresh(gid, cid, card)]++; } catch (e) {
      count.failed++;
      failed.push(`character ${n + 1} of ${cards.length}: ${String((e && e.message) || e)}`); // no name: the log is public
    }
    await sleep(PAUSE);
  }

  const line = `${cards.length} characters on the roster: ${count.updated} updated, ${count.same} already up to date`
    + (count.off ? `, ${count.off} turned off by their player` : '')
    + (count.hidden ? `, ${count.hidden} not shown on Battle.net` : '')
    + (count.noname ? `, ${count.noname} without a first and last name` : '')
    + (count.gone ? `, ${count.gone} deleted` : '')
    + (count.failed ? `, ${count.failed} failed` : '') + '.';
  console.log(line);
  for (const f of failed) console.log(`::warning::${f}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Guild roster\n\n${line}\n${failed.map(f => `\n- ${f}`).join('')}\n`);
  }
  // a few that failed wait for the next run; most of them failing means something is broken
  if (count.failed && count.failed * 2 >= cards.length) process.exitCode = 1;
}

main().catch(e => {
  console.log(`::error::${String((e && e.message) || e)}`);
  process.exitCode = 1;
});
