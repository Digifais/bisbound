/* BiSbound (WoW: Forever) — app logic. No build step, no dependencies. */
'use strict';
(() => {
  // The BiS maths is in core.js (CORE), shared with the roster refresh (tools/roster-refresh.mjs)
  const { obj, NAME_MAX, AVATAR_URL, ICON_NAME, SLOT_BY_KEY, CAT_OF, RULE_BY_KEY, GOAL_BY_KEY, goalOf, strictView, ENCH_SLOTS,
    BNET_PART, bnetName, bnetNameOk, specKey, specsOf, raidLists, listOf, factionOf, factionSrc, rangedName, defaultWeapon, defaultChecklist,
    preDual, parseWorn, migrateChar, asSpec, guideItems, rankV, HAND_KEYS, sameId, byRank } = CORE;
  // This page's version (app.js?v=N), to spot when a newer one is on the site.
  const APP_V = (() => { const m = document.currentScript && /[?&]v=(\d+)/.exec(document.currentScript.src); return m ? Number(m[1]) : 0; })();
  const LS = 'gbis.v2';
  const LS_V1 = 'spbis.state.v1';        // single Shadow Priest tracker (before characters)
  const LS_OLD_SYNC = 'spbis.sync.v1';   // old GitHub-token sync, removed
  // Guild calendar
  const GTABS = ['calendar', 'needs', 'roster', 'manage']; // Guild sub-tabs, the first is the default (manage: officers only)
  const EV_TYPES = {
    raid: { name: 'Raid', color: '#ff8000' },
    dungeon: { name: 'Dungeon', color: '#3d9bff' },
    pvp: { name: 'PvP', color: '#ff4d4d' },
    boss: { name: 'World boss', color: '#b048f8' },
    meeting: { name: 'Guild meeting', color: '#3fdc5a' },
    other: { name: 'Other', color: '#a89f8c' },
  };
  const SU_STATUS = { yes: 'Coming', late: 'Late', maybe: 'Tentative', bench: 'Bench', no: 'Absent' };
  const SU_IN = ['yes', 'late']; // these take a spot in the raid
  const MELEE = new Set(['warrior-arms', 'warrior-fury', 'paladin-retribution', 'rogue-assassination', 'rogue-combat', 'rogue-subtlety', 'shaman-enhancement', 'druid-feral-dps', 'hunter-survival']);
  // Buffs that only reach your own party, so they matter for raid groups (spell: its Wowhead tooltip). In WoW: Forever
  // Battle Shout, Trueshot Aura, Leader of the Pack, Moonkin Form and the air and earth totems reach "party or raid
  // members" in range, so the group doesn't change them; these say "party members" (or "group members").
  const PARTY_BUFFS = [
    { name: 'Paladin aura (Devotion, Retribution or Concentration)', icon: 'spell_holy_devotionaura', spell: 10293, has: x => x.cls === 'paladin' },
    { name: 'Shaman water totems (Mana Spring, Healing Stream, Mana Tide)', icon: 'spell_nature_manaregentotem', spell: 10497, has: x => x.cls === 'shaman' },
    { name: 'Vampiric Embrace (Shadow)', icon: 'spell_shadow_unsummonbuilding', spell: 15286, has: x => x.cls === 'priest' && x.spec === 'shadow' },
    { name: 'Blood Pact (imp)', icon: 'spell_shadow_bloodboil', spell: 11767, has: x => x.cls === 'warlock' },
  ];
  const CLOSE_OPTS = [0, 1, 2, 4, 12, 24, 48]; // sign-ups close this many hours before the start
  const closeLabel = h => (!h ? 'at the start' : h < 24 ? `${h} hour${h > 1 ? 's' : ''} before` : `${h / 24} day${h > 24 ? 's' : ''} before`);
  const YMD = /^\d{4}-\d{2}-\d{2}$/;
  const upFirst = t => t.charAt(0).toUpperCase() + t.slice(1);
  const fmtDay = ms => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtTime = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const monthOf = ms => { const d = new Date(ms); return { y: d.getFullYear(), m: d.getMonth() }; };
  const evEnd = e => e.start + e.dur * 6e4;
  const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, parseInt(v, 10) || 0));
  // "Sign in with Battle.net", in Battle.net's blue with its logo, like the gear sync button
  // Battle.net's own icon, unchanged (from the Simple Icons set, CC0; the trademark is Blizzard's), on the buttons that go to Battle.net
  const BNET_LOGO = '<svg class="bnetlogo" viewBox="0 0 24 24" aria-hidden="true"><path d="M18.94 8.296C15.9 6.892 11.534 6 7.426 6.332c.206-1.36.714-2.308 1.548-2.508 1.148-.275 2.4.48 3.594 1.854.782.102 1.71.28 2.355.429C12.747 2.013 9.828-.282 7.607.565c-1.688.644-2.553 2.97-2.448 6.094-2.2.468-3.915 1.3-5.013 2.495-.056.065-.181.227-.137.305.034.058.146-.008.194-.04 1.274-.89 2.904-1.373 5.027-1.676.303 3.333 1.713 7.56 4.055 10.952-1.28.502-2.356.536-2.946-.087-.812-.856-.784-2.318-.19-4.04a26.764 26.764 0 0 1-.807-2.254c-2.459 3.934-2.986 7.61-1.143 9.11 1.402 1.14 3.847.725 6.502-.926 1.505 1.672 3.083 2.74 4.667 3.094.084.015.287.043.332-.034.034-.06-.08-.124-.131-.149-1.408-.657-2.64-1.828-3.964-3.515 2.735-1.929 5.691-5.263 7.457-8.988 1.076.86 1.64 1.773 1.398 2.595-.336 1.131-1.615 1.84-3.403 2.185a27.697 27.697 0 0 1-1.548 1.826c4.634.16 8.08-1.22 8.458-3.565.286-1.786-1.295-3.696-4.053-5.17.696-2.139.832-4.04.346-5.588-.029-.08-.106-.27-.196-.27-.068 0-.067.13-.063.187.135 1.547-.263 3.2-1.062 5.19zm-8.533 9.869c-1.96-3.145-3.09-6.849-3.082-10.594 3.702-.124 7.474.748 10.714 2.627-1.743 3.269-4.385 6.1-7.633 7.966h.001z"/></svg>';
  // Blizzard's API terms: tell players what signing in keeps, and that the privacy policy covers it
  const BNET_NOTE = 'Signing in saves your Battle.net account number and BattleTag here, as the <a href="privacy.html">privacy page</a> explains.';
  const BNET_SIGNIN = big => `<button class="bnetbtn signin${big ? ' big' : ''}" data-act="signin">${BNET_LOGO}Sign in with Battle.net</button>`;
  const ICON = (name, size = 'large') => `https://wow.zamimg.com/images/wow/icons/${size}/${name}.jpg`;
  // The character in full: Battle.net's character media lists it as "main-raw", next to the portrait on Blizzard's render
  // server and named after it (…-avatar.jpg, …-main-raw.png). Only a link, so it's kept and deleted with the portrait.
  const bodyOf = c => c && AVATAR_URL.test(c.avatar || '') && /-avatar\.jpg$/.test(c.avatar) ? c.avatar.replace(/-avatar\.jpg$/, '-main-raw.png') : null;
  // Wowhead's image server knows icons by name, Blizzard's by number (the icon's file id), in the same 56px size
  const syncIcon = i => /^\d+$/.test(i) ? `https://render.worldofwarcraft.com/icons/56/${i}.jpg` : ICON(i);
  const REAL_ICON = (META.currency && META.currency[3469] && META.currency[3469].i) || 'inv_misc_coin_16';
  // webmaster: the site's maintainer (WEBMASTER): the guild leader's powers here, but not shown as guild leader
  const STATUS_LABEL = { owner: 'Guild leader', webmaster: 'Webmaster', officer: 'Officer', member: 'Member', pending: 'Waiting for approval', blocked: 'Blocked' };
  const STATUS_ORDER = { owner: 0, webmaster: 1, officer: 2, member: 3, blocked: 4 };
  const approvedStatus = s => ['member', 'officer', 'owner', 'webmaster'].includes(s);
  const leaderStatus = s => s === 'owner' || s === 'webmaster';
  const statusChip = s => `<span class="chip ${s === 'member' ? '' : s === 'webmaster' ? 'webmaster' : 'rare'}">${esc(STATUS_LABEL[s] || s)}</span>`;
  // The guild's rank names in the game, by rank number (0: the guild master). Blizzard's API only gives the number, so
  // the names are here. On the roster a member whose best character in the guild has one of these ranks shows it in
  // place of Member (officers and the guild leader keep theirs). The rank comes with a character's Battle.net data.
  const RAIDER_RANK = 2; // as the Worker's RAIDER_RANK: ranks up to this one see Raiders-only events (raiderNow)
  const GAME_RANKS = { [RAIDER_RANK]: 'Raider' };
  const RAID_MARK = ' <i class="raidmark" title="Raiders only">R</i>'; // a Raiders-only event, in the calendar
  // The one guild this site is for, and the webmaster, who is always in (firebase-config.js). Without SITE_GUILD the site is open.
  const SITE = typeof SITE_GUILD !== 'undefined' && SITE_GUILD && SITE_GUILD.name ? SITE_GUILD : null;
  const WEBMASTER_UID = typeof WEBMASTER !== 'undefined' ? WEBMASTER : null;
  const RECHECK_MS = 14 * 864e5; // a sign-in counts this long; signing in again checks the guild again (firestore.rules)

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const uidShort = () => Math.random().toString(36).slice(2, 8);

  // A spec's gear lists: the pre-raid list, then its raid lists (per phase) where the guide ranks for raiding.
  const specLists = sp => (sp ? [sp.items, ...Object.values(sp.raids || {}).map(r => r.items)] : []);
  // First source per item across all specs: the guild page needs to know where an item drops.
  const ITEM_SRC = new Map();
  for (const sp of Object.values(SPECS)) for (const l of specLists(sp)) for (const i of l) if (!ITEM_SRC.has(i.id)) ITEM_SRC.set(i.id, i.src);

  /* ================= specs & characters ================= */
  const specLabel = (cls, spec) => (SPECS[`${cls}-${spec}`] || {}).spec || spec;
  const listName = c => (listOf(c) === 'pre' ? 'Pre-raid' : raidLists(c)[listOf(c)].name);
  const cardListName = card => { const r = raidLists(card)[listOf(card)]; return r ? r.name : 'Pre-raid'; };

  // A copy from before dual spec lost the off spec that a newer copy has: put it back. True if it changed.
  function keepOffSpec(to, from) {
    if (!to || !from || !preDual.has(to) || preDual.has(from) || to.spec2 || !from.spec2) return false;
    if (from.cls !== to.cls || from.spec2 === to.spec || !SPECS[`${to.cls}-${from.spec2}`]) return false;
    to.spec2 = from.spec2;
    to.weapon2 = from.weapon2;
    preDual.delete(to);
    return true;
  }
  function newChar({ name, race, cls, spec, weapon, spec2 = null }) {
    const id = 'c' + Date.now().toString(36) + uidShort();
    return migrateChar({ id, name, race, cls, spec, weapon: weapon || defaultWeapon(cls, spec), spec2, updatedAt: Date.now() }, id);
  }

  /* ================= local store ================= */
  function emptyStore() {
    return { v: 2, active: null, chars: {}, prefs: { raid: { day: 5, time: '20:00' }, auto: true, updatedAt: 0 }, owner: null, synced: {}, bnetChars: null };
  }
  function migrateStore(s) {
    const st = emptyStore();
    s = obj(s);
    for (const [id, c] of Object.entries(obj(s.chars))) st.chars[id] = migrateChar(c, id);
    const p = obj(s.prefs);
    const raid = obj(p.raid);
    st.prefs = { raid: { day: Number.isInteger(Number(raid.day)) ? Number(raid.day) % 7 : 5, time: /^\d\d:\d\d$/.test(raid.time) ? raid.time : '20:00' }, auto: p.auto !== false, updatedAt: Number(p.updatedAt) || 0 };
    st.owner = s.owner || null;
    st.synced = obj(s.synced);
    // { owner, at, list }: the WoW: Forever characters on the Battle.net account, from the last sign-in (list null: not shared)
    const bc = obj(s.bnetChars);
    st.bnetChars = typeof bc.owner === 'string' && (bc.list === null || Array.isArray(bc.list)) ? { owner: bc.owner, at: Number(bc.at) || 0, list: bc.list } : null;
    st.active = st.chars[s.active] ? s.active : (Object.keys(st.chars)[0] || null);
    return st;
  }
  function loadStore() {
    try {
      const raw = localStorage.getItem(LS);
      if (raw) return migrateStore(JSON.parse(raw));
    } catch { /* fall through */ }
    const st = emptyStore();
    try { // bring over the single-character tracker
      const v1 = JSON.parse(localStorage.getItem(LS_V1));
      if (v1 && typeof v1 === 'object') {
        st.chars.main = migrateChar(v1, 'main');
        st.active = 'main';
        if (v1.raid) st.prefs.raid = { day: Number(v1.raid.day) % 7 || 0, time: v1.raid.time || '20:00' };
        st.prefs.updatedAt = Number(v1.updatedAt) || 0;
      }
    } catch { /* ignore */ }
    return st;
  }
  // Dual spec: ticks, wishlist, rules and notes belong to the character; only the spec and weapon choice differ.
  // C is the active character seen through the spec you picked at the top (main or off).
  const VIEW_KEY = LS + '.view'; // which spec each character shows on this computer (not synced)
  const VIEW = (() => { try { return obj(JSON.parse(localStorage.getItem(VIEW_KEY))); } catch { return {}; } })();
  const saveView = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(VIEW)); } catch { /* ignore */ } };
  const offOn = c => !!(c && c.spec2 && VIEW[c.id] === 'off');

  let L = loadStore();
  let C = null;
  const rawC = () => L.chars[L.active] || null; // the active character itself (main spec)
  const syncCur = () => { if (!L.chars[L.active]) L.active = Object.keys(L.chars)[0] || null; C = asSpec(rawC(), offOn(rawC())); };
  syncCur();

  // Back from signing in with Battle.net: the Worker hands over the sign-in token in the address (#bnet=…), or why it
  // failed (#bnet-error=…). It's taken out of the address and history straight away, and the page's own # put back.
  const BNET_BACK = (() => {
    const m = /^#bnet(-error)?=([\w.-]{1,4000})(?:&chars=(-|[\w-]{1,40000}))?$/.exec(location.hash);
    if (!m) return null;
    let was = '', after = '';
    try {
      was = sessionStorage.getItem('bnetBack') || ''; after = sessionStorage.getItem('bnetAfter') || '';
      sessionStorage.removeItem('bnetBack'); sessionStorage.removeItem('bnetAfter');
    } catch { /* blocked: start on the first tab */ }
    history.replaceState(null, '', location.pathname + location.search + (/^#[\w=./-]{0,200}$/.test(was) ? was : ''));
    if (m[1]) return { error: m[2] };
    // the account's WoW: Forever characters: an array, null when Battle.net shared none, undefined when not asked for
    let chars;
    if (m[3] === '-') chars = null;
    else if (m[3]) {
      try {
        const list = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[3].replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0))));
        chars = Array.isArray(list) ? list.slice(0, 60) : null;
      } catch { chars = null; }
    }
    return { token: m[2], chars, after };
  })();
  // #guild/calendar/<event id> opens that event (the Discord bot's posts link there)
  const [HASH_TAB, HASH_SUB, HASH_EV] = location.hash.slice(1).split('/');
  const UI = {
    tab: ['character', 'plan', 'raid', 'sim', 'guild', 'settings'].includes(HASH_TAB) ? HASH_TAB : 'character',
    gtab: GTABS.includes(HASH_SUB) ? HASH_SUB : GTABS[0], // Guild sub-tab
    cal: null,           // calendar month shown { y, m }; null = this month
    calPick: null,       // the year the month picker shows while it's open; null = closed
    calYears: null,      // the first year of the picker's year grid while it shows years; null = it shows months
    ev: HASH_TAB === 'guild' && HASH_SUB === 'calendar' && /^[\w-]{1,100}$/.test(HASH_EV || '') ? HASH_EV : null, // calendar: the event that is open
    who: HASH_TAB === 'guild' && HASH_SUB === 'roster' && /^[\w-]{1,160}$/.test(HASH_EV || '') ? HASH_EV : null, // roster: the character page that is open (its card id)
    whoSet: null,        // that page's talent set shown (null: the active one)
    whoFrom: null,       // where its page was opened from: { ev } from an event's sign-ups, to go back to it
    whoAll: false,       // that page lists every upgrade it needs, not only the best per slot
    edit: null,          // calendar: the event form { id (null = new), date, n }
    slot: 'head',
    join: null,          // { gid, code, name } from an invite link
    dlink: null,         // { code, name, exp, busy } from the Discord bot's "Link to BiSbound" button
    dchars: null,        // Manage: the Discord-only player whose characters form is open (their uid)
    dvBusy: null,        // Manage: the Discord-only player the worker is looking up right now (their uid)
    gfilter: 'all',
    lootView: null,      // a raid event's Soft reserve tab: 'pick' (reserve items), 'all' (all reserves), 'needs'; null = by the state
    srScope: null,       // the reserve picker: 'up', 'cls', 'all'; null = your upgrades if any, else what your class can use
    srSlot: '',          // the reserve picker's slot ('' = every slot, else the loot table's slot number)
    srq: '',             // the reserve picker's search
    gwish: false,
    addChar: false,
    pick: null,          // the Battle.net character being added: { i, busy, guess: { spec, spec2 }, note }
    hand: false,         // the "add by hand" form is open next to the Battle.net list
    delAsk: false,       // back from Battle.net to delete your data: one more click to do it
    deleting: false,
    bnet: null,          // Battle.net sync: null or 'busy'
    bnetErr: '',         // why the last sync didn't work, shown under the button
    folds: new Set(),    // open <details data-fold> in the slot panel
    simsetEdit: false,   // Sim tab: the form for new WoWSims settings is open
    simsetErr: '',       // why the pasted WoWSims settings didn't do
  };
  if (BNET_BACK && BNET_BACK.after === 'addchar') UI.addChar = true; // back from "Find my characters" in Settings
  if (BNET_BACK && BNET_BACK.token && BNET_BACK.after === 'delete') { UI.delAsk = true; UI.tab = 'settings'; } // signed in again to delete your data
  const jm = location.hash.match(/^#join=([A-Za-z0-9]+)\.([A-Za-z0-9]+)$/);
  if (jm) { UI.join = { gid: jm[1], code: jm[2], name: null }; UI.tab = 'guild'; }
  // The Discord bot's "Link to BiSbound": #dlink=<code>. The code (signed by the worker) names the Discord account; you
  // confirm it on Settings, and the worker checks the code again.
  const dm = location.hash.match(/^#dlink=([\w-]{10,600}\.[\w-]{43})$/);
  if (dm) {
    try {
      const x = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(dm[1].split('.')[0].replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0))));
      UI.dlink = { code: dm[1], name: String(x.n || 'your Discord account').slice(0, 40), exp: Number(x.e) || 0, busy: false };
      UI.tab = 'settings';
    } catch { /* not a code */ }
  }

  // A copy from before dual spec is saved without the off-spec fields, so it keeps reading as "off spec unknown"
  // (and an off spec from another computer can still be put back) until someone picks one here.
  const saveable = c => (preDual.has(c) ? { ...c, spec2: undefined, weapon2: undefined } : c);
  let wiping = false; // your data is deleted: nothing may save it again before the page reloads
  function persist() { if (wiping) return; try { localStorage.setItem(LS, JSON.stringify(L, (k, v) => (v && typeof v === 'object' ? saveable(v) : v))); } catch { /* storage full or blocked */ } }
  function commit({ silent = false, id = L.active } = {}) {
    const c = L.chars[id];
    if (c) c.updatedAt = Date.now();
    persist();
    queuePush(id);
    if (!silent) render();
  }
  function commitPrefs() {
    L.prefs.updatedAt = Date.now();
    persist();
    profileDirty = true;
    queuePush();
    render();
  }

  /* ================= gear helpers ================= */
  // core.js has them for any character; here they're for the active one (C) unless told otherwise
  function allItems(c = C) { return CORE.allItems(c); }
  const findItem = (id, c = C) => allItems(c).find(i => String(i.id) === String(id));
  const isOwned = (it, c = C) => CORE.isOwned(it, c);
  const hasTwo = (it, c = C) => CORE.hasTwo(it, c);
  const infoFor = key => (activeSlots().some(s => s.key === key) ? slotInfo(key) : null);
  function handPicks(c = C) { return CORE.handPicks(c); }
  const isSkipped = (it, c = C) => CORE.isSkipped(it, c);
  const isWished = (it, c = C) => CORE.isWished(it, c);
  const isExcluded = (it, c = C) => CORE.isExcluded(it, c);
  const isPursuable = (it, c = C) => CORE.isPursuable(it, c);
  const activeRules = (c = C) => RULES.filter(r => c.rules[r.key]);
  function rulesSummary(c = C) {
    const on = activeRules(c).map(r => r.label.replace(/^No /, '').replace(/ quest chain$/, ''));
    return on.length ? 'No ' + on.join(', no ') : 'All sources allowed';
  }
  const quality = it => it.custom ? (it.q ?? 1) : ((META.item[it.id] || {}).q ?? 1);
  const iconOf = it => it.custom ? (it.icon || 'inv_misc_questionmark') : ((META.item[it.id] || {}).i || 'inv_misc_questionmark');
  const linkOf = it => it.custom ? (it.wh ? `${WOWHEAD}/item=${it.wh}` : null) : `${WOWHEAD}/item=${it.id}`;

  function activeSlots(c = C) { return CORE.activeSlots(c); }
  const slotName = (key, c = C) => CORE.slotName(key, c);
  function slotInfo(key, c = C) { return CORE.slotInfo(key, c); }
  function allSlotInfo(c = C) { return CORE.allSlotInfo(c); }

  function itemStatus(it, inf) {
    const worn = wornIds();
    if (worn && worn.has(whOf(it))) return ['equipped', 'Wearing'];
    if (!worn && inf.equipped.includes(it)) return ['equipped', 'Equipped'];
    if (inf.has(it)) return ['bags', 'In bags'];
    if (isExcluded(it)) return ['excluded', RULE_BY_KEY[it.cat].short];
    if (isSkipped(it)) return ['skipped', 'Skipped'];
    if (inf.upgrades.includes(it)) return ['upgrade', 'Upgrade'];
    if (inf.sidegrades.includes(it)) return ['sidegrade', 'Sidegrade'];
    return ['lower', 'Not better'];
  }

  function progress(infos, c = C) { return CORE.progress(infos, c); }

  /* ---------- finding an item for "Add your own item" ---------- */
  // Wowhead's search doesn't allow other websites, so names are searched in every item of every guide,
  // and a pasted Wowhead link (or item ID) is looked up with Wowhead's tooltip service, which does.
  const normName = x => String(x).toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  let ITEM_INDEX = null;
  function itemIndex() {
    if (ITEM_INDEX) return ITEM_INDEX;
    const by = new Map();
    for (const sp of Object.values(SPECS)) for (const it of sp.items) {
      const m = META.item[it.id];
      if (!m || !m.n) continue;
      let e = by.get(it.id);
      if (!e) by.set(it.id, (e = { id: it.id, n: m.n, q: m.q ?? 1, i: m.i || null, s: m.s, key: normName(m.n), slots: new Set(), src: it.src }));
      e.slots.add(it.slot);
    }
    return (ITEM_INDEX = [...by.values()]);
  }
  const fitsSlot = (e, key) => e.slots.has(key) || (HAND_KEYS.includes(key) && e.s === 'onehand');
  function findItems(text, key) {
    const want = normName(text);
    const words = want.split(' ').filter(Boolean);
    if (!words.length) return [];
    const rank = e => (e.key === want ? 0 : e.key.startsWith(want) ? 1 : 2);
    return itemIndex().filter(e => fitsSlot(e, key) && words.every(w => e.key.includes(w)))
      .sort((a, b) => rank(a) - rank(b) || b.q - a.q || a.n.localeCompare(b.n)).slice(0, 8);
  }
  const whIdOf = x => { const m = String(x).match(/item[=/](\d{1,7})/i) || String(x).trim().match(/^#?(\d{1,7})$/); return m ? Number(m[1]) : null; };
  const WH_SLOTS = { head: ['head'], neck: ['neck'], shoulder: ['shoulder'], back: ['back'], chest: ['chest'], robe: ['chest'], wrist: ['wrist'],
    hands: ['hands'], waist: ['waist'], legs: ['legs'], feet: ['feet'], finger: ['ring'], trinket: ['trinket'], 'main hand': ['mainhand'],
    'one-hand': ['mainhand', 'offhand'], 'off hand': ['offhand'], 'held in off-hand': ['offhand'], 'two-hand': ['twohand'],
    ranged: ['ranged'], thrown: ['ranged'], relic: ['ranged'] };
  const WH_CACHE = new Map();
  function whLookup(id) {
    // resolves to { id, n, q, i, slotText, slots } | null (no such WoW: Forever item) | undefined (couldn't reach Wowhead)
    if (!WH_CACHE.has(id)) {
      WH_CACHE.set(id, fetch(`https://nether.wowhead.com/forever/tooltip/item/${id}`)
        .then(r => (r.status === 404 ? null : r.ok ? r.json() : Promise.reject(new Error(r.status))))
        .then(j => {
          if (!j || !j.name) return null;
          const tds = [...String(j.tooltip || '').matchAll(/<td>([^<]{2,20})<\/td>/g)].map(m => m[1].trim());
          const slotText = tds.find(t => WH_SLOTS[t.toLowerCase()]) || '';
          return { id, n: String(j.name).slice(0, 60), q: clampInt(j.quality, 0, 7), i: String(j.icon || '').replace(/[^a-z0-9_-]/gi, '') || null,
            slotText, slots: WH_SLOTS[slotText.toLowerCase()] || null };
        })
        .catch(() => { WH_CACHE.delete(id); return undefined; }));
    }
    return WH_CACHE.get(id);
  }
  const onMyList = (id, key) => slotInfo(key).items.some(i => sameId(i.custom ? i.wh : i.id, id));
  function hitBtn(x, key, sub) {
    const mine = onMyList(x.id, key);
    // a Wowhead link, so the tooltip script shows the item on hover; a click picks it (the click handler stops the link).
    // data-has-wh-touch-event: on phones the script would turn the first tap into "show tooltip", so a tap picks instead.
    return `<a class="ihit" href="${WOWHEAD}/item=${esc(x.id)}" target="_blank" rel="noopener" data-has-wh-touch-event="true"
      data-act="ipick" data-id="${esc(x.id)}" data-n="${esc(x.n)}" data-q="${esc(x.q)}" data-i="${esc(x.i || '')}" ${mine ? 'aria-disabled="true"' : ''}>
      <span class="slot q${x.q}"><img src="${ICON(x.i || 'inv_misc_questionmark', 'medium')}" alt=""></span>
      <span class="ihit-n q${x.q}">${esc(x.n)}</span><span class="ihit-s">${mine ? 'already on your list' : sub}</span></a>`;
  }
  function guideSrcText(e) {
    const s = e.src || {};
    const inst = instOf(instKeyOfSrc(s));
    return esc(s.k === 'boss' && s.npc ? `${npcName(s.npc)} · ${inst.short || inst.name}` : inst.name);
  }
  function drawFind(f, { typing = false } = {}) {
    const out = f.querySelector('[data-ifind-out]');
    const input = f.elements.name;
    if (!out || !input) return;
    const key = f.elements.slot.value;
    if (f.elements.wh.value) { // picked
      const q = clampInt(f.elements.q.value, 0, 7), i = f.elements.icon.value || 'inv_misc_questionmark';
      out.innerHTML = `<div class="ipicked"><span class="slot q${q}"><img src="${ICON(i, 'medium')}" alt=""></span>
        <div><a class="iname q${q}" href="${WOWHEAD}/item=${esc(f.elements.wh.value)}" target="_blank" rel="noopener">${esc(input.value)}</a><span>Wowhead item #${esc(f.elements.wh.value)}${f.dataset.warn ? ` · <b class="warn">${esc(f.dataset.warn)}</b>` : ''}</span></div>
        <button type="button" class="btn dark sm" data-act="iclear">Change</button></div>`;
      return;
    }
    const text = input.value.trim();
    if (!text || (!typing && document.activeElement !== input)) { out.innerHTML = ''; return; }
    const id = whIdOf(text);
    if (id) {
      out.innerHTML = '<p class="ifind-note">Looking it up on Wowhead…</p>';
      const tok = (f.dataset.tok = String((+f.dataset.tok || 0) + 1));
      whLookup(id).then(r => {
        if (!f.isConnected || f.dataset.tok !== tok) return;
        if (r === undefined) out.innerHTML = `<p class="ifind-note">Couldn't reach Wowhead. Type the name instead; the item gets a ? icon.</p>`;
        else if (!r) out.innerHTML = `<p class="ifind-note">Wowhead has no WoW: Forever item #${id}.</p>`;
        else if (onMyList(r.id, key)) out.innerHTML = hitBtn(r, key, '');
        else pickItem(f, r, r.slots && !r.slots.includes(key) ? `goes in ${r.slotText}, not ${slotName(key)}` : '');
      });
      return;
    }
    if (normName(text).length < 2) { out.innerHTML = ''; return; }
    const hits = findItems(text, key);
    out.innerHTML = hits.length
      ? hits.map(e => hitBtn(e, key, guideSrcText(e))).join('')
      : `<p class="ifind-note">No item called that in the guides for ${esc(slotName(key))}. Paste its Wowhead link, or just add it by name.</p>`;
  }
  // "Where" and "Boss" filled in from a pick are remembered (hidden autoinst / autoboss), so another pick replaces them;
  // anything typed there by hand stays.
  const AUTO_FIELDS = [['instName', 'autoinst'], ['bossName', 'autoboss']];
  function pickItem(f, x, warn = '') {
    const el = f.elements;
    clearPick(f);
    el.name.value = x.n; el.wh.value = x.id; el.q.value = x.q; el.icon.value = x.i || '';
    if (warn) f.dataset.warn = warn;
    const e = itemIndex().find(y => sameId(y.id, x.id));
    if (e && e.src) { // fill in where it drops, from the guide that has it
      const inst = instOf(instKeyOfSrc(e.src));
      const fill = { instName: inst !== INSTANCES.other ? String(inst.name).slice(0, 40) : '', bossName: e.src.k === 'boss' && e.src.npc ? npcName(e.src.npc).slice(0, 40) : '' };
      for (const [n, a] of AUTO_FIELDS) if (fill[n] && !el[n].value) { el[n].value = fill[n]; el[a].value = fill[n]; }
    }
    drawFind(f);
  }
  function clearPick(f) {
    const el = f.elements;
    for (const n of ['wh', 'q', 'icon']) el[n].value = '';
    for (const [n, a] of AUTO_FIELDS) { if (el[a].value && el[n].value === el[a].value) el[n].value = ''; el[a].value = ''; }
    delete f.dataset.warn;
  }

  /* ---------- where things drop ---------- */
  function zoneInst(z, npc) {
    if (!z) return null;
    if (z === 1583) return UBRS_NPCS.includes(npc) ? 'ubrs' : 'lbrs';
    if (z === 2557) { for (const [k, l] of Object.entries(DM_WINGS)) if (l.includes(npc)) return k; return 'dm'; }
    if (ZONE_INSTANCE[z]) return ZONE_INSTANCE[z];
    const m = META.zone[z];
    if (m && /dungeon|raid/i.test(m.t)) return 'z' + z;
    return null;
  }
  function instKeyOf(it) {
    if (it.custom) return 'c:' + (it.instName || 'Custom');
    return instKeyOfSrc(it.src);
  }
  function instKeyOfSrc(src) {
    switch (src.k) {
      case 'reals': return 'pix';
      case 't05': return 't05';
      case 'craft': return 'crafted';
      case 'boe': return 'boe';
      case 'pvp': return 'pvp';
      case 'dmf': return 'dmf';
      case 'quest': return 'quests';
      case 'vendor': case 'rep': return 'vendor';
      case 'boss': case 'trash': case 'zone': case 'object': return zoneInst(src.zone, src.npc) || (src.k === 'boss' ? 'world' : 'other');
      default: return 'other';
    }
  }
  function instOf(key) {
    if (key.startsWith('c:')) return { name: key.slice(2), short: key.slice(2), kind: 'custom' };
    if (INSTANCES[key]) return INSTANCES[key];
    if (key[0] === 'z') {
      const m = META.zone[key.slice(1)] || {};
      return { name: m.n || 'Dungeon', short: m.n || 'Dungeon', kind: /raid/i.test(m.t || '') ? 'raid' : 'dungeon' };
    }
    return INSTANCES.other;
  }
  const isRun = inst => inst.kind === 'dungeon' || inst.kind === 'raid' || inst.kind === 'custom';
  function bossKeyOf(it) {
    if (it.custom) return it.bossName ? 'b:' + it.bossName : '';
    const s = it.src;
    if (s.npc && (s.k === 'boss' || s.k === 'vendor')) return 'npc:' + s.npc;
    if (s.k === 'trash') return 'trash';
    if (s.k === 'zone') return 'z:' + (s.note || 'Several bosses');
    if (s.k === 'object') return 'o:' + (s.note || 'Chest');
    return '';
  }
  const stratWing = npc => Object.keys(STRAT_WINGS).find(w => STRAT_WINGS[w].includes(npc));
  const npcName = id => (META.npc[id] || {}).n || `NPC #${id}`;
  const npcLink = id => `<a href="${WOWHEAD}/npc=${id}" target="_blank" rel="noopener">${esc(npcName(id))}</a>`;
  const questLink = id => `<a href="${WOWHEAD}/quest=${id}" target="_blank" rel="noopener">${esc((META.quest[id] || {}).n || 'Quest #' + id)}</a>`;
  const coin = n => `<span class="coin"><img src="${ICON(REAL_ICON, 'small')}" alt="">${n}</span>`;
  const zoneName = z => (META.zone[z] || {}).n || '';
  function bossHead(key) {
    if (!key) return '';
    if (key.startsWith('npc:')) {
      const id = Number(key.slice(4));
      const wing = stratWing(id);
      return `${npcLink(id)}${wing ? ` <span class="chip wing">${esc(wing)} side</span>` : ''}${BOSS_TAGS[id] ? ` <span class="chip rare">${esc(BOSS_TAGS[id])}</span>` : ''}`;
    }
    if (key === 'trash') return 'Trash mobs (zone drop)';
    return esc(key.slice(2));
  }

  function sourceHTML(it, { withInst = true } = {}) {
    const bits = [];
    if (it.custom) {
      const where = [it.bossName, it.instName].filter(Boolean).map(esc).join(' · ');
      bits.push(where || 'Custom item', '<span class="chip">Custom</span>');
      return bits.join(' ');
    }
    const s = it.src;
    const instName = () => esc(instOf(instKeyOfSrc(s)).name);
    switch (s.k) {
      case 'boss': {
        const wing = stratWing(s.npc);
        bits.push(`${npcLink(s.npc)}${withInst ? ' · ' + instName() : ''}`);
        if (wing) bits.push(`<span class="chip wing">${esc(wing)} side</span>`);
        if (BOSS_TAGS[s.npc]) bits.push(`<span class="chip rare">${esc(BOSS_TAGS[s.npc])}</span>`);
        break;
      }
      case 'trash': bits.push(`Trash / zone drop${withInst ? ' · ' + instName() : ''}`); break;
      case 'zone': bits.push(`${esc(s.note || 'Several bosses')}${withInst ? ' · ' + instName() : ''}`); break;
      case 'object': bits.push(`${esc(s.note || 'Chest')}${withInst ? ' · ' + instName() : ''}`); break;
      case 'quest': {
        // fq: one quest per faction and no character to pick for (core.js factionSrc): both, and both zones
        bits.push(s.fq ? `<span class="chip quest">Quest: ${questLink(s.fq.A)} / ${questLink(s.fq.H)}</span>`
          : s.quest ? `<span class="chip quest">Quest: ${questLink(s.quest)}</span>` : '<span class="chip quest">Quest</span>');
        const zones = (s.fq && s.fz ? [s.fz.A, s.fz.H] : [s.zone]).map(zoneName).filter(Boolean);
        if (zones.length) bits.push(esc(zones.join(' / ')));
        break;
      }
      case 'vendor':
        bits.push(`${s.npc ? npcLink(s.npc) : 'Vendor'}${s.zone && zoneName(s.zone) ? ' · ' + esc(zoneName(s.zone)) : ''}`);
        if (s.faction) bits.push('<span class="chip">Reputation</span>');
        break;
      case 'rep': bits.push(s.note ? `Reputation: ${esc(s.note)}` : 'Reputation reward'); break;
      case 'craft': bits.push(`Crafted${s.prof ? ': ' + esc(s.prof) : ''}`); break;
      case 'boe': bits.push('World drop (Bind on Equip)'); break;
      case 'pvp': bits.push('PvP reward'); break;
      case 't05': bits.push('Tier 0.5 quest chain'); break;
      case 'reals': bits.push(`${npcLink(227853)} · ${s.cost ? coin(s.cost) + ' Reals' : 'Reals vendor'}`); break;
      case 'dmf': bits.push('Darkmoon Faire tickets'); break;
      case 'container':
        bits.push(s.item && META.item[s.item] ? `From <a href="${WOWHEAD}/item=${s.item}" target="_blank" rel="noopener">${esc(META.item[s.item].n)}</a>` : 'From a container');
        break;
      default: bits.push(esc(s.note || 'See the guide'));
    }
    if (it.note) bits.push(`<span class="chip">${esc(it.note)}</span>`);
    return bits.join(' ');
  }

  function planGroups(infos, c = C) {
    const groups = new Map();
    for (const s of activeSlots(c)) {
      const inf = infos[s.key];
      const list = inf.upgrades.map(it => ({ it, side: false })).concat(c.showSide ? inf.sidegrades.map(it => ({ it, side: true })) : []);
      for (const e of list) {
        const key = instKeyOf(e.it);
        if (!groups.has(key)) groups.set(key, { key, inst: instOf(key), entries: [], ups: 0, gain: 0 });
        const g = groups.get(key);
        e.slot = s; e.replaces = inf.equipped.length >= inf.cap ? inf.equipped[inf.cap - 1] : null;
        g.entries.push(e);
        if (!e.side) { g.ups++; g.gain += rankV(e.it) - inf.worst; }
      }
    }
    return [...groups.values()];
  }
  const sortGroups = gs => gs.sort((a, b) => b.ups - a.ups || b.gain - a.gain || a.inst.name.localeCompare(b.inst.name));
  function needReals(infos, c = C) {
    let need = 0;
    for (const s of activeSlots(c)) for (const it of infos[s.key].upgrades) need += it.cost || 0;
    return need;
  }

  /* ================= small renderers ================= */
  function slotIcon(it, cls = '') {
    return `<span class="slot q${quality(it)} ${cls}"><img src="${ICON(iconOf(it))}" alt="" loading="lazy"></span>`;
  }
  function itemLink(it, extra = '') {
    const href = linkOf(it);
    const name = esc(it.name);
    return href
      ? `<a class="iname q${quality(it)} ${extra}" href="${href}" target="_blank" rel="noopener">${name}</a>`
      : `<span class="iname q${quality(it)} ${extra}">${name}</span>`;
  }
  const rankBadge = r => `<span class="rank ${(RANKS[r] || RANKS.Option).cls}">${esc((RANKS[r] || RANKS.Option).label)}</span>`;
  const classColor = cls => (CLASSES[cls] || {}).color || '#fff';
  const specsText = c => esc(specLabel(c.cls, c.spec)) + (c.spec2 ? ` / ${esc(specLabel(c.cls, c.spec2))}` : '');
  const levelOf = c => (L.chars[c.id] || c).level || 60; // from the last Battle.net sync; the tracker is about level 60 otherwise
  const charLine = c => `Level ${levelOf(c)} ${esc(RACES[c.race].name)} <span class="cls" style="color:${classColor(c.cls)}">${esc(CLASSES[c.cls].name)}</span> · <span class="spec">${specsText(c)}</span>`;
  const specIcon = (cls, spec) => SPEC_ICONS[`${cls}-${spec}`] || 'inv_misc_questionmark';
  function wishBtn(it, inf) {
    if (it.custom || (inf ? inf.has(it) : isOwned(it))) return '';
    const on = isWished(it);
    return `<button class="star ${on ? 'on' : ''}" data-act="wish" data-id="${esc(it.id)}" aria-pressed="${on}" title="${on ? 'On your wishlist (your guild sees this)' : 'Add to your wishlist so your guild sees you want it'}">★</button>`;
  }

  /* ================= header / tabs ================= */
  // The next (or current) raid on the guild calendar.
  const nextRaidEvent = () => (G.approved ? G.events.filter(e => e.type === 'raid' && evEnd(e) > Date.now()).sort((a, b) => a.start - b.start)[0] || null : null);
  function countdownParts() {
    const e = nextRaidEvent();
    if (!e) return null;
    const ms = e.start - Date.now();
    if (ms <= 0) return { e, live: true, text: 'Raid is on — good luck!' };
    const days = Math.floor(ms / 864e5), hrs = Math.floor((ms % 864e5) / 36e5), mins = Math.floor((ms % 36e5) / 6e4), secs = Math.floor((ms % 6e4) / 1e3);
    return { e, live: false, text: `${days ? days + 'd ' : ''}${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s` };
  }
  function raidTimerHTML() {
    const c = countdownParts();
    if (!c) return '<span class="rt-label">Guild raid</span><span class="rt-big none">Not planned yet</span>';
    return `<span class="rt-label">${esc(c.e.title)} · ${esc(fmtDay(c.e.start))} ${esc(fmtTime(c.e.start))}</span><span class="rt-big ${c.live ? 'live' : ''}">${esc(c.text)}</span>`;
  }

  function charSwitcher() {
    const ids = Object.keys(L.chars);
    return `<select class="charpick" data-bind="activeChar" aria-label="Switch character" title="Switch character">
      ${ids.map(id => `<option value="${esc(id)}" ${id === L.active ? 'selected' : ''}>${esc(L.chars[id].name)} · ${specsText(L.chars[id])} ${esc(CLASSES[L.chars[id].cls].name)}</option>`).join('')}
      <option value="__new">＋ New character…</option>
    </select>`;
  }

  const BRAND = `<div class="brand"><img src="icon-64.png?v=13" alt="" width="30" height="30"><span>BiSbound</span><small>for WoW: Forever</small></div>`;
  // Blizzard's fan site rules ask for their trademark and copyright notices on the site, and their API terms for Blizzard
  // to be named as the source of the character data (in the footer), without the site looking endorsed. The gear grades are Wowhead's
  // (ZAM Network, LLC owns Wowhead's content), so they are credited too.
  const FAN_NOTE = '<p class="fan"><b>Fan-made, not affiliated with or endorsed by Blizzard Entertainment or Wowhead.</b><br>'
    + 'Gear grades from the Wowhead guides © ZAM Network, LLC. Item names and icons © Blizzard Entertainment, Inc.<br>'
    + 'World of Warcraft, WoW, Battle.net and Blizzard Entertainment are trademarks or registered trademarks of Blizzard Entertainment, Inc. in the U.S. and/or other countries.</p>';
  // The footer: an ornament, where everything comes from (gear: the guide link), then the notices above
  const FOOT_ORN = '<div class="footorn" aria-hidden="true"><i></i></div>';
  const footer = gear => `<footer class="foot">${FOOT_ORN}<dl class="credits">
      <div><dt>Character data</dt><dd>Blizzard Entertainment, through the Battle.net API</dd></div>
      <div><dt>Gear lists</dt><dd>${gear}</dd></div>
      <div><dt>Tooltips</dt><dd>Wowhead</dd></div>
      <div><dt>Your data</dt><dd><a href="privacy.html">Privacy</a></dd></div>
    </dl>${FAN_NOTE}</footer>`;

  // Main / off spec switch for dual-spec characters; a shortcut to add an off spec otherwise.
  function specSwitch() {
    const c = rawC();
    if (!c.spec2) return `<span class="spec">${esc(specLabel(c.cls, c.spec))}</span> <button class="linkbtn offadd" data-act="offspec" title="Dual spec? Add your second spec">＋ Off spec</button>`;
    const btn = (off, spec) => `<button class="specbtn ${offOn(c) === off ? 'on' : ''}" data-act="specview" data-off="${off ? 1 : 0}" aria-pressed="${offOn(c) === off}" title="Show ${off ? 'off' : 'main'} spec gear">
      <img src="${ICON(specIcon(c.cls, spec), 'small')}" alt="">${esc(specLabel(c.cls, spec))}<small>${off ? 'Off' : 'Main'}</small></button>`;
    return `<span class="specswitch" role="group" aria-label="Spec">${btn(false, c.spec)}${btn(true, c.spec2)}</span>`;
  }

  function renderHeader(p) {
    return `
    <header class="topbar frame">
      <div class="portrait">${rawC().avatar
        ? `<img class="face" src="${esc(rawC().avatar)}" data-fallback="${ICON(specIcon(C.cls, C.spec))}" alt=""><img class="specb" src="${ICON(specIcon(C.cls, C.spec), 'small')}" alt="" title="${esc(specLabel(C.cls, C.spec))}">`
        : `<img src="${ICON(specIcon(C.cls, C.spec))}" alt="">`}<span class="lvl" title="Level ${levelOf(C)}">${levelOf(C)}</span></div>
      <div class="who">
        <div class="namerow">
          <textarea class="charname" data-bind="charName" rows="1" maxlength="${NAME_MAX}" aria-label="Character name" spellcheck="false" title="Click to rename" style="color:${classColor(C.cls)}">${esc(C.name)}</textarea>
          ${charSwitcher()}
        </div>
        <div class="sub">Level ${levelOf(C)} ${esc(RACES[C.race].name)} <span class="cls" style="color:${classColor(C.cls)}">${esc(CLASSES[C.cls].name)}</span> · ${specSwitch()}</div>
        <div class="xp" title="${goalOf(C).key === 'best' ? 'Slots where you own the best item you can get under your rules' : `Slots where you own an item graded ${esc(goalOf(C).label.toLowerCase())}, or the best you can get if that is lower`}. Change what counts under Settings &amp; Sync.">
          <div class="fill" style="width:${p.pct}%"></div>
          <div class="txt">${C.isOff ? `Off spec (${esc(specLabel(C.cls, C.spec))})` : esc(listName(C))} ${esc(goalOf(C).short)} · ${p.done} / ${p.total} slots · ${p.pct}%</div>
        </div>
      </div>
      ${G.approved && !G.wait.has('events') ? `<button class="raid" id="raidTimer" data-act="raidopen" title="Open on the guild calendar">${raidTimerHTML()}</button>` : ''}
    </header>`;
  }

  const tabHash = () => '#' + UI.tab + (UI.tab === 'guild' && (UI.gtab !== GTABS[0] || UI.ev) ? '/' + UI.gtab + (UI.gtab === 'calendar' && UI.ev ? '/' + UI.ev : UI.gtab === 'roster' && UI.who ? '/' + UI.who : '') : '');

  function renderTabs(p) {
    const pendingN = G.approved && G.officer ? G.members.filter(m => m.status === 'pending').length : 0;
    const guildN = pendingN + unansweredEvents().length;
    const tabs = [
      ['character', 'Character', ''],
      ['plan', 'Loot Plan', p.ups ? `<span class="badge">${p.ups}</span>` : ''],
      ['raid', 'Raid Prep', ''],
      ['sim', 'Sim', ''],
      ['guild', 'Guild', guildN ? `<span class="badge" title="${pendingN ? 'Join requests and events' : 'Events'} waiting for your answer">${guildN}</span>` : ''],
      ['settings', 'Settings & Sync', ''],
    ];
    return `<nav class="tabs" role="tablist">
      ${tabs.map(([k, l, b]) => `<button class="tab ${UI.tab === k ? 'active' : ''}" role="tab" aria-selected="${UI.tab === k}" data-act="tab" data-tab="${k}">${l}${b}</button>`).join('')}
      <span class="spacer"></span>
      <button class="sync-pill ${cloud.status}" data-act="tab" data-tab="settings" data-sync-pill title="Cloud sync">${syncPillInner()}</button>
    </nav>`;
  }

  /* ================= character view ================= */
  // Once a character has synced with Battle.net, its slots show what it wears in the game (null: that slot is empty in
  // the game). Before that, undefined: the slots show the best items you ticked.
  const whOf = it => Number(it.custom ? it.wh : it.id);
  function wornFor(key, idx) {
    const w = rawC().worn;
    if (!w) return undefined;
    const k = key === 'twohand' ? 'mainhand' : key;
    const type = BNET_SLOTS.filter(x => x[2] === k).map(x => x[0])[idx];
    return w.items.find(x => x.slot === type) || null;
  }
  const guideByWh = id => allItems(C).find(it => whOf(it) === id) || null;
  // the names of the enchants the guides list, by their effect id (what Battle.net reports)
  const enchName = id => {
    for (const [k, eff] of Object.entries(SIM_ENCHANTS)) {
      const [type, n] = k.split(':'), m = (META[type] || {})[n];
      if (eff === id && m && m.n) return m.n.replace(/^Enchant [^-]+ - /, '');
    }
    return '';
  };
  const wornIds = () => { const w = rawC().worn; return w ? new Set(w.items.map(x => x.id)) : null; };
  function wornSlot(inf, idx, side, x) {
    const s = SLOT_BY_KEY[inf.key];
    const base = slotName(inf.key);
    const label = s.cap > 1 ? `${base.replace(/s$/, '')} ${idx + 1}` : base;
    const gi = x && guideByWh(x.id);
    const meta = x ? META.item[x.id] || {} : {};
    const q = gi ? quality(gi) : meta.q ?? (x && x.q) ?? 1;
    const name = gi ? gi.name : meta.n || (x && x.name) || '';
    const img = !x ? ICON('inventoryslot_' + s.icon) : gi ? ICON(iconOf(gi)) : x.i ? syncIcon(x.i) : ICON(meta.i || 'inventoryslot_' + s.icon);
    // is it good enough? Two-slot items are compared best-first, so the order you wear them in doesn't matter
    const v = y => { const g = y && guideByWh(y.id); return g ? rankV(g) : 0; };
    let pos = idx;
    if (s.cap > 1) { const both = [0, 1].map(i => v(wornFor(inf.key, i))); pos = both[idx] > both[1 - idx] || (both[idx] === both[1 - idx] && idx === 0) ? 0 : 1; }
    const target = inf.target[pos], goal = goalOf(C);
    const done = target === undefined || v(x) >= Math.min(target, goal.v);
    const better = !done && inf.equipped.find(it => rankV(it) > v(x) && !(wornIds() || new Set()).has(whOf(it)));
    const pip = done
      ? `<i class="pip ok" title="${target !== undefined && v(x) < target ? `${esc(goal.label)}: counts for your goal` : 'Best you can get'}">✓</i>`
      : `<i class="pip up" title="${better ? `Upgrade available: you have ${esc(better.name)}` : 'Upgrade available'}">▲</i>`;
    const grade = !x ? '' : gi ? ` <i class="dgrade ${(RANKS[gi.r] || RANKS.Option).cls}">${esc((RANKS[gi.r] || RANKS.Option).label)}</i>` : ' <i class="dgrade off" title="Not on your guide\'s list">off list</i>';
    const tip = x ? ` data-wh-item="${x.id}"` : '';
    return `<button class="dslot ${side} ${UI.slot === inf.key ? 'sel' : ''}" data-act="slot" data-slot="${inf.key}" aria-label="${esc(label)}${x ? `: ${esc(name)}` : ''}">
      <span class="slot ${x ? 'q' + q : 'empty'}"><img src="${img}" alt="">${pip}</span>
      <span class="dtext"><span class="dlabel">${esc(label)}${x && x.ench ? ` <i class="dench" title="Enchanted${enchName(x.ench) ? `: ${esc(enchName(x.ench))}` : ''}">✦</i>` : ''}${grade}</span>
        ${x ? `<span class="dname q${q}"${tip}>${esc(name)}</span>` : '<span class="dname none">Nothing equipped</span>'}
      </span>
    </button>`;
  }
  // An off hand you wear in the game while your settings say two-hander: the site has no off-hand slot then, so it
  // shows what you wear, ungraded, and says why
  function offhandWorn(x) {
    const gi = guideByWh(x.id);
    const meta = META.item[x.id] || {};
    const q = gi ? quality(gi) : meta.q ?? x.q ?? 1;
    const name = gi ? gi.name : meta.n || x.name || '';
    const img = gi ? ICON(iconOf(gi)) : x.i ? syncIcon(x.i) : ICON(meta.i || 'inventoryslot_offhand');
    return `<div class="dslot ghost" title="You wear this off hand in the game, but your settings say you use a two-hander, so it isn't graded. Change it under Settings.">
      <span class="slot q${q}"><img src="${img}" alt=""></span>
      <span class="dtext"><span class="dlabel">Off Hand</span><span class="dname q${q}" data-wh-item="${x.id}">${esc(name)}</span></span>
    </div>`;
  }
  function dollSlot(inf, idx, side) {
    const worn = wornFor(inf.key, idx);
    if (worn !== undefined) return wornSlot(inf, idx, side, worn);
    const s = SLOT_BY_KEY[inf.key];
    const it = inf.equipped[idx];
    const base = slotName(inf.key);
    const label = s.cap > 1 ? `${base.replace(/s$/, '')} ${idx + 1}` : base;
    const done = inf.posDone[idx];
    const enough = done && it && inf.target[idx] !== undefined && rankV(it) < inf.target[idx]; // done by your goal, not the best
    const pip = done ? `<i class="pip ok" title="${enough ? `${esc(goalOf(C).label)}: counts for your goal` : 'Best you can get'}">✓</i>` : '<i class="pip up" title="Upgrade available">▲</i>';
    const img = it ? ICON(iconOf(it)) : ICON('inventoryslot_' + s.icon);
    const none = inf.items.length ? 'Nothing from the list yet' : 'Not in the guide';
    return `<button class="dslot ${side} ${UI.slot === inf.key ? 'sel' : ''}" data-act="slot" data-slot="${inf.key}" aria-label="${esc(label)}">
      <span class="slot ${it ? 'q' + quality(it) : 'empty'}"><img src="${img}" alt="">${pip}</span>
      <span class="dtext"><span class="dlabel">${esc(label)}</span>
        ${it ? `<span class="dname q${quality(it)}"${linkOf(it) ? ` data-wh-item="${esc(it.custom ? it.wh : it.id)}"` : ''}>${esc(it.name)}</span>` : `<span class="dname none">${none}</span>`}
      </span>
    </button>`;
  }

  function renderCharacter(infos, p, groups) {
    const left = ['head', 'neck', 'shoulder', 'back', 'chest', 'wrist'];
    const right = ['hands', 'waist', 'legs', 'feet'];
    const top = sortGroups(groups.filter(g => isRun(g.inst) && g.inst.kind !== 'raid'))[0]; // a raid isn't a run you just go and do
    const realsNeed = needReals(infos);
    const twoH = C.weapon === '2h';
    const wpn = twoH ? infos.twohand.equipped[0] : null;
    const body = bodyOf(rawC());
    if (!infos[UI.slot]) UI.slot = 'head';
    return `
    <div class="char-layout">
      <section class="frame">
        <div class="frame-title">${esc(C.name)}<small>Click a slot to see your options · <a href="#settings" data-act="tab" data-tab="settings" class="rules-link">${esc(rulesSummary())}</a>${listSwitch()}</small></div>
        ${bnetBar()}
        <div class="doll">
          <div class="col left">${left.map(k => dollSlot(infos[k], 0, 'left')).join('')}</div>
          <div class="doll-center${body ? ' has-body' : ''}">
            ${body ? `<img class="body" src="${esc(body)}" alt="">` : ''}
            <div class="stat"><b>${p.done}/${p.total}</b><span${rawC().worn ? ' title="Counts the gear you ticked, in your bags too. The slots show what you wear."' : ''}>${goalOf(C).key === 'best' ? 'Slots at best' : `Slots at ${esc(goalOf(C).short)}`}${rawC().worn ? '<br>with your bags' : ''}</span></div>
            <div class="stat"><b>${p.ups}</b><span>Upgrades to chase</span></div>
            ${C.rules.reals || !realsNeed ? '' : `<div class="stat"><b>${C.reals}/${realsNeed}</b><span>Undermine Reals</span></div>`}
            <div class="stat next"><b>${top ? esc(top.inst.name) : 'All done!'}</b><span>${top ? `Best next run · ${plural(top.ups, 'upgrade')}` : 'Nothing left to farm'}</span></div>
            <div class="legend"><span><i class="pip ok">✓</i>Best you can get</span><span><i class="pip up">▲</i>Upgrade available</span>${rawC().worn ? '<span class="lnote">Showing what you wear in the game</span>' : ''}</div>
          </div>
          <div class="col right">${right.map(k => dollSlot(infos[k], 0, 'right')).join('')}
            ${dollSlot(infos.ring, 0, 'right')}${dollSlot(infos.ring, 1, 'right')}
            ${dollSlot(infos.trinket, 0, 'right')}${dollSlot(infos.trinket, 1, 'right')}
          </div>
          <div class="doll-bottom">
            ${twoH ? dollSlot(infos.twohand, 0, '') : dollSlot(infos.mainhand, 0, '')}
            ${!twoH ? dollSlot(infos.offhand, 0, '') : wornFor('offhand', 0) ? offhandWorn(wornFor('offhand', 0)) : `<div class="dslot ghost" title="Off hand is locked: you use a two-hander. Change it under Settings.">
              <span class="slot ${wpn ? 'q' + quality(wpn) : 'empty'}"><img src="${wpn ? ICON(iconOf(wpn)) : ICON('inventoryslot_offhand')}" alt=""></span>
              <span class="dtext"><span class="dlabel">Off Hand</span><span class="dname none">Two-hander</span></span>
            </div>`}
            ${dollSlot(infos.ranged, 0, '')}
          </div>
        </div>
      </section>
      ${renderSlotPanel(infos[UI.slot])}
    </div>`;
  }

  // "Pre-raid list (Phase 1 raid)": which list the slots follow, and a click to the other one, where the spec has a raid list
  function listSwitch() {
    const keys = Object.keys(raidLists(C));
    if (!keys.length) return '';
    const cur = listOf(C), next = cur === 'pre' ? keys[0] : keys[keys.indexOf(cur) + 1] || 'pre';
    const name = k => (k === 'pre' ? 'Pre-raid' : raidLists(C)[k].name);
    return ` · <b>${esc(listName(C))} list</b> (<button class="linkbtn" data-act="list" data-key="${esc(next)}" title="Show the ${esc(name(next).toLowerCase())} list">${esc(name(next))}</button>)`;
  }

  function itemRow(it, inf) {
    const [st, label] = itemStatus(it, inf);
    const owned = inf.has(it);
    const second = inf.second.includes(it);
    const skipBtn = (!isExcluded(it) && !owned)
      ? `<button class="btn dark sm" data-act="skip" data-id="${esc(it.id)}" title="${isSkipped(it) ? 'Put back on your list' : "Not going for this one (too hard, don't want it…)"}">${isSkipped(it) ? 'Unskip' : 'Skip'}</button>` : '';
    const delBtn = it.custom ? `<button class="btn dark sm" data-act="delcustom" data-id="${esc(it.id)}" title="Remove custom item">Remove</button>` : '';
    return `<div class="irow st-${st}">
      ${slotIcon(it)}
      <div>
        <div class="ititle">${itemLink(it)} ${rankBadge(it.r)} <span class="status">${esc(label)}${second ? ' · 2nd copy' : ''}</span></div>
        ${second ? `<div class="isrc">You have one, in your other hand. Tick ✓ when you get a second.</div>` : ''}
        <div class="isrc">${sourceHTML(it)}</div>
      </div>
      <div class="iact">
        ${skipBtn}${delBtn}${wishBtn(it, inf)}
        <button class="check ${owned ? 'on' : ''}" data-act="have" data-id="${esc(it.id)}" data-slot="${esc(it.slot)}" aria-pressed="${owned}" title="${owned ? (hasTwo(it) ? 'I have two' : 'I have this') : second ? 'Got a second one' : 'Mark as obtained'}">✓</button>
      </div>
    </div>`;
  }

  function renderSlotPanel(inf) {
    const name = slotName(inf.key);
    const main = inf.items.filter(i => !isExcluded(i) || inf.has(i)).sort(byRank);
    const excluded = inf.items.filter(i => isExcluded(i) && !inf.has(i)).sort(byRank);
    const catsIn = list => [...new Set(list.map(i => RULE_BY_KEY[i.cat].short))];
    const allDone = inf.done === inf.cap;
    const verdict = allDone
      ? `<span class="verdict ok">✓ Best you can get</span>`
      : `<span class="verdict up">▲ ${plural(inf.upgrades.length, 'upgrade')} to chase</span>`;
    const worn = rawC().worn;
    const capNote = inf.cap > 1 && !worn ? `You wear two, so the two best items you own are equipped. ` : '';
    // what you wear here in the game that isn't on the list
    const offList = !worn ? [] : [0, 1].slice(0, inf.cap).map(i => wornFor(inf.key, i)).filter(x => x && !guideByWh(x.id));
    const offNote = offList.map(x => { const m = META.item[x.id] || {}; return `<a class="q${m.q ?? x.q ?? 1}" href="${WOWHEAD}/item=${x.id}" target="_blank" rel="noopener">${esc(m.n || x.name)}</a>`; });
    let hint = `${capNote}Tick ✓ when you get an item, ★ to put it on your wishlist for the guild. Hover a name for the Wowhead tooltip.`;
    const betterHidden = excluded.filter(i => rankV(i) > inf.worst);
    if (allDone && betterHidden.length) {
      hint = `${capNote}Anything better here is hidden by your rules (${esc(catsIn(betterHidden).join(', '))}), so this is as good as it gets. You can change the rules under Settings.`;
    }
    return `
    <section class="frame" style="padding:0 1rem 1rem">
      <div class="frame-title">${esc(name)}<small>From the Wowhead ${esc(specLabel(C.cls, C.spec))} ${esc(CLASSES[C.cls].name)} guide</small></div>
      <div class="panel-head"><h2>${esc(name)}</h2>${verdict}</div>
      ${offNote.length ? `<p class="hint wornnote">In the game you wear ${offNote.join(' and ')} here, which ${offNote.length > 1 ? "aren't" : "isn't"} on your guide's list.</p>` : ''}
      <p class="hint">${hint}</p>
      ${main.map(it => itemRow(it, inf)).join('') || '<p class="empty-note">The guide lists nothing for this slot. Add your own item below if you like.</p>'}
      ${excluded.length ? `<details class="fold" data-fold="hidden" ${UI.folds.has('hidden') ? 'open' : ''}><summary>Hidden by your rules: ${esc(catsIn(excluded).join(' / '))} (${excluded.length})</summary><div>
        <p class="hint">Your rules: ${esc(rulesSummary())}. Change them under Settings. If one of these comes your way anyway, tick it.</p>
        ${excluded.map(it => itemRow(it, inf)).join('')}</div></details>` : ''}
      <details class="fold" data-fold="add" ${UI.folds.has('add') ? 'open' : ''}><summary>Add your own item (raid loot, etc.)</summary><div>
        <form class="addform" data-form="custom" data-keep="custom:${inf.key}">
          <label class="full">Item<input type="text" name="name" required maxlength="200" autocomplete="off" spellcheck="false" data-ifind placeholder="Type a name, or paste a Wowhead link"></label>
          <div class="full ifind" data-ifind-out></div>
          <input type="hidden" name="wh"><input type="hidden" name="q"><input type="hidden" name="icon"><input type="hidden" name="autoinst"><input type="hidden" name="autoboss">
          <label>Rank<select name="r">${Object.keys(RANKS).filter(r => !RANKS[r].guide).map(r => `<option ${r === 'BiS' ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
          <label>Where (dungeon / raid)<input type="text" name="instName" maxlength="40" placeholder="e.g. Molten Core"></label>
          <label>Boss<input type="text" name="bossName" maxlength="40" placeholder="e.g. Baron Geddon"></label>
          <input type="hidden" name="slot" value="${inf.key}">
          <div class="full"><button class="btn" type="submit">Add to ${esc(name)}</button></div>
        </form>
      </div></details>
    </section>`;
  }

  /* ================= loot plan ================= */
  function planRow(e) {
    const it = e.it;
    const canBuy = it.cost && C.reals >= it.cost;
    const quest = !it.custom && it.src.k === 'quest' && it.src.quest ? ` · <span class="chip quest">Quest: ${questLink(it.src.quest)}</span>` : '';
    const rep = e.replaces ? ` · <span class="rep">replaces ${esc(e.replaces.name)}</span>` : '';
    // where it comes from, when its card doesn't say: Other sources, and reputation the guide names only in words
    const from = !it.custom && (instKeyOf(it) === 'other' || (it.src.k === 'rep' && it.src.note)) ? ` · <span class="from">${sourceHTML(it, { withInst: false })}</span>` : '';
    return `<div class="prow ${e.side ? 'side' : ''} ${canBuy ? 'can-buy' : ''}">
      <button class="check" data-act="have" data-id="${esc(it.id)}" data-slot="${esc(e.slot.key)}" title="Got it!" aria-label="Got ${esc(it.name)}">✓</button>
      ${slotIcon(it)}
      <div>${itemLink(it)}
        <div class="meta">${esc(slotName(e.slot.key))}${isOwned(it) && !hasTwo(it) && HAND_KEYS.includes(e.slot.key) ? ' · 2nd copy' : ''}${it.cost ? ` · ${coin(it.cost)}${canBuy ? ' <b style="color:var(--gold)">can buy now!</b>' : ''}` : ''}${quest}${from}${e.side ? ' · sidegrade' : ''}${rep}</div>
      </div>
      <div class="pright">${wishBtn(it, infoFor(e.slot.key))}${rankBadge(it.r)}</div>
    </div>`;
  }

  function groupCard(g) {
    const inst = g.inst;
    const byBoss = new Map();
    for (const e of g.entries) {
      const bk = g.key === 'pix' || g.key === 'quests' ? '' : bossKeyOf(e.it);
      if (!byBoss.has(bk)) byBoss.set(bk, []);
      byBoss.get(bk).push(e);
    }
    const bossOrder = [...byBoss.keys()].sort((a, b) => (a === '') - (b === '') || byBoss.get(b).length - byBoss.get(a).length);
    const showRuns = isRun(inst);
    const runs = C.runs[g.key] || 0;
    const icon = g.key === 'pix' ? ICON(REAL_ICON, 'medium') : null;
    return `<article class="frame icard">
      <div class="frame-title"><span class="t">${icon ? `<img src="${icon}" alt="">` : ''}${esc(inst.name)}</span>
        <span class="count">${g.ups ? plural(g.ups, 'upgrade') : 'sidegrades'}</span></div>
      ${inst.note ? `<p class="inote">${esc(inst.note)}</p>` : ''}
      ${showRuns ? `<div class="runs">Runs <button class="btn dark sm" data-act="run" data-inst="${esc(g.key)}" data-d="-1" aria-label="One run less">−</button><b>${runs}</b><button class="btn dark sm" data-act="run" data-inst="${esc(g.key)}" data-d="1" aria-label="One run more">+</button></div>` : ''}
      ${g.key === 'pix' ? realsBox(g) : ''}
      ${bossOrder.map(bk => (bk ? `<div class="boss">${bossHead(bk)}</div>` : '') + byBoss.get(bk).sort((x, y) => byRank(x.it, y.it)).map(planRow).join('')).join('')}
    </article>`;
  }

  function realsBox(g) {
    const need = g.entries.filter(e => !e.side).reduce((n, e) => n + (e.it.cost || 0), 0);
    const pct = need ? Math.min(100, Math.round((C.reals / need) * 100)) : 100;
    return `<div class="reals">
      <label>Reals in your bags <input type="number" min="0" max="9999" data-bind="reals" value="${C.reals}"></label>
      <div class="xp gold"><div class="fill" style="width:${pct}%"></div><div class="txt">${C.reals} / ${need} Reals for your upgrades</div></div>
    </div>`;
  }

  function renderPlan(groups) {
    const sorted = sortGroups(groups.slice());
    const runs = sorted.filter(g => isRun(g.inst) && g.inst.kind !== 'raid');
    const raids = sorted.filter(g => g.inst.kind === 'raid');
    const others = sorted.filter(g => !isRun(g.inst));
    const kindOrder = { vendor: 0, quest: 1, long: 2 };
    others.sort((a, b) => (kindOrder[a.inst.kind] ?? 9) - (kindOrder[b.inst.kind] ?? 9));
    const active = new Set(groups.map(g => g.key));
    const visited = new Set(guideItems(C).filter(i => !isExcluded(i)).map(instKeyOf));
    const cleared = [...visited].filter(k => !active.has(k) && isRun(instOf(k))).map(k => instOf(k).name);
    return `
      <div class="plan-bar">
        <p>Every upgrade still open for ${esc(C.name)}, grouped by where it drops, with the best runs first. Tick ✓ when it drops and it disappears from here.<br>
          <span class="rules-line">Your rules: ${esc(rulesSummary())} · <a href="#settings" data-act="tab" data-tab="settings">change</a></span></p>
        <button class="toggle" data-act="toggleside"><span class="check ${C.showSide ? 'on' : ''}">✓</span> Show sidegrades</button>
      </div>
      ${runs.length ? `<div class="cards">${runs.map(groupCard).join('')}</div>` : '<p class="empty-note">No dungeon upgrades left. Time to raid!</p>'}
      ${raids.length ? `<h2 class="frame-title" style="margin:2.125rem 0 0.375rem;background:none;border:0">Raids</h2>
        <p class="plan-note">Raid loot drops on your guild's raid nights. Put a ★ on what you want, so your officers see it under <a href="#guild" data-act="tab" data-tab="guild">Guild</a>.</p>
        <div class="cards">${raids.map(groupCard).join('')}</div>` : ''}
      ${others.length ? `<h2 class="frame-title" style="margin:2.125rem 0 1.125rem;background:none;border:0">Quests, vendors &amp; long-term goals</h2>
        <div class="cards">${others.map(groupCard).join('')}</div>` : ''}
      ${cleared.length ? `<p class="done-list"><b>Nothing left for you in:</b> ${cleared.map(esc).join(' · ')}</p>` : ''}
    `;
  }

  /* ================= sim (WoWSims Forever, embedded) ================= */
  // WoWSims reads its settings from a link: the hash is IndividualSimSettings (proto/ui.proto) in protobuf binary,
  // zlib-deflated, then base64; "?i=g" applies only the gear (with enchants), so talents, race, buffs and everything
  // else stay as you set them in WoWSims ("?i=gt": the talents too, for a guild character's page). The best raid gear's
  // link is the engine's, without "?i=": it carries the settings that gear was simmed with too. Since 16 December 2026
  // WoWSims asks before it applies a link that changes anything (an "Import from link" box, wowsims/forever#1624).
  // The frame lives outside #app, so re-renders don't reload it.
  const SIM_URL = 'https://www.wowsims.com/forever/';
  const simPage = c => SIM_PAGE[specKey(c)] || SIM_PAGE[c.cls] || null;
  const simKey = c => `${c.id}:${specKey(c)}`;
  function simSlots(c, goal) {
    const slots = Array.from({ length: 17 }, () => null);
    const infos = allSlotInfo(c);
    const active = activeSlots(c);
    for (const s of active) {
      const list = goal ? infos[s.key].best : infos[s.key].equipped;
      SIM_SLOT[s.key].forEach((n, i) => {
        const it = list[i];
        const id = it && Number(it.custom ? it.wh : it.id);
        if (id) slots[n] = { id };
      });
    }
    // enchants: for your gear the ones you ticked under Raid Prep, for the goal all of the guide's
    for (const e of enchantList(c)) {
      const eff = SIM_ENCHANTS[`${e.type}:${e.id}`];
      if (!eff || !active.some(s => s.key === e.key)) continue;
      if (!goal && !c.enchants[(c.isOff ? c.spec + ':' : '') + e.key]) continue;
      for (const n of SIM_SLOT[e.key] || []) if (slots[n]) slots[n].enchant = eff;
    }
    return slots;
  }
  // talents: WoWSims' talents string, or null to leave WoWSims' talents as they are
  async function simLink(c, slots, talents = null) {
    const varint = n => { const o = []; n = Math.floor(n); while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
    const tag = (f, w) => varint(f * 8 + w);
    const num = (f, v) => (v ? [...tag(f, 0), ...varint(v)] : []);
    const msg = (f, b) => [...tag(f, 2), ...varint(b.length), ...b];
    const str = (f, s) => (s ? msg(f, [...new TextEncoder().encode(s)]) : []);
    const API_VERSION = 4; // WoWSims' current proto version (ProtoVersion in proto/common.proto)
    const equipment = slots.flatMap(x => msg(1, x ? [...num(1, x.id), ...num(2, x.randomSuffix), ...num(3, x.enchant)] : [])); // EquipmentSpec.items: ItemSpec { id = 1, random_suffix = 2, enchant = 3 }
    const player = [...num(1, SIM_RACE[c.race]), ...num(2, SIM_CLASS[c.cls]), ...msg(3, equipment), ...str(39, talents), ...num(54, API_VERSION)]; // Player { talents_string = 39 }
    const settings = [...msg(3, player), ...num(15, API_VERSION)]; // IndividualSimSettings { player = 3, api_version = 15 }
    const z = new Uint8Array(await new Response(new Blob([new Uint8Array(settings)]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    let bin = '';
    for (const b of z) bin += String.fromCharCode(b);
    return `${SIM_URL}${simPage(c)}/?i=${talents == null ? 'g' : 'gt'}#${btoa(bin)}`;
  }
  let SIM = null;          // what the frame shows: { key, kind: 'gear' | 'goal' | 'worn' | 'bis', sig, url, frame, filled }
  let simLoading = null;   // the key being loaded
  let simHost = null;      // made on first use, after the page root exists
  function simHostEl() {
    if (!simHost) {
      simHost = document.createElement('div');
      simHost.id = 'simhost';
      simHost.hidden = true;
      document.getElementById('app').after(simHost);
    }
    return simHost;
  }
  // A guild character's gear and talents in WoWSims, from the Sim button on its page (renderWhoSim). Its frame lives
  // outside #app too, after it, and shows only while that character's page shows its Sim bar. Where the browser has
  // credentialless frames (Chrome, Edge) it runs with a storage of its own, which goes when BiSbound closes or reloads:
  // the guildmate's gear and talents never land in the WoWSims settings your Sim tab keeps. All those frames in one page
  // load share that storage, where WoWSims keeps its settings per sim: the first of each sim starts from WoWSims' defaults
  // (rotation, buffs, consumables, race), later ones keep what was set in earlier ones. Other browsers give it the
  // storage your Sim tab's WoWSims has.
  const WHO_SIM_APART = typeof HTMLIFrameElement === 'function' && 'credentialless' in HTMLIFrameElement.prototype;
  let WSIM = null;         // { id (the card's), spec, url, frame, filled, set ('active' | 'other' | ''), talents, gear, first }
  const whoSimPages = new Set(); // the WoWSims sims (pages) loaded on characters' pages since BiSbound opened
  let whoSimHost = null, whoFoot = null;
  function whoSimHostEl() {
    if (!whoSimHost) {
      whoSimHost = document.createElement('div');
      whoSimHost.id = 'whosimhost';
      whoSimHost.hidden = true;
      document.getElementById('app').after(whoSimHost);
    }
    return whoSimHost;
  }
  const whoSimShown = () => !!WSIM && UI.tab === 'guild' && UI.gtab === 'roster' && UI.who === WSIM.id;
  function dropWhoSim() { if (WSIM && WSIM.frame) WSIM.frame.remove(); WSIM = null; }
  // What the character wore in the game at the last Battle.net sync, in the sim's slots, with the enchants it had.
  function wornSlots(c) {
    const slots = Array.from({ length: 17 }, () => null);
    for (const x of (c.worn ? c.worn.items : [])) if (BNET_SIM[x.slot] != null) slots[BNET_SIM[x.slot]] = x.ench ? { id: x.id, enchant: x.ench } : { id: x.id };
    return slots;
  }
  function syncSim() {
    // the guildmate's sim only under the page that drew its Sim bar: not once the character is gone or you're locked out
    const show = !!C && UI.tab === 'sim' && !!simPage(C), who = whoSimShown() && !!app.querySelector('.simbar.whosim');
    if (simHost || show) simHostEl().hidden = !show;
    if (whoSimHost) whoSimHost.hidden = !who;
    app.classList.toggle('with-sim', show || who);
    // the credits move below the sim, which would end the page otherwise: they name Battle.net as the data's source
    const foot = app.querySelector(':scope > footer.foot');
    if (whoFoot && whoFoot !== foot) { whoFoot.remove(); whoFoot = null; }
    if (who && foot) { whoSimHost.after(foot); whoFoot = foot; }
    if (show && (!SIM || SIM.key !== simKey(C)) && simLoading !== simKey(C)) loadSim(C.worn ? 'worn' : 'gear');
  }
  async function loadSim(kind) {
    const c = C, key = simKey(c);
    if (kind === 'worn' && !c.worn) kind = 'gear';
    const best = kind === 'bis' ? readBis(c) : null;
    if (kind === 'bis' && !(best && Array.isArray(best.set))) return;
    const slots = kind === 'bis' ? best.set.map(x => (x ? Object.assign({}, x) : null)) : kind === 'worn' ? wornSlots(c) : simSlots(c, kind === 'goal');
    simLoading = key;
    let url;
    // the best gear comes with the settings it was simmed with, so WoWSims shows the same stats and numbers
    try { url = best && best.link ? `${SIM_URL}${simPage(c)}/#${best.link}` : await simLink(c, slots); } catch (e) { simLoading = null; toast(`Couldn't build the sim link: ${esc(e.message)}`); return; }
    simLoading = null;
    if (!C || simKey(C) !== key) return; // switched character meanwhile; syncSim loads the new one
    const frame = document.createElement('iframe');
    frame.className = 'simframe';
    frame.title = 'WoWSims Forever';
    frame.allow = 'clipboard-write'; // WoWSims' Export → Copy, for the best gear's settings
    frame.src = url;
    if (SIM && SIM.frame) SIM.frame.remove(); // a new frame, so WoWSims reads the link again
    simHostEl().appendChild(frame);
    SIM = { key, kind, sig: JSON.stringify(slots), url, frame, filled: slots.filter(Boolean).length, at: best ? best.at : 0, full: !!(best && best.link) };
    render();
    if (kind === 'bis') frame.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }
  function renderSim() {
    if (!simPage(C)) return '<p class="hint">WoWSims has no sim for this spec, so there is no sim here and no best raid gear either.</p>';
    const mine = SIM && SIM.key === simKey(C) ? SIM : null;
    const changed = mine && ((mine.kind === 'gear' && mine.sig !== JSON.stringify(simSlots(C, false)))
      || (mine.kind === 'worn' && mine.sig !== JSON.stringify(wornSlots(C))));
    const what = !mine ? 'Loading your gear into WoWSims…'
      : mine.kind === 'goal' ? `Showing your <b>BiS goal</b>: the best item you can get in each slot under your rules, with the guide's enchants.`
      : mine.kind === 'bis' ? `Showing <b>your best raid gear</b>, as BiSbound's sim found it${mine.at ? ` ${ago(mine.at)}` : ''}, ${((readBis(C) || {}).sv || 0) >= 4 ? 'each item with the enchant that sims best on it' : "with your enchants where they fit and the guide's elsewhere"}.`
      : mine.kind === 'worn' ? `Showing <b>what you wear in the game</b> (${mine.filled} of 17 slots, from Battle.net${C.worn.at ? ` ${ago(C.worn.at)}` : ''}), with its enchants.`
      : `Showing <b>the gear you have</b> (${mine.filled} of ${activeSlots(C).reduce((n, s) => n + s.cap, 0)} slots), with the enchants you ticked under Raid Prep.`;
    return `<div class="simbar">
      <div class="simbar-text">
        <p>${what}${changed ? ' <b class="warn">Your gear changed since. Load it again to update the sim.</b>' : ''}</p>
        <p class="hint">${mine && mine.full ? `This gear came with the settings it was simmed with: the ones you exported to BiSbound, with ${esc((RACES[C.race] || {}).name || C.race)} as the race. WoWSims keeps them for the gear you load next.` : `Loading only replaces the gear and enchants. Set your race (${esc((RACES[C.race] || {}).name || C.race)}), talents, buffs and consumables in WoWSims once: it remembers them.`} Hit <b>Simulate</b> there for your DPS. Simulations by <a href="${SIM_URL}" target="_blank" rel="noopener">WoWSims</a>, open source.</p>
      </div>
      <div class="simbar-btns">
        ${C.worn ? `<button class="btn ${changed && mine.kind === 'worn' ? 'glow' : ''}" data-act="simload" data-kind="worn">Load what I wear</button>` : ''}
        <button class="btn ${C.worn ? 'dark' : ''} ${changed && mine.kind === 'gear' ? 'glow' : ''}" data-act="simload" data-kind="gear">${C.worn ? 'Load my ticked gear' : 'Load my gear'}</button>
        <button class="btn dark" data-act="simload" data-kind="goal">Load my BiS goal</button>
        ${mine ? `<a class="btn dark" href="${esc(mine.url)}" target="_blank" rel="noopener" title="The same sim on wowsims.com">Open full screen ↗</a>` : ''}
      </div>
    </div>
    ${renderBis()}`;
  }

  /* ---------- Sim tab: the best gear from the raids, by WoWSims' engine ---------- */
  // BiSbound's sim engine (sim-engine.js) builds the gear set that sims best from your gear, the raids' drops (loot.js,
  // made by tools/build-loot.py) and the guide's pre-raid list, with WoWSims' own engine. That runs in a sealed-off frame:
  // sandbox="allow-scripts" without allow-same-origin, so the engine and the code it loads from wowsims.com can't reach
  // BiSbound's storage or guild login, and the two only pass messages. The engine needs your WoWSims settings (talents,
  // rotation, buffs, consumables, fight), exported from WoWSims once per character and spec. They stay in this browser,
  // like the gear sets it finds.
  const LOOT = typeof RAID_LOOT === 'object' && RAID_LOOT && Array.isArray(RAID_LOOT.items) ? RAID_LOOT : { raids: [], items: [] };
  const LOOT_BY_ID = new Map(LOOT.items.map(e => [e.id, e]));
  const SITE_V = (() => { try { return new URL(document.currentScript.src).searchParams.get('v') || ''; } catch { return ''; } })();
  const BIS_BASES = { // [in the list, in a sentence]; the first is the exact one (random suffixes too)
    export: ['The gear in my WoWSims settings', 'the gear in your WoWSims settings'],
    worn: ['What I wear in the game', 'what you wear in the game'], gear: ['My ticked gear', 'your ticked gear'],
    goal: ['My BiS goal', 'your BiS goal'],
  };
  const SIM_SLOT_NAMES = ['Head', 'Neck', 'Shoulders', 'Back', 'Chest', 'Wrists', 'Hands', 'Waist', 'Legs', 'Feet', 'Ring 1', 'Ring 2', 'Trinket 1', 'Trinket 2', 'Main hand', 'Off hand', 'Ranged'];
  const BIS_COLS = [[0, 1, 2, 3, 4, 5, 14, 15, 16], [6, 7, 8, 9, 10, 11, 12, 13]]; // WoWSims' gear panel: two columns
  const bisMetric = c => ({ healer: 'hps', tank: 'tps' }[(SPECS[specKey(c)] || {}).role] || 'dps');
  const simSlotName = (c, n) => (n === 16 ? rangedName(c) : SIM_SLOT_NAMES[n] || 'Gear');
  const simStore = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  };
  const simSetKey = c => `${LS}.simset.${simKey(c)}`;
  const bisKey = c => `${LS}.simbis.${simKey(c)}`;
  const oldRankKey = c => `${LS}.simrank.${simKey(c)}`; // the raid drop ranking's results, from before the best gear
  const bisMem = new Map(); // results this browser couldn't store
  function simSet(c) {
    const s = simStore.get(simSetKey(c));
    return s && typeof s === 'object' && typeof s.json === 'string' ? s : null;
  }
  const readBis = c => bisMem.get(simKey(c)) || simStore.get(bisKey(c));
  // The search's options, for this browser only (each computer has its own cores): the Batches' precision, WoWSims'
  // Target ± (0.1, its own, gives wowsims.com's rows), and how many CPU cores run them (0: as many as BiSbound picks)
  const simOptsKey = `${LS}.simopts`;
  const SIM_PCTS = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
  const HW_CORES = Math.max(0, Math.min(64, Number(navigator.hardwareConcurrency) || 0));
  // the engine's own pick (boot in sim-engine.js): a core left for the page, at most 10, and 2 on a small phone
  const AUTO_CORES = Math.max(1, Math.min(navigator.deviceMemory && navigator.deviceMemory <= 4 ? 2 : 10, (HW_CORES || 2) - 1));
  function simOpts() {
    const o = simStore.get(simOptsKey) || {};
    return { pct: SIM_PCTS.includes(o.pct) ? o.pct : 0.1, cores: Number.isInteger(o.cores) && o.cores > 0 && o.cores <= (HW_CORES || 64) ? o.cores : 0 };
  }
  const pctText = p => `±${p}% · ${p < 0.1 ? 'slower, finer' : p === 0.1 ? "WoWSims' own" : p < 0.5 ? 'faster' : 'fast, rough'}`;
  // WoWSims' Batches the engine has run, by the key it gives each one (made of everything the Batch depends on: see KEY_V
  // in sim-engine.js), so a later search takes them as they were instead of simming them again: { key: [last used, entry] }.
  // The BIS_KEEP most recently used stay, about 250 characters each.
  const BIS_KEEP = 2000, bisKeptKey = `${LS}.simbatches`;
  let bisKept = null;
  function bisKeep() {
    if (!bisKept) {
      const v = simStore.get(bisKeptKey);
      bisKept = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    }
    return bisKept;
  }
  function bisKeepSave() {
    if (wiping) return;
    const kept = bisKeep(), stored = simStore.get(bisKeptKey); // and what another tab kept meanwhile
    if (stored && typeof stored === 'object') for (const [k, v] of Object.entries(stored)) if (Array.isArray(v) && (!kept[k] || kept[k][0] < v[0])) kept[k] = v;
    const all = Object.entries(kept);
    if (all.length > BIS_KEEP) bisKept = Object.fromEntries(all.sort((a, b) => b[1][0] - a[1][0]).slice(0, BIS_KEEP));
    if (!simStore.set(bisKeptKey, bisKept)) { // storage full: the older half goes
      bisKept = Object.fromEntries(Object.entries(bisKept).sort((a, b) => b[1][0] - a[1][0]).slice(0, Object.keys(bisKept).length >> 1));
      simStore.set(bisKeptKey, bisKept);
    }
  }
  // the engine's word on a Batch: one it ran (with its entry), or one it took from the kept ones
  function bisRemember(m) {
    const k = typeof m.key === 'string' && /^[0-9a-z]{1,12}\.[0-9a-z]{1,12}$/.test(m.key) ? m.key : '';
    if (!k) return;
    const kept = bisKeep(), e = m.entry, fin = Number.isFinite;
    if (!e) {
      if (kept[k]) kept[k][0] = Date.now(); // saved with the next one
      return;
    }
    if (typeof e !== 'object' || !fin(e.b) || !Number.isInteger(e.it) || e.it < 0 || !Array.isArray(e.r) || e.r.length > 400
      || !e.r.every(x => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 0 && fin(x[1]) && fin(x[2]))) return;
    kept[k] = [Date.now(), { b: e.b, r: e.r.map(x => [x[0], x[1], x[2]]), it: e.it }];
    bisKeepSave();
  }

  // A pasted WoWSims export, checked: the right class and sim, a rotation the engine can run, and a fight.
  function readSimSettings(c, text) {
    const how = 'In WoWSims, click Export (top right), then JSON, then Copy, and paste that here.';
    let s = null;
    try { s = JSON.parse(String(text || '').trim()); } catch { /* not JSON */ }
    const p = s && typeof s === 'object' ? s.player : null;
    if (!p || typeof p !== 'object') return { error: `That isn't a WoWSims export. ${how}` };
    const cls = CLASSES[c.cls].name;
    if (p.class !== SIM_CLASS[c.cls] && p.class !== `Class${cls}`) return { error: `These settings are for another class, and ${c.name} is a ${cls}. Export them from the sim below.` };
    const [field, sim] = SIM_SPEC[simPage(c)] || [];
    const other = Object.values(SIM_SPEC).find(([f]) => f !== field && f in p);
    if (other) return { error: `These settings come from WoWSims' ${other[1]} sim, and ${specLabel(c.cls, c.spec)} uses its ${sim} sim. Export them from the sim below.` };
    const rot = p.rotation || {};
    if (rot.type !== 'TypeAPL' || !Array.isArray(rot.priorityList) || !rot.priorityList.length) {
      return { error: "The rotation in these settings is WoWSims' Auto, Simple or Configurable one, which only wowsims.com itself can run. In the sim's Rotation tab, click another rotation under Saved Rotations, one for your spec, until the type at the top shows APL, and export again." };
    }
    const enc = s.encounter;
    if (!enc || !Array.isArray(enc.targets) || !enc.targets.length) return { error: `These settings have no fight in them. ${how}` };
    return { s, sum: { steps: rot.priorityList.length, dur: Number(enc.duration) || 0 } };
  }
  function saveSimSet(f, text) {
    const c = C, r = readSimSettings(c, text);
    if (r.error) { UI.simsetErr = r.error; render(); return; }
    const old = simSet(c) || {};
    const rec = { json: JSON.stringify(r.s), at: Date.now(), sum: r.sum, raids: old.raids || null, base: old.base || 'export' }; // that gear is exact (random suffixes too), as WoWSims sims it
    if (!simStore.set(simSetKey(c), rec)) { UI.simsetErr = "This browser didn't let BiSbound save them (its storage is full or blocked)."; render(); return; }
    UI.simsetErr = '';
    UI.simsetEdit = false;
    f.reset();
    render();
    toast(`WoWSims settings saved for ${esc(c.name)}`);
  }

  /* what the set is built from */
  // Whether the character can use a raid drop: its armor, weapons and ranged slot, and class-only items for its class.
  // Physical specs skip cloth (cloaks aside): the raids' cloth is for casters and healers.
  const isPhysical = c => MELEE.has(specKey(c)) || ['warrior', 'rogue', 'hunter'].includes(c.cls) || specKey(c) === 'druid-feral-tank';
  function canUse(e, c) {
    const g = SIM_GEAR[c.cls], cls = SIM_CLASS[c.cls];
    if (!g) return false;
    const physical = isPhysical(c);
    if (Array.isArray(e.c) && e.c.length && !e.c.includes(cls)) return false;
    if (e.t >= 1 && e.t <= 10) return !e.a || (e.a <= g.armor && !(physical && e.a === 1 && e.t !== 4));
    if (e.t === 11 || e.t === 12) return true;
    if (e.t === 13) return g.weapons.includes(e.h === 4 && [1, 4, 9].includes(e.w) ? `two:${e.w}` : e.w);
    if (e.t === 14) return g.ranged.includes(e.rw);
    return false;
  }
  // The raid drops the character can use: of the raids ticked, and the ones no raid is known for yet
  function raidPool(c, raids) {
    if (!SIM_GEAR[c.cls]) return [];
    const every = !raids || LOOT.raids.every(r => raids.includes(r.key));
    return LOOT.items.filter(e => (every || !e.r || raids.includes(e.r)) && canUse(e, c));
  }
  // The guide's whole pre-raid list for the spec, for the character's faction. The character's rules (Settings) don't
  // narrow it: the sim weighs every item, PvP and crafted ones too.
  function prePool(c) {
    const sp = SPECS[specKey(c)], fac = factionOf(c);
    return (sp ? sp.items : []).filter(i => !i.fac || i.fac === fac).map(i => (i.src && i.src.fq ? { ...i, src: factionSrc(i.src, fac) } : i));
  }
  // The raid drops, and the guide's pre-raid list with each item's faction there: the engine goes by WoWSims' sources
  // first (the build once read the mage guides' Alliance Cleansed Vilebranch Icon as Horde's)
  function bisPool(c, rec) {
    const out = new Map(), sp = SPECS[specKey(c)];
    for (const e of raidPool(c, rec && rec.raids)) out.set(e.id, { id: e.id, from: 'raid' });
    // (a faction's quest, vendor, reputation or PvP reward: not a drop anyone can get, which a guide's name rule can tag)
    // (an item listed twice, once per faction, is this character's too: BiS for the side that can't wear the guide's own pick)
    const mine = new Set(prePool(c).map(i => i.id));
    const bound = i => i.fac && !(i.fac !== factionOf(c) && mine.has(i.id)) && ['quest', 'vendor', 'rep', 'pvp'].includes(i.src && i.src.k);
    for (const i of sp ? sp.items : []) out.set(i.id, Object.assign(out.get(i.id) || { id: i.id, from: 'pre' }, { slot: i.slot }, bound(i) ? { fac: i.fac } : {}));
    return [...out.values()];
  }
  // How BiSbound searches: 2 from v102, which adds every item in WoWSims' list that the character can use; 3 from v103,
  // which no longer pairs two rings or trinkets of one unique-equipped group (the Watchers' signets), and tries two
  // changes at once when a round keeps the set; 4 from v105, which gives each item the best enchant you can get for it,
  // weighs every main hand and off hand against the two-handers, and checks close calls again; 5 from v110, which wears
  // one crafted tier piece at most (Unique-Equipped: Artisan's Tier, WoWSims' limitCategory 708), in any slot
  const BIS_SEARCH = 5;
  // those 72 pieces, item level 60 (their item level 65 versions from Hyjal have no limit), for results from before v110
  const artisanTier = id => (id >= 273884 && id <= 273951) || (id >= 276538 && id <= 276541);
  // The items a search chose from, as a short checksum, so a result found from other items says so
  const poolSig = pool => pool.map(p => p.id).sort((a, b) => a - b).join(',').split('')
    .reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261).toString(36);
  // A result from before BiSbound v86 has no checksum; its search left out what the character's rules hide
  const ruledOut = c => prePool(c).some(i => isExcluded({ cat: CAT_OF[i.src.k] || null }, c));
  // The gear the set starts from, in WoWSims' 17 slots
  function bisBase(c, base, rec) {
    if (base === 'export') {
      let items = [];
      try { items = JSON.parse(rec.json).player.equipment.items || []; } catch { /* none */ }
      return Array.from({ length: 17 }, (_, n) => {
        const x = items[n], id = x && Number(x.id);
        if (!id) return null;
        const g = { id };
        if (Number(x.randomSuffix)) g.randomSuffix = Number(x.randomSuffix); // "of the Owl": its stats count
        if (Number(x.enchant)) g.enchant = Number(x.enchant);
        return g;
      });
    }
    if (base === 'worn' && c.worn) return wornSlots(c);
    return simSlots(c, base === 'goal');
  }
  const bisBaseKind = (c, rec) => (rec.base === 'worn' && !c.worn ? 'export' : BIS_BASES[rec.base] ? rec.base : 'export');

  /* the engine's frame */
  let BIS = null;    // the search that runs: { key, job, stage, round, batch, of, … }, or { key, error } when it failed
  let engine = null; // { frame, ready, loaded }
  function engineReady() {
    if (engine) return engine.ready;
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = 'WoWSims engine';
    frame.hidden = true;
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    const e = engine = { frame, loaded: null, cores: simOpts().cores };
    e.ready = (async () => {
      const r = await fetch(`sim-engine.js${SITE_V ? `?v=${encodeURIComponent(SITE_V)}` : ''}`);
      if (!r.ok) throw new Error(`Couldn't load BiSbound's sim engine (HTTP ${r.status}).`);
      const src = (await r.text()).replace(/<\/script/gi, '<\\/script');
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("BiSbound's sim engine didn't start. Reload the page and try again.")), 30000);
        e.loaded = () => { clearTimeout(t); resolve(); };
        frame.srcdoc = `<!doctype html><meta charset="utf-8"><title>BiSbound sim engine</title><script>${src}<\/script>`;
        document.body.append(frame);
      });
    })();
    e.ready.catch(() => stopEngine(e));
    return e.ready;
  }
  // The frame goes, and the engine's workers with it; the next search starts it again (the browser has it cached).
  function stopEngine(e = engine) {
    if (!e) return;
    e.frame.remove();
    if (engine === e) engine = null;
  }
  addEventListener('message', ev => {
    const e = engine, m = ev.data;
    if (!e || ev.source !== e.frame.contentWindow || !m || typeof m !== 'object' || m.bb !== 'simengine') return;
    if (m.op === 'loaded') { if (e.loaded) e.loaded(); return; }
    if (!BIS || BIS.error || m.job !== BIS.job) return;
    if (m.op === 'progress') {
      BIS.stage = ['base', 'batch', 'final'].includes(m.stage) ? m.stage : 'load';
      if (BIS.stage === 'batch') {
        for (const k of ['round', 'batch', 'of', 'sets']) BIS[k] = Number.isFinite(m[k]) && m[k] >= 0 ? m[k] : 0;
        BIS.slots = Array.isArray(m.slots) ? m.slots.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < 17).slice(0, 17) : [];
        BIS.set = typeof m.set === 'string' ? m.set.slice(0, 60) : '';
      }
      drawBisProgress();
    } else if (m.op === 'cache') {
      bisRemember(m);
    } else if (m.op === 'result') {
      bisDone(m);
    } else if (m.op === 'error' && m.message !== 'cancelled') {
      BIS = { key: BIS.key, error: String(m.message || 'The sim stopped.').slice(0, 400) };
      render();
    }
  });

  async function startBis() {
    const c = C, rec = simSet(c);
    if (!rec || (BIS && !BIS.error)) return;
    const r = readSimSettings(c, rec.json);
    if (r.error) { BIS = { key: simKey(c), error: r.error }; render(); return; }
    const kind = bisBaseKind(c, rec), gear = bisBase(c, kind, rec);
    const pool = bisPool(c, rec);
    if (!pool.length) return;
    const metric = bisMetric(c), opts = simOpts();
    if (engine && engine.cores !== opts.cores) stopEngine(); // another number of cores: a new engine, with that many workers
    const job = `${simKey(c)}#${Date.now()}`;
    BIS = { key: simKey(c), store: bisKey(c), name: c.name, job, stage: 'load', t0: Date.now(), base: kind, sig: JSON.stringify(gear), setAt: rec.at, metric, n: pool.length, pool: poolSig(pool) };
    render();
    try {
      await engineReady();
    } catch (err) {
      if (BIS && BIS.job === job) { BIS = { key: BIS.key, error: err.message }; render(); }
      return;
    }
    if (!BIS || BIS.job !== job || !engine) return; // cancelled meanwhile
    engine.frame.contentWindow.postMessage({
      bb: 'bisbound', op: 'bis', job, settings: r.s, gear, pool, race: SIM_RACE[c.race] || 0,
      // the engine adds every other item WoWSims has that the character can use, but not the drops of raids left out
      use: { cls: SIM_CLASS[c.cls], armor: SIM_GEAR[c.cls].armor, weapons: SIM_GEAR[c.cls].weapons, ranged: SIM_GEAR[c.cls].ranged, physical: isPhysical(c), dual: !!CLASSES[c.cls].dual },
      extra: [...ITEM_SRC.keys()], // every guide's items, of every spec: below rare too
      skip: rec.raids ? LOOT.items.filter(e => e.r && !rec.raids.includes(e.r)).map(e => e.id) : [],
      skipZones: rec.raids ? LOOT.raids.filter(r => !rec.raids.includes(r.key)).map(r => r.zone).filter(Boolean) : [],
      faction: factionOf(c) === 'A' ? 1 : 2, // WoWSims' Faction (proto/common.proto)
      metric, target: opts.pct, cores: opts.cores, known: Object.fromEntries(Object.entries(bisKeep()).map(([k, v]) => [k, v[1]])),
    }, '*');
  }
  function cancelBis() {
    if (BIS && !BIS.error) stopEngine();
    BIS = null;
    render();
  }
  // The engine's answer, kept to what BiSbound shows: numbers, item IDs, and names and icons of WoWSims' items
  function bisDone(m) {
    const r = BIS, num = x => (x != null && Number.isFinite(Number(x)) ? Number(x) : null);
    const ids = list => (Array.isArray(list) ? list : []).map(Number).filter(Boolean).slice(0, 100);
    const slots = (list, f) => Array.from({ length: 17 }, (_, n) => { const x = Array.isArray(list) ? list[n] : null; return x && Number(x.id) ? f(x) : null; });
    const set = slots(m.set, x => Object.assign({ id: Number(x.id) }, Number(x.randomSuffix) ? { randomSuffix: Number(x.randomSuffix) } : {}, Number(x.enchant) ? { enchant: Number(x.enchant) } : {}));
    const runners = slots(m.runners, x => Object.assign({ id: Number(x.id), d: num(x.d), e: num(x.err) }, Number(x.rs) ? { rs: Number(x.rs) } : {}, x.two ? { two: true } : {}, x.held ? Object.assign({ held: true }, num(x.m) != null ? { m: num(x.m) } : {}) : {},
      Number(x.with) ? { with: Number(x.with) } : {}, Number(x.with) && Number(x.withRs) ? { withRs: Number(x.withRs) } : {},
      Number(x.also) && Number.isInteger(x.alsoAt) && x.alsoAt >= 0 && x.alsoAt < 17 ? Object.assign({ also: Number(x.also), alsoAt: x.alsoAt }, Number(x.alsoRs) ? { alsoRs: Number(x.alsoRs) } : {}) : {}));
    const meta = {}, suffixes = {};
    for (const [id, v] of Object.entries(m.meta && typeof m.meta === 'object' ? m.meta : {}).slice(0, 80)) {
      if (Number(id) && Array.isArray(v)) meta[Number(id)] = [String(v[0] || '').slice(0, 80), ICON_NAME.test(v[1]) ? v[1] : '', Number.isInteger(v[2]) ? Math.max(0, Math.min(7, v[2])) : 4];
    }
    for (const [rs, v] of Object.entries(m.suffixes && typeof m.suffixes === 'object' ? m.suffixes : {}).slice(0, 60)) {
      if (Number(rs) && typeof v === 'string') suffixes[Number(rs)] = v.slice(0, 40); // "of the Owl"
    }
    const sources = {}; // the items from WoWSims' own list: where its database says they come from ("PvP", "Quest: …")
    for (const [id, v] of Object.entries(m.sources && typeof m.sources === 'object' ? m.sources : {}).slice(0, 80)) {
      if (Number(id) && typeof v === 'string') sources[Number(id)] = v.slice(0, 100);
    }
    // each slot's enchant's name and spell ("Enchant 2H Weapon - Spellblasting"), in the set and in your gear
    const encs = a => Array.from({ length: 17 }, (_, n) => {
      const v = Array.isArray(a) ? a[n] : null;
      return Array.isArray(v) && typeof v[0] === 'string' ? [v[0].slice(0, 80), Number.isInteger(v[1]) && v[1] > 0 ? v[1] : 0, Number.isInteger(v[2]) ? v[2] : 0] : null;
    });
    const enchants = m.enchants && typeof m.enchants === 'object' ? { set: encs(m.enchants.set), base: encs(m.enchants.base) } : {};
    const needs = (Array.isArray(m.needs) ? m.needs : []).slice(0, 20) // left out for a profession: [item, its name]
      .filter(x => Array.isArray(x) && Number(x[0]) && typeof x[1] === 'string').map(x => [Number(x[0]), x[1].slice(0, 20)]);
    const nums = a => (Array.isArray(a) ? a.slice(0, 64).map(x => num(x) || 0) : []);
    const st = x => ({ s: nums(x && x.s), p: nums(x && x.p) });
    const res = {
      at: Date.now(), base: r.base, sig: r.sig, setAt: r.setAt, metric: r.metric,
      v0: num(m.v0), v: num(m.v), e: num(m.err), set, two: !!m.twoHand, runners, meta, suffixes, sources, enchants, n: r.n, pool: r.pool,
      converged: m.converged !== false, needs, cleared: ids(m.cleared),
      size: num(m.poolSize), sv: BIS_SEARCH, // the items it chose from, WoWSims' own ones too; and how BiSbound searched
      // how WoWSims found it: its Batches, and its Simulate's seed and precision for the two numbers
      rounds: num(m.rounds), batches: num(m.batches), runs: num(m.iterations), seed: num(m.seed), target: num(m.target),
      bpct: num(m.batchTarget), // the Batches' Target ±
      stats: { base: st(m.stats && m.stats.base), set: st(m.stats && m.stats.set) },
      link: typeof m.link === 'string' && m.link.length <= 60000 && /^[A-Za-z0-9+/]+=*$/.test(m.link) ? m.link : '', // WoWSims' link to the set, with the settings it was simmed with
      missing: ids(m.missing), random: ids(m.random), unknown: ids(m.unknownWorn), failed: ids(m.failed),
    };
    if (simStore.set(r.store, res)) bisMem.delete(r.key); else bisMem.set(r.key, res);
    bisKeepSave(); // with when its Batches were last used
    BIS = null;
    render();
    toast(`Found ${esc(r.name)}'s best raid gear`);
  }
  function bisProgressText(r) {
    const s = Math.round((Date.now() - r.t0) / 1000), took = ` · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    if (r.stage === 'base') return `Simming your gear, as WoWSims' Simulate does${took}`;
    if (r.stage === 'batch') {
      const what = { '*': "the tier sets' pieces together", pieces: 'each tier set piece alone', '2': 'two changes at once', ench: "the enchants of the weapons you don't wield",
        vars: `${(r.slots || []).map(n => simSlotName(C, n)).join(' and ')}: your item's other enchants`,
        sfx: `${(r.slots || []).map(n => simSlotName(C, n)).join(' and ')}: your item's other random enchantments`,
        main: 'the main hands alone', off: 'the off hands alone', check: 'the closest rows again, with their own seed' }[r.set] || (r.slots || []).map(n => simSlotName(C, n)).join(' and ');
      return `WoWSims Batch ${r.batch} of ${r.of}${r.round > 1 ? `, round ${r.round}` : ''}: ${what}${r.sets ? `, ${plural(r.sets, 'gear set')}` : ''}${took}`;
    }
    if (r.stage === 'final') return `Simming the set and its stats${took}`;
    return "Starting WoWSims' engine…";
  }
  // within a round of Batches: a round goes through every slot once
  const bisPct = r => (r.stage === 'final' ? 100 : r.stage === 'batch' && r.of ? Math.round((100 * (r.batch - 1)) / r.of) : 0);
  function drawBisProgress() {
    const el = app.querySelector('.rankprog');
    if (!el || !BIS || BIS.error) return;
    const pct = bisPct(BIS);
    el.querySelector('.rankbar').setAttribute('aria-valuenow', pct);
    el.querySelector('.rankbar i').style.width = `${pct}%`;
    el.querySelector('.rankprog-text').textContent = bisProgressText(BIS);
  }
  function bisOpt(t) {
    if (t.dataset.bis === 'pct' || t.dataset.bis === 'cores') {
      const o = simOpts();
      if (t.dataset.bis === 'pct') o.pct = SIM_PCTS[Number(t.value)] || 0.1;
      else o.cores = Number(t.value) || 0;
      simStore.set(simOptsKey, o);
      bisPctShow(t);
      return;
    }
    const rec = simSet(C);
    if (!rec) return;
    if (t.dataset.bis === 'base' && BIS_BASES[t.value]) rec.base = t.value;
    simStore.set(simSetKey(C), rec);
    render();
  }

  function bisPctShow(t) {
    if (t.dataset.bis !== 'pct') return;
    const p = SIM_PCTS[Number(t.value)] || 0.1, out = t.parentNode.querySelector('output');
    t.setAttribute('aria-valuetext', pctText(p));
    if (out) out.textContent = pctText(p);
  }

  /* the panel */
  function renderBis() {
    const c = C;
    if (!LOOT.items.length || !SIM_GEAR[c.cls]) return '';
    const head = '<h2 id="simrank-h">Your best raid gear, by your sim</h2>';
    if (SIM_PLANNER.has(simPage(c))) {
      return `<section class="simrank" aria-labelledby="simrank-h">${head}
        <p class="hint">WoWSims only plans gear for ${esc(specLabel(c.cls, c.spec))} ${esc(CLASSES[c.cls].name)}s: it doesn't simulate healing yet, so BiSbound can't work out your best gear. It can for every DPS and tank spec.</p>
      </section>`;
    }
    if (localStorage.getItem(oldRankKey(c)) !== null) simStore.set(oldRankKey(c), null);
    const key = simKey(c), rec = simSet(c), M = bisMetric(c) === 'tps' ? 'threat' : 'DPS';
    const mine = BIS && BIS.key === key ? BIS : null;
    const raids = LOOT.raids.map(r => esc(r.name)).join(', ').replace(/, ([^,]*)$/, ' and $1');
    let body;
    if (!rec || UI.simsetEdit) body = bisSetup(c, rec);
    else {
      body = bisControls(c, rec, mine)
        + (mine && !mine.error ? bisProgress(mine) : '')
        + (mine && mine.error ? `<p class="warn">${esc(mine.error)}</p>` : '')
        + bisResults(c, rec);
    }
    return `<section class="simrank" aria-labelledby="simrank-h">${head}
      <p class="hint">Builds the gear set with the most ${M} from your own gear, the drops from ${raids} that you can use, the guide's whole pre-raid list for ${esc(specLabel(c.cls, c.spec))}, and every other rare or better item in WoWSims' list that you can use (PvP rewards, crafted and quest items, world drops), whatever your rules under Settings. Every choice is made by WoWSims' own Batch, run in this browser, so you don't have to wait for the guides.${M === 'threat'
        ? " The Batch tab on wowsims.com ranks tanks by DPS instead, so its rows differ. The gear with the most threat isn't always the safest: WoWSims' Results tab shows your chance of death." : ''}</p>
      ${body}
    </section>`;
  }
  function bisSetup(c, rec) {
    const sim = (SIM_SPEC[simPage(c)] || [])[1] || 'WoWSims';
    return `<form class="simset" data-form="simset" data-keep="simset">
      <p><b>${rec ? 'New settings' : 'Once per character'}:</b> the sim needs ${esc(c.name)}'s WoWSims settings.</p>
      <ol class="simsteps">
        <li>In the ${esc(sim)} sim below, set your talents, buffs, consumables and fight. In its <b>Rotation</b> tab, if the type at the top shows <b>Auto</b>, click the rotation for your spec under <b>Saved Rotations</b> (not <b>Simple</b> or <b>Configurable</b>), so the type shows <b>APL</b>.</li>
        <li>Click <b>Export</b> (top right in WoWSims), then <b>JSON</b>, then <b>Copy</b>.</li>
        <li>Paste it here and save. It stays in this browser, for ${esc(c.name)}'s ${esc(specLabel(c.cls, c.spec))} spec only.</li>
      </ol>
      <textarea name="json" rows="3" spellcheck="false" autocomplete="off" aria-label="WoWSims settings, exported as JSON" placeholder="Paste WoWSims' JSON export here"></textarea>
      ${UI.simsetErr ? `<p class="warn">${esc(UI.simsetErr)}</p>` : ''}
      <div class="row"><button class="btn" type="submit">Save settings</button>${rec ? '<button class="btn dark" type="button" data-act="simsetcancel">Cancel</button>' : ''}</div>
    </form>`;
  }
  function bisControls(c, rec, mine) {
    const sum = rec.sum || {}, sim = (SIM_SPEC[simPage(c)] || [])[1] || 'WoWSims';
    const base = bisBaseKind(c, rec), on = rec.raids || LOOT.raids.map(r => r.key);
    const n = bisPool(c, rec).length;
    const running = !!(mine && !mine.error);
    const other = BIS && !BIS.error && !mine ? BIS : null;
    const dis = running ? ' disabled' : '', opts = simOpts();
    return `<p class="simset-sum">Your WoWSims settings: ${esc(sim)}, a ${sum.steps || 0}-step APL rotation${sum.dur ? `, ${sum.dur} s fight` : ''}, saved ${ago(rec.at)}.
        <button class="linkbtn" data-act="simsetedit"${dis}>Replace</button> · <button class="linkbtn" data-act="simsetforget"${dis}>Forget</button></p>
      <div class="rankopts">
        <label>Start from <select data-bis="base"${dis}>${Object.entries(BIS_BASES).filter(([k]) => k !== 'worn' || c.worn)
          .map(([k, [label]]) => `<option value="${k}"${k === base ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
        <span class="rankraids">${LOOT.raids.map(r => `<button class="toggle" data-act="bisraid" data-raid="${esc(r.key)}" aria-pressed="${on.includes(r.key)}"${dis}><span class="check ${on.includes(r.key) ? 'on' : ''}">✓</span> ${esc(r.name)}</button>`).join('')}</span>
      </div>
      <div class="rankopts">
        <label>Precision <input type="range" data-bis="pct" min="0" max="${SIM_PCTS.length - 1}" step="1" value="${SIM_PCTS.indexOf(opts.pct)}" aria-valuetext="${esc(pctText(opts.pct))}"${dis}><output class="pctout">${esc(pctText(opts.pct))}</output></label>
        ${HW_CORES > 1 ? `<label>CPU cores <select data-bis="cores"${dis}><option value="0">Automatic (${AUTO_CORES} of ${HW_CORES})</option>${Array.from({ length: HW_CORES }, (_, i) => i + 1)
          .map(k => `<option value="${k}"${k === opts.cores ? ' selected' : ''}>${k}</option>`).join('')}</select></label>` : ''}
      </div>
      <p class="hint">Precision is WoWSims' Target ± for each Batch: ±0.1% is WoWSims' own${bisMetric(c) === 'tps' ? '' : " and gives the rows of wowsims.com's Batch tab"}. Further right is faster but rougher: at ±1%, items less than about 1% apart can come out in either order. A close call is checked again at 5,000 runs per gear set, whatever the precision. The two ${bisMetric(c) === 'tps' ? 'TPS' : 'DPS'} numbers of the result stay at ±0.1%.${HW_CORES > 1 ? ' Fewer cores leave more of this computer for the rest, like WoW.' : ''} Both stay in this browser.</p>
      ${running ? '' : `<div class="rankopts">
        <button class="btn" data-act="bisrun"${other || !n ? ' disabled' : ''}>${readBis(c) ? 'Find it again' : 'Find my best gear'}</button>
        <span class="hint">${plural(n, 'item')} from the raids and the guide's list, and the rest of WoWSims' items you can use. Takes several minutes the first time: BiSbound keeps what it simmed, so the next search only sims what changed.</span>
        ${other ? `<span class="hint">Busy with ${esc(other.name)}'s gear.</span>` : ''}
      </div>`}`;
  }
  function bisProgress(r) {
    const pct = bisPct(r);
    return `<div class="rankprog" role="status">
        <div class="rankbar" role="progressbar" aria-label="Finding your best gear" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
        <span class="rankprog-text">${esc(bisProgressText(r))}</span>
        <button class="btn dark sm" data-act="bisstop">Cancel</button>
      </div>
      <p class="hint">Keep this tab open and in front: browsers slow down tabs in the background. Cancel keeps the Batches done so far, and the next search picks up from there.</p>`;
  }

  /* the result: the gear, the next best per slot, and the stats */
  // The items the character has: ticked on its lists, or worn at the last Battle.net sync
  function ownedIds(c) {
    const out = new Set();
    for (const [k, v] of Object.entries(c.have || {})) if (v && Number(k)) out.add(Number(k));
    for (const x of c.custom || []) if (c.have && c.have[x.id] && Number(x.wh)) out.add(Number(x.wh));
    for (const x of (c.worn ? c.worn.items : [])) out.add(x.id);
    return out;
  }
  // An item's name (with its random suffix: "Tearfall Bracers of Shadow Wrath"), icon, quality and Wowhead link
  function bisItem(res, id, rs) {
    const g = META.item[id], e = LOOT_BY_ID.get(id), w = res.meta[id] || [];
    const suffix = rs && res.suffixes && res.suffixes[rs] ? ` ${res.suffixes[rs]}` : '';
    return {
      name: ((g && g.n) || (e && e.n) || w[0] || `Item #${id}`) + suffix, icon: (g && g.i) || (e && e.i) || w[1] || 'inv_misc_questionmark',
      q: (g && g.q) ?? (e && Number.isInteger(e.q) ? e.q : w[2] ?? 4), href: `${WOWHEAD}/item=${id}${rs ? `?bonus=${rs}` : ''}`, // Wowhead's tooltip with that suffix, as WoWSims links it
    };
  }
  // Where an item comes from: your gear, a raid's boss, or the pre-raid list's source
  function bisFrom(c, id, own, res) {
    const e = LOOT_BY_ID.get(id);
    if (e) {
      const raid = (LOOT.raids.find(x => x.key === e.r) || {}).name;
      return `<span>${raid ? esc(raid) : 'Raid drop'}${e.b ? ` · ${esc(e.b)}` : ''}</span>${e.tn ? `<span>token: ${esc(e.tn)}</span>` : ''}`;
    }
    const pre = prePool(c).find(i => i.id === id);
    if (pre) return `<span class="chip">Pre-raid list</span><span>${sourceHTML(pre)}</span>`;
    if (own) return '<span>Your gear</span>';
    const src = res && res.sources && res.sources[id];
    if (src) return `<span class="chip">WoWSims' item list</span>${src !== '?' ? `<span>${esc(src)}</span>` : ''}`;
    // gear found while the item was on the raids' list by mistake (Warden's Signet of Brilliance, a reward from The
    // Watchers, until v105): where the guides say it comes from
    const guide = ITEM_SRC.get(id);
    return guide && guide.k !== 'other' ? `<span>${sourceHTML({ src: factionSrc(guide, factionOf(c)) })}</span>` : '';
  }
  const Z95 = 1.96; // WoWSims' rounds.Z95: its Batch ties a row with the gear it started from within this many paired standard errors
  const fmtN = x => (Math.abs(x) >= 100 ? Math.round(x).toLocaleString('en') : x.toFixed(1));
  const signed = x => `${x >= 0 ? '+' : '−'}${fmtN(Math.abs(x))}`;
  function bisSlot(c, res, n, base, owned) {
    const x = res.set[n], label = `<span class="dlabel">${esc(simSlotName(c, n))}</span>`;
    if (!x) return `<div class="bslot">${label}<span class="dname none">${n === 15 && res.two ? 'Empty: the main hand is two-handed' : 'Empty'}</span></div>`;
    // an item of yours: the same item in the same random enchantment ("of the Owl")
    const rs = b => (b && b.randomSuffix) || 0, isMine = b => b && b.id === x.id && rs(b) === rs(x);
    const it = bisItem(res, x.id, x.randomSuffix), own = base.some(isMine);
    const old = base[n] && !isMine(base[n]) ? bisItem(res, base[n].id, base[n].randomSuffix).name : '';
    const r = res.runners[n], M = res.metric === 'tps' ? 'TPS' : 'DPS';
    let next = '';
    // (before v110 a crafted tier piece's next best in another slot was simmed with the set's own crafted piece too)
    const old2 = r && (res.sv || 1) < 5 && artisanTier(r.id) && res.set.some((y, i) => i !== n && y && artisanTier(Number(y.id)));
    if (r && r.d != null && !old2) {
      // (a held row: the bar its check set it, 1.645 to 2.33 paired errors for the best of up to five rows)
      const ri = bisItem(res, r.id, r.rs), m2 = r.held && r.m != null ? r.m : r.e != null ? Z95 * r.e : 0;
      const extra = r.two ? ' (a two-hander)' : r.with ? ` with ${esc(bisItem(res, r.with, r.withRs).name)}`
        // a crafted tier piece, with another slot's next best in place of the set's crafted piece: you can wear one
        : r.also && res.set[r.alsoAt] ? ` with ${esc(bisItem(res, r.also, r.alsoRs).name)} in place of ${esc(bisItem(res, res.set[r.alsoAt].id, res.set[r.alsoAt].randomSuffix).name)} (you can wear one crafted tier piece)` : '';
      // within the margin, WoWSims' Batch shows the two as tied with each other
      // a row ahead that the search's own check didn't find surely ahead: your item stays, on a tie
      const by = r.held && r.d > 0 ? `<b class="same">about the same (${signed(r.d)} ±${fmtN(m2)} ${M}): in a check of its own it didn't beat this by its margin</b>`
        : Math.abs(r.d) < 0.05 ? `<b class="same">the same in the sim</b>`
        : Math.abs(r.d) <= m2 ? `<b class="same">about the same (${signed(r.d)} ±${fmtN(m2)} ${M})</b>` : `<b class="${r.d > 0 ? 'up' : 'down'}">${signed(r.d)} ${M}</b>`;
      next = `<div class="bnext">Next best: <a class="q${ri.q}" href="${ri.href}" target="_blank" rel="noopener">${esc(ri.name)}</a>${extra}, ${by}</div>`;
    }
    // (not when yours is known to be another random enchantment)
    const have = own ? '<span class="chip have">In your gear</span>'
      : owned.has(x.id) && !(x.randomSuffix && base.some(b => b && b.id === x.id && b.randomSuffix && b.randomSuffix !== x.randomSuffix)) ? '<span class="chip have">You have it</span>' : '';
    // its enchant, the best the search found for it; and on an item of yours (in this slot first), the one the search
    // simmed it with: none where WoWSims doesn't know yours, or for a ring's without Enchanting in your settings
    const E = res.enchants || {}, named = Array.isArray(E.set) && Array.isArray(E.base); // results from v105 on
    // (not a copy of yours the set keeps where it is, with its enchant: a second copy here isn't in its place)
    const kept = i => i !== n && res.set[i] && base[i] && res.set[i].id === base[i].id && rs(res.set[i]) === rs(base[i]);
    const atOf = f => (f(base[n]) ? n : base.findIndex((b, i) => f(b) && !kept(i)));
    const at = atOf(isMine) >= 0 ? atOf(isMine) : atOf(b => b && b.id === x.id), mine = at >= 0 ? base[at] : null;
    const en = x.enchant ? (named && E.set[n] && E.set[n][2] === x.enchant ? E.set[n] : [`Enchant #${x.enchant}`, 0, x.enchant]) : null;
    const sim = named && mine ? E.base[at] : null, simE = sim ? sim[2] : 0;
    const enName = e => (e[1] ? `<a href="${WOWHEAD}/spell=${e[1]}" target="_blank" rel="noopener">${esc(e[0])}</a>` : esc(e[0]));
    // yours first, where the search simmed your item without it (WoWSims doesn't know it): it was never compared
    const chip = !mine ? '' : mine.enchant && !simE ? `<span class="chip">${n === 10 || n === 11 ? "yours isn't simmed: WoWSims has no ring enchants for you" : "WoWSims doesn't know yours: simmed without it"}</span>`
      : (x.enchant || 0) !== simE ? `<span class="chip">${sim ? `in place of ${esc(sim[0])}` : 'new enchant'}</span>` : '';
    const enLine = named && (en || chip) ? `<div class="isrc">${en ? `<span>${enName(en)}</span>` : '<span>No enchant</span>'}${chip}</div>` : '';
    return `<div class="bslot">
      <span class="slot q${it.q}"><img src="${ICON(it.icon)}" alt="" loading="lazy"></span>
      <div class="btext">
        ${label}
        <div class="ititle"><a class="iname q${it.q}" href="${it.href}" target="_blank" rel="noopener">${esc(it.name)}</a>${have}</div>
        <div class="isrc">${bisFrom(c, x.id, own, res)}${x.randomSuffix && !own ? '<span>Random enchantment: this one sims best</span>' : ''}${old ? `<span>in place of ${esc(old)}</span>` : ''}</div>
        ${enLine}
        ${next}
      </div>
    </div>`;
  }
  // WoWSims' character sheet: its groups in its order (STAT_GROUPS in ui/features/stat-filters), each spec's stats in
  // them (SIM_STATS), named and shown the way WoWSims does (its English names, and statDisplayString in
  // ui/features/character-stats).
  // 's' a Stat, 'p' a PseudoStat (proto/common.proto)
  const STAT_SHEET = [
    ['', [['s', 29, 'Health'], ['s', 39, 'HP5'], ['s', 30, 'Mana']]],
    ['Attributes', [['s', 0, 'Strength'], ['s', 1, 'Agility'], ['s', 2, 'Stamina'], ['s', 3, 'Intellect'], ['s', 13, 'Spirit']]],
    ['Physical', [['s', 14, 'Attack Power'], ['s', 16, 'Feral Attack Power'], ['s', 15, 'Ranged Attack Power'], ['p', 12, 'Melee Hit'], ['p', 14, 'Melee Crit'],
      ['p', 20, 'Melee Haste'], ['p', 24, 'Ranged Hit'], ['p', 25, 'Ranged Crit'], ['p', 21, 'Ranged Haste'], ['p', 17, 'Melee Speed Multiplier'], ['p', 18, 'Ranged Speed Multiplier'],
      ['p', 27, 'Expertise'], ['s', 20, 'Armor Penetration']]],
    ['Spell', [['s', 5, 'Spell Damage'], ['s', 4, 'Healing Power'], ['s', 6, 'Arcane Spell Damage'], ['s', 7, 'Fire Spell Damage'], ['s', 8, 'Frost Spell Damage'],
      ['s', 9, 'Holy Spell Damage'], ['s', 10, 'Nature Spell Damage'], ['s', 11, 'Shadow Spell Damage'], ['p', 13, 'Spell Hit'], ['p', 6, 'Spell Hit Arcane'],
      ['p', 7, 'Spell Hit Fire'], ['p', 8, 'Spell Hit Frost'], ['p', 9, 'Spell Hit Holy'], ['p', 10, 'Spell Hit Nature'], ['p', 11, 'Spell Hit Shadow'],
      ['p', 15, 'Spell Crit'], ['p', 22, 'Spell Haste'], ['s', 12, 'Spell Piercing'], ['s', 31, 'MP5']]],
    ['Defense', [['s', 27, 'Armor'], ['s', 28, 'Bonus Armor'], ['s', 38, 'Armor (No Mods)'], ['s', 22, 'Defense'], ['p', 4, 'Dodge'], ['p', 5, 'Parry'], ['p', 16, 'Block'], ['s', 24, 'Block Value']]],
    ['Resistances', [['s', 32, 'Arcane Resistance'], ['s', 33, 'Fire Resistance'], ['s', 34, 'Frost Resistance'], ['s', 35, 'Nature Resistance'], ['s', 36, 'Shadow Resistance']]],
  ];
  const PERCENT_P = new Set([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 20, 21, 22, 24, 25, 27, 28, 29]);
  // A stat's value as a number (to compare) and as WoWSims writes it
  function statValue(t, i, x) {
    const S = k => Number(x.s[k]) || 0, P = k => Number(x.p[k]) || 0;
    if (t === 's' && i === 22) { const v = 300 + S(22); return { v, text: v.toFixed(0) }; } // a level 60's defense skill, and the rating on top
    if (t === 's' && i === 24) { // block value: times its multiplier, and strength's part
      const v = Math.floor((S(24) > 0 ? S(24) * (P(3) || 1) : S(24)) + Math.max(0, S(0) * P(23) - 1));
      return { v, text: String(v) };
    }
    if (t === 's' && i >= 6 && i <= 11) { // a school's power reads as "total (+school)"
      const v = S(i) + S(5);
      return { v, text: v === 0 ? `+${S(i).toFixed(0)}` : `${Math.round(v)} (+${S(i).toFixed(0)})` };
    }
    if (t === 'p' && (i === 17 || i === 18)) { const v = (P(i) - 1) * 100; return { v, text: `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`, pct: true }; }
    if (t === 'p' && PERCENT_P.has(i)) return { v: P(i), text: `${P(i).toFixed(2)}%`, pct: true };
    const v = t === 's' ? S(i) : P(i);
    return { v, text: String(Math.round(v)) };
  }
  function bisStats(c, res) {
    const [ss, ps] = SIM_STATS[simPage(c)] || [[], []];
    const has = (t, i) => (t === 's' ? ss : ps).includes(i);
    const b = res.stats.base, s = res.stats.set;
    if (!s.s.length) return '';
    const dualOH = has('p', 28) && ((Number(s.p[28]) || 0) > 0 || (Number(s.p[29]) || 0) > 0); // dual wielding: the off hand's hit and crit are 0 without a weapon there
    const row = ([t, i, name]) => {
      const a = statValue(t, i, s), o = statValue(t, i, b);
      let text = a.text;
      if (dualOH && t === 'p' && (i === 12 || i === 14)) { // each hand's, where they differ, as WoWSims' StatRow writes them
        const oh = statValue('p', i === 12 ? 28 : 29, s).text;
        if (oh !== text) text = `MH ${text} OH ${oh}`;
      }
      const d = a.v - o.v, shown = a.pct ? Math.abs(d) >= 0.005 : Math.round(Math.abs(d)) >= 1;
      const ch = shown ? `<span class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${a.pct ? Math.abs(d).toFixed(2) + '%' : Math.round(Math.abs(d)).toLocaleString('en')}</span>` : '';
      return `<tr><th scope="row">${esc(name)}</th><td>${esc(text)}</td><td>${ch}</td></tr>`;
    };
    const groups = STAT_SHEET.map(([g, rows]) => [g, rows.filter(([t, i]) => has(t, i))]).filter(([, rows]) => rows.length);
    return `<section class="bisstats" aria-label="Stats of this gear">
      <h3>Stats <small>with this gear, and the change from ${esc(BIS_BASES[res.base] ? BIS_BASES[res.base][1] : 'your gear')}</small></h3>
      <table>${groups.map(([g, rows]) => `${g ? `<tbody><tr class="sgroup"><th colspan="3" scope="rowgroup">${esc(g)}</th></tr>` : '<tbody>'}${rows.map(row).join('')}</tbody>`).join('')}</table>
      <p class="hint">Your buffs, consumables and talents count, as in WoWSims.${res.link ? ' Load this gear in the sim below and WoWSims\' Stats panel shows the same.' : ''}</p>
    </section>`;
  }
  const artisans = res => res.set.filter(x => x && artisanTier(Number(x.id))).length;
  function bisResults(c, rec) {
    const res = readBis(c);
    if (!res || !Array.isArray(res.set)) return '';
    const M = res.metric === 'tps' ? 'TPS' : 'DPS';
    const base = bisBase(c, res.base, rec);
    const changed = JSON.stringify(base) !== res.sig;
    const stale = res.setAt && rec.at > res.setAt;
    const moved = res.pool ? res.pool !== poolSig(bisPool(c, rec)) : ruledOut(c); // other items to choose from now
    const from = BIS_BASES[res.base] ? BIS_BASES[res.base][1] : 'your gear';
    // why the result no longer holds, as one sentence
    const outdated = [changed && `${esc(from)} changed`, stale && 'your WoWSims settings changed', moved && 'the item list changed',
      (!res.seed || (res.sv || 1) < 2) && 'BiSbound searches more items now',
      res.sv === 2 && 'it could pick two rings or trinkets you can wear only one of',
      res.sv === 3 && 'BiSbound now gives each item the best enchant you can get for it, so one-handers and two-handers compare fairly',
      (res.sv || 1) < 5 && artisans(res) >= 2 && `it has ${artisans(res)} crafted tier pieces you can wear only one of (Unique-Equipped: Artisan's Tier)`].filter(Boolean);
    const d = res.v != null && res.v0 != null ? res.v - res.v0 : null;
    const owned = ownedIds(c);
    const bare = res.base === 'export' ? 0 : base.slice(0, 15).filter(x => !x).length;
    const names = list => list.slice(0, 6).map(id => esc(bisItem(res, id).name)).join(', ') + (list.length > 6 ? ` and ${list.length - 6} more` : '');
    const same = res.set.every((x, n) => (x ? `${x.id}:${x.randomSuffix || 0}` : 0) === (base[n] ? `${base[n].id}:${base[n].randomSuffix || 0}` : 0));
    const named = res.enchants && Array.isArray(res.enchants.base);
    const sameEnch = same && res.set.every((x, n) => (x ? x.enchant || 0 : 0) === (named ? ((res.enchants.base[n] || [])[2] || 0) : base[n] ? base[n].enchant || 0 : 0));
    return `<div class="rankres">
      <p class="rank-sum"><b class="bis-v">${res.v != null ? fmtN(res.v) : '?'} ${M}</b>${d != null ? ` <span class="${d > 0 ? 'up' : 'same'}">${signed(d)}${res.v0 ? ` (${d >= 0 ? '+' : '−'}${Math.abs((100 * d) / res.v0).toFixed(1)}%)` : ''}</span> over ${esc(from)} (${fmtN(res.v0)} ${M}${res.e != null ? `, ±${fmtN(Z95 * res.e)}` : ''})` : ''}.
        Found ${ago(res.at)}${res.size ? ` among ${Number(res.size).toLocaleString('en')} items` : ''}${res.batches ? ` with ${res.batches} WoWSims ${res.batches === 1 ? 'Batch' : 'Batches'} at ±${res.bpct || 0.1}% in ${plural(res.rounds || 1, 'round')} (${Number(res.runs || 0).toLocaleString('en')} runs)` : ''}.${outdated.length ? ` <b class="warn">This result is out of date: ${outdated.length > 1 ? `${outdated.slice(0, -1).join(', ')} and ${outdated[outdated.length - 1]}` : outdated[0]}. Find it again.</b>` : ''}</p>
      ${res.seed ? `<p class="hint">Both ${M} numbers are WoWSims' Simulate, at its standard precision (±${res.target || 0.1}%) with RNG seed <b>${res.seed}</b>. To see them in WoWSims: load this gear in the sim below${res.link ? `, which brings the settings it was simmed with (the ones you exported to BiSbound, with ${esc((RACES[c.race] || {}).name || 'your race')} as the race)` : ''}, enter ${res.seed} under ⚙ → Fixed RNG seed, and click Simulate. ${res.link ? 'It' : `With the settings you exported to BiSbound, and ${esc((RACES[c.race] || {}).name || 'your race')} as the race, it`} shows the same ${res.v != null ? res.v.toFixed(2) : '?'} ${M}${res.v0 != null ? ` (and ${res.v0.toFixed(2)} for ${esc(from)})` : ''}. Set the seed back to 0 afterwards, WoWSims' usual new seed per click.</p>` : ''}
      ${same ? `<p class="hint">Nothing from the raids, the pre-raid list or WoWSims' items beats ${esc(from)}${sameEnch ? '' : ': only the enchants change'}.</p>` : ''}
      ${res.converged === false ? `<p class="warn">The search stopped after ${plural(res.rounds || 0, 'round')} before a round kept the gear, so a slot may still have a better item. A search at another precision can settle it.</p>` : ''}
      ${bare >= 3 ? `<p class="warn">${plural(bare, 'slot')} of ${esc(from)} ${bare === 1 ? 'is' : 'are'} empty, so anything for ${bare === 1 ? 'it' : 'them'} looks like a big gain. Tick your gear on the Character tab, or start from the gear in your WoWSims settings.</p>` : ''}
      <div class="row"><button class="btn" data-act="bisload">Load this gear in the sim below</button></div>
      <div class="bisgrid">
        <div class="bisdoll">${BIS_COLS.map(col => `<div class="col">${col.map(n => bisSlot(c, res, n, base, owned)).join('')}</div>`).join('')}</div>
        ${bisStats(c, res)}
      </div>
      <p class="hint">Each item gets the enchant that sims best on it, from every enchant you can get now: first each kind of weapon you don't wield got its best, in one WoWSims run, so a staff, a one-hander and an off hand each have their own. Then, round after round until a whole round kept the gear, each slot's item went into a small run in each of its other enchants and random enchantments, and each slot's other items into a WoWSims Batch against the rest of this gear: both hands together (every two-hander, and the best main hands with the best off hands), and each tier set's pieces on 2, 3 or more of its slots together. A row that beat the gear by only a little went into a small Batch of its own again, with its own seed, and only one that won there by more than its margin went in, so on a tie your item stays. When a round kept the gear, the best few rows of its Batches went in two at a time, for gear that only gains with two changes at once (gloves with spell hit make a ring with crit better). “Next best” is the best other item in that slot's last Batch, or in its check where it had one: what you lose without it. An item with a random enchantment (“of the Owl”) went in once per enchantment; the one shown sims best.</p>
      ${res.needs && res.needs.length ? `<p class="hint">Left out, because your WoWSims settings don't have the profession: ${res.needs.slice(0, 6).map(([id, p]) => `${esc(bisItem(res, id).name)}${p ? ` (${esc(p)})` : ''}`).join(', ')}. Set your professions in WoWSims and export again if you have it.</p>` : ''}
      ${res.cleared && res.cleared.length ? `<p class="hint">${esc(from)} has items you can't wear together, so the search started without ${names(res.cleared)}.</p>` : ''}
      ${res.failed && res.failed.length ? `<p class="hint">Couldn't be simmed: ${names(res.failed)}.</p>` : ''}
      ${res.missing && res.missing.length ? `<p class="hint">Not in WoWSims' database yet, so left out: ${names(res.missing)}.</p>` : ''}
      ${res.random && res.random.length ? `<p class="hint">Left out, because WoWSims doesn't know their random enchantments (“of the Owl”) yet: ${names(res.random)}.</p>` : ''}
      ${res.unknown && res.unknown.length ? `<p class="hint">WoWSims doesn't know ${names(res.unknown)} from your gear yet, so ${res.unknown.length === 1 ? 'that slot was' : 'those slots were'} simmed empty.</p>` : ''}
    </div>`;
  }

  /* ================= battle.net sync ================= */
  // The Battle.net gear sync worker (tools/bnet-worker.js, on Cloudflare). Empty: no sync button.
  const BNET_URL = 'https://bis-tracker-bnet.digifais.workers.dev/';
  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  }
  function bnetBar() {
    if (!BNET_URL) return '';
    const c = rawC(), w = c.worn, busy = UI.bnet === 'busy';
    return `<div class="bnetbar">
      <button class="bnetbtn${busy ? ' busy' : ''}" data-act="bnetsync" ${busy ? 'disabled' : ''}>${busy ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9"/><path d="M18.6 3.2v4h-4M5.4 20.8v-4h4"/></svg>' : BNET_LOGO}${busy ? 'Syncing…' : 'Sync gear from Battle.net'}</button>
      <span class="muted">${esc(bnetName(c))} · <a href="#settings" data-act="tab" data-tab="settings" class="rules-link" title="Change the region under Settings &amp; Sync">${esc(BNET_REGIONS[c.region])}</a>${w && w.at ? ` · synced ${ago(w.at)}` : ''}</span>
      ${UI.bnetErr ? `<p class="bneterr" role="alert">${UI.bnetErr}</p>`
        : w ? '' : '<p class="fineprint">Ticks the gear you wear in the game. Battle.net only sees gear you change after you log out of the game. Your profile has to be shared: in your Battle.net account settings, under <b>Privacy</b>, turn on <b>Community Sites and Apps</b>.</p>'}
    </div>`;
  }
  // Ask the worker what the character wears, and tick it. Sync only adds: it never unticks what you have.
  async function bnetSync() {
    const c = rawC();
    if (!c || !BNET_URL || UI.bnet === 'busy') return;
    const id = c.id, name = bnetName(c), region = c.region;
    if (!bnetNameOk(name)) {
      UI.bnetErr = `Battle.net needs the first and last name, as in the game. <b>${esc(name)}</b> isn't: click the name at the top of the page to change it.`;
      render();
      return;
    }
    UI.bnet = 'busy'; UI.bnetErr = ''; render();
    let res = null, body = {};
    try {
      res = await bnetFetch(bnetUrl(region, name));
      body = await res.json().catch(() => ({}));
    } catch { res = null; }
    UI.bnet = null;
    const ch = L.chars[id];
    if (!ch) { render(); return; } // deleted while waiting
    if (!res || !res.ok) {
      if (res && res.status === 404) {
        if (hasBnet(ch)) { dropBnet(ch); persist(); queuePush(); } // gone, or no longer shared: Blizzard's terms say delete what came from it
        UI.bnetErr = `Battle.net can't find <b>${esc(name)}</b> in ${esc(BNET_REGIONS[region])}. Check the name at the top of the page, the region under <a href="#settings" data-act="tab" data-tab="settings">Settings &amp; Sync</a>, and that your profile is shared: in your Battle.net account settings, under <b>Privacy</b>, turn on <b>Community Sites and Apps</b>.`;
        render();
      } else {
        render();
        toast(res && res.status === 401 ? 'Battle.net sync needs a fresh sign-in: sign out and sign in again, then sync.'
          : `Couldn't get your gear from Battle.net${res ? ` (error ${res.status}${body.detail ? `, ${esc(String(body.detail))}` : ''})` : ''}. Try again in a minute.`);
      }
      return;
    }
    const before = JSON.stringify({ have: ch.have, skip: ch.skip, wish: ch.wish, enchants: ch.enchants });
    const undo = () => { const o = JSON.parse(before); Object.assign(ch, o); commit({ id }); };
    applyBnet(ch, body);
    const { added, other, ench } = CORE.tickWorn(ch, ch.worn.items);
    ch.tickAt = ch.worn.at;
    commit({ id });
    const done = [];
    if (added.length) done.push(`ticked ${added.slice(0, 3).map(it => `<b class="q${quality(it)}">${esc(it.name)}</b>`).join(', ')}${added.length > 3 ? ` and ${added.length - 3} more` : ''}`);
    if (ench) done.push(`${plural(ench, 'enchant')} done`);
    toast(`Synced from Battle.net: ${done.length ? done.join(', ') + '.' : 'everything you wear was already ticked.'}`
      + (other.length ? ` ${plural(other.length, 'item')} you wear ${other.length === 1 ? "isn't" : "aren't"} on your guide's list.` : '')
      // Battle.net updates a character's gear when it logs out, so gear just put on in the game isn't there yet
      + (added.length ? '' : ' Just changed gear? Battle.net only sees it after you log out of the game: log out, then sync again in a few minutes.'),
      (added.length || ench) ? undo : null, added.length ? 6000 : 10000);
  }

  /* ---------- Battle.net data: 30 days at most ----------
     Blizzard's API terms: data from the Battle.net API may be kept 30 days at most, and when a character is gone (or no
     longer shared) what came from it is deleted. So a character's worn gear, portrait and level carry the time they were
     fetched (bnetAt). Opening the site refreshes them after a week; past the limit they're deleted. In the cloud they live
     apart, in users/{uid}/bnet/{charId} with an expireAt, so the Worker's daily clean-up deletes them for players who never
     come back. */
  const BNET_KEEP = 29 * 864e5;  // a day under the 30: the Worker's clean-up runs once a day
  const BNET_STALE = 7 * 864e5;
  const bnetUrl = (region, name) => `${BNET_URL}?region=${encodeURIComponent(region)}&name=${encodeURIComponent(name.toLowerCase().replace(/ /g, '-'))}`;
  // The Worker only answers players signed in here: the Firebase sign-in goes along.
  async function bnetFetch(url) {
    let t = null;
    try { t = fb && fb.auth.currentUser ? await fb.auth.currentUser.getIdToken() : null; } catch { t = null; }
    return fetch(url, t ? { headers: { Authorization: `Bearer ${t}` } } : undefined);
  }
  // POST to the worker with your sign-in: { status, ...answer }
  async function workerPost(path, body) {
    const t = fb && fb.auth.currentUser ? await fb.auth.currentUser.getIdToken() : null;
    if (!t || !BNET_URL) return { status: 0 };
    const r = await fetch(BNET_URL + path, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let out = {};
    try { out = await r.json(); } catch { /* no answer */ }
    return { ...out, status: r.status };
  }
  // The Discord bot (the worker) posts the guild's events: tell it which ones changed, so their posts follow.
  function discordSync(eids) {
    const list = [...new Set(eids || [])].filter(Boolean).slice(0, 12);
    if (list.length && G.discord && G.discord.on) workerPost('discord/sync', { eids: list }).catch(() => {});
  }
  const myDlink = () => G.dlinks.find(l => l.uid === uid()) || null;
  // Signing up from Discord works while your last sign-in here is at most 14 days old: a newer sign-in renews the link.
  let dlinkRenewed = false;
  function renewDlink() {
    const l = myDlink();
    if (dlinkRenewed || !l || !(cloud.authAt > (l.seen || 0) + 36e5)) return;
    dlinkRenewed = true;
    workerPost('discord/link', {}).catch(() => {});
  }
  const hasBnet = c => !!(c && (c.worn || c.avatar || c.level || c.rank != null));
  function dropBnet(c) {
    c.worn = null; c.avatar = null; c.level = null; c.rank = null; c.bnetAt = 0;
    bnetDirty.add(c.id);
  }
  function applyBnet(ch, body) {
    const b = CORE.bnetData(body, Date.now());
    ch.worn = b.worn; ch.avatar = b.avatar; ch.level = b.level; ch.rank = b.rank; ch.bnetAt = b.worn.at;
    bnetDirty.add(ch.id);
  }
  // r: a users/{uid}/bnet document's data
  function setBnetFrom(c, r) {
    c.worn = parseWorn(r.worn);
    c.avatar = AVATAR_URL.test(r.avatar) ? r.avatar : null;
    c.level = Number.isInteger(r.level) && r.level > 0 && r.level <= 100 ? r.level : null;
    c.rank = CORE.gameRank(r.rank);
    c.bnetAt = Number(r.at) || 0;
  }
  // Fetch a character's Battle.net data again, quietly: only what came from Battle.net changes, not your ticks.
  async function bnetRefresh(id) {
    const c = L.chars[id];
    if (!c || !BNET_URL || !bnetNameOk(bnetName(c))) return;
    let res = null, body = null;
    try { res = await bnetFetch(bnetUrl(c.region, bnetName(c))); body = res.ok ? await res.json() : null; } catch { res = null; }
    const ch = L.chars[id];
    if (!ch) return;
    if (res && res.ok && body) { applyBnet(ch, body); autoTickNote(autoTick(ch)); }
    else if (res && res.status === 404) dropBnet(ch);
    else return; // Battle.net or the connection is down: try again next time (the 30-day limit still holds)
    persist(); queuePush(); render();
  }
  // Gear from Battle.net that came without the sync button (the refresh when you open the site, or the roster refresh
  // every hour: tools/roster-refresh.mjs) is ticked as the button does, once per fetch (tickAt). Says what it ticked.
  function autoTick(c) {
    if (!c || !c.worn || !(c.worn.at > (c.tickAt || 0))) return [];
    const r = CORE.tickWorn(c, c.worn.items);
    c.tickAt = c.worn.at;
    if (r.added.length || r.ench) commit({ id: c.id, silent: true });
    else persist();
    return r.added;
  }
  function autoTickNote(added) {
    if (added.length) toast(`Battle.net: you wear ${added.slice(0, 3).map(it => `<b class="q${quality(it)}">${esc(it.name)}</b>`).join(', ')}${added.length > 3 ? ` and ${added.length - 3} more` : ''}, so ${added.length === 1 ? "it's" : "they're"} ticked.`);
  }
  let bnetRefreshed = null; // the account whose characters were refreshed on this visit
  async function bnetHousekeeping() {
    const now = Date.now();
    const expired = Object.values(L.chars).filter(c => hasBnet(c) && !(now - c.bnetAt < BNET_KEEP));
    expired.forEach(dropBnet);
    const oldList = L.bnetChars && !(now - L.bnetChars.at < BNET_KEEP);
    if (oldList) L.bnetChars = null;
    if (expired.length || oldList) { persist(); queuePush(); render(); }
    if (cloudReady && !cloud.user) return; // signed out: the characters here aren't shown, so no refresh
    if (cloudReady && !hasAccess()) return; // not let in (yet): runs once the guild check lets you in
    autoTickNote(Object.values(L.chars).flatMap(autoTick));
    const who = uid() || '';
    if (bnetRefreshed === who) return;
    bnetRefreshed = who;
    // you're here, so fetch fresh: what's a week old, and what was just deleted for being too old
    const ids = Object.values(L.chars).filter(c => hasBnet(c) && now - c.bnetAt > BNET_STALE).map(c => c.id).concat(expired.map(c => c.id));
    for (const id of ids) await bnetRefresh(id);
  }
  // Signed in: only once this computer has what the cloud has, so a newer copy from another computer isn't deleted
  const houseWhenReady = () => { if (!cloud.user || (cloud.charsFresh && cloud.bnetFresh)) bnetHousekeeping(); };

  /* ---------- deleting your data ---------- */
  const delWhat = () => `That's your characters, ${G.me ? 'your entries in your guild, ' : ''}what Battle.net shared, and your sign-in here.`;
  function dataBox() {
    if (UI.deleting) return '<p class="muted">Deleting your data…</p>';
    if (UI.delAsk && cloud.user) {
      return `<div class="delask"><p><b>Battle.net confirmed it's you.</b> Delete your account and all your data now? ${delWhat()} This can't be undone.</p>
        <div class="row"><button class="btn" data-act="deldatago">Delete everything</button><button class="btn dark" data-act="deldatano">Keep my data</button></div></div>`;
    }
    return `<p>The <a href="privacy.html">privacy page</a> says what the site keeps about you and for how long. Data from Battle.net is refreshed when you open the site, and deleted after 30 days at the latest.</p>
      <div class="row"><button class="btn dark" data-act="deldata">${cloud.user ? 'Delete my data' : "Delete this browser's data"}</button></div>`;
  }
  async function signedInRecently() {
    try { const t = await fb.auth.currentUser.getIdTokenResult(); return Date.now() - Date.parse(t.authTime) < 4 * 60e3; } catch { return false; }
  }
  async function askDelete() {
    if (!cloud.user) {
      if (confirm("Delete all characters and settings saved in this browser? This can't be undone.")) wipeLocal('Everything saved in this browser is deleted.');
      return;
    }
    if (G.loading || !cloud.charsLoaded) { toast('Still loading your data. Try again in a moment.'); return; }
    const recent = await signedInRecently(); // Firebase only deletes an account that signed in a few minutes ago
    if (!confirm(`Delete your account and all your data? ${delWhat().replace(/<[^>]+>/g, '')} It's deleted for good, here and in the cloud.`
      + (recent ? '' : "\n\nTo be sure it's you, Battle.net asks you to sign in once more first."))) return;
    if (recent) deleteEverything(); else signIn({ after: 'delete' });
  }
  async function deleteEverything() {
    if (!cloud.user || UI.deleting) return;
    if (G.loading || !cloud.charsLoaded) { toast('Still loading your data. Try again in a moment.'); return; }
    UI.deleting = true; UI.delAsk = false; render();
    clearTimeout(pushTimer); pushTimer = null; dirty.clear(); bnetDirty.clear(); profileDirty = false;
    try {
      if (G.gid && G.me && G.me.status !== 'blocked') await leaveGuild(); // a block stays: it's the officers' record
      stopAll(gsubs); stopAll(gApprovedSubs); stopAll(subs);
      const ids = new Set([...Object.keys(L.chars), ...Object.keys(syncedIds()), ...Object.keys(cloud.bnetDocs)]);
      for (const id of ids) { await fb.fsM.deleteDoc(charRef(id)); await fb.fsM.deleteDoc(bnetRef(id)); }
      await fb.fsM.deleteDoc(profileRef());
      await fb.authM.deleteUser(fb.auth.currentUser);
    } catch (e) {
      if (e && e.code === 'auth/requires-recent-login') {
        // everything is deleted but the sign-in itself: that takes a fresh sign-in
        wipeLocal('Your data is deleted. To delete your sign-in too, Battle.net has to confirm it\'s you: click Delete my data once more.');
        return;
      }
      UI.deleting = false;
      setSync('error', fsErr(e));
      render();
      toast(`Couldn't delete everything (${esc((e && (e.code || e.message)) || 'error')}). Reload the page and try again.`);
      return;
    }
    wipeLocal('Your account and all your data are deleted.');
  }
  function wipeLocal(note) {
    try {
      localStorage.removeItem(LS);
      for (const k of Object.keys(localStorage)) if (k.startsWith(`${LS}.sim`)) localStorage.removeItem(k); // WoWSims settings and rankings
      sessionStorage.setItem('bisNote', note);
    } catch { /* blocked */ }
    wiping = true;
    location.replace(location.pathname + location.search);
  }

  /* ================= raid prep ================= */
  function enchantList(c = C) { return CORE.enchantList(c); }
  function renderRaid(p) {
    const c = countdownParts();
    const e = c && c.e, mine = e && mySignup(e.id);
    const ench = enchantList();
    const enchDone = ench.filter(e => C.enchants[e.key]).length;
    const clDone = C.checklist.filter(x => x.done).length;
    return `
    <section class="parchment">
      <h2>Guild Raid</h2>
      <div class="countdown ${c ? (c.live ? 'live' : '') : 'none'}" id="bigCountdown">${c ? esc(c.text) : guildPending() ? '…' : 'No raid planned'}</div>
      <div class="when">${guildPending() ? 'Loading your guild…' : e ? `${esc(e.title)} · ${esc(fmtDay(e.start))} ${esc(fmtTime(e.start))}${e.signup ? ` · ${(st => (st ? `you: ${esc(st.label)}` : suOpen(e) ? 'not signed up yet' : 'sign-ups closed'))(myState(e))}${(g => (g ? ` · group ${g}` : ''))(myGroup(e))}` : ''} · <button class="linkbtn" data-act="raidopen">See the event</button>`
        : G.approved ? 'Your officers plan raids on the guild calendar. <button class="linkbtn" data-act="raidopen">Open the calendar</button>'
        : 'Join a guild to see your next raid here.'}</div>
      <div class="ready-row">
        <div><b>${p.pct}%</b><span>${esc(listName(C))} ${esc(goalOf(C).short)}</span></div>
        ${ench.length ? `<div><b>${enchDone}/${ench.length}</b><span>Enchants</span></div>` : ''}
        <div><b>${clDone}/${C.checklist.length}</b><span>Raid checklist</span></div>
      </div>
      <div class="pcols">
        <div>
          <h3>Raid night checklist</h3>
          <ul class="plist">
            ${C.checklist.map(x => `<li class="${x.done ? 'done' : ''}">
              <button class="check ${x.done ? 'on' : ''}" data-act="cl" data-id="${esc(x.id)}" aria-pressed="${x.done}">✓</button>
              <span class="grow">${esc(x.t)}</span>
              <button class="x" data-act="cldel" data-id="${esc(x.id)}" title="Remove" aria-label="Remove ${esc(x.t)}">×</button></li>`).join('')}
          </ul>
          <form class="addline" data-form="cl"><input type="text" name="t" maxlength="80" placeholder="Add something to bring or do…" required><button class="btn sm" type="submit">Add</button></form>
          <div style="margin-top:0.625rem"><button class="btn dark sm" data-act="clreset">Untick all (next raid)</button></div>
        </div>
        <div>
          <h3>Enchants</h3>
          ${ench.length ? `<p class="small" style="margin:0 0 0.375rem;font-size:0.8125rem;color:#6b4a22">From the guide. Ask a guild enchanter or leatherworker if you don't make them yourself.</p>
          <ul class="plist">
            ${ench.map(e => {
              const ekey = (C.isOff ? C.spec + ':' : '') + e.key; // off-spec enchants are ticked separately
              const on = !!C.enchants[ekey];
              const meta = (META[e.type] || {})[e.id] || {};
              return `<li class="${on ? 'done' : ''}">
                <button class="check ${on ? 'on' : ''}" data-act="ench" data-key="${ekey}" aria-pressed="${on}">✓</button>
                <span class="grow"><b>${esc(e.slot)}:</b> <a href="${WOWHEAD}/${e.type}=${e.id}" target="_blank" rel="noopener">${esc(meta.n || e.name)}</a>${e.how ? `<br><span class="small">${esc(e.how)}</span>` : ''}</span></li>`;
            }).join('')}
          </ul>` : `<p class="small" style="color:#6b4a22">The guide for this spec has no enchant list. Note yours below.</p>`}
        </div>
      </div>
      <h3>Notes</h3>
      <textarea data-bind="notes" placeholder="Loot council notes, what to ask the enchanter…">${esc(C.notes)}</textarea>
    </section>`;
  }

  /* ================= new character: from Battle.net, or by hand ================= */
  // The WoW: Forever characters on your Battle.net account (from signing in), as this site knows them: class and race
  // by name (Skyborne by faction too). null: no list for this account yet, or Battle.net shared none.
  function fromBnet(x) {
    x = obj(x);
    const cls = Object.keys(CLASSES).find(k => CLASSES[k].name.toLowerCase() === String(x.c || '').toLowerCase());
    const rn = String(x.ra || '').toLowerCase();
    let race = Object.keys(RACES).find(k => RACES[k].name.toLowerCase() === rn);
    if (!race && rn.includes('skyborne')) race = x.f === 'A' ? 'highorder' : 'windshaper';
    if (!cls || !race || !RACES[race].classes.includes(cls) || !BNET_PART.test(x.n) || !BNET_PART.test(x.s) || !BNET_REGIONS[x.r]) return null;
    return { first: x.n, last: x.s, name: `${x.n} ${x.s}`, region: x.r, level: clampInt(x.l, 0, 100), cls, race };
  }
  const bnetMine = () => (L.bnetChars && cloud.user && L.bnetChars.owner === cloud.user.uid ? L.bnetChars : null);
  const bnetList = () => { const m = bnetMine(); return m && Array.isArray(m.list) ? m.list.map(fromBnet).filter(Boolean) : null; };

  function charPicker({ first = false } = {}) {
    const mine = bnetMine(), list = bnetList();
    const again = '<button class="linkbtn" data-act="bnetlist">look again</button>';
    let top;
    if (!mine) {
      top = `<p>Get your WoW: Forever characters from Battle.net, with their race, class and spec filled in.</p>
        <div class="row"><button class="bnetbtn" data-act="bnetlist">${BNET_LOGO}Find my characters on Battle.net</button></div>`;
    } else if (!list) {
      top = `<p class="bneterr">Battle.net didn't share your characters. When Battle.net asks, allow <b>Your World of Warcraft profile</b>, then ${again}.</p>`;
    } else if (!list.length) {
      top = `<p>Battle.net has no WoW: Forever characters on this account. Made one since? Then ${again}.</p>`;
    } else {
      const have = new Set(Object.values(L.chars).map(c => `${bnetName(c).toLowerCase()}|${c.region}`));
      top = `<div class="bpick">${list.map((x, i) => pickRow(x, i, have.has(`${x.name.toLowerCase()}|${x.region}`))).join('')}</div>
        <p class="fineprint">Your WoW: Forever characters on Battle.net, ${ago(mine.at)}. New one? Then ${again}.</p>`;
    }
    const hand = UI.hand || !list || !list.length;
    return `${top}
      ${hand ? `<h3 class="sub-h">${list && list.length ? 'Add a character by hand' : 'Or add one by hand'}</h3>${newCharForm({ first })}`
        : `<p class="fineprint">Not in the list? <button class="linkbtn" data-act="handadd">Add a character by hand</button>${first ? '' : ' · <button class="linkbtn" data-act="cancelnew">Cancel</button>'}</p>`}`;
  }
  function pickRow(x, i, added) {
    const open = !added && UI.pick && UI.pick.i === i;
    return `<div class="bpchar ${open ? 'open' : ''}">
      <img src="${ICON('classicon_' + x.cls, 'medium')}" alt="">
      <div class="bpwho"><b style="color:${classColor(x.cls)}">${esc(x.name)}</b>
        <span class="muted">Level ${x.level || '?'} ${esc(RACES[x.race].name)} ${esc(CLASSES[x.cls].name)} · ${esc(BNET_REGIONS[x.region])}</span></div>
      ${added ? '<span class="chip">Added</span>' : open ? '' : `<button class="btn sm" data-act="bnetpick" data-i="${i}">Add</button>`}
      ${open ? pickForm(x, i) : ''}
    </div>`;
  }
  function pickForm(x, i) {
    if (UI.pick.busy) return `<p class="muted bpnote">Reading ${esc(x.first)}'s talents from Battle.net…</p>`;
    const g = UI.pick.guess || {}, spec = g.spec || specsOf(x.cls)[0];
    return `<form class="addform bpform" data-form="bnetchar" data-keep="bnetchar-${i}">
      <input type="hidden" name="i" value="${i}"><input type="hidden" name="race" value="${x.race}"><input type="hidden" name="cls" value="${x.cls}">
      <label>Spec<select name="spec" data-nc="spec">${specOptions(x.cls, spec)}</select></label>
      <label>Weapons<select name="weapon" data-nc="weapon">${weaponOptions(x.cls, spec)}</select></label>
      <label>Off spec <span class="muted">(dual spec)</span><select name="spec2" data-nc="spec2"><option value="">None</option>${specOptions(x.cls, g.spec2 || '', spec)}</select></label>
      ${UI.pick.note ? `<p class="fineprint full">${UI.pick.note}</p>` : ''}
      <div class="full"><button class="btn" type="submit">Add ${esc(x.first)}</button><button class="btn dark" type="button" data-act="pickcancel">Cancel</button></div>
    </form>`;
  }
  // The spec from the talents: the tree with the most points in the active set; the other set gives the off spec.
  function specFromTalents(cls, talents) {
    if (!Array.isArray(talents) || !talents.length) return null;
    const top = g => {
      const t = ((g && g.trees) || []).filter(t => t && Number(t.points) > 0).sort((a, b) => b.points - a.points)[0];
      if (!t) return null;
      // Blizzard uses the Classic tree names: "Shadow Magic", "Elemental Combat", "Feral Combat" (cat by default)
      const k = String(t.name).toLowerCase().trim().replace(/\s+/g, '-');
      const spec = cls === 'druid' && k.startsWith('feral') ? 'feral-dps' : specsOf(cls).find(sp => k === sp || k.startsWith(sp + '-'));
      return spec && SPECS[`${cls}-${spec}`] ? { spec, name: specLabel(cls, spec) } : null;
    };
    const act = talents.find(g => g && g.active) || talents[0], other = talents.find(g => g !== act);
    const main = top(act), off = top(other);
    if (!main) return null;
    const pts = ((act && act.trees) || []).map(t => Number(t.points) || 0).join(' / ');
    const spec2 = off && off.spec !== main.spec ? off.spec : '';
    return { spec: main.spec, spec2, why: `<b>${esc(main.name)}</b> (${esc(pts)})${spec2 ? `, off spec <b>${esc(off.name)}</b>` : ''}` };
  }
  // Picking a character: read its talents (they come with its gear) to fill in the spec, then show the form.
  async function bnetPick(i) {
    const x = (bnetList() || [])[i];
    if (!x || !BNET_URL) return;
    UI.pick = { i, busy: true, guess: null, note: '' };
    render();
    let res = null, body = null;
    try {
      res = await bnetFetch(`${BNET_URL}?region=${encodeURIComponent(x.region)}&name=${encodeURIComponent(`${x.first}-${x.last}`.toLowerCase())}`);
      body = res.ok ? await res.json() : null;
    } catch { res = null; }
    if (!UI.pick || UI.pick.i !== i) return; // closed meanwhile
    const guess = specFromTalents(x.cls, body && body.talents);
    UI.pick = { i, busy: false, guess, note: guess ? `Filled in from your talents: ${guess.why}.`
      : res && res.status === 404 ? `Battle.net doesn't share ${esc(x.first)}'s talents, so pick the spec yourself. To share them (and sync gear), turn on <b>Community Sites and Apps</b> under <b>Privacy</b> in your Battle.net account settings.`
      : `Couldn't read ${esc(x.first)}'s talents just now, so pick the spec yourself.` };
    render();
  }

  function newCharForm({ first = false } = {}) {
    const race = 'undead', cls = RACES[race].classes[0];
    const raceOpts = ['H', 'A'].map(f => `<optgroup label="${FACTIONS[f]}">${Object.entries(RACES).filter(([, r]) => r.faction === f).map(([k, r]) => `<option value="${k}" ${k === race ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</optgroup>`).join('');
    return `<form class="addform newchar" data-form="newchar">
      <label>First name<input type="text" name="first" required maxlength="16" autocomplete="off" spellcheck="false" placeholder="e.g. Raimo" ${first ? 'autofocus' : ''}></label>
      <label>Last name<input type="text" name="last" required maxlength="16" autocomplete="off" spellcheck="false" placeholder="As in the game"></label>
      <label>Race<select name="race" data-nc="race">${raceOpts}</select></label>
      <label>Class<select name="cls" data-nc="cls">${classOptions(race, cls)}</select></label>
      <label>Spec<select name="spec" data-nc="spec">${specOptions(cls)}</select></label>
      <label>Weapons<select name="weapon" data-nc="weapon">${weaponOptions(cls, specsOf(cls)[0])}</select></label>
      <label>Off spec <span class="muted">(dual spec)</span><select name="spec2" data-nc="spec2"><option value="">None</option>${specOptions(cls, '', specsOf(cls)[0])}</select></label>
      <div class="full"><button class="btn" type="submit">${first ? 'Create character' : 'Add character'}</button>
        ${first ? '' : '<button class="btn dark" type="button" data-act="cancelnew">Cancel</button>'}</div>
    </form>`;
  }
  const classOptions = (race, sel) => RACES[race].classes.map(k => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(CLASSES[k].name)}</option>`).join('');
  const specOptions = (cls, sel, not) => specsOf(cls).filter(s => s !== not).map(s => `<option value="${s}" ${s === sel ? 'selected' : ''}>${esc(specLabel(cls, s))}</option>`).join('');
  function weaponOptions(cls, spec, sel) {
    const def = sel || defaultWeapon(cls, spec);
    if (CLASSES[cls].no2h) return '<option value="1h" selected>Main hand + off hand</option>';
    return `<option value="2h" ${def === '2h' ? 'selected' : ''}>Two-hander</option><option value="1h" ${def === '1h' ? 'selected' : ''}>Main hand + off hand</option>`;
  }
  function updateNewCharForm(form, changed) {
    const race = form.race.value;
    if (changed === 'race') {
      const keep = RACES[race].classes.includes(form.cls.value) ? form.cls.value : RACES[race].classes[0];
      form.cls.innerHTML = classOptions(race, keep);
    }
    if (changed === 'race' || changed === 'cls') form.spec.innerHTML = specOptions(form.cls.value);
    if (changed !== 'weapon' && changed !== 'spec2') form.weapon.innerHTML = weaponOptions(form.cls.value, form.spec.value);
    if (changed !== 'weapon' && changed !== 'spec2') {
      const keep = form.spec2.value;
      form.spec2.innerHTML = '<option value="">None</option>' + specOptions(form.cls.value, keep, form.spec.value);
    }
  }

  // Signed out: the site is only usable with an account, so this is all there is.
  function renderLanding() {
    const invite = UI.join ? `<p class="invite-note">You've been invited to join a guild. Sign in to see which one and ask to join.</p>` : '';
    const msg = cloud.status === 'error' ? `<p class="syncstate error">${esc(cloud.msg)}</p>`
      : cloud.status === 'syncing' ? `<p class="muted">${esc(cloud.msg)}</p>` : '';
    const point = (icon, title, text) => `<div class="lpoint"><img src="${ICON(icon)}" alt=""><div><b>${title}</b><span>${text}</span></div></div>`;
    return `<section class="frame landing lhome">
      <img class="llogo" src="icon-192.png?v=13" alt="" width="96" height="96">
      <h1>BiSbound</h1>
      <p class="ltag">Your gear, your loot and your raid nights in WoW: Forever, for you and your guild</p>
      <div class="lclasses">${Object.keys(CLASSES).map(k => `<img src="${ICON('classicon_' + k, 'medium')}" alt="" title="${esc(CLASSES[k].name)}">`).join('')}</div>
      ${invite}
      <div class="lsignin">
        ${SITE ? `<p class="lguild">For members of <b>${esc(SITE.name)}</b>${SITE.region ? ` (${esc(SITE.region.toUpperCase())})` : ''}</p>` : ''}
        ${BNET_SIGNIN(true)}
        ${msg}
        <p class="fineprint">Use the Battle.net account you play WoW with${SITE ? ': Battle.net shows BiSbound which guild your characters are in' : ''}. Your characters are saved to it, so they follow you to every computer. Your guild sees your characters, their wishlist, gear and talents, not your BattleTag. ${BNET_NOTE}</p>
      </div>
      <h2 class="lgroup"><span>For you</span></h2>
      <div class="lpoints">
        ${point('inv_helmet_62', 'Best-in-Slot lists', 'Every class and spec from the Wowhead guides: pre-raid, and raid where the guide ranks it. Click a slot for all your options.')}
        ${point('inv_misc_gear_01', 'Battle.net sync', 'Your characters come in with race, class and spec, and the gear you wear is ticked for you.')}
        ${point('inv_misc_map_01', 'Loot plan', 'Every open upgrade by dungeon and boss, best runs first, plus vendors, quests, reputation, Tier 0.5 and the Darkmoon Faire.')}
        ${point('ability_dualwield', 'Alts and dual spec', 'As many characters as you like, each with its own gear, rules and notes. An off spec gets its own list.')}
        ${point('inv_misc_pocketwatch_01', 'Raid prep', 'A countdown to your next raid, a raid checklist for your class, and the enchants your guide recommends.')}
        ${point('trade_engineering', 'Sim', 'Load your gear, what you wear or your BiS goal into WoWSims and sim your DPS, for the specs WoWSims covers.')}
      </div>
      <h2 class="lgroup"><span>For your guild</span></h2>
      <div class="lpoints">
        ${point('inv_letter_15', 'Raid calendar', 'Officers plan raids and other events. Sign up in one click, see the raid by role and your raid group, who needs which drop and who&#39;s ready, and mark when you&#39;re away.')}
        ${point('inv_box_01', 'Who needs what', 'Per dungeon and boss: everyone&#39;s upgrades and wishlists, so loot goes where it helps most.')}
        ${point('inv_banner_02', 'Roster', 'Everyone&#39;s characters, how close each one is to BiS, and how many of the last raids they came to.')}
      </div>
      <p class="fineprint lrules">Set your own rules per character: no crafting, no BoE world drops, no PvP and more. Works on phone and PC.</p>
    </section>`;
  }

  // Signed in, but not let in: not in the guild, the guild check couldn't run, or it's time to check again.
  function renderLocked(a) {
    const g = `<b>${esc(SITE.name)}</b>`;
    let text;
    if (a === 'recheck') {
      text = cloud.claims && cloud.claims.gc
        ? `<p>Time to sign in again: every 14 days BiSbound checks with Battle.net that you're still in ${g}.</p>`
        : `<p>BiSbound is now only for members of ${g}. Sign in again once, so Battle.net can show that you're in the guild.</p>`;
    } else if (a === 'profile') {
      text = `<p>Battle.net didn't share your WoW: Forever characters, so BiSbound couldn't check that you're in ${g}. Sign in again, and allow BiSbound to see your WoW profile when Battle.net asks.</p>`;
    } else if (a === 'blizzard') {
      text = `<p>Battle.net didn't answer when BiSbound checked your guild. Try again in a moment.</p>`;
    } else if (a === 'blocked') {
      text = `<p>An officer of ${g} has taken away your access to BiSbound.</p>`;
    } else {
      text = `<p>None of the WoW: Forever characters on <b>${esc(cloud.user ? cloud.user.name : 'this account')}</b> is in ${g}${SITE.region ? ` (${esc(SITE.region.toUpperCase())})` : ''}.</p>
        <p>Just joined the guild? Battle.net only sees it after you log out of the game: log out, wait a few minutes, then sign in here again.</p>`;
    }
    const guest = a !== 'none' ? ''
      : G.me && G.me.status === 'pending' ? `<p class="invite-note">You asked to join as a guest. An officer lets you in. <button class="linkbtn" data-act="gleave">Cancel request</button></p>`
      : UI.join && UI.join.gid === G.gid ? `<form class="addform guestform" data-form="gjoin">
          <p class="full">An officer sent you an invite link, so you can ask to join as a guest.</p>
          <label class="full">Your name<input type="text" name="name" required maxlength="${NAME_MAX}"></label>
          <div class="full"><button class="btn" type="submit">Ask to join</button></div>
        </form>` : '';
    return `<section class="frame landing locked">
      <img class="llogo" src="icon-192.png?v=13" alt="" width="96" height="96">
      <h1>BiSbound</h1>
      <p class="ltag">For members of ${esc(SITE.name)}</p>
      ${text}
      <div class="lsignin">${a === 'blocked' ? '' : BNET_SIGNIN(true)}
        ${cloud.status === 'error' ? `<p class="syncstate error">${esc(cloud.msg)}</p>` : ''}</div>
      ${guest}
      ${UI.delAsk || UI.deleting ? dataBox() : `<p class="fineprint">Wrong Battle.net account? <button class="linkbtn" data-act="signout">Sign out</button> and sign in with the one you play on. · <button class="linkbtn" data-act="deldata">Delete my data</button></p>`}
    </section>`;
  }

  // Signed in without characters yet.
  function renderFirstChar() {
    const invite = UI.join ? `<p class="invite-note">After this you can ask to join the guild from your invite link.</p>` : '';
    return `<section class="frame welcome">
      <div class="frame-title">Welcome, adventurer<small>Create your first character</small></div>
      <p>Pick your character and spec to get the Wowhead BiS list for it. You can add more characters later.</p>
      ${invite}
      ${charPicker({ first: true })}
      ${UI.delAsk || UI.deleting ? dataBox() : ''}
      ${cloud.user ? '<p class="fineprint" style="margin-top:0.875rem">Wrong Battle.net account? <button class="linkbtn" data-act="signout">Sign out</button> · <button class="linkbtn" data-act="deldata">Delete my data</button></p>' : ''}
    </section>`;
  }

  /* ================= guild ================= */
  // raider: this sign-in sees Raiders-only events (raiderNow), so its queries ask for everything; noRaider: Firestore
  // said otherwise (a sign-in about to expire, say), so they ask for raiders == false until the guild loads again
  const G = { gid: null, guild: null, me: null, members: [], cards: [], events: [], signups: [], away: {}, comps: {}, reserves: [], discord: null, dlinks: [], invite: null, approved: false, officer: false, raider: false, noRaider: false, removed: false, loading: false, publishSoon: false, wait: new Set() };
  // Still finding out who you are or what your guild has: show "Loading…" rather than a signed-out or empty screen for a moment.
  const guildPending = () => cloudReady && (cloud.loading || G.loading || (!!cloud.user && cloud.siteGid === undefined) || (!!G.gid && !G.me && !G.removed) || G.wait.size > 0);
  const LOADING_GUILD = '<section class="frame"><div class="frame-title">Guild</div><p>Loading your guild…</p></section>';

  // Where an item comes from, as that character's own spec guide says it (guides differ, e.g. PvP vs reputation).
  const specSrc = new Map();
  function srcFor(card, id, spec = card.spec) {
    const k = `${card.cls}-${spec}`;
    if (!specSrc.has(k)) specSrc.set(k, new Map(specLists(SPECS[k]).flat().map(i => [i.id, i.src])));
    return factionSrc(specSrc.get(k).get(id) || ITEM_SRC.get(id), (RACES[card.race] || {}).faction);
  }
  function needsByInstance() {
    const map = new Map(); // inst -> boss -> itemId -> [{card, wish}]
    const placed = new Map(); // itemId -> boss key it was first listed under (guides sometimes name another boss)
    for (const card of G.cards) {
      const wishes = new Set((card.wish || []).map(Number));
      const mainNeeds = new Set((card.needs || []).map(Number));
      const offNeeds = new Set(card.spec2 ? (card.needs2 || []).map(Number) : []);
      const ids = new Set([...mainNeeds, ...wishes, ...offNeeds]);
      for (const id of ids) {
        if (UI.gwish && !wishes.has(id)) continue;
        const os = !mainNeeds.has(id) && offNeeds.has(id); // only the off spec wants it
        const src = os ? srcFor(card, id, card.spec2) : srcFor(card, id);
        if (!src) continue;
        const key = instKeyOfSrc(src);
        if (UI.gfilter !== 'all' && UI.gfilter !== key) continue;
        const pk = `${key}|${id}`;
        if (!placed.has(pk)) placed.set(pk, bossKeyOf({ src }));
        const bk = placed.get(pk);
        if (!map.has(key)) map.set(key, new Map());
        const bosses = map.get(key);
        if (!bosses.has(bk)) bosses.set(bk, new Map());
        const items = bosses.get(bk);
        if (!items.has(id)) items.set(id, []);
        items.get(id).push({ card, wish: wishes.has(id), os });
      }
    }
    return map;
  }
  function whoChip(e) {
    const mine = cloud.user && e.card.uid === cloud.user.uid;
    const spec = e.os ? e.card.spec2 : e.card.spec;
    return `<span class="who-chip ${e.wish ? 'wish' : ''} ${mine ? 'mine' : ''} ${e.os ? 'os' : ''}" style="color:${classColor(e.card.cls)}" title="${esc(e.card.name)} · ${esc(specLabel(e.card.cls, spec))} ${esc((CLASSES[e.card.cls] || {}).name || '')}${e.os ? ' · off spec' : ''}${e.wish ? ' · on their wishlist' : ''}">${e.wish ? '★ ' : ''}${esc(e.card.name)}${e.os ? '<small>OS</small>' : ''}</span>`;
  }
  function renderNeeds() {
    const map = needsByInstance();
    const keys = [...map.keys()].map(k => ({ k, inst: instOf(k), n: [...map.get(k).values()].reduce((a, b) => a + b.size, 0) }))
      .sort((a, b) => isRun(b.inst) - isRun(a.inst) || b.n - a.n);
    const allKeys = new Set();
    for (const card of G.cards) {
      for (const id of (card.needs || []).concat(card.wish || [])) { const s = srcFor(card, Number(id)); if (s) allKeys.add(instKeyOfSrc(s)); }
      if (card.spec2) for (const id of card.needs2 || []) { const s = srcFor(card, Number(id), card.spec2); if (s) allKeys.add(instKeyOfSrc(s)); }
    }
    const opts = [...allKeys].map(k => ({ k, inst: instOf(k) })).sort((a, b) => isRun(b.inst) - isRun(a.inst) || a.inst.name.localeCompare(b.inst.name));
    return `<section class="frame">
      <div class="frame-title">Who needs what<small>Upgrades and wishlists of everyone in the guild, per boss · <span class="os-key">OS</span> = off spec</small></div>
      <div class="row gfilters">
        <label>Show <select data-bind="gfilter"><option value="all">Everywhere</option>${opts.map(o => `<option value="${esc(o.k)}" ${UI.gfilter === o.k ? 'selected' : ''}>${esc(o.inst.name)}</option>`).join('')}</select></label>
        <button class="toggle" data-act="gwish"><span class="check ${UI.gwish ? 'on' : ''}">✓</span> Wishlists only</button>
      </div>
      ${keys.length ? `<div class="cards">${keys.map(({ k, inst }) => {
        const bosses = map.get(k);
        const bossOrder = [...bosses.keys()].sort((a, b) => (a === '') - (b === '') || bosses.get(b).size - bosses.get(a).size);
        return `<article class="frame icard">
          <div class="frame-title"><span class="t">${esc(inst.name)}</span><span class="count">${plural([...bosses.values()].reduce((a, b) => a + b.size, 0), 'item')}</span></div>
          ${bossOrder.map(bk => (bk ? `<div class="boss">${bossHead(bk)}</div>` : '') + [...bosses.get(bk).entries()]
            .sort((a, b) => b[1].length - a[1].length)
            .map(([id, who]) => {
              const it = { id, name: (META.item[id] || {}).n || `Item #${id}`, src: ITEM_SRC.get(id) };
              who.sort((a, b) => a.os - b.os || b.wish - a.wish || a.card.name.localeCompare(b.card.name)); // main spec first
              return `<div class="prow gneed">${slotIcon(it)}<div>${itemLink(it)}<div class="whos">${who.map(whoChip).join(' ')}</div></div><span class="count">${who.length}</span></div>`;
            }).join('')).join('')}
        </article>`;
      }).join('')}</div>` : `<p class="empty-note">${G.cards.length ? 'Nothing matches this filter.' : 'No characters shared yet. Characters show up here as soon as members are approved.'}</p>`}
    </section>`;
  }

  /* ---------- a guild character's page ---------- */
  // Click a character in the roster (or a sign-up) for its page: the card its player shares with the guild (spec, BiS
  // progress, what it still needs), and what Battle.net shows of it now (worn gear, portrait, level, talents). Battle.net's
  // part is fetched when the page opens and kept in memory only, never saved.
  const WHO = new Map(); // card id -> { busy, status, body, at }
  const WHO_FRESH = 10 * 60e3;
  const cardIdOf = card => `${card.uid}_${card.charId}`;
  const whoCard = id => G.cards.find(c => cardIdOf(c) === id) || null;
  const whoHref = card => `#guild/roster/${encodeURIComponent(cardIdOf(card))}`;
  const whoLink = (card, inner, style = '') => `<a class="wholink" href="${whoHref(card)}" data-act="who" data-id="${esc(cardIdOf(card))}"${style ? ` style="${style}"` : ''}>${inner}</a>`;
  const whoRegion = card => (card.uid === uid() && L.chars[card.charId] && L.chars[card.charId].region) || (SITE && SITE.region) || 'eu';
  async function whoLoad(card, again = false) {
    const id = cardIdOf(card), had = WHO.get(id);
    if (had && (had.busy || (!again && (had.status !== 200 || Date.now() - had.at < WHO_FRESH)))) return;
    if (!BNET_URL || !bnetNameOk(bnetName(card))) { WHO.set(id, { status: 0, at: Date.now() }); return; }
    WHO.set(id, { busy: true, at: Date.now() });
    let res = null, body = null;
    try { res = await bnetFetch(bnetUrl(whoRegion(card), bnetName(card))); body = res.ok ? await res.json() : null; } catch { res = null; }
    WHO.set(id, { status: res ? res.status : -1, body: body && typeof body === 'object' ? body : null, at: Date.now() });
    if (UI.who === id && UI.tab === 'guild') render();
  }
  // the character as the guide sees it, to grade what it wears and list what it needs (null: a card we can't read)
  const whoGuideChar = card => (RACES[card.race] && SPECS[`${card.cls}-${card.spec}`] ? { cls: card.cls, spec: card.spec, race: card.race, list: card.list || 'pre', custom: [] } : null);
  function whoSlot(type, side, x, guide) {
    const key = BNET_SLOT[type], s = SLOT_BY_KEY[key] || SLOT_BY_KEY.chest;
    const label = (BNET_SLOTS.find(y => y[0] === type) || [])[1] || type;
    const blank = ICON('inventoryslot_' + s.icon);
    if (!x) return `<div class="dslot ${side} static"><span class="slot empty"><img src="${blank}" alt=""></span><span class="dtext"><span class="dlabel">${esc(label)}</span><span class="dname none">Nothing equipped</span></span></div>`;
    const id = Number(x.id), meta = META.item[id] || {};
    const gi = guide.find(it => Number(it.id) === id && it.slot === key) || guide.find(it => Number(it.id) === id);
    const q = meta.q ?? (Number.isInteger(x.quality) ? x.quality : 1);
    const name = meta.n || x.name || `Item #${id}`;
    const img = meta.i ? ICON(meta.i) : x.icon && ICON_NAME.test(x.icon) ? syncIcon(x.icon) : blank;
    const ench = (Array.isArray(x.enchants) ? x.enchants : []).map(Number).find(Boolean);
    const mark = ench ? ` <i class="dench" title="Enchanted${enchName(ench) ? `: ${esc(enchName(ench))}` : ''}">✦</i>`
      : ENCH_SLOTS.includes(type) ? ' <i class="dench miss" title="Not enchanted">✧</i>' : '';
    const rk = gi && (RANKS[gi.r] || RANKS.Option);
    const grade = !guide.length ? '' : rk ? ` <i class="dgrade ${rk.cls}">${esc(rk.label)}</i>` : ' <i class="dgrade off" title="Not on the guide\'s list for this spec">off list</i>';
    return `<div class="dslot ${side} static">
      <span class="slot q${q}"><img src="${img}" alt=""></span>
      <span class="dtext"><span class="dlabel">${esc(label)}${mark}${grade}</span><span class="dname q${q}" data-wh-item="${id}">${esc(name)}</span></span>
    </div>`;
  }
  function renderWhoGear(card, b, pc) {
    const guide = pc ? guideItems(pc) : [];
    const worn = new Map((Array.isArray(b.items) ? b.items : []).filter(x => x && BNET_SLOT[x.slot] && Number(x.id)).map(x => [x.slot, x]));
    const slot = (t, side) => whoSlot(t, side, worn.get(t), guide);
    const body = bodyOf({ avatar: b.avatar });
    const r = { pct: clampInt(card.pct, 0, 100), pct2: clampInt(card.pct2, 0, 100), ench: pairOf(card.ench), cl: pairOf(card.cl) };
    return `<div class="doll whodoll">
      <div class="col left">${['HEAD', 'NECK', 'SHOULDER', 'BACK', 'CHEST', 'WRIST'].map(t => slot(t, 'left')).join('')}</div>
      <div class="doll-center${body ? ' has-body' : ''}">
        ${body ? `<img class="body" src="${esc(body)}" alt="">` : ''}
        <div class="stat"><b>${r.pct}%</b><span>${esc(cardListName(card))} BiS</span></div>
        ${card.spec2 && SPECS[`${card.cls}-${card.spec2}`] ? `<div class="stat"><b>${r.pct2}%</b><span>Off spec BiS<br>${esc(specLabel(card.cls, card.spec2))}</span></div>` : ''}
        <div class="stat"><b>${fracTxt(r.ench)}</b><span title="${card.enchBy === 'bnet' ? 'Enchanted back, chest, wrists, hands, feet and weapon' : 'Ticked on Raid Prep'}">Enchants</span></div>
        <div class="stat"><b>${fracTxt(r.cl)}</b><span>Raid checklist</span></div>
      </div>
      <div class="col right">${['HANDS', 'WAIST', 'LEGS', 'FEET', 'FINGER_1', 'FINGER_2', 'TRINKET_1', 'TRINKET_2'].map(t => slot(t, 'right')).join('')}</div>
      <div class="doll-bottom">${['MAIN_HAND', 'OFF_HAND', 'RANGED'].map(t => slot(t, '')).join('')}</div>
    </div>`;
  }
  // A character's talent sets from Battle.net (dual spec: two), and the one its page shows: the one picked, else the active one
  function whoSets(b) {
    const sets = (b && Array.isArray(b.talents) ? b.talents : []).filter(s => s && Array.isArray(s.trees) && s.trees.length);
    const act = Math.max(0, sets.findIndex(s => s.active));
    return { sets, act, i: sets[UI.whoSet] ? UI.whoSet : act };
  }
  const talentPts = t => Math.max(0, Number(t && t.points) || 0);
  // A talent set in the game's trees (WoWSims Forever's, in talents.js), with the ranks Battle.net reports. Battle.net names
  // the trees as Classic did ("Shadow Magic"); a talent is found by its name, or by the spell of its first rank.
  // rank: by "tree:row:column"; other: talents Battle.net named that the trees don't have; full: the trees show the whole
  // set; str: the set as WoWSims' talents string (each tree a digit per talent, in the tree's order, without the zeros at
  // the end; the trees joined by "-"), or null when Battle.net sent too little for one
  function whoTalentRanks(cls, set) {
    const trees = (typeof TALENT_TREES !== 'undefined' && TALENT_TREES[cls]) || null;
    const norm = v => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
    const detail = set.trees.some(t => Array.isArray(t.talents) && t.talents.length);
    const rank = new Map(), other = [];
    if (trees && detail) {
      const all = trees.flatMap((t, ti) => t[1].map(x => ({ ti, x })));
      for (const t of set.trees) for (const y of t.talents || []) {
        const n = norm(y.name), hit = all.find(a => (n && norm(a.x[0]) === n) || (y.spell && a.x[4] === y.spell));
        if (hit) rank.set(`${hit.ti}:${hit.x[1]}:${hit.x[2]}`, { r: Math.min(Number(y.rank) || 0, hit.x[3]), spell: Number(y.spell) || 0 });
        else if (y.name) other.push(y);
      }
    }
    const full = !!trees && ((detail && rank.size > 0) || set.trees.every(t => !talentPts(t)));
    const str = full ? trees.map((t, ti) => t[1].map(x => (rank.get(`${ti}:${x[1]}:${x[2]}`) || {}).r || 0).join('').replace(/0+$/, '')).join('-').replace(/-+$/, '') : null;
    return { trees, rank, other, full, str };
  }
  function renderWhoTalents(card, b) {
    const { sets, act, i } = whoSets(b);
    if (!sets.length) return '';
    const set = sets[i];
    const sum = s => s.trees.map(talentPts).join(' / ');
    const { trees, rank, other, full } = whoTalentRanks(card.cls, set);
    const tabs = sets.length > 1 ? `<div class="srseg" role="tablist" aria-label="Talent sets">${sets.map((s, n) => `<button type="button" role="tab" class="${n === i ? 'on' : ''}" aria-selected="${n === i}" data-act="whoset" data-i="${n}">${n === act ? 'Active' : 'Other'} set <small>${esc(sum(s))}</small></button>`).join('')}</div>` : '';
    let body;
    if (full) {
      body = `<div class="ttrees">${trees.map((t, ti) => {
        const p = t[1].reduce((n, x) => n + ((rank.get(`${ti}:${x[1]}:${x[2]}`) || {}).r || 0), 0);
        const rows = Math.max(...t[1].map(x => x[1])) + 1;
        return `<div class="ttree"><div class="ttree-h"><b>${esc(t[0])}</b><span>${p}</span></div>
          <div class="tgrid" style="grid-template-rows:repeat(${rows}, auto)">${t[1].map(x => {
            const k = rank.get(`${ti}:${x[1]}:${x[2]}`), r = k ? k.r : 0;
            return `<span class="tal${r ? ' on' : ''}${r && r >= x[3] ? ' max' : ''}" style="grid-row:${x[1] + 1};grid-column:${x[2] + 1}" data-wh-spell="${(k && k.spell) || x[4]}" aria-label="${esc(x[0])} ${r}/${x[3]}"><img src="${ICON(x[5] || 'inv_misc_questionmark', 'medium')}" alt="" loading="lazy"><b>${r}/${x[3]}</b></span>`;
          }).join('')}</div></div>`;
      }).join('')}</div>
      ${other.length ? `<p class="fineprint">Also: ${other.map(y => `${esc(y.name)} ${Number(y.rank) || 0}`).join(', ')}.</p>` : ''}`;
    } else {
      const named = set.trees.flatMap(t => (t.talents || []).filter(y => y.name).map(y => `${esc(y.name)} ${Number(y.rank) || 0}`));
      body = `<p class="tpoints">${set.trees.map(t => `<span><b>${esc(t.name)}</b> ${talentPts(t)}</span>`).join('')}</p>
        <p class="fineprint">${named.length ? `Talents: ${named.join(', ')}.` : 'Battle.net only sent the points per tree.'}</p>`;
    }
    return `<section class="frame">
      <div class="frame-title">Talents<small>${esc(sum(set))}${sets.length > 1 ? (i === act ? ' · the active set' : ' · the other set') : ''}</small></div>
      ${tabs}${body}
    </section>`;
  }
  // What it still needs: per slot the best items it doesn't have yet (two for rings and trinkets), or every upgrade.
  function renderWhoNeeds(card, pc) {
    const slotIdx = k => SLOTS.findIndex(s => s.key === k);
    const wish = new Set((card.wish || []).map(Number).filter(Boolean));
    const guideOf = spec => { const c = spec === card.spec ? pc : spec && whoGuideChar({ ...card, spec }); return c ? guideItems(c) : []; };
    const itemOf = (id, guide, spec) => {
      const gi = guide.find(it => Number(it.id) === id);
      if (gi) return gi;
      const m = META.item[id];
      return m ? { id, name: m.n || `Item #${id}`, slot: m.s || '', src: srcFor(card, id, spec) || null } : null;
    };
    const items = (ids, spec) => { const g = guideOf(spec); return ids.map(id => itemOf(id, g, spec)).filter(Boolean); };
    // the best of each slot: the highest graded of what's still needed (first on the guide's list), as many as the slot holds
    const best = list => {
      const by = new Map(), v = it => (it.r ? rankV(it) : 0);
      for (const it of list) { if (!by.has(it.slot)) by.set(it.slot, []); by.get(it.slot).push(it); }
      return [...by.entries()].flatMap(([k, l]) => l.sort((a, b) => v(b) - v(a) || (a.n ?? 999) - (b.n ?? 999)).slice(0, (SLOT_BY_KEY[k] || {}).cap || 1));
    };
    const rows = list => list.sort((a, b) => slotIdx(a.slot) - slotIdx(b.slot) || (b.r ? rankV(b) : 0) - (a.r ? rankV(a) : 0) || (a.n ?? 999) - (b.n ?? 999))
      .map(it => `<div class="prow gneed">${slotIcon(it)}<div>${itemLink(it)}${wish.has(Number(it.id)) ? ' <span class="chip wishc" title="On their wishlist">★</span>' : ''}
        <div class="isrc">${SLOT_BY_KEY[it.slot] ? `<span>${esc(SLOT_BY_KEY[it.slot].name)}</span>` : ''}${it.src ? sourceHTML(it) : ''}</div></div>${it.r ? rankBadge(it.r) : '<span></span>'}</div>`).join('');
    const main = [...new Set((card.needs || []).map(Number).filter(Boolean))];
    const off = card.spec2 ? [...new Set((card.needs2 || []).map(Number).filter(Boolean))].filter(id => !main.includes(id)) : [];
    const rest = [...wish].filter(id => !main.includes(id) && !off.includes(id));
    const all = !!UI.whoAll;
    const mainIt = items(main, card.spec), offIt = items(off, card.spec2);
    const shown = all ? mainIt : best(mainIt), offShown = all ? offIt : best(offIt);
    const more = mainIt.length + offIt.length > shown.length + offShown.length || all;
    const block = (title, list, none) => `<h3 class="sub-h">${title} <small>${list.length}</small></h3>${list.length ? `<div class="lootlist">${rows(list)}</div>` : `<p class="empty-note">${none}</p>`}`;
    return `<section class="frame">
      <div class="frame-title">What ${esc(card.name)} still needs<small>${esc(specLabel(card.cls, card.spec))} · ${esc(cardListName(card))} list</small></div>
      ${more ? `<div class="srseg" role="tablist" aria-label="Needs"><button type="button" role="tab" class="${all ? '' : 'on'}" aria-selected="${!all}" data-act="whoall" data-v="">Best per slot</button><button type="button" role="tab" class="${all ? 'on' : ''}" aria-selected="${all}" data-act="whoall" data-v="1">Every upgrade <small>${mainIt.length + offIt.length}</small></button></div>` : ''}
      ${block(all ? 'Upgrades on the list' : 'Best in slot, still missing', shown, 'Nothing: every slot is at its best on this list.')}
      ${offShown.length ? block(`Off spec: ${esc(specLabel(card.cls, card.spec2))}`, offShown, '') : ''}
      ${rest.length ? block('Also on the wishlist', items(rest, card.spec), '') : ''}
    </section>`;
  }
  // The Sim button on a character's page: the gear Battle.net shows, each item with its first permanent enchant (random
  // enchantments, "of the Owl", don't come with it), and the talent set the page shows, in WoWSims for the card's spec.
  // A dual spec whose specs have different sims gets a button for each. The frame is WSIM's (see whoSimShown).
  const whoSimChar = (card, spec) => ({ race: card.race, cls: card.cls, spec });
  function whoSimSpecs(card) {
    const seen = new Set();
    return [card.spec, card.spec2].filter(s => {
      const page = s && SPECS[`${card.cls}-${s}`] ? simPage(whoSimChar(card, s)) : null;
      if (!page || seen.has(page)) return false;
      seen.add(page);
      return true;
    });
  }
  function whoSimPlan(card, b, spec) {
    const slots = Array.from({ length: 17 }, () => null);
    for (const x of Array.isArray(b.items) ? b.items : []) {
      const n = x && Object.prototype.hasOwnProperty.call(BNET_SIM, x.slot) ? BNET_SIM[x.slot] : -1, id = x ? Number(x.id) : 0;
      if (n < 0 || !(Number.isInteger(id) && id > 0)) continue;
      const e = (Array.isArray(x.enchants) ? x.enchants : []).map(Number).find(v => Number.isInteger(v) && v > 0);
      slots[n] = e ? { id, enchant: e } : { id };
    }
    const { sets, act, i } = whoSets(b);
    const t = sets.length ? whoTalentRanks(card.cls, sets[i]) : null;
    const talents = t ? t.str : null;
    return {
      spec, slots, talents, filled: slots.filter(Boolean).length,
      set: sets.length > 1 ? (i === act ? 'active' : 'other') : '', // which of two talent sets
      other: talents != null ? t.other.map(y => String(y.name)) : [], // talents left out: not in WoWSims' trees
      gear: JSON.stringify(slots),
    };
  }
  function renderWhoSim(card, b) {
    const specs = whoSimSpecs(card);
    if (!specs.length) return '';
    const name = esc(card.name), mine = WSIM && WSIM.id === cardIdOf(card) ? WSIM : null;
    const label = s => esc(specLabel(card.cls, s));
    // WoWSims keeps its settings per sim, and some sims serve more than one spec (Arms and Fury: DPS Warrior)
    const simOf = s => simPage(whoSimChar(card, s));
    const simName = s => {
      const on = Object.keys(SPECS).filter(k => k.startsWith(`${card.cls}-`)).map(k => k.slice(card.cls.length + 1)).filter(x => simOf(x) === simOf(s)).map(label);
      return `${esc((SIM_SPEC[simOf(s)] || [])[1] || specLabel(card.cls, s))} sim${on.length > 1 ? ` (${on.slice(0, -1).join(', ')} and ${on[on.length - 1]})` : ''}`;
    };
    // what Load again loads: the card's spec on the sim shown (Fury for a sim loaded as Arms: the same link), or the card's
    // first spec once none of its specs uses that sim
    const again = mine ? specs.find(s => simOf(s) === simOf(mine.spec)) || specs[0] : specs[0];
    const specGone = !!mine && simOf(again) !== simOf(mine.spec);
    const p = whoSimPlan(card, b, again);
    const setTxt = x => (x.set ? `the ${x.set} talent set` : 'the talents');
    const gearChanged = mine && mine.gear !== p.gear, talChanged = mine && mine.talents !== p.talents;
    const what = !mine
      ? `Sim <b>${name}</b> in WoWSims, with the gear above and its enchants${p.talents != null ? `, and ${setTxt(p)} below` : '. Battle.net sent too little of the talents, so WoWSims keeps the ones it has'}.`
      : `WoWSims below has <b>${name}</b>${specs.length > 1 || specGone ? ` as ${label(specGone ? mine.spec : again)}` : ''}: the gear (${mine.filled} of 17 slots, with its enchants) and ${mine.talents != null ? setTxt(mine) : 'the talents WoWSims already had, since Battle.net sent too little of them'}.${specGone
        ? ` <b class="warn">${label(mine.spec)} isn't one of ${name}'s specs anymore. Load it again to sim ${label(again)}.</b>`
        : gearChanged || talChanged ? ` <b class="warn">${talChanged && !gearChanged ? 'The page shows another talent set now.' : 'What Battle.net shows changed since.'} Load it again to update the sim.</b>` : ''}`;
    const left = p.other.length ? ` Not in WoWSims' talent trees, so left out: ${esc(p.other.join(', '))}.` : '';
    // WoWSims' storage is fresh for the sim: none of the card's sims loaded on characters' pages yet on this visit
    const first = mine ? mine.first : specs.every(s => !whoSimPages.has(simOf(s)));
    const tl = mine ? mine.talents : p.talents, sims = (mine ? [mine.spec] : specs).map(simName).join(' or ');
    const apart = !WHO_SIM_APART
      ? `In this browser it shares the settings your Sim tab keeps in WoWSims: ${tl != null ? `Import replaces the talents saved for its ${sims}, so untick Talents in its box to keep yours, and what else you set here (race, rotation, buffs) stays in your own sims too.` : `what you set here (race, rotation, buffs) stays in your own ${sims} too.`}`
      : first ? "This sim keeps its settings apart from yours: it starts from WoWSims' defaults (rotation, buffs, consumables, race), and forgets them when you close or reload BiSbound."
      : 'This sim keeps its settings apart from yours. A WoWSims sim you already used for a character here keeps what you set in it (rotation, buffs, consumables, race) until you close or reload BiSbound.';
    const how = mine ? `WoWSims asks before it changes anything: click <b>Import</b> in its box${WHO_SIM_APART && first ? ' (and Skip tour, if it shows one)' : ''}. Set the race to ${esc((RACES[card.race] || {}).name || card.race || 'theirs')} under Settings if it isn't, and hit <b>Simulate</b>. ` : '';
    const btn = (s, cls, text) => `<button class="btn ${cls}" data-act="whosim" data-spec="${esc(s)}">${text}</button>`;
    return `<div class="simbar whosim">
      <div class="simbar-text">
        <p>${what}</p>
        <p class="hint">${how}${apart}${left} Simulations by <a href="${SIM_URL}" target="_blank" rel="noopener">WoWSims</a>, open source.</p>
      </div>
      <div class="simbar-btns">
        ${mine ? btn(again, specGone || gearChanged || talChanged ? 'glow' : 'dark', 'Load again') : ''}
        ${specs.filter(s => !mine || s !== again).map(s => btn(s, mine ? 'dark' : '', specs.length > 1 ? `Sim as ${label(s)}` : 'Sim in WoWSims')).join('')}
        ${mine ? `<a class="btn dark" href="${esc(mine.url)}" target="_blank" rel="noopener" title="The same sim on wowsims.com, which asks before it changes the settings you keep there">Open full screen ↗</a>
        <button class="btn dark" data-act="whosimclose">Close the sim</button>` : ''}
      </div>
    </div>`;
  }
  async function loadWhoSim(card, b, spec) {
    const id = cardIdOf(card), p = whoSimPlan(card, b, spec);
    let url;
    try { url = await simLink(whoSimChar(card, spec), p.slots, p.talents); } catch (e) { toast(`Couldn't build the sim link: ${esc(e.message)}`); return; }
    if (UI.tab !== 'guild' || UI.who !== id) return; // left the page meanwhile
    const frame = document.createElement('iframe');
    frame.className = 'simframe';
    frame.title = `WoWSims Forever: ${card.name}`;
    frame.allow = 'clipboard-write';
    if (WHO_SIM_APART) frame.credentialless = true; // before it loads: a storage of its own
    frame.src = url;
    dropWhoSim();
    whoSimHostEl().appendChild(frame);
    const page = simPage(whoSimChar(card, spec)), first = !whoSimPages.has(page);
    whoSimPages.add(page);
    WSIM = { id, spec, url, frame, filled: p.filled, set: p.set, talents: p.talents, gear: p.gear, first };
    render();
    frame.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }
  function renderWho() {
    const card = whoCard(UI.who);
    const from = UI.whoFrom && UI.whoFrom.ev && G.events.find(e => e.id === UI.whoFrom.ev);
    const back = `<div class="row evtools"><button class="btn dark sm" data-act="whoclose">← ${from ? esc(from.title) : 'Roster'}</button></div>`;
    if (!card) return `<section class="frame"><div class="frame-title">Character</div>${back}<p class="empty-note">This character isn't shared with the guild (anymore).</p></section>`;
    const id = cardIdOf(card);
    if (!WHO.has(id)) whoLoad(card);
    const w = WHO.get(id) || {};
    const b = w.status === 200 && w.body ? w.body : null;
    const m = G.members.find(x => x.uid === card.uid);
    const pc = whoGuideChar(card);
    const lvl = b && Number.isInteger(b.level) ? b.level : null;
    const name = esc(card.name);
    const note = w.busy ? `<p class="muted whonote">Loading ${name}'s gear and talents from Battle.net…</p>`
      : b ? `<p class="fineprint whonote">What ${name} wears in the game, from Battle.net${b.items && b.items.length ? '' : ' (nothing, it says)'}. The labels grade each item on the ${esc(specLabel(card.cls, card.spec))} guide's ${esc(cardListName(card).toLowerCase())} list.</p>`
      : w.status === 404 ? `<p class="whonote">Battle.net doesn't show <b>${name}</b>: the name may be spelled differently in the game, or the profile isn't shared (<b>Community Sites and Apps</b> under <b>Privacy</b> in the Battle.net account settings).</p>`
      : w.status === 0 ? `<p class="whonote muted">Battle.net can't be asked about this character, so there's no gear or talents to show.</p>`
      : `<p class="whonote">Battle.net didn't answer just now. <button class="linkbtn" data-act="whoretry">Try again</button></p>`;
    return `<section class="frame whopage">
      <div class="frame-title"><span style="color:${classColor(card.cls)}">${name}</span><small>${lvl ? `Level ${lvl} ` : ''}${esc((RACES[card.race] || {}).name || '')} ${esc((CLASSES[card.cls] || {}).name || '')} · ${esc(specLabel(card.cls, card.spec))}${card.spec2 && SPECS[`${card.cls}-${card.spec2}`] ? ` / ${esc(specLabel(card.cls, card.spec2))}` : ''}${m ? ` · ${esc(m.name)} ${memberChip(m)}` : ''}</small></div>
      ${back}${note}
      ${card.updatedAt ? `<p class="muted whoupd">${cardUpdated(card, 'Roster card updated')}.</p>` : ''}
      ${b ? renderWhoGear(card, b, pc) + renderWhoSim(card, b) : ''}
    </section>
    ${b ? renderWhoTalents(card, b) : ''}
    ${renderWhoNeeds(card, pc)}`;
  }

  // When a card last changed, and whether the roster refresh did it from Battle.net (by: 'roster', tools/roster-refresh.mjs)
  function cardUpdated(card, what = 'Updated') {
    const t = Number(card.updatedAt) || 0;
    return t ? `<span title="${esc(new Date(t).toLocaleString('en-GB'))}">${what}${card.by === 'roster' ? ' from Battle.net' : ''} ${ago(t)}</span>` : '';
  }
  // Discord-only players: guild members without a BiSbound account, who sign up with the Discord bot's buttons. Their member
  // document is members/discord-<Discord account id>, via 'discord': an officer let them in with the characters they play
  // (chars: names and classes, no cards), and the worker's daily look at the guild roster on Battle.net keeps them going
  // (until) and says whether one of their characters has Raider rank or higher there (raid).
  const isDiscordOnly = m => !!m && m.via === 'discord';
  const discordUid = u => /^discord-\d{5,25}$/.test(String(u || ''));
  const onRosterNow = m => Number(m.until) > Date.now();
  const DISCORD_CHIP = '<span class="chip wing" title="Signs up with the Discord bot, without a BiSbound account">Discord</span>';
  // a Discord-only player's characters, the main one (their member name) first: { id, n (name), c (class), gone (not on the roster) }
  function discordChars(m) {
    const gone = new Set(Array.isArray(m.gone) ? m.gone : []);
    return Object.entries(m.chars && typeof m.chars === 'object' ? m.chars : {}).filter(([, v]) => v && typeof v.n === 'string')
      .map(([id, v]) => ({ id, n: v.n, c: v.c, gone: gone.has(id) }))
      .sort((a, b) => (b.n === m.name) - (a.n === m.name) || a.n.localeCompare(b.n));
  }
  // can sign up from Discord for this event right now: let in, still on the roster, the bot on and taking their sign-ups,
  // and for a Raiders-only event with Raider rank on the roster and a Raider channel (where the bot posts those)
  const discordCanSign = (m, e) => m.status === 'member' && onRosterNow(m) && !!(G.discord && G.discord.on && G.discord.donly)
    && (!e || !e.raiders || (m.raid === true && !!G.discord.rchannel));
  // Sees Raiders-only events, as far as the roster knows: an officer, the leader or the webmaster, or a member whose best
  // character is a Raider or higher (from Battle.net); a Discord-only player while the worker's roster check gives them
  // Raider rank. For attendance only: firestore.rules decide who sees what.
  const raiderMember = m => (isDiscordOnly(m) ? m.status === 'member' && m.raid === true && onRosterNow(m)
    : ['officer', 'owner', 'webmaster'].includes(m.status) || (m.status === 'member' && (r => r != null && r <= RAIDER_RANK)(bestRank(m.uid))));
  // A player's best rank in the guild in the game (the lowest number) among their characters on the roster; null if none is known
  const bestRank = id => G.cards.reduce((r, x) => (x.uid === id && Number.isInteger(x.rank) && (r == null || x.rank < r) ? x.rank : r), null);
  // the name of that rank when the roster names it (GAME_RANKS), for a member: officers and the guild leader keep theirs
  const rankName = m => (m.status === 'member' && GAME_RANKS[bestRank(m.uid)]) || null;
  const memberChip = m => {
    const r = rankName(m);
    return (r ? `<span class="chip grank" title="Their rank in the guild in the game">${esc(r)}</span>` : statusChip(m.status)) + (isDiscordOnly(m) ? ` ${DISCORD_CHIP}` : '');
  };
  // The spec each of a Discord-only player's characters has in their sign-up for the latest event (by its start) among the
  // sign-ups this viewer can read (not Raiders-only ones for a non-Raider), with the character's class as let in (a sign-up
  // from before it was let in again with another class doesn't count): { <character id>: { spec, e } }. Absent doesn't
  // count: the bot asks no spec for it.
  function discordSpecs(m) {
    const ev = new Map(G.events.map(e => [e.id, e])), cls = new Map(discordChars(m).map(c => [c.id, c.c])), out = {};
    for (const s of G.signups) {
      const e = s.uid === m.uid && s.status !== 'no' && s.cls === cls.get(s.charId) && ev.get(s.eid);
      if (!e || !SPECS[`${s.cls}-${s.spec}`]) continue;
      if (!out[s.charId] || e.start > out[s.charId].e.start) out[s.charId] = { spec: s.spec, e };
    }
    return out;
  }
  // A Discord-only player's characters on the roster: name, class, and the spec of their latest sign-up (no card, so no
  // BiS bar and no page)
  function discordRosterChars(m) {
    const on = onRosterNow(m), sp = discordSpecs(m);
    return discordChars(m).map(c => {
      const s = sp[c.id] || null, cls = esc((CLASSES[c.c] || {}).name || '');
      const img = s ? ICON(specIcon(c.c, s.spec), 'small') : CLASSES[c.c] ? ICON('classicon_' + c.c, 'small') : '';
      const what = s ? `<span title="${esc(`From their sign-up for ${s.e.title}, ${fmtDay(s.e.start)}`)}">${esc(specLabel(c.c, s.spec))} ${cls}</span>`
        : `${cls}${cls ? ' · ' : ''}<span title="The spec comes from their latest sign-up with this character that you can see (Absent doesn't count)">spec unknown</span>`;
      return `<div class="mchar">${img ? `<img src="${img}" alt="">` : '<span></span>'}
        <span class="mname" style="color:${classColor(c.c)}">${esc(c.n)}</span> <span class="muted">${what}${c.gone && on ? ' · not on the roster' : ''}</span></div>`;
    }).join('')
      + `<div class="mupd muted">Signs up through Discord${!on ? ' · not on the guild roster right now' : m.raid === true ? ' · Raider rank on the guild roster' : ''}</div>`;
  }
  function renderRoster() {
    const byUid = new Map();
    for (const card of G.cards) { if (!byUid.has(card.uid)) byUid.set(card.uid, []); byUid.get(card.uid).push(card); }
    const named = m => (rankName(m) ? bestRank(m.uid) : 99); // members with a named rank (Raider) before the others
    const members = G.members.filter(m => approvedStatus(m.status)).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || named(a) - named(b) || a.name.localeCompare(b.name));
    const me = cloud.user && cloud.user.uid;
    const dOnly = members.filter(isDiscordOnly);
    const nChars = G.cards.length + dOnly.reduce((n, m) => n + discordChars(m).length, 0);
    return `<section class="frame">
      <div class="frame-title">Roster<small>${plural(members.length, 'member')}${dOnly.length ? ` (${dOnly.length} through Discord only)` : ''} · ${plural(nChars, 'character')}</small></div>
      <div class="roster">${members.map(m => {
        const cards = (byUid.get(m.uid) || []).sort((a, b) => a.name.localeCompare(b.name));
        if (!cards.length && isDiscordOnly(m)) {
          return `<div class="member">
          <div class="mhead"><b>${esc(m.name)}</b> ${memberChip(m)}${attChip(m.uid)}</div>
          ${discordRosterChars(m)}
        </div>`;
        }
        return `<div class="member">
          <div class="mhead"><b>${esc(m.name)}</b> ${memberChip(m)}${m.uid === me ? ' <span class="chip">You</span>' : ''}${attChip(m.uid)}</div>
          ${cards.length ? cards.map(card => `<a class="mcard" href="${whoHref(card)}" data-act="who" data-id="${esc(cardIdOf(card))}" title="${esc(card.name)}'s gear, talents and needs"><div class="mchar"><img src="${ICON(specIcon(card.cls, card.spec), 'small')}" alt="">
            <span class="mname" style="color:${classColor(card.cls)}">${esc(card.name)}</span> <span class="muted">${esc(specLabel(card.cls, card.spec))} ${esc((CLASSES[card.cls] || {}).name || '')} · ${esc((RACES[card.race] || {}).name || '')}</span>
            <span class="xp mini" title="${esc(cardListName(card))} BiS"><span class="fill" style="width:${Number(card.pct) || 0}%"></span><span class="txt">${Number(card.pct) || 0}%</span></span></div>
            ${card.spec2 && SPECS[`${card.cls}-${card.spec2}`] ? `<div class="mchar off"><img src="${ICON(specIcon(card.cls, card.spec2), 'small')}" alt="">
              <span class="muted">Off spec: ${esc(specLabel(card.cls, card.spec2))}</span>
              <span class="xp mini" title="Off-spec BiS"><span class="fill" style="width:${Number(card.pct2) || 0}%"></span><span class="txt">${Number(card.pct2) || 0}%</span></span></div>` : ''}
            ${card.updatedAt ? `<div class="mupd muted">${cardUpdated(card)}</div>` : ''}</a>`).join('') : '<div class="mchar muted">No characters shared yet</div>'}
        </div>`;
      }).join('')}</div>
      ${G.me.via === 'invite' ? '<div class="row gleave"><button class="btn dark sm" data-act="gleave">Leave guild</button></div>' : ''}
    </section>`;
  }

  function renderGuild() {
    if (!cloudReady) return `<section class="frame"><div class="frame-title">Guild</div><p>Guild features need cloud sync, which is not set up on this site.</p></section>`;
    if (!cloud.user && cloud.loading) return LOADING_GUILD;
    if (!cloud.user) {
      return `<section class="frame"><div class="frame-title">Guild<small>Share your wishlist, see who needs what</small></div>
        ${UI.join ? '<p class="invite-note">You opened a guild invite link.</p>' : ''}
        <p>Sign in with Battle.net to see your guild. Your guild sees your characters, their spec, progress and wishlist, and the gear and talents Battle.net shows for them, not your BattleTag.</p>
        <div class="row">${BNET_SIGNIN()}</div>
        <p class="fineprint">${BNET_NOTE}</p></section>`;
    }
    if (G.loading) return LOADING_GUILD;
    if (G.removed) {
      return `<section class="frame"><div class="frame-title">Guild</div>
        <p>${G.guild ? `You are no longer in <b>${esc(G.guild.name)}</b>: the request was declined or you were removed.` : 'This guild no longer exists.'}</p>
        <div class="row"><button class="btn" data-act="gclear">OK</button></div></section>`;
    }
    if (UI.join && UI.join.gid !== G.gid) {
      if (G.gid) {
        return `<section class="frame"><div class="frame-title">Guild invite</div>
          <p>You're already in <b>${esc(G.guild ? G.guild.name : 'a guild')}</b>. Leave it first to join another guild.</p>
          <div class="row"><button class="btn dark" data-act="gjoincancel">Close</button></div></section>`;
      }
      return `<section class="frame"><div class="frame-title">Guild invite<small>Join a guild</small></div>
        <p>You're invited to join <b>${esc(UI.join.name || '…')}</b>. The guild leader or an officer approves your request.</p>
        <form class="addform" data-form="gjoin">
          <label class="full">Your name in the guild<input type="text" name="name" required maxlength="${NAME_MAX}" value="${esc(C ? C.name : '')}"></label>
          <div class="full"><button class="btn" type="submit">Ask to join</button><button class="btn dark" type="button" data-act="gjoincancel">Not now</button></div>
        </form></section>`;
    }
    if (!G.gid && cloud.settingUp) return LOADING_GUILD;
    if (!G.gid) {
      return `<section class="frame"><div class="frame-title">Guild<small>Share your wishlist, see who needs what</small></div>
        <p>${SITE ? `The guild page for <b>${esc(SITE.name)}</b> isn't set up yet. It sets itself up the next time the webmaster opens BiSbound.`
          : 'Got an invite link from your guild? Just open it to ask to join.'}</p></section>`;
    }
    if (!G.me || G.wait.size) return LOADING_GUILD; // show the guild once its name, members and calendar are in
    if (G.me.status === 'pending') {
      return `<section class="frame"><div class="frame-title">${esc(G.guild ? G.guild.name : 'Guild')}</div>
        <p>Your request to join is waiting for the guild leader or an officer. You'll see the guild here as soon as they approve it.</p>
        <div class="row"><button class="btn dark" data-act="gleave">Cancel request</button></div></section>`;
    }
    if (G.me.status === 'blocked') {
      return `<section class="frame"><div class="frame-title">${esc(G.guild ? G.guild.name : 'Guild')}</div>
        <p>An officer has taken away your access to the guild pages. Your own characters and loot plan still work.</p></section>`;
    }
    if (UI.gtab === 'manage' && !G.officer) { UI.gtab = GTABS[0]; history.replaceState(null, '', tabHash()); } // e.g. no longer an officer
    const pending = G.officer ? G.members.filter(m => m.status === 'pending') : [];
    const manage = UI.gtab === 'manage';
    const sub = (k, label, extra = '') => `<button class="subtab ${UI.gtab === k ? 'active' : ''}" role="tab" aria-selected="${UI.gtab === k}" data-act="gsub" data-sub="${k}">${label}${extra}</button>`;
    return `
      <section class="frame ghead">
        <div class="frame-title">${esc(G.guild ? G.guild.name : 'Guild')}<small>${esc(STATUS_LABEL[G.me.status] || '')} · in the guild as ${esc(G.me.name)}</small></div>
        ${pending.length && !manage ? `<p class="gnote">${plural(pending.length, 'join request')} waiting for you. <button class="linkbtn" data-act="gsub" data-sub="manage">See requests</button></p>` : ''}
        <nav class="subtabs" role="tablist" aria-label="Guild">
          ${sub('calendar', 'Calendar', unansweredEvents().length ? `<span class="badge" title="Events waiting for your answer">${unansweredEvents().length}</span>` : '')}${sub('needs', 'Who needs what')}${sub('roster', 'Roster')}${G.officer ? sub('manage', 'Manage', pending.length ? `<span class="badge" title="Join requests">${pending.length}</span>` : '') : ''}
        </nav>
      </section>
      ${manage ? renderManage(pending) : UI.gtab === 'roster' ? (UI.who ? renderWho() : renderRoster()) : UI.gtab === 'needs' ? renderNeeds() : renderCalendar()}`;
  }
  /* ---------- guild calendar ---------- */
  const mySignup = eid => G.signups.find(x => x.eid === eid && x.uid === uid()) || null;
  // Sign-ups of people still in the guild.
  function signupsOf(eid) {
    const ok = new Set(G.members.filter(m => approvedStatus(m.status)).map(m => m.uid));
    return G.signups.filter(x => x.eid === eid && ok.has(x.uid));
  }
  const closesAt = e => e.start - (Number(e.close) || 0) * 36e5;
  const suOpen = e => Date.now() < closesAt(e);
  const evDay = e => ymd(new Date(e.start));
  // Absences: days someone is away, as { from, to, note } with YYYY-MM-DD dates
  function cleanAway(d) {
    const list = (d && Array.isArray(d.list) ? d.list : []).filter(r => r && YMD.test(r.from) && YMD.test(r.to) && r.from <= r.to)
      .map(r => ({ from: r.from, to: r.to, note: typeof r.note === 'string' ? r.note.slice(0, 60) : '' }));
    return { name: d && typeof d.name === 'string' ? d.name : '', list };
  }
  const awayList = u => (G.away[u] || {}).list || [];
  const awayOf = (u, day) => awayList(u).find(r => r.from <= day && day <= r.to) || null;
  const ymdDate = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtYmd = k => ymdDate(k).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  function fmtRange(r) {
    if (r.from === r.to) return fmtYmd(r.from);
    const a = ymdDate(r.from), b = ymdDate(r.to);
    return a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() ? `${a.getDate()}–${fmtYmd(r.to)}` : `${fmtYmd(r.from)} – ${fmtYmd(r.to)}`;
  }
  // An event's line-up. Spots fill in sign-up order: the officers' confirmed picks first, then everyone coming until the
  // tank, healer or group size limit is reached. Later sign-ups wait on the bench and move up when someone drops out.
  function lineup(e) {
    const all = signupsOf(e.id).sort((a, b) => (a.at || 0) - (b.at || 0));
    const order = new Map(all.filter(x => x.status !== 'no').map((x, i) => [x.uid, i + 1]));
    const size = e.size || Infinity;
    const cap = { tank: e.tanks || Infinity, healer: e.healers || Infinity, dps: e.size ? Math.max(0, e.size - (e.tanks || 0) - (e.healers || 0)) : Infinity };
    const n = { tank: 0, healer: 0, dps: 0 };
    const raid = [], bench = [], tent = [], absent = [], none = [];
    const take = x => { raid.push(x); n[x.role] = (n[x.role] || 0) + 1; };
    const held = x => x.pick === 'confirmed' || x.pick === 'noshow'; // an officer put them in (a no-show keeps the spot they took)
    const wants = all.filter(x => x.status !== 'no' && x.pick !== 'bench' && (SU_IN.includes(x.status) || held(x)));
    wants.filter(held).forEach(take);
    for (const x of wants) {
      if (held(x)) continue;
      if ((n[x.role] || 0) < (cap[x.role] || Infinity) && raid.length < size) take(x); else bench.push({ x, why: 'full' });
    }
    const day = evDay(e);
    for (const x of all) {
      if (raid.includes(x)) continue;
      if (x.status === 'no') absent.push({ x, away: awayOf(x.uid, day) });
      else if (x.status === 'maybe') tent.push(x);
      else if (!raid.includes(x) && !bench.some(b => b.x === x)) bench.push({ x, why: x.pick === 'bench' ? 'officer' : 'self' });
    }
    const num = x => order.get(x.uid) || 0;
    raid.sort((a, b) => num(a) - num(b));
    bench.sort((a, b) => (a.why !== 'full') - (b.why !== 'full') || num(a.x) - num(b.x)); // next in line first
    const answered = new Set(all.map(x => x.uid));
    for (const m of G.members) {
      if (!approvedStatus(m.status) || answered.has(m.uid)) continue;
      if (isDiscordOnly(m) && !discordCanSign(m, e)) continue; // can't answer from Discord now: not waiting for them
      const a = awayOf(m.uid, day);
      if (a) absent.push({ m, away: a }); else none.push(m.name);
    }
    none.sort((a, b) => a.localeCompare(b));
    return { raid, bench, tent, absent, none, order, n };
  }
  // Your answer as one word: Coming, Late, Tentative, Bench (also when the raid is full), Absent, Away. null: not answered.
  function myState(e) {
    const m = mySignup(e.id);
    if (!m) return awayOf(uid(), evDay(e)) ? { k: 'no', label: 'Away' } : null;
    if (m.status === 'no') return { k: 'no', label: SU_STATUS.no };
    const inRaid = lineup(e).raid.includes(m);
    if (m.status === 'maybe' && !inRaid) return { k: 'maybe', label: SU_STATUS.maybe };
    if (!inRaid) return { k: 'bench', label: 'Bench' };
    return SU_IN.includes(m.status) ? { k: m.status, label: SU_STATUS[m.status] } : { k: 'yes', label: SU_STATUS.yes }; // confirmed by an officer
  }
  // Raid groups: { uid: group 1-8 }, set by the officers; pub: members see them
  function compOf(e) {
    const d = G.comps[e.id] || {}, groups = {};
    if (d.groups && typeof d.groups === 'object') for (const [u, g] of Object.entries(d.groups)) if (Number.isInteger(g) && g >= 1 && g <= 8) groups[u] = g;
    return { groups, pub: d.pub === true };
  }
  const groupCount = (e, lu) => Math.min(8, Math.max(1, Math.ceil((e.size || lu.raid.length || 5) / 5)));
  const canGroup = e => !!e.signup && (e.type === 'raid' || e.size > 5);
  // Your group, once the officers publish the groups and while you're in the raid
  function myGroup(e) {
    const c = compOf(e), st = myState(e);
    return c.pub && canGroup(e) && st && SU_IN.includes(st.k) ? c.groups[uid()] || 0 : 0;
  }
  // Which raid an event is, from its title ("Onyxia's Lair", "Barrow Deeps, second run"): then its loot is known
  const normRaid = s => String(s || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\bthe\s+/g, '').replace(/\s+/g, ' ').trim();
  const raidOf = e => RAIDS.find(r => r.zone && normRaid(e.title).includes(normRaid(r.name))) || null;
  // A sign-up's character as the guild sees it (its card), and how ready it is for the spec it brings: BiS %, and from
  // the player's Raid Prep tab the enchants the guide lists and the raid night checklist (null: not shared yet)
  const cardFor = x => G.cards.find(c => c.uid === x.uid && c.charId === x.charId) || null;
  // Soft reserves, on a raid event's Soft reserve tab: everyone in the raid or on the bench reserves up to srOf(e) of the raid's drops
  // (loot.js) until sign-ups close. Hard reserves (e.hr) are the officers' and can't be reserved. Rolling stays in the game.
  // An event from before soft reserves has no sr: 2 for a raid (firestore.rules counts the same).
  const SR_IN = ['yes', 'late', 'bench'];
  const srOf = e => (Number.isInteger(e.sr) ? e.sr : e.type === 'raid' ? 2 : 0);
  const hrOf = e => (Array.isArray(e.hr) ? e.hr.filter(Number.isInteger) : []);
  const lootRaidOf = e => { const r = raidOf(e); return (r && LOOT.raids.find(x => x.zone === r.zone)) || null; };
  // What you reserve is what drops: an item, or for a tier piece its token (one token drops, and each of its classes turns
  // it in for their own piece). A drop's id is the item's, or the token's.
  const TOKENS = new Map(); // token id -> { n, pieces }
  for (const l of LOOT.items) if (l.tok) { if (!TOKENS.has(l.tok)) TOKENS.set(l.tok, { n: l.tn || `Token #${l.tok}`, pieces: [] }); TOKENS.get(l.tok).pieces.push(l); }
  const dropOf = id => { const l = LOOT_BY_ID.get(id); return l && l.tok ? l.tok : id; };
  const DROPS = new Map(); // raid key -> its drops in the loot table's order: { id, b (boss), t (slot), l (the item) or pieces }
  function lootOf(e) {
    const r = lootRaidOf(e);
    if (!r) return [];
    if (!DROPS.has(r.key)) {
      const out = new Map();
      for (const l of LOOT.items) {
        if (l.r !== r.key || out.has(dropOf(l.id))) continue;
        out.set(dropOf(l.id), l.tok ? { id: l.tok, b: l.b, t: l.t, pieces: TOKENS.get(l.tok).pieces } : { id: l.id, b: l.b, t: l.t, l });
      }
      DROPS.set(r.key, [...out.values()]);
    }
    return DROPS.get(r.key);
  }
  const myReserve = e => [...new Set(((G.reserves.find(r => r.eid === e.id && r.uid === uid()) || {}).items || []).map(dropOf))];
  // the reserves that count: of the players in the raid or on the bench, with the character they bring now
  function reservesIn(e, lu) {
    const ins = new Map([...lu.raid, ...lu.bench.map(b => b.x)].map(x => [x.uid, x]));
    const ok = new Set(lootOf(e).map(d => d.id));
    return G.reserves.filter(r => r.eid === e.id && ins.has(r.uid))
      .map(r => ({ ...r, char: ins.get(r.uid).char, cls: ins.get(r.uid).cls, items: [...new Set(r.items.map(dropOf))].filter(id => ok.has(id)) }))
      .filter(r => r.items.length);
  }
  // a raid drop as an item to show: with the gear lists' details when they have it, else from the loot table
  function lootIt(id) {
    const l = LOOT_BY_ID.get(id) || {};
    return META.item[id] ? { id, name: META.item[id].n || l.n || `Item #${id}`, src: ITEM_SRC.get(id) }
      : { id, custom: true, name: l.n || `Item #${id}`, q: l.q, icon: l.i, wh: id };
  }
  // a drop to show: a token as its piece for the class cls, else under the token's own name
  function dropIt(id, cls) {
    const tk = TOKENS.get(id);
    if (!tk) return lootIt(id);
    const p = cls && tk.pieces.find(x => (x.c || []).includes(SIM_CLASS[cls]));
    if (p) return { ...lootIt(p.id), token: tk.n, piece: p };
    return { id, custom: true, name: tk.n, q: tk.pieces[0].q, icon: tk.pieces[0].i, wh: id, token: tk.n };
  }
  const dropName = id => (TOKENS.get(id) || {}).n || lootIt(id).name;
  const bossOfDrop = id => (LOOT_BY_ID.get(id) || (TOKENS.has(id) ? TOKENS.get(id).pieces[0] : {})).b || '';
  // what a drop is, as the game says it: "Plate Waist", "One-Hand Sword", "Libram" (and the classes that can use it)
  const A_NAME = { 1: 'Cloth', 2: 'Leather', 3: 'Mail', 4: 'Plate' };
  const T_NAME = { 1: 'Head', 2: 'Neck', 3: 'Shoulder', 4: 'Back', 5: 'Chest', 6: 'Wrist', 7: 'Hands', 8: 'Waist', 9: 'Legs', 10: 'Feet', 11: 'Finger', 12: 'Trinket', 13: 'Weapon', 14: 'Ranged' };
  const W_NAME = { 1: 'Axe', 2: 'Dagger', 3: 'Fist Weapon', 4: 'Mace', 5: 'Held In Off-hand', 6: 'Polearm', 7: 'Shield', 8: 'Staff', 9: 'Sword' };
  const H_NAME = { 1: 'Main Hand', 2: 'One-Hand', 3: 'Off Hand', 4: 'Two-Hand' };
  const RW_NAME = { 1: 'Bow', 2: 'Crossbow', 3: 'Gun', 4: 'Thrown', 5: 'Wand', 6: 'Idol', 7: 'Libram', 8: 'Totem' };
  const CLS_OF_SIM = Object.fromEntries(Object.entries(SIM_CLASS).map(([k, v]) => [v, k]));
  const simClassNames = ns => [...new Set(ns)].map(n => (CLASSES[CLS_OF_SIM[n]] || {}).name).filter(Boolean).join(', ');
  function lootType(l) {
    const t = l.t !== 2 && l.t !== 4 && l.t <= 10 && A_NAME[l.a] ? `${A_NAME[l.a]} ${T_NAME[l.t]}`
      : l.t === 13 ? (l.w === 5 ? W_NAME[5] : [H_NAME[l.h], W_NAME[l.w]].filter(Boolean).join(' ') || 'Weapon')
      : l.t === 14 ? RW_NAME[l.rw] || 'Ranged' : T_NAME[l.t] || '';
    const cl = simClassNames(l.c || []);
    return t + (cl ? ` · ${cl}` : '');
  }
  const dropType = d => (d.pieces ? `Tier token · ${T_NAME[d.t] || ''} · ${simClassNames(d.pieces.flatMap(p => p.c || []))}` : lootType(d.l));
  // the boss a raid drop is listed under on the Soft reserve tab: as the gear lists place it, else the loot table's boss
  const NPC_BY_NAME = new Map();
  function lootBoss(id, key) {
    const s = ITEM_SRC.get(id) || (TOKENS.has(id) ? ITEM_SRC.get(TOKENS.get(id).pieces[0].id) : null);
    if (s && instKeyOfSrc(s) === key) return bossKeyOf({ src: s });
    if (!NPC_BY_NAME.size) for (const [n, v] of Object.entries(META.npc)) if (v && v.n) NPC_BY_NAME.set(v.n, n);
    const b = bossOfDrop(id);
    return NPC_BY_NAME.has(b) ? 'npc:' + NPC_BY_NAME.get(b) : b ? 'b:' + b : '';
  }
  const pairOf = v => (Array.isArray(v) && v.length === 2 && v.every(n => Number.isInteger(n) && n >= 0 && n <= 999) && v[0] <= v[1] ? v : null);
  const fracTxt = p => (!p ? '\u2014' : p[1] ? `${p[0]}/${p[1]}` : 'none'); // none: the guide lists no enchants
  function readiness(x) {
    const card = cardFor(x);
    if (!card) return null;
    const off = !!card.spec2 && x.spec === card.spec2 && x.spec !== card.spec;
    return { card, off, pct: clampInt(off ? card.pct2 : card.pct, 0, 100), ench: pairOf(off ? card.ench2 : card.ench), bnet: card.enchBy === 'bnet', cl: pairOf(card.cl) };
  }
  const enchHow = r => (r.bnet ? 'enchanted back, chest, wrists, hands, feet and weapon, as Battle.net last saw them' : 'ticked on Raid Prep');
  const rdyTitle = r => `${r.off ? 'Off-spec' : cardListName(r.card)} BiS ${r.pct}% · Enchants ${!r.ench ? 'not shared yet' : r.ench[1] ? `${fracTxt(r.ench)} (${enchHow(r)})` : 'none listed'} · Raid checklist ${r.cl ? fracTxt(r.cl) : 'not shared yet'}`;
  // Attendance: of someone's last ten guild raids (raid events with sign-ups that are over, since they joined), how many
  // they came to. In the line-up or on the bench counts; a no-show (the officers' pick after the raid) doesn't.
  const ATT_N = 10;
  const msOf = t => (typeof t === 'number' ? t : t && typeof t.toMillis === 'function' ? t.toMillis() : t && typeof t.seconds === 'number' ? t.seconds * 1000 : 0);
  let attMemo = null;
  function attendance() {
    const now = Date.now(), min = Math.floor(now / 60e3);
    const m0 = attMemo;
    if (m0 && m0.ev === G.events && m0.su === G.signups && m0.mem === G.members && m0.away === G.away && m0.cards === G.cards && m0.min === min) return m0.map;
    const map = new Map(), members = G.members.filter(m => approvedStatus(m.status));
    const past = G.events.filter(e => e.type === 'raid' && e.signup && evEnd(e) < now).sort((a, b) => b.start - a.start);
    for (const e of past) {
      if (members.every(m => (map.get(m.uid) || { n: 0 }).n >= ATT_N)) break;
      const lu = lineup(e), where = new Map();
      for (const x of lu.raid) where.set(x.uid, x.pick === 'noshow' ? 'noshow' : 'raid');
      for (const b of lu.bench) where.set(b.x.uid, 'bench');
      for (const x of lu.tent) where.set(x.uid, 'tent');
      for (const a of lu.absent) where.set(a.x ? a.x.uid : a.m.uid, 'absent');
      const signed = e.raiders ? new Set(G.signups.filter(x => x.eid === e.id).map(x => x.uid)) : null;
      for (const m of members) {
        const w = where.get(m.uid);
        if (!w && e.start < msOf(isDiscordOnly(m) && m.at ? m.at : m.joinedAt)) continue; // before they joined (Discord-only: before an officer let them in)
        if (signed && !signed.has(m.uid) && !raiderMember(m)) continue; // a Raiders-only raid they couldn't see (away or not)
        if (signed && !signed.has(m.uid) && isDiscordOnly(m) && !(G.discord && G.discord.rchannel)) continue; // the bot didn't post it (no Raider channel): no button for them
        const t = map.get(m.uid) || { n: 0, raid: 0, bench: 0, noshow: 0, tent: 0, absent: 0, none: 0 };
        if (t.n >= ATT_N) continue;
        t.n++; t[w || 'none']++;
        map.set(m.uid, t);
      }
    }
    attMemo = { ev: G.events, su: G.signups, mem: G.members, away: G.away, cards: G.cards, min, map };
    return map;
  }
  function attTitle(t) {
    const bits = [[t.raid, 'in the raid'], [t.bench, 'on the bench'], [t.noshow, 'no-show'], [t.tent, 'tentative'], [t.absent, 'absent'], [t.none, 'no answer']];
    return `${t.n === 1 ? 'Last guild raid' : `Last ${t.n} guild raids`}: ${bits.filter(([n]) => n).map(([n, l]) => `${n} ${l}`).join(', ')}`;
  }
  function attChip(u) {
    const t = attendance().get(u);
    return t && t.n ? `<span class="att" title="${esc(attTitle(t))}">${t.raid + t.bench}/${t.n} raids</span>` : '';
  }

  // Events in the next two weeks that ask for sign-ups, are still open, and that you haven't answered (or are away for).
  function unansweredEvents() {
    if (!G.approved) return [];
    const now = Date.now(), soon = now + 14 * 864e5;
    return G.events.filter(e => e.signup && e.start > now && e.start < soon && suOpen(e) && !mySignup(e.id) && !awayOf(uid(), evDay(e)));
  }
  const evStyle = e => `--ev:${(EV_TYPES[e.type] || EV_TYPES.other).color}`;
  const evType = e => (EV_TYPES[e.type] || EV_TYPES.other).name;
  function myMark(e) {
    if (!e.signup || evEnd(e) < Date.now()) return '';
    const st = myState(e);
    if (!st) return suOpen(e) ? '<span class="me st-none" title="Not answered yet">•</span>' : '';
    return `<span class="me st-${st.k}" title="You: ${esc(st.label)}">${{ yes: '✓', late: '✓', maybe: '?', bench: '–', no: '✗' }[st.k]}</span>`;
  }

  function renderCalendar() {
    const now = new Date();
    const open = UI.ev && G.events.find(e => e.id === UI.ev);
    if (open && !(UI.edit && G.officer)) return `<div class="evpage">${renderEvent(open)}</div>`;
    const cal = UI.cal || monthOf(now.getTime());
    const first = new Date(cal.y, cal.m, 1);
    const lead = (first.getDay() + 6) % 7; // weeks start on Monday
    const weeks = Math.ceil((lead + new Date(cal.y, cal.m + 1, 0).getDate()) / 7);
    const todayK = ymd(now);
    const byDay = new Map();
    for (const e of [...G.events].sort((a, b) => a.start - b.start)) {
      const k = ymd(new Date(e.start));
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(e);
    }
    let cells = '';
    for (let i = 0; i < weeks * 7; i++) {
      const d = new Date(cal.y, cal.m, 1 - lead + i);
      const k = ymd(d);
      cells += `<div class="cday ${d.getMonth() !== cal.m ? 'out' : ''} ${k === todayK ? 'today' : ''}">
        <div class="cdhead"><span class="cdnum">${d.getDate()}</span>${G.officer && k >= todayK ? `<button class="cdadd" data-act="evnew" data-date="${k}" title="New event on ${esc(fmtDay(d))}" aria-label="New event on ${esc(fmtDay(d))}">＋</button>` : ''}</div>
        ${(byDay.get(k) || []).map(e => `<button class="evchip ${UI.ev === e.id ? 'sel' : ''} ${evEnd(e) < Date.now() ? 'done' : ''}" style="${evStyle(e)}" data-act="evopen" data-id="${esc(e.id)}" title="${esc(fmtTime(e.start))} ${esc(e.title)} (${esc(evType(e))}${e.raiders ? ', Raiders only' : ''})"><time>${esc(fmtTime(e.start))}</time>${e.raiders ? RAID_MARK : ''} <span>${esc(e.title)}</span>${myMark(e)}</button>`).join('')}
      </div>`;
    }
    const isNow = cal.y === now.getFullYear() && cal.m === now.getMonth();
    const month = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    // The month picker: a year you page through and its twelve months, each with how many events it has
    const py = UI.calPick;
    const perMonth = new Map();
    if (py != null) for (const e of G.events) { const d = new Date(e.start); if (d.getFullYear() === py) perMonth.set(d.getMonth(), (perMonth.get(d.getMonth()) || 0) + 1); }
    // Two views: the twelve months of one year, or twelve years to jump to (click the year to get there)
    const yearsFrom = UI.calYears;
    const perYear = new Map();
    if (yearsFrom != null) for (const e of G.events) { const y = new Date(e.start).getFullYear(); perYear.set(y, (perYear.get(y) || 0) + 1); }
    const badge = n => n ? `<i>${n}</i>` : '';
    const picker = py == null ? '' : yearsFrom != null ? `<div class="calpick" role="dialog" aria-label="Pick a year">
      <div class="cphead">
        <button class="btn dark sm" data-act="calyearsmove" data-d="-12" aria-label="Earlier years">‹</button>
        <b>${yearsFrom} – ${yearsFrom + 11}</b>
        <button class="btn dark sm" data-act="calyearsmove" data-d="12" aria-label="Later years">›</button>
      </div>
      <div class="cpgrid">${Array.from({ length: 12 }, (_, i) => {
        const y = yearsFrom + i, n = perYear.get(y) || 0, sel = y === py, here = y === now.getFullYear();
        return `<button class="cpm ${sel ? 'sel' : ''} ${here ? 'now' : ''}" data-act="calpickyear" data-y="${y}" aria-label="${y}${n ? `, ${plural(n, 'event')}` : ''}${here ? ', this year' : ''}" ${sel ? 'aria-current="true"' : ''}>${y}${badge(n)}</button>`;
      }).join('')}</div>
    </div>` : `<div class="calpick" role="dialog" aria-label="Pick a month">
      <div class="cphead">
        <button class="btn dark sm" data-act="calpicky" data-d="-1" aria-label="Previous year">‹</button>
        <button class="cpyear" data-act="calyears" title="Pick a year" aria-label="${py}: pick another year">${py} <span class="caret" aria-hidden="true">▾</span></button>
        <button class="btn dark sm" data-act="calpicky" data-d="1" aria-label="Next year">›</button>
      </div>
      <div class="cpgrid">${Array.from({ length: 12 }, (_, m) => {
        const d = new Date(py, m, 1), n = perMonth.get(m) || 0;
        const sel = py === cal.y && m === cal.m, here = py === now.getFullYear() && m === now.getMonth();
        return `<button class="cpm ${sel ? 'sel' : ''} ${here ? 'now' : ''}" data-act="calpickm" data-y="${py}" data-m="${m}" aria-label="${esc(d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }))}${n ? `, ${plural(n, 'event')}` : ''}${here ? ', this month' : ''}" ${sel ? 'aria-current="date"' : ''}>${esc(d.toLocaleDateString('en-GB', { month: 'long' }).slice(0, 3))}${badge(n)}</button>`;
      }).join('')}</div>
    </div>`;
    return `<div class="calwrap">
      <section class="frame cal">
        <div class="frame-title">Guild calendar<small>Times are in your own time zone</small></div>
        <div class="calbar">
          <button class="btn dark sm calnav" data-act="calmove" data-d="-1" aria-label="Previous month" title="Previous month (← key)">‹</button>
          <span class="calmwrap"><button class="calmonth" data-act="calpick" aria-haspopup="dialog" aria-expanded="${py != null}" title="Pick a month">${esc(month)} <span class="caret" aria-hidden="true">▾</span></button>${picker}</span>
          <button class="btn dark sm calnav" data-act="calmove" data-d="1" aria-label="Next month" title="Next month (→ key)">›</button>
          <span class="calbreak"></span>
          <button class="btn dark sm" data-act="caltoday" ${isNow ? 'disabled' : ''} title="Back to this month">Today</button>
          <span class="spacer"></span>
          ${G.officer ? '<button class="btn sm" data-act="evnew" aria-label="New event">＋ New<span class="wide-only"> event</span></button>' : ''}
        </div>
        <div class="calgrid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="cdow">${d}</div>`).join('')}${cells}</div>
        <div class="calkey">${Object.values(EV_TYPES).map(t => `<span style="--ev:${t.color}">${esc(t.name)}</span>`).join('')}</div>
      </section>
      <div class="calside">${UI.edit && G.officer ? renderEventForm() : rankNote() + renderUpcoming() + renderAway()}</div>
    </div>`;
  }

  // Members whose sign-in is from before Raiders-only events: a Raider sees them after signing in once more.
  function rankNote() {
    if (!rankUnknown()) return '';
    return `<section class="frame ranknote"><p>The calendar has events for ${esc(GAME_RANKS[RAIDER_RANK])}s now. Are you one in the game? Sign in again once, so BiSbound sees your rank.</p>
      <div class="row">${BNET_SIGNIN()}</div></section>`;
  }
  function renderUpcoming() {
    const up = G.events.filter(e => evEnd(e) > Date.now()).sort((a, b) => a.start - b.start).slice(0, 12);
    return `<section class="frame">
      <div class="frame-title">Coming up<small>${up.length ? 'Open an event to see who comes or to sign up' : 'Nothing planned yet'}</small></div>
      ${up.length ? up.map(e => {
        const st = e.signup ? myState(e) : null, op = suOpen(e);
        const d = new Date(e.start);
        return `<button class="evrow" style="${evStyle(e)}" data-act="evopen" data-id="${esc(e.id)}">
          <span class="evdate"><b>${d.getDate()}</b><small>${esc(d.toLocaleDateString('en-GB', { month: 'short' }))}</small></span>
          <span class="evmain"><b>${esc(e.title)}${e.raiders ? RAID_MARK : ''}</b><small>${esc(evType(e))} · ${esc(d.toLocaleDateString('en-GB', { weekday: 'short' }))} ${esc(fmtTime(e.start))}${e.start <= Date.now() ? ' · now' : ''}</small></span>
          ${e.signup ? `<span class="sustat st-${st ? st.k : op ? 'none' : 'closed'}">${st ? esc(st.label) : op ? 'Sign up' : 'Closed'}</span>` : '<span></span>'}
        </button>`;
      }).join('') : `<p class="empty-note">${G.officer ? 'Click ＋ on a day, or New event, to plan a raid or anything else.' : 'Your guild leader and officers add raids and other events here.'}</p>`}
    </section>`;
  }

  function renderEvent(e) {
    const lu = lineup(e);
    const mine = mySignup(e.id);
    const open = suOpen(e), closes = closesAt(e);
    const icon = x => `<img src="${ICON(specIcon(x.cls, x.spec), 'small')}" alt="" title="${esc(specLabel(x.cls, x.spec))}">`;
    // after a raid starts, officers can also mark a no-show: it counts against attendance
    const late = e.start <= Date.now() && e.type === 'raid';
    const pickSel = x => (G.officer && x.status !== 'no' ? `<select class="supick" data-supick="${esc(x.eid)}_${esc(x.uid)}" aria-label="Officers' pick for ${esc(x.char)}">
        ${[['', '—'], ['confirmed', 'Confirmed'], ['bench', 'Bench']].concat(late || x.pick === 'noshow' ? [['noshow', 'No-show']] : []).map(([v, l]) => `<option value="${v}" ${x.pick === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` : '');
    // compact (in the role columns): the player's name only shows when you point at the character
    const rdy = x => { const r = x.status !== 'no' && readiness(x); return r ? `<span class="rdy" title="${esc(rdyTitle(r))}">${r.pct}%</span>` : ''; };
    const row = (x, tag = '', compact = false) => `<div class="surow${x.uid === uid() ? ' mine' : ''}">
        <span class="sunum">${lu.order.get(x.uid) || ''}</span>${icon(x)}
        ${suName(x, compact && x.name !== x.char ? ` title="${esc(x.name)}"` : '')}${x.name !== x.char && !compact ? ` <small class="muted">${esc(x.name)}</small>` : ''}${rdy(x)}
        ${x.status === 'late' ? '<span class="chip">Late</span>' : ''}${x.pick === 'confirmed' ? '<span class="chip confirmed">Confirmed</span>' : ''}${x.pick === 'noshow' ? '<span class="chip noshow">No-show</span>' : ''}${tag}
        ${pickSel(x)}
        ${x.note ? `<small class="sunote">${esc(x.note)}</small>` : ''}
      </div>`;
    const why = { full: 'raid full', self: 'chose bench', officer: "officers' pick" };
    const awayTag = a => `<small class="why">away until ${esc(fmtYmd(a.to))}</small>`;
    const absentRow = a => (a.x ? row(a.x, a.away ? awayTag(a.away) : '')
      : `<div class="surow"><span class="sunum"></span><b>${esc(a.m.name)}</b>${awayTag(a.away)}${a.away.note ? `<small class="sunote">${esc(a.away.note)}</small>` : ''}</div>`);
    const group = (title, list, fn) => (list.length ? `<div class="sugroup"><h3 class="sub-h">${title} <small>${list.length}</small></h3><div class="sulist">${list.map(fn).join('')}</div></div>` : '');
    const pill = (label, n, cap) => `<span class="${cap && n >= cap ? 'ok' : ''}">${label} ${n}${cap ? `/${cap}` : ''}</span>`;
    // the raid by role, as the Discord post shows it: [name, icon, colour, players, spots]
    const isMelee = x => MELEE.has(`${x.cls}-${x.spec}`);
    const cols = [
      ['Tanks', 'ability_warrior_defensivestance', '#6ea8dc', lu.raid.filter(x => x.role === 'tank'), e.tanks],
      ['Healers', 'spell_holy_flashheal', '#6fcf7b', lu.raid.filter(x => x.role === 'healer'), e.healers],
      ['Melee', 'ability_meleedamage', '#e06b5c', lu.raid.filter(x => x.role !== 'tank' && x.role !== 'healer' && isMelee(x))],
      ['Ranged', 'spell_fire_flamebolt', '#c08be0', lu.raid.filter(x => x.role !== 'tank' && x.role !== 'healer' && !isMelee(x))],
    ];
    // your sign-up: one click on the character (and spec) you bring
    const opts = Object.values(L.chars).flatMap(c => [[c, false]].concat(c.spec2 ? [[c, true]] : []));
    const cur = mine && L.chars[mine.charId] ? `${mine.charId}|${mine.spec === L.chars[mine.charId].spec2 ? 1 : 0}` : `${rawC().id}|${offOn(rawC()) ? 1 : 0}`;
    const st = myState(e), num = mine && lu.order.get(uid()), myG = myGroup(e);
    const comp = compOf(e), groupsTab = canGroup(e) && (G.officer || comp.pub);
    const tabs = [['signups', 'Sign-ups']].concat(groupsTab ? [['groups', `Groups${G.officer && !comp.pub ? ' <small>draft</small>' : ''}`]] : [],
      e.signup && raidOf(e) ? [['loot', 'Soft reserve']] : [], e.signup && canGroup(e) ? [['ready', 'Readiness']] : []);
    const view = tabs.some(([k]) => k === UI.evView) ? UI.evView : 'signups';
    const youNote = !mine ? '' : st.k === 'bench' && SU_IN.includes(mine.status) && mine.pick !== 'bench' ? ' · the raid is full: you move up when someone drops out'
      : mine.pick === 'bench' ? ' · benched by an officer' : mine.pick === 'confirmed' ? ' · confirmed by an officer' : '';
    const form = !open ? '' : `
      <form class="suform" data-form="signup" data-keep="su:${esc(e.id)}" data-eid="${esc(e.id)}" data-cur="${esc(cur)}">
        <div class="suhead">${mine ? `You: <b>${esc(st.label)}</b>${mine.status !== 'no' ? ` as ${esc(mine.char)} · ${esc(specLabel(mine.cls, mine.spec))}${num ? ` · #${num}` : ''}${myG ? ` · <b>group ${myG}</b>` : ''}` : ''}${youNote}` : '<b>Sign up:</b> click the character you bring'}</div>
        <div class="suchars">${opts.map(([c, off]) => {
          const v = `${c.id}|${off ? 1 : 0}`, sp = off ? c.spec2 : c.spec, on = !!mine && mine.status !== 'no' && v === cur;
          return `<button type="button" class="suchar ${on ? 'on' : ''}" data-act="suchar" data-who="${esc(v)}" style="--cc:${classColor(c.cls)}" aria-pressed="${on}"><img src="${ICON(specIcon(c.cls, sp), 'small')}" alt=""><b>${esc(c.name)}</b><small>${esc(specLabel(c.cls, sp))}</small></button>`;
        }).join('')}</div>
        <div class="subtns">${['late', 'maybe', 'bench', 'no'].map(k => { const on = !!mine && mine.status === k; return `<button type="button" class="btn sm ${on ? 'on' : 'dark'}" data-act="sustatus" data-st="${k}" aria-pressed="${on}">${SU_STATUS[k]}</button>`; }).join('')}</div>
        <div class="sunoterow"><input type="text" name="note" maxlength="80" aria-label="Note" placeholder="Note, optional: e.g. 15 minutes late" value="${esc(mine ? mine.note : '')}">${mine ? '<button class="btn sm dark" type="submit">Save note</button>' : ''}</div>
      </form>`;
    const signupBlock = `
      <div class="evcounts">
        ${pill(e.type === 'raid' ? 'In the raid' : 'Coming', lu.raid.length, e.size)}
        ${lu.bench.length ? `<span>Bench ${lu.bench.length}</span>` : ''}${lu.tent.length ? `<span>Tentative ${lu.tent.length}</span>` : ''}${lu.absent.length ? `<span>Absent ${lu.absent.length}</span>` : ''}
      </div>
      <p class="suclose">${open ? `Sign-ups close <b>${esc(fmtDay(closes))} ${esc(fmtTime(closes))}</b> (${esc(closeLabel(Number(e.close) || 0))}).`
        : `Sign-ups closed ${esc(fmtDay(closes))} ${esc(fmtTime(closes))}.${!G.officer ? '' : late ? ' Pick No-show for anyone who didn\'t come: attendance counts the raid and the bench.' : ' Officers can still confirm and bench.'}`}</p>
      ${form}
      ${lu.raid.length ? `<div class="clscols roles${G.officer ? ' picks' : ''}">${cols.map(([name, ic, cc, l, cap]) => `<div class="clscol" style="--cc:${cc}">
          <div class="clshead"><img src="${ICON(ic, 'small')}" alt=""><b>${name}</b><small class="${cap && l.length >= cap ? 'ok' : ''}">${l.length}${cap ? `/${cap}` : ''}</small></div>
          ${l.length ? l.map(x => row(x, '', true)).join('') : '<p class="clsnone">\u2014</p>'}</div>`).join('')}</div>` : `<p class="fineprint">Nobody ${open ? 'has signed up yet' : 'signed up'}.</p>`}
      <div class="suextra">
        ${group('Bench', lu.bench, b => row(b.x, `<small class="why">${why[b.why]}</small>`))}
        ${group('Tentative', lu.tent, x => row(x))}
        ${group('Absent', lu.absent, absentRow)}
        ${lu.none.length && open ? `<div class="sugroup"><h3 class="sub-h">No answer yet <small>${lu.none.length}</small></h3><p class="noans">${lu.none.map(esc).join(', ')}</p></div>` : ''}
      </div>`;
    return `<section class="frame evd" style="${evStyle(e)}">
      <div class="frame-title">${esc(e.title)}${e.raiders ? ` <span class="chip grank" title="Only ${esc(GAME_RANKS[RAIDER_RANK])}s and higher in the game, and officers, see this event">Raiders only</span>` : ''}<small>${esc(evType(e))} · ${esc(fmtDay(e.start))} · ${esc(fmtTime(e.start))}–${esc(fmtTime(evEnd(e)))}</small></div>
      <div class="row evtools"><button class="btn dark sm" data-act="evclose">← Calendar</button>
        ${G.officer ? `<span class="spacer"></span><button class="btn dark sm" data-act="evedit" data-id="${esc(e.id)}">Edit</button><button class="btn dark sm" data-act="evdelete" data-id="${esc(e.id)}">Cancel event</button>` : ''}</div>
      ${e.notes ? `<p class="evnotes">${esc(e.notes)}</p>` : ''}
      ${e.signup && tabs.length > 1 ? `<nav class="evtabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${view === k}" class="${view === k ? 'on' : ''}" data-act="evview" data-v="${k}">${l}</button>`).join('')}</nav>` : ''}
      ${!e.signup ? '<p class="fineprint">No sign-ups for this event.</p>' : view === 'groups' ? renderGroups(e, lu, comp)
        : view === 'loot' ? renderLoot(e, lu) : view === 'ready' ? renderReady(e, lu) : signupBlock}
    </section>`;
  }

  // Loot for this raid: per boss, which of the players signed up need each drop (BiS upgrades, and wishlist items)
  // Everything the Soft reserve tab's reserves need: the reserves that count (by drop), yours, and the character you bring
  function srCtx(e, lu) {
    const srs = reservesIn(e, lu), srBy = new Map();
    for (const r of srs) for (const id of r.items) { if (!srBy.has(id)) srBy.set(id, []); srBy.get(id).push(r); }
    for (const v of srBy.values()) v.sort((a, b) => a.char.localeCompare(b.char));
    const su = mySignup(e.id), card = su && cardFor(su);
    const inIt = !!su && [...lu.raid, ...lu.bench.map(b => b.x)].some(x => x.uid === uid());
    const ids = l => new Set((l || []).map(Number).map(dropOf));
    const need = card ? new Set([...ids(card.needs), ...(card.spec2 ? ids(card.needs2) : [])]) : new Set(), wish = card ? ids(card.wish) : new Set();
    const max = srOf(e), open = suOpen(e);
    return { srs, srBy, hard: new Set(hrOf(e)), ch: su ? { cls: su.cls, spec: su.spec } : null, inIt, need, wish, max, open,
      mine: (srs.find(r => r.uid === uid()) || {}).items || [], can: open && inIt && max > 0 };
  }
  // A player's reserve, as a chip; officers can take it off
  const srChip = (r, id) => `<span class="who-chip sr${r.uid === uid() ? ' mine' : ''}" style="color:${classColor(r.cls)}" title="${esc(r.name)} reserved this">${esc(r.char)}${G.officer
    ? `<button type="button" class="srx" data-act="srdrop" data-sid="${esc(r.eid)}_${esc(r.uid)}" data-id="${id}" aria-label="Take ${esc(r.char)}'s reserve off" title="Take this reserve off">×</button>` : ''}</span>`;

  function renderLoot(e, lu) {
    const x = srCtx(e, lu);
    if (!x.max) return `<p class="fineprint">Soft reserves are off for this event.${G.officer ? ' Officers turn them on with Edit.' : ''}</p>${renderNeedList(e, lu, x)}`;
    const views = [['pick', x.open ? 'Reserve items' : 'Loot table'], ['all', `All reserves <small>${x.srs.length}</small>`], ['needs', 'Who needs what']];
    const v = views.some(([k]) => k === UI.lootView) ? UI.lootView : x.open ? 'pick' : 'all';
    return `${renderMyReserves(e, x)}
      <div class="srseg" role="tablist" aria-label="Soft reserve">${views.map(([k, l]) => `<button type="button" role="tab" class="${v === k ? 'on' : ''}" aria-selected="${v === k}" data-act="lootview" data-v="${k}">${l}</button>`).join('')}</div>
      ${v === 'pick' ? renderSrPicker(e, x) : v === 'all' ? renderAllReserves(e, lu, x) : renderNeedList(e, lu, x)}`;
  }

  // Your reserves: one slot each, filled or free
  function renderMyReserves(e, x) {
    const closes = closesAt(e), when = `${fmtDay(closes)} ${fmtTime(closes)}`;
    let body;
    if (x.inIt) {
      const slots = [];
      for (let i = 0; i < Math.max(x.max, x.mine.length); i++) {
        const id = x.mine[i];
        if (id == null) {
          slots.push(`<div class="srslot empty"><span class="srslot-n">${i + 1}</span>${x.open ? 'Free: click an item below' : 'Not used'}</div>`);
          continue;
        }
        const it = dropIt(id, x.ch && x.ch.cls), n = (x.srBy.get(id) || []).length;
        slots.push(`<div class="srslot">${slotIcon(it)}<div class="srslot-t">${itemLink(it)}<small>${esc(bossOfDrop(id))} · ${n > 1
          ? `<b class="srvs">${n - 1} other${n > 2 ? 's' : ''} reserved it too</b>` : 'nobody else yet'}</small></div>${x.open
          ? `<button type="button" class="srx big" data-act="srdel" data-eid="${esc(e.id)}" data-id="${id}" aria-label="Take ${esc(it.name)} off your reserves" title="Take it off">×</button>` : ''}</div>`);
      }
      body = `<div class="srslots">${slots.join('')}</div>`;
    } else {
      body = `<p class="srwhy">${x.open ? 'Sign up as Coming, Late or Bench to reserve. <button type="button" class="linkbtn" data-act="evview" data-v="signups">Go to Sign-ups</button>'
        : 'Only players in the raid or on the bench could reserve.'}</p>`;
    }
    const hard = [...x.hard];
    return `<div class="srbox">
      <div class="srhead"><b>Your soft reserves</b><span class="srcount">${x.inIt ? `${x.mine.length} of ${x.max}` : `${x.max} per player`}</span>
        <small>${x.open ? `Open until ${esc(when)}, when sign-ups close` : `Locked since ${esc(when)}, when sign-ups closed`}</small></div>
      ${body}
      ${hard.length ? `<div class="srhard"><span class="srlab">Hard reserves</span>${hard.map(id => {
        const it = dropIt(id, x.ch && x.ch.cls);
        return `<span class="srit"><img src="${ICON(iconOf(it), 'small')}" alt="">${itemLink(it)}${G.officer
          ? `<button type="button" class="srx" data-act="hrtoggle" data-eid="${esc(e.id)}" data-id="${id}" aria-label="Free ${esc(it.name)} for soft reserves" title="Free it for soft reserves">×</button>` : ''}</span>`;
      }).join('')}<small>The officers decide who gets these: nobody can reserve them.</small></div>` : ''}
      <p class="fineprint">When an item you reserved drops, everyone who reserved it rolls for it in the game.</p>
    </div>`;
  }

  // The raid's loot as cards, boss by boss: click one to reserve it. Filters: your upgrades, what your class can use, or
  // everything; a slot; and a search (it filters as you type, without drawing the page again).
  const SR_SLOTS = [['', 'Every slot'], ['1', 'Head'], ['2', 'Neck'], ['3', 'Shoulders'], ['4', 'Back'], ['5', 'Chest'], ['6', 'Wrist'], ['7', 'Hands'],
    ['8', 'Waist'], ['9', 'Legs'], ['10', 'Feet'], ['11', 'Rings'], ['12', 'Trinkets'], ['13', 'Weapons'], ['14', 'Ranged & relics']];
  function renderSrPicker(e, x) {
    const drops = lootOf(e), ch = x.ch, raid = (lootRaidOf(e) || {}).name || 'the raid';
    const usable = d => !!ch && (d.pieces ? d.pieces.some(p => canUse(p, ch)) : canUse(d.l, ch));
    const scopes = (ch ? [['up', 'Your upgrades', d => x.need.has(d.id) || x.wish.has(d.id)], ['cls', `Usable by your ${(CLASSES[ch.cls] || {}).name || 'class'}`, usable]] : [])
      .concat([['all', 'Everything', () => true]]);
    const scope = scopes.find(([k]) => k === UI.srScope) || (ch && drops.some(scopes[0][2]) ? scopes[0] : null) || scopes.find(([k]) => k === 'cls') || scopes[scopes.length - 1];
    const inScope = drops.filter(scope[2]);
    const slots = SR_SLOTS.filter(([k]) => !k || inScope.some(d => String(d.t) === k));
    const slot = slots.some(([k]) => k === UI.srSlot) ? UI.srSlot : '';
    const shown = inScope.filter(d => !slot || String(d.t) === slot);
    const q = (UI.srq || '').trim().toLowerCase();
    const text = d => {
      const it = dropIt(d.id, ch && ch.cls);
      return [it.name, it.token, d.b, d.pieces ? d.pieces.map(p => p.n).join(' ') : '', d.pieces ? dropType(d) : lootType(d.l)].join(' ').toLowerCase();
    };
    const bosses = new Map(drops.map(d => [d.b, []])); // the bosses in the loot table's order, whatever the filters
    for (const d of shown) bosses.get(d.b).push(d);
    for (const [b, ds] of bosses) if (!ds.length) bosses.delete(b);
    const rank = d => (x.mine.includes(d.id) ? 0 : x.need.has(d.id) || x.wish.has(d.id) ? 1 : 2);
    let any = false;
    const groups = [...bosses].map(([b, ds]) => {
      const cards = ds.sort((a, c) => rank(a) - rank(c) || a.t - c.t || dropName(a.id).localeCompare(dropName(c.id))).map(d => {
        const s = text(d), hit = !q || s.includes(q);
        return [hit, srCard(e, x, d, s, !hit)];
      });
      const n = cards.filter(([hit]) => hit).length;
      any = any || n > 0;
      return `<section class="srboss"${n ? '' : ' hidden'}><h4>${esc(b)} <small>${ds.length} item${ds.length === 1 ? '' : 's'}</small></h4><div class="srgrid">${cards.map(([, h]) => h).join('')}</div></section>`;
    });
    const left = x.max - x.mine.length;
    const hint = x.can ? (left > 0 ? `Click an item to reserve it: ${left} of ${x.max} left.` : x.max === 1 ? 'Click another item to swap your reserve for it.'
      : `You've used all ${x.max}. Take one off above to pick another.`)
      : !x.open ? 'Reserves are locked. The cards show who reserved what.' : G.officer ? 'Officers: HR on a card hard-reserves it.' : '';
    return `<div class="srpicker${x.can && left <= 0 && x.max > 1 ? ' full' : ''}">
      <div class="srfilters">
        <form class="srfind" data-form="srfind" data-keep="srfind" role="search"><input type="search" name="q" data-srsearch value="${esc(UI.srq || '')}" placeholder="Search ${esc(raid)}'s loot" aria-label="Search the loot" autocomplete="off"></form>
        <div class="srchips" role="group" aria-label="Show">${scopes.map(([k, l, f]) => `<button type="button" class="srchip${k === scope[0] ? ' on' : ''}" aria-pressed="${k === scope[0]}" data-act="srscope" data-v="${k}">${esc(l)} <small>${drops.filter(f).length}</small></button>`).join('')}</div>
        <div class="srchips slots" role="group" aria-label="Slot">${slots.map(([k, l]) => `<button type="button" class="srchip${k === slot ? ' on' : ''}" aria-pressed="${k === slot}" data-act="srslot" data-v="${k}">${esc(l)}</button>`).join('')}</div>
      </div>
      ${hint ? `<p class="srhint">${hint}</p>` : ''}
      ${groups.join('')}
      <p class="empty-note srnone"${any ? ' hidden' : ''}>No items match${scope[0] === 'up' && !inScope.length ? `: none of ${esc(raid)}'s drops is on your BiS list or wishlist yet. Try Usable or Everything` : ''}.</p>
    </div>`;
  }
  function srCard(e, x, d, search, hidden) {
    const it = dropIt(d.id, x.ch && x.ch.cls), rs = x.srBy.get(d.id) || [];
    const on = x.mine.includes(d.id), hard = x.hard.has(d.id), room = x.mine.length < x.max || x.max === 1;
    const act = x.can && !hard; // when you're full, a click says so
    const state = hard ? '<span class="srstate hr">Hard reserve</span>' : !x.can ? '' : on ? '<span class="srstate on">✓ Reserved</span>'
      : room ? `<span class="srstate add">${x.mine.length >= x.max ? 'Swap' : '+ Reserve'}</span>` : '';
    const type = it.piece ? lootType(it.piece) : d.pieces ? dropType(d) : lootType(d.l);
    const tags = (x.need.has(d.id) ? '<span class="srtag up">▲ Upgrade</span>' : '') + (x.wish.has(d.id) ? '<span class="srtag up">★ Wishlist</span>' : '')
      + (rs.length ? `<span class="srtag n" title="Reserved by ${esc(rs.map(r => r.char).join(', '))}">${rs.length} reserved: ${rs.slice(0, 3).map(r => `<b style="color:${classColor(r.cls)}">${esc(r.char)}</b>`).join(', ')}${rs.length > 3 ? ` +${rs.length - 3}` : ''}</span>` : '');
    return `<div class="srcard${on ? ' on' : ''}${hard ? ' hr' : ''}${act ? '' : ' still'}"${act ? ` role="button" tabindex="0" aria-pressed="${on}" data-act="srtoggle" data-eid="${esc(e.id)}" data-id="${d.id}" title="${on ? 'Click to take it off your reserves' : room ? 'Click to reserve it' : `You've used all ${x.max} reserves: take one off first`}"` : ''} data-s="${esc(search)}"${hidden ? ' hidden' : ''}>
        ${slotIcon(it)}
        <div class="srcard-t">${itemLink(it)}<small>${esc(type)}</small>${it.piece ? `<small class="srtok">Drops as ${esc(it.token)}</small>` : ''}${tags ? `<div class="srtags">${tags}</div>` : ''}</div>
        <div class="srcard-r">${state}${G.officer ? `<button type="button" class="hrbtn" data-act="hrtoggle" data-eid="${esc(e.id)}" data-id="${d.id}" title="${hard ? 'Free it for soft reserves' : 'Hard-reserve it: the officers decide who gets it, and nobody can soft-reserve it'}">${hard ? 'Free' : 'HR'}</button>` : ''}</div>
      </div>`;
  }
  // The picker's search, as you type: no new page, so the field keeps the caret
  function srFilter() {
    const box = app.querySelector('.srpicker');
    if (!box) return;
    const q = (UI.srq || '').trim().toLowerCase();
    let any = false;
    for (const sec of box.querySelectorAll('.srboss')) {
      let n = 0;
      for (const c of sec.querySelectorAll('.srcard')) { const hit = !q || (c.dataset.s || '').includes(q); c.hidden = !hit; n += hit ? 1 : 0; }
      sec.hidden = !n;
      any = any || n > 0;
    }
    const none = box.querySelector('.srnone');
    if (none) none.hidden = any;
  }

  // Gargul, the in-game loot addon, imports soft reserves as softres.it's "Gargul Export": JSON, zlib-compressed, then
  // base64 (Gargul's SoftRes:importGargulData). BiSbound gives the same. The zlib stream holds the JSON in stored
  // (uncompressed) blocks: every zlib reader takes those, Gargul's LibDeflate too, and it needs no library here.
  function zlibStored(bytes) {
    const out = [0x78, 0x01]; // deflate, 32K window; 0x7801 is a multiple of 31, as zlib's header check wants
    let a = 1, b = 0; // Adler-32
    for (const c of bytes) { a = (a + c) % 65521; b = (b + a) % 65521; }
    for (let i = 0; i < bytes.length || i === 0; i += 65535) {
      const n = Math.min(65535, bytes.length - i);
      out.push(i + 65535 >= bytes.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255); // last block?, LEN, NLEN
      for (let j = 0; j < n; j++) out.push(bytes[i + j]);
    }
    out.push((b >> 8) & 255, b & 255, (a >> 8) & 255, a & 255);
    return out;
  }
  // The event's reserves for Gargul: each player's character, class and reserved drops (a token's id for a tier piece,
  // the item Gargul sees drop), and the hard reserves. The link Gargul posts in the raid chat (/gl sr, Post link) opens
  // the event here.
  function gargulExport(e, x) {
    const data = {
      metadata: {
        id: `bisbound-${e.id}`, url: `${location.origin}/#guild/calendar/${encodeURIComponent(e.id)}`, hidden: false, discordUrl: '',
        createdAt: Math.floor((e.at || Date.now()) / 1000), updatedAt: Math.floor(Date.now() / 1000), raidStartsAt: Math.floor(e.start / 1000),
      },
      softreserves: x.srs.map(r => ({ name: r.char, class: r.cls, note: '', plusOnes: 0, items: r.items.map(id => ({ id })) })),
      hardreserves: [...x.hard].map(id => ({ id, for: '', note: '' })),
    };
    let bin = '';
    for (const c of zlibStored(new TextEncoder().encode(JSON.stringify(data)))) bin += String.fromCharCode(c);
    return btoa(bin);
  }
  function renderGargul(e, x) {
    const closes = closesAt(e);
    return `<div class="srgargul">
      <div class="srgargul-h"><b>Gargul</b><button type="button" class="btn sm" data-act="gargul" data-for="gargul-${esc(e.id)}">Copy for Gargul</button></div>
      <p class="fineprint">Load these reserves into the Gargul addon: copy them, then in the game type <code>/gl sr</code>, paste them in the box (Ctrl+V) and click Import.
        ${x.open ? `<b>Reserves can still change until ${esc(fmtDay(closes))} ${esc(fmtTime(closes))}</b>, when sign-ups close: copy them after that, or import again.` : 'Sign-ups are closed, so these are final.'}
        Gargul matches players by character name.</p>
      <textarea id="gargul-${esc(e.id)}" class="gargulbox" rows="2" readonly aria-label="Soft reserves for Gargul">${esc(gargulExport(e, x))}</textarea>
    </div>`;
  }

  // Every reserve: by boss and drop (who rolls for what when it drops), and by player
  function renderAllReserves(e, lu, x) {
    const ins = [...lu.raid, ...lu.bench.map(b => b.x)];
    if (!x.srs.length) return `<p class="empty-note">Nobody reserved anything yet.${x.open ? ' Reserves show up here as players pick them.' : ''}</p>${x.hard.size ? renderGargul(e, x) : ''}`;
    const order = lootOf(e).map(d => d.b).filter((b, i, a) => a.indexOf(b) === i);
    const byBoss = new Map();
    for (const [id, rs] of x.srBy) { const b = bossOfDrop(id); if (!byBoss.has(b)) byBoss.set(b, []); byBoss.get(b).push([id, rs]); }
    const bosses = [...byBoss].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    const can = ins.filter(s => !discordUid(s.uid)); // a Discord-only player can't reserve (no sign-in on BiSbound)
    const without = can.filter(s => !x.srs.some(r => r.uid === s.uid));
    return `${renderGargul(e, x)}
      <h3 class="sub-h">By boss <small>${x.srBy.size} item${x.srBy.size === 1 ? '' : 's'} reserved</small></h3>
      <div class="lootlist">${bosses.map(([b, list]) => `<div class="lboss"><div class="boss srbossname">${esc(b)}</div>${list
        .sort((p, q) => q[1].length - p[1].length || dropName(p[0]).localeCompare(dropName(q[0])))
        .map(([id, rs]) => { const it = dropIt(id); return `<div class="prow gneed">${slotIcon(it)}<div>${itemLink(it)}${x.hard.has(id) ? ' <span class="chip hr">Hard reserve</span>' : ''}<div class="whos srs">${rs.map(r => srChip(r, id)).join(' ')}</div></div><span class="count" title="${rs.length} roll for it">${rs.length > 1 ? rs.length : ''}</span></div>`; }).join('')}</div>`).join('')}</div>
      <h3 class="sub-h">By player <small>${x.srs.length} of ${can.length} reserved</small></h3>
      <div class="srplayers">${[...x.srs].sort((a, b) => a.char.localeCompare(b.char)).map(r => `<div class="srp${r.uid === uid() ? ' mine' : ''}"><b style="color:${classColor(r.cls)}">${esc(r.char)}</b>${r.items.map(id => {
        const it = dropIt(id, r.cls);
        return `<span class="srit"><img src="${ICON(iconOf(it), 'small')}" alt="">${itemLink(it)}</span>`;
      }).join('')}</div>`).join('')}</div>
      ${without.length ? `<p class="fineprint">Didn't reserve${x.open ? ' yet' : ''}: ${without.map(s => `<span style="color:${classColor(s.cls)}">${esc(s.char)}</span>`).join(', ')}</p>` : ''}`;
  }

  // Who needs what: per boss, the drops the players signed up need (BiS upgrades, wishlists), with their reserves. A tier
  // piece counts as its token, which is what drops.
  function renderNeedList(e, lu, x) {
    const key = 'z' + raidOf(e).zone, inst = instOf(key);
    const who = [...lu.raid.map(y => [y, '']), ...lu.bench.map(b => [b.x, 'bench']), ...lu.tent.map(y => [y, 'tentative'])];
    const bosses = new Map(), placed = new Map(); // boss -> drop -> [who]; drop -> the boss it's listed under
    const at = (bk, id) => {
      if (!bosses.has(bk)) bosses.set(bk, new Map());
      const items = bosses.get(bk);
      if (!items.has(id)) items.set(id, []);
      return items.get(id);
    };
    for (const [y, where] of who) {
      const card = cardFor(y);
      if (!card) continue;
      const wishes = new Set((card.wish || []).map(Number)), main = new Set((card.needs || []).map(Number));
      const offNeeds = new Set(card.spec2 ? (card.needs2 || []).map(Number) : []);
      for (const id of new Set([...main, ...wishes, ...offNeeds])) {
        const os = !main.has(id) && offNeeds.has(id);
        const src = os ? srcFor(card, id, card.spec2) : srcFor(card, id);
        if (!src || instKeyOfSrc(src) !== key) continue;
        const did = dropOf(id);
        if (!placed.has(did)) placed.set(did, bossKeyOf({ src }));
        const ws = at(placed.get(did), did);
        if (!ws.some(w => w.card === card)) ws.push({ card, wish: wishes.has(id), os, where });
      }
    }
    // reserved and hard-reserved drops show too, also when they're on nobody's list
    for (const id of new Set([...x.srBy.keys(), ...x.hard])) { if (!placed.has(id)) placed.set(id, lootBoss(id, key)); at(placed.get(id), id); }
    const inRaid = ws => ws.filter(w => !w.where).length;
    const nSr = id => (x.srBy.get(id) || []).length;
    const chip = w => whoChip(w).replace('class="who-chip ', `class="who-chip ${w.where ? 'out' : ''} `).replace('title="', `title="${w.where ? esc(upFirst(w.where)) + ' · ' : ''}`);
    const order = [...bosses.keys()].sort((a, b) => (a === '') - (b === '') || bosses.get(b).size - bosses.get(a).size);
    return `<p class="fineprint">What the players signed up need from ${esc(inst.name)}: upgrades on their BiS list, and ★ wishlist items. <span class="os-key">OS</span> = off spec. Faded: on the bench or tentative. The number is how many in the raid want it. <span class="srlab">SR</span> who soft-reserved it. A tier piece shows as the token it drops as.</p>
      ${order.length ? `<div class="lootlist">${order.map(bk => `<div class="lboss">${bk ? `<div class="boss">${bossHead(bk)}</div>` : ''}${[...bosses.get(bk).entries()]
        .sort((a, b) => nSr(b[0]) - nSr(a[0]) || inRaid(b[1]) - inRaid(a[1]) || b[1].length - a[1].length)
        .map(([id, ws]) => {
          const it = dropIt(id), rs = x.srBy.get(id) || [];
          ws.sort((a, b) => !!a.where - !!b.where || a.os - b.os || b.wish - a.wish || a.card.name.localeCompare(b.card.name));
          return `<div class="prow gneed">${slotIcon(it)}<div>${itemLink(it)}${x.hard.has(id) ? ' <span class="chip hr">Hard reserve</span>' : ''}${ws.length ? `<div class="whos">${ws.map(chip).join(' ')}</div>` : ''}${rs.length
            ? `<div class="whos srs"><span class="srlab">SR</span>${rs.map(r => srChip(r, id)).join(' ')}</div>` : ''}</div><span class="count">${inRaid(ws) || ''}</span></div>`;
        }).join('')}</div>`).join('')}</div>`
      : `<p class="empty-note">Nobody signed up needs or reserved anything from ${esc(inst.name)} yet. Drops show up here once they're on someone's BiS list or wishlist, or reserved.</p>`}`;
  }

  // a sign-up's character name, a link to its page when its player shares it with the guild
  function suName(x, attrs = '') {
    const card = cardFor(x), b = `<b style="color:${classColor(x.cls)}"${attrs}>${esc(x.char)}</b>`;
    return card ? `<a class="wholink" href="${whoHref(card)}" data-act="who" data-id="${esc(cardIdOf(card))}" data-from="${esc(x.eid || '')}">${b}</a>` : b;
  }
  function renderReady(e, lu) {
    const att = attendance();
    const cell = (p, label) => `<span class="rdc${p && p[1] && p[0] >= p[1] ? ' ok' : ''}" title="${label}">${fracTxt(p)}</span>`;
    const row = (x, tag) => {
      const r = readiness(x), t = att.get(x.uid);
      return `<div class="rdrow${x.uid === uid() ? ' mine' : ''}">
        <span class="rdwho"><img src="${ICON(specIcon(x.cls, x.spec), 'small')}" alt="">${suName(x, ` title="${esc(x.name)} · ${esc(specLabel(x.cls, x.spec))}"`)}${tag ? `<small class="why">${tag}</small>` : ''}</span>
        ${r ? `<span class="xp mini" title="${esc(rdyTitle(r))}"><span class="fill" style="width:${r.pct}%"></span><span class="txt">${r.pct}%</span></span>` : `<span class="rdc"${discordUid(x.uid) ? ' title="Signs up through Discord, without BiSbound: no gear shared"' : ''}>\u2014</span>`}
        ${cell(r && r.ench, !r ? 'Enchants' : r.ench && !r.ench[1] ? 'Enchants: Battle.net hasn&#39;t synced this gear, and the guide lists none' : `Enchants: ${enchHow(r)}`)}${cell(r && r.cl, r && r.cl && !r.cl[1] ? 'Raid checklist: empty' : 'Raid checklist')}
        <span class="rdc" title="${t && t.n ? esc(attTitle(t)) : 'No guild raids yet'}">${t && t.n ? `${t.raid + t.bench}/${t.n}` : '\u2014'}</span>
      </div>`;
    };
    const head = '<div class="rdrow rdhead"><span>Player</span><span>BiS</span><span>Enchants</span><span>Checklist</span><span>Raids</span></div>';
    const rs = lu.raid.map(readiness).filter(Boolean), n = lu.raid.length;
    const nGear = lu.raid.filter(x => !discordUid(x.uid)).length; // a Discord-only player shares no gear or checklist
    const done = k => rs.filter(r => r[k] && r[k][1] && r[k][0] >= r[k][1]).length;
    const others = [...lu.bench.map(b => [b.x, 'bench']), ...lu.tent.map(x => [x, 'tentative'])];
    return `${n ? `<div class="evcounts"><span>Average BiS ${rs.length ? Math.round(rs.reduce((a, r) => a + r.pct, 0) / rs.length) : 0}%</span>
        ${nGear ? `<span class="${done('ench') === nGear ? 'ok' : ''}">All enchants ${done('ench')}/${nGear}</span><span class="${done('cl') === nGear ? 'ok' : ''}">Checklist done ${done('cl')}/${nGear}</span>` : ''}${n > nGear ? `<span>${n - nGear} through Discord (no gear shared)</span>` : ''}</div>` : ''}
      <p class="fineprint">Enchants: enchanted back, chest, wrists, hands, feet and weapon, as Battle.net last saw the gear (or the guide's enchants ticked on Raid Prep). Checklist: the raid night checklist on Raid Prep. Raids: of their last ${ATT_N} guild raids, how many they came to (the bench counts). \u2014: not shared yet.</p>
      ${n ? `<div class="rdtable">${head}${lu.raid.map(x => row(x, '')).join('')}</div>` : `<p class="fineprint">Nobody ${suOpen(e) ? 'has signed up yet' : 'signed up'}.</p>`}
      ${others.length ? `<h3 class="sub-h">Bench and tentative <small>${others.length}</small></h3><div class="rdtable">${head}${others.map(([x, t]) => row(x, t)).join('')}</div>` : ''}`;
  }

  // Raid groups: officers drag players into groups (or click a player, then a spot), members see them once published
  function renderGroups(e, lu, comp) {
    const off = G.officer;
    const byUid = new Map(signupsOf(e.id).map(x => [x.uid, x]));
    const inRaid = new Set(lu.raid.map(x => x.uid));
    const placed = Object.entries(comp.groups).filter(([u]) => byUid.has(u));
    const n = Math.max(groupCount(e, lu), ...placed.map(([, g]) => g));
    const num = x => lu.order.get(x.uid) || 99;
    const inGroup = g => placed.filter(([, k]) => k === g).map(([u]) => byUid.get(u)).sort((a, b) => (a.role === 'tank' ? 0 : 1) - (b.role === 'tank' ? 0 : 1) || num(a) - num(b));
    const away = x => (inRaid.has(x.uid) ? '' : x.status === 'no' ? 'Absent' : x.status === 'maybe' ? 'Tentative' : 'Bench');
    const sel = off && UI.gsel && byUid.has(UI.gsel) ? UI.gsel : null;
    const chip = x => {
      const a = away(x), tag = off ? 'button' : 'div';
      return `<${tag} ${off ? 'type="button" draggable="true" data-act="gpick" ' : ''}data-uid="${esc(x.uid)}" class="gpl${sel === x.uid ? ' sel' : ''}${x.uid === uid() ? ' mine' : ''}${a ? ' stale' : ''}" style="--cc:${classColor(x.cls)}" title="${esc(x.name)} · ${esc(specLabel(x.cls, x.spec))}${a ? ` · ${a}` : ''}">
        <img src="${ICON(specIcon(x.cls, x.spec), 'small')}" alt=""><b>${esc(x.char)}</b>${a ? `<small class="warn">${a}</small>` : x.status === 'late' ? '<small>Late</small>' : x.role === 'tank' ? '<small>Tank</small>' : x.role === 'healer' ? '<small>Healer</small>' : ''}</${tag}>`;
    };
    const boxes = Array.from({ length: n }, (_, i) => {
      const g = i + 1, list = inGroup(g), live = list.filter(x => inRaid.has(x.uid));
      const buffs = PARTY_BUFFS.filter(b => live.some(b.has));
      const empty = Math.max(0, 5 - list.length);
      return `<div class="gbox${list.some(x => x.uid === uid()) ? ' mine' : ''}" data-g="${g}">
        <div class="ghead"><b>Group ${g}</b><small>${list.length}/5</small></div>
        ${list.map(chip).join('')}
        ${Array.from({ length: empty }, () => (off ? `<button type="button" class="gempty" data-act="gslot" data-g="${g}">${sel ? 'Place here' : 'Empty'}</button>` : '<div class="gempty">Empty</div>')).join('')}
        ${buffs.length ? `<div class="gbuffs"><span>Party buffs</span>${buffs.map(b => `<a href="${WOWHEAD}/spell=${b.spell}" target="_blank" rel="noopener" draggable="false" aria-label="${esc(b.name)}"><img src="${ICON(b.icon, 'small')}" alt=""></a>`).join('')}</div>` : ''}
      </div>`;
    }).join('');
    if (!off) {
      return `<p class="fineprint">The groups your officers made for this raid.${myGroup(e) ? ` You're in <b>group ${myGroup(e)}</b>.` : ''} Party buffs only reach the players in that group: hover an icon for what it does.</p>
        <div class="ggrid">${boxes}</div>`;
    }
    const free = lu.raid.filter(x => !comp.groups[x.uid]);
    const spare = lu.bench.map(b => b.x).concat(lu.tent).filter(x => !comp.groups[x.uid]);
    return `<div class="gbar">
        <button type="button" class="btn sm dark" data-act="gclearall" ${placed.length ? '' : 'disabled'}>Clear groups</button>
        <span class="spacer"></span>
        <span class="gpubstate">${comp.pub ? 'Members see these groups' : 'Draft: members don&#39;t see these yet'}</span>
        <button type="button" class="btn sm ${comp.pub ? 'dark' : ''}" data-act="gpub">${comp.pub ? 'Hide from members' : 'Publish to members'}</button>
      </div>
      <p class="fineprint">${sel ? `Now click an empty spot, or another player to swap the two${comp.groups[sel] ? ', or Take out of the group' : ''}. Click the same player again to cancel.`
        : 'Drag players into a group, or click a player and then a spot. Click two players to swap them. Party buffs only reach the players in that group: hover an icon for what it does.'}</p>
      <div class="gwrap${sel ? ' picking' : ''}">
        <div class="gpool" data-g="0">
          <div class="ghead"><b>Not in a group</b><small>${free.length}</small></div>
          <div class="gpoolist">${free.length ? free.map(chip).join('') : '<span class="gnone">Everyone in the raid has a group.</span>'}</div>
          ${spare.length ? `<div class="ghead sub"><b>Bench and tentative</b><small>${spare.length}</small></div><div class="gpoolist">${spare.map(chip).join('')}</div>` : ''}
          ${sel && comp.groups[sel] ? '<button type="button" class="btn sm dark" data-act="gslot" data-g="0">Take out of the group</button>' : ''}
        </div>
        <div class="ggrid">${boxes}</div>
      </div>`;
  }

  // Who's away in the next 30 days, and your own absences
  function renderAway() {
    if (!G.approved || !G.me) return '';
    const today = ymd(new Date()), until = ymd(new Date(Date.now() + 30 * 864e5));
    const mine = awayList(uid()).filter(r => r.to >= today);
    const others = G.members.filter(m => approvedStatus(m.status) && m.uid !== uid())
      .flatMap(m => awayList(m.uid).filter(r => r.to >= today && r.from <= until).map(r => ({ m, r })))
      .sort((a, b) => a.r.from.localeCompare(b.r.from) || a.m.name.localeCompare(b.m.name));
    const line = (name, r, del) => `<div class="awrow">${name ? `<b>${esc(name)}</b>` : ''}<span>${esc(fmtRange(r))}${r.from <= today ? ' · now' : ''}</span>${r.note ? `<small>${esc(r.note)}</small>` : ''}${del ? `<button type="button" class="linkbtn" data-act="awaydel" data-from="${r.from}" data-to="${r.to}" aria-label="Remove away ${esc(fmtRange(r))}">Remove</button>` : ''}</div>`;
    return `<section class="frame awayf">
      <div class="frame-title">Away<small>You show as Absent on events while you're away</small></div>
      ${others.length ? `<div class="awlist">${others.map(({ m, r }) => line(m.name, r, false)).join('')}</div>` : '<p class="fineprint">Nobody else is away in the next 30 days.</p>'}
      <h3 class="sub-h">You</h3>
      ${mine.length ? `<div class="awlist">${mine.map(r => line('', r, true)).join('')}</div>` : ''}
      <form class="awform" data-form="away" data-keep="away">
        <label>From<input type="date" name="from" required min="${today}" value="${today}"></label>
        <label>Until<input type="date" name="to" required min="${today}"></label>
        <label class="full">Note<input type="text" name="note" maxlength="60" placeholder="Optional, e.g. on holiday"></label>
        <div class="full"><button class="btn sm" type="submit">Add</button></div>
      </form>
    </section>`;
  }

  // Title suggestions follow the type: raids for a raid, dungeons for a dungeon, nothing for the other types.
  function evPlaces(type) {
    const names = type === 'raid' ? RAIDS.map(r => r.name)
      : type === 'dungeon' ? Object.values(INSTANCES).filter(i => i.kind === 'dungeon').map(i => i.name) : [];
    return names.map(n => `<option value="${esc(n)}">`).join('');
  }
  const EV_HINTS = { raid: RAIDS[0].name, dungeon: 'Stratholme', pvp: 'Battleground night', boss: 'World boss hunt', meeting: 'Officer meeting', other: 'Fishing trip' };
  const evHint = type => `e.g. ${EV_HINTS[type] || EV_HINTS.other}`;
  function evTypeChanged(f) {
    const list = f.querySelector('datalist'); if (list) list.innerHTML = evPlaces(f.elements.type.value);
    f.elements.title.placeholder = evHint(f.elements.type.value);
  }
  // A raid's title fills in its group size, unless you picked a size yourself
  function evTitleChanged(f) {
    const r = RAIDS.find(x => x.name.toLowerCase() === f.elements.title.value.trim().toLowerCase()), s = f.elements.size;
    if (r && (s.value === '0' || s.dataset.auto) && [...s.options].some(o => o.value === String(r.size))) { s.value = String(r.size); s.dataset.auto = '1'; }
  }

  function renderEventForm() {
    const ed = UI.edit;
    const e = ed.id ? G.events.find(x => x.id === ed.id) : null;
    const v = e ? { ...e, date: ymd(new Date(e.start)), time: fmtTime(e.start) }
      : { type: 'raid', title: '', date: ed.date, time: '20:00', dur: 180, notes: '', signup: true, raiders: false, size: 0, tanks: 0, healers: 0, close: 0, sr: 2 };
    const durs = [60, 90, 120, 150, 180, 210, 240, 300, 360];
    if (!durs.includes(v.dur)) durs.push(v.dur);
    const sizes = [0, 5, 10, 20, 25, 40];
    if (!sizes.includes(v.size)) sizes.push(v.size);
    return `<section class="frame">
      <div class="frame-title">${e ? 'Edit event' : 'New event'}<small>Times are in your own time zone</small></div>
      <form class="addform evform" data-form="event" data-keep="ev:${ed.n}">
        <label>Type<select name="type">${Object.entries(EV_TYPES).map(([k, t]) => `<option value="${k}" ${v.type === k ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
        <label>Title<input type="text" name="title" required maxlength="60" list="evPlaces" placeholder="${esc(evHint(v.type))}" value="${esc(v.title)}"></label>
        <datalist id="evPlaces">${evPlaces(v.type)}</datalist>
        <label>Date<input type="date" name="date" required value="${esc(v.date)}"></label>
        <label>Start<input type="time" name="time" required value="${esc(v.time)}"></label>
        <label>Length<select name="dur">${durs.map(m => `<option value="${m}" ${v.dur === m ? 'selected' : ''}>${m % 60 ? (m / 60).toFixed(1) : m / 60} hours</option>`).join('')}</select></label>
        ${e ? '<span></span>' : `<label>Repeat<select name="repeat"><option value="1">Just once</option>${[2, 3, 4, 6, 8, 12].map(n => `<option value="${n}">Weekly, ${n} times</option>`).join('')}</select></label>`}
        <label class="full">Notes<textarea name="notes" maxlength="1000" placeholder="Optional: where to meet, what to bring, loot rules…">${esc(v.notes)}</textarea></label>
        <label class="full tickrow"><input type="checkbox" name="signup" ${v.signup ? 'checked' : ''}> Members sign up for this event</label>
        <label class="full tickrow"><input type="checkbox" name="raiders" ${v.raiders ? 'checked' : ''}> <span>Raiders only: only ${esc(GAME_RANKS[RAIDER_RANK])}s and higher in the game (and officers) see it and can sign up${G.discord && G.discord.on ? `. In Discord it goes ${G.discord.rchannel ? `in <b>#${esc(G.discord.rchName || 'the Raider channel')}</b>` : 'nowhere until someone runs <b>/bisbound-setup raiders:True</b> in a channel for Raiders'}` : ''}.</span></label>
        <label>Group size<select name="size">${sizes.map(n => `<option value="${n}" ${v.size === n ? 'selected' : ''}>${n ? `${n} players` : 'No limit'}</option>`).join('')}</select></label>
        <label>Sign-ups close<select name="close">${CLOSE_OPTS.map(h => `<option value="${h}" ${(Number(v.close) || 0) === h ? 'selected' : ''}>${esc(upFirst(closeLabel(h)))}</option>`).join('')}</select></label>
        <label>Tank spots<input type="number" name="tanks" min="0" max="20" value="${Number(v.tanks) || 0}"></label>
        <label>Healer spots<input type="number" name="healers" min="0" max="20" value="${Number(v.healers) || 0}"></label>
        <label>Soft reserves<select name="sr">${[0, 1, 2, 3].map(n => `<option value="${n}" ${srOf(v) === n ? 'selected' : ''}>${n ? `${n} per player` : 'Off'}</option>`).join('')}</select></label>
        <span></span>
        <p class="full fineprint">0 means no limit. When the tank or healer spots or the group are full, later sign-ups wait on the bench and move up when someone drops out. Officers can still confirm anyone. Soft reserves: in a raid with a loot table (${esc(LOOT.raids.map(r => r.name).join(', '))}), everyone in the raid or on the bench reserves this many drops on the Soft reserve tab, until sign-ups close.</p>
        <div class="full"><button class="btn" type="submit">${e ? 'Save' : 'Add to calendar'}</button><button class="btn dark" type="button" data-act="evcancel">Cancel</button></div>
      </form>
    </section>`;
  }

  // A Discord-only player's name on Discord (their link), else their member name
  const discordName = m => (G.dlinks.find(l => l.uid === m.uid) || {}).dname || m.name;
  const nameKey = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  // Manage: the characters the worker looks a Discord-only player up with (Let in, or Characters once they're in). Its
  // answer comes as a toast (discordVouch).
  function discordForm(m, names, label) {
    const u = esc(m.uid), busy = UI.dvBusy === m.uid, pending = m.status === 'pending', wait = !!UI.dvBusy; // one look-up at a time
    return `<form class="addform" data-form="dvouch" data-keep="dv:${u}" data-uid="${u}"${pending ? '' : ' style="flex-basis:100%;margin-top:0.375rem"'}>
        <label class="full">Characters (first and last name, comma-separated; the first is their main)<input type="text" name="names" required maxlength="250" autocomplete="off" value="${esc(names.join(', '))}"></label>
        <div class="full row" style="margin:0"><button class="btn sm" type="submit" ${wait ? 'disabled' : ''}>${busy ? 'Looking them up…' : label}</button>${pending
          ? `<button class="btn dark sm" type="button" data-act="gkick" data-uid="${u}">Decline</button>`
          : `<button class="btn dark sm" type="button" data-act="dchars" data-uid="${u}">Cancel</button>`}</div>
      </form>`;
  }
  // Manage: a Discord-only player's request: who asked (their Discord name), when, the characters they asked with, and the
  // form to let them in. A character of someone on BiSbound is flagged: that player may rather link their Discord account.
  function discordAsk(m) {
    const ask = Array.isArray(m.ask) ? m.ask.filter(s => typeof s === 'string') : [];
    const keys = new Set(ask.map(nameKey));
    const also = G.cards.filter(c => keys.has(nameKey(c.name)) && !discordUid(c.uid))
      .map(c => [c.name, (G.members.find(x => x.uid === c.uid) || {}).name]).filter(([, who]) => who);
    return `<div class="member" style="margin-bottom:0.5rem">
      <div class="mhead"><b>${esc(discordName(m))}</b> ${DISCORD_CHIP}${m.joinedAt ? ` <small class="muted">asked ${esc(ago(msOf(m.joinedAt)))}</small>` : ''}</div>
      <p class="fineprint" style="margin:0 0 0.375rem">Asked to sign up as ${ask.length ? ask.map(n => `<b>${esc(n)}</b>`).join(', ') : 'no character they named'}.</p>
      ${also.map(([c, who]) => `<p class="fineprint" style="margin:0 0 0.375rem"><span class="chip ex" style="white-space:normal">${esc(c)}: also on BiSbound as ${esc(who)}'s character</span></p>`).join('')}
      ${discordForm(m, ask, 'Let in')}
    </div>`;
  }
  // Manage: a Discord-only player who is in (or blocked): their characters, what the roster check found, and who let them in
  function discordMemberRow(m) {
    const u = esc(m.uid), chars = discordChars(m), on = onRosterNow(m), live = m.status === 'member';
    const by = m.by ? G.members.find(x => x.uid === m.by) : null;
    const looked = m.chk ? `, ${ago(Number(m.chk))}` : '';
    const act = m.status === 'blocked' ? `<button class="btn dark sm" data-act="gunblock" data-uid="${u}">Let back in</button>`
      : `<button class="btn dark sm" data-act="dchars" data-uid="${u}" aria-expanded="${UI.dchars === m.uid}">Characters</button><button class="btn dark sm" data-act="gkick" data-uid="${u}">Remove</button><button class="btn dark sm" data-act="gblock" data-uid="${u}">Block</button>`;
    return `<div class="member mrow"><b>${esc(m.name)}</b> ${statusChip(m.status)} ${DISCORD_CHIP}${live && on && m.raid === true
      ? ` <span class="chip grank" title="One of their characters has Raider rank or higher on the guild roster in the game: they can sign up for Raiders-only events${esc(looked)}">Raider (guild roster)</span>` : ''}${live && !on
      ? ` <span class="chip ex" title="The daily look at the guild roster on Battle.net doesn't find their characters in the guild${esc(looked)}: they can't sign up until it does">Not on the guild roster</span>` : ''}
        <span class="mact">${act}</span>
        ${chars.length || by ? `<span class="fineprint" style="flex-basis:100%">${chars.map(c => `<span style="color:${classColor(c.c)}">${esc(c.n)}</span>${c.gone && on ? ' <span class="muted">(not on the roster)</span>' : ''}`).join(', ')}${m.at ? ` · let in ${esc(ago(Number(m.at)))}` : ''}${by ? ` · characters last set by ${esc(by.name)}` : ''}</span>` : ''}
        ${live && UI.dchars === m.uid ? discordForm(m, chars.map(c => c.n), 'Save characters') : ''}
      </div>`;
  }
  // Officers only: guest requests, Discord requests (players without a BiSbound account), the invite link, blocking.
  function renderManage(pending) {
    const me = uid();
    const leader = leaderStatus(G.me.status);
    const link = G.invite ? `${location.origin}${location.pathname}#join=${G.gid}.${G.invite}` : '';
    const members = G.members.filter(m => m.status !== 'pending' && m.uid !== me && STATUS_ORDER[m.status] !== undefined)
      .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name));
    const guildName = SITE ? SITE.name : 'the guild';
    // a Discord-only player's request is never a guest's: they're let in with their characters (the worker), not "Let in"
    const guests = pending.filter(m => !isDiscordOnly(m)), asks = pending.filter(isDiscordOnly);
    const donly = !!(G.discord && G.discord.donly);
    return `<section class="frame">
      <div class="frame-title">Guest requests<small>${guests.length ? `${plural(guests.length, 'person')} asked to join with your invite link` : 'People who open your invite link show up here'}</small></div>
      ${guests.length ? guests.map(m => `<div class="member pending"><b>${esc(m.name)}</b>
        <span class="mact"><button class="btn sm" data-act="gapprove" data-uid="${esc(m.uid)}">Let in</button><button class="btn dark sm" data-act="gkick" data-uid="${esc(m.uid)}">Decline</button></span></div>`).join('') : '<p class="empty-note">Nobody is waiting right now.</p>'}
      <h3 class="sub-h">Invite a guest</h3>
      <p class="fineprint">Members of ${esc(guildName)} join by themselves when they sign in with Battle.net. This link is for guests: people outside the guild you want to let in. You approve each request.</p>
      <div class="row invite"><input readonly id="inviteLink" value="${esc(link)}" aria-label="Invite link"><button class="btn" data-act="gcopy">Copy link</button><button class="btn dark sm" data-act="grotate" title="The old link stops working">New link</button></div>
    </section>
    ${asks.length || donly ? `<section class="frame">
      <div class="frame-title">Discord requests<small>${asks.length ? `${plural(asks.length, 'player')} asked in Discord to sign up there without BiSbound` : 'Players without a BiSbound account who ask in Discord show up here'}</small></div>
      ${donly ? '' : '<p class="fineprint">Signing up without BiSbound is off, so the players you let in can\'t sign up until it\'s on again (see Discord, below).</p>'}
      ${asks.length ? asks.map(discordAsk).join('') : '<p class="empty-note">Nobody is waiting right now.</p>'}
      <p class="fineprint">Let in looks the characters up on Battle.net and keeps the ones in ${esc(guildName)}; the first is their main, the name the guild sees. They then sign up with the buttons under events in Discord, as one of these characters, while the daily look at the guild roster finds them in the guild (Raiders-only events: with Raider rank or higher there). Decline deletes the request.</p>
    </section>` : ''}
    <section class="frame">
      <div class="frame-title">Members<small>Leader and officers come from the in-game ranks, at each sign-in</small></div>
      ${members.length ? `<div class="roster">${members.map(m => {
        if (isDiscordOnly(m)) return discordMemberRow(m);
        const guest = m.via === 'invite';
        const act = m.status === 'blocked' ? `<button class="btn dark sm" data-act="gunblock" data-uid="${esc(m.uid)}">Let back in</button>`
          : guest ? `<button class="btn dark sm" data-act="gkick" data-uid="${esc(m.uid)}">Remove</button>`
          : m.status === 'member' || (leader && m.status === 'officer') ? `<button class="btn dark sm" data-act="gblock" data-uid="${esc(m.uid)}">Block</button>` : '';
        return `<div class="member mrow"><b>${esc(m.name)}</b> ${statusChip(m.status)}${guest ? ' <span class="chip">Guest</span>' : ''}
          ${act ? `<span class="mact">${act}</span>` : ''}</div>`;
      }).join('')}</div>` : '<p class="empty-note">No other members yet. They show up when they sign in.</p>'}
      <p class="fineprint">Blocking takes someone off the guild pages, even while they're in the guild in the game. Let them back in to undo it.${members.some(isDiscordOnly)
        ? ' Players marked Discord sign up there without BiSbound: Characters changes who they sign up as (looked up on Battle.net again), Remove deletes their entry and sign-ups (they can ask again), Block also stops them asking again.' : ''}</p>
    </section>
    ${discordManage()}`;
  }
  function discordManage() {
    const d = G.discord;
    const head = '<div class="frame-title">Discord<small>The BiSbound bot posts events in Discord, with sign-up buttons</small></div>';
    if (!d || !d.server) {
      return `<section class="frame">${head}<p class="fineprint">Not set up yet. It needs the guild's Discord server and the BiSbound worker on Cloudflare: see "Discord" at the top of tools/bnet-worker.js.</p></section>`;
    }
    // Discord-only players are counted apart: their link to the bot is all they have, so they're never "not linked"
    const all = G.members.filter(m => approvedStatus(m.status));
    const members = all.filter(m => !isDiscordOnly(m)), dOnly = all.length - members.length;
    const linked = new Set(G.dlinks.filter(l => !discordUid(l.uid)).map(l => l.uid));
    const not = members.filter(m => !linked.has(m.uid)).map(m => m.name).sort((a, b) => a.localeCompare(b));
    const day = ms => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const how = [
      d.role ? 'a new event mentions a role' : 'a new event mentions no one',
      d.remind ? `${d.remind} h before sign-ups close it mentions who hasn't answered` : 'no reminder before sign-ups close',
      d.start ? `${d.start} min before the start it mentions the line-up` : 'no reminder at the start',
    ];
    return `<section class="frame">${head}
      <p>${d.on ? `Posting events in <b>#${esc(d.chName || 'a channel')}</b>, two weeks ahead` : 'Not posting events: turned off'}${d.by ? ` (set up by ${esc(d.by)}${d.at ? `, ${day(d.at)}` : ''})` : ''}.</p>
      ${d.on ? `<p>${d.rchannel ? `Raiders-only events go in <b>#${esc(d.rchName || 'a channel')}</b>${d.rrole ? ', mentioning a role' : ''}: make sure only Raiders and officers can see that channel in Discord.` : 'Raiders-only events aren\'t posted in Discord: run <b>/bisbound-setup raiders:True</b> in a channel only Raiders and officers can see.'}</p>` : ''}
      ${d.on ? `<p>${d.donly && d.ochannel ? `Requests to sign up without BiSbound go to <b>#${esc(d.ochName || 'a channel')}</b>: officers who linked their Discord account can let them in there.`
        : 'Signing up without BiSbound is off: run <b>/bisbound-setup officers:True</b> in a private officers\' channel to turn it on.'}</p>` : ''}
      ${d.on ? `<p class="fineprint">${how.join('; ').replace(/^./, c => c.toUpperCase())}. Change it with <b>/bisbound-setup</b> in Discord (needs Manage Server).</p>` : '<p class="fineprint">Start it again with <b>/bisbound-setup</b> in Discord.</p>'}
      <p>${linked.size ? `${members.filter(m => linked.has(m.uid)).length} of ${plural(members.length, 'member')} linked their Discord account.` : 'No one linked their Discord account yet: the first sign-up button they click asks for it.'}${dOnly
        ? ` ${dOnly === 1 ? '1 player signs' : `${dOnly} players sign`} up through Discord only, without BiSbound.` : ''}</p>
      ${not.length && linked.size ? `<details data-fold="dnot"${UI.folds.has('dnot') ? ' open' : ''}><summary>Not linked (${not.length})</summary><p class="fineprint">${not.map(esc).join(', ')}</p></details>` : ''}
    </section>`;
  }

  /* ================= settings ================= */
  function listCard() {
    const lists = raidLists(C), cur = listOf(C);
    const opts = [['pre', 'Pre-raid', "Gear you can get before raiding: dungeons, quests, crafting, reputation. The guide's pre-raid ranking."]]
      .concat(Object.entries(lists).map(([k, l]) => [k, l.name, `Raid loot and the pre-raid pieces still worth it, as the guide ranks them for raiding${l.tab ? ` (Wowhead calls it “${l.tab}”)` : ''}.`]));
    return `<section class="frame">
        <div class="frame-title">Gear list for ${esc(C.name)}<small>Which of the guide's lists your slots, bar and loot plan follow</small></div>
        ${opts.length > 1 ? `<div role="radiogroup" aria-label="Gear list">
        ${opts.map(([k, label, desc]) => `<button class="rule" data-act="list" data-key="${esc(k)}" role="radio" aria-checked="${k === cur}">
            <span class="check radio ${k === cur ? 'on' : ''}">✓</span>
            <b>${esc(label)}</b>
            <small>${esc(desc)}</small>
          </button>`).join('')}
        </div>
        <p class="fineprint" style="margin-top:0.625rem">What you ticked stays ticked when you switch. Your guild sees the list you follow.</p>`
        : `<p>Wowhead's ${esc(specLabel(C.cls, C.spec))} ${esc(CLASSES[C.cls].name)} guide has no raid list yet, so ${esc(C.name)} follows the pre-raid list. When the guide gets one, you can switch to it here.</p>`}
      </section>`;
  }
  function goalCard() {
    const g = goalOf(C);
    return `<section class="frame">
        <div class="frame-title">Goal for ${esc(C.name)}<small>What counts as done on your progress bar</small></div>
        <div role="radiogroup" aria-label="What counts as done">
        ${GOALS.map(x => `<button class="rule" data-act="goal" data-key="${x.key}" role="radio" aria-checked="${x.key === g.key}">
            <span class="check radio ${x.key === g.key ? 'on' : ''}">✓</span>
            <b>${esc(x.label)}</b>
            <small>${esc(x.desc)}</small>
          </button>`).join('')}
        </div>
        <p class="fineprint" style="margin-top:0.625rem">If your rules leave nothing that good for a slot, the best you can get counts. Upgrades and the loot plan still show everything better. The guild roster always shows progress to the best you can get, so members compare the same way.</p>
      </section>`;
  }
  function rosterCard() {
    const on = L.prefs.auto !== false;
    return `<section class="frame">
        <div class="frame-title">Guild roster<small>Your characters' cards</small></div>
        <button class="rule" data-act="autoroster" role="switch" aria-checked="${on}">
          <span class="check ${on ? 'on' : ''}">✓</span>
          <b>Keep them up to date while I'm away</b>
          <small>Every hour the site asks Battle.net what your characters wear, ticks it on your lists as the sync button does, and updates their BiS %, upgrades and enchants on the guild roster. Off: they only change when you use the site.</small>
        </button>
      </section>`;
  }
  function rulesCard() {
    const items = guideItems(C);
    return `<section class="frame">
        <div class="frame-title">Rules for ${esc(C.name)}<small>Which gear sources to leave out</small></div>
        ${RULES.map(r => {
          const on = !!C.rules[r.key];
          const n = items.filter(i => i.cat === r.key).length;
          return `<button class="rule" data-act="rule" data-key="${r.key}" role="switch" aria-checked="${on}">
            <span class="check ${on ? 'on' : ''}">✓</span>
            <b>${esc(r.label)}</b>
            <small>${esc(r.desc)} (${plural(n, 'item')} in your guide.)</small>
          </button>`;
        }).join('')}
        <p class="fineprint" style="margin-top:0.625rem">Hidden items stay visible per slot, greyed out under "Hidden by your rules". Items you already own always count.</p>
      </section>`;
  }

  function charCard() {
    const ids = Object.keys(L.chars);
    const R = rawC();
    return `<section class="frame">
      <div class="frame-title">Characters<small>Each has its own gear, rules and checklist</small></div>
      <div class="chars">${ids.map(id => {
        const c = L.chars[id];
        const p = progress(allSlotInfo(c), c);
        const o = c.spec2 ? asSpec(c, true) : null;
        const pct = o ? `${p.pct}% / ${progress(allSlotInfo(o), o).pct}%` : `${p.pct}%`;
        return `<div class="charrow ${id === L.active ? 'on' : ''}">
          <img src="${c.avatar ? esc(c.avatar) : ICON(specIcon(c.cls, c.spec), 'medium')}" ${c.avatar ? `data-fallback="${ICON(specIcon(c.cls, c.spec), 'medium')}"` : ''} alt="">
          <div><b style="color:${classColor(c.cls)}">${esc(c.name)}</b><br><span class="muted">${charLine(c)} · ${pct} ${esc(goalOf(c).short)}</span></div>
          <span class="mact">${id === L.active ? '<span class="chip">Playing</span>' : `<button class="btn sm" data-act="pick" data-id="${esc(id)}">Switch</button>`}
            <button class="btn dark sm" data-act="delchar" data-id="${esc(id)}">Delete</button></span>
        </div>`;
      }).join('')}</div>
      <h3 class="sub-h">${esc(C.name)}</h3>
      <div class="row">
        <label>Main spec <select data-bind="spec">${specOptions(R.cls, R.spec)}</select></label>
        ${CLASSES[R.cls].no2h ? '' : `<label>Weapons <select data-bind="weapon">${weaponOptions(R.cls, R.spec, R.weapon)}</select></label>`}
        <label>Race <select data-bind="race">${Object.entries(RACES).filter(([, r]) => r.classes.includes(R.cls)).map(([k, r]) => `<option value="${k}" ${k === R.race ? 'selected' : ''}>${esc(r.name)} (${FACTIONS[r.faction]})</option>`).join('')}</select></label>
        <label>Region <select data-bind="region" title="Where you play, for the Battle.net gear sync">${Object.entries(BNET_REGIONS).map(([k, n]) => `<option value="${k}" ${k === R.region ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      </div>
      <div class="row">
        <label>Off spec <select data-bind="spec2"><option value="">None</option>${specOptions(R.cls, R.spec2, R.spec)}</select></label>
        ${R.spec2 && !CLASSES[R.cls].no2h ? `<label>Weapons <select data-bind="weapon2">${weaponOptions(R.cls, R.spec2, R.weapon2)}</select></label>` : ''}
        <span class="fineprint">${R.spec2 ? 'Switch between your specs at the top. Items you tick count for both.' : 'Dual spec? Add your second spec here.'}</span>
      </div>
      ${UI.addChar ? `<h3 class="sub-h">New character</h3>${charPicker()}` : '<div class="row" style="margin-top:0.75rem"><button class="btn" data-act="addchar">＋ Add a character</button></div>'}
    </section>`;
  }

  // Settings: your Discord link, or confirming one (#dlink from the bot)
  function discordCard() {
    const d = UI.dlink;
    const head = '<div class="frame-title">Discord<small>Sign up for events from the guild\'s Discord</small></div>';
    if (d && (!cloud.user || (!G.approved && !guildPending()))) {
      return `<section class="frame" id="discord">${head}<p>To link the Discord account <b>${esc(d.name)}</b>: sign in with Battle.net (Cloud sync, below) as a member of the guild, then confirm it here.</p></section>`;
    }
    if (!G.approved) return '';
    const mine = myDlink();
    let body;
    if (d && Date.now() > d.exp) {
      body = `<p>This link from Discord is too old. Click a sign-up button in Discord again (or type <b>/bisbound</b> there) and use the new link.</p>
        <div class="row"><button class="btn dark" data-act="dlinkno">OK</button></div>`;
    } else if (d) {
      body = `<p>Link the Discord account <b>${esc(d.name)}</b> to your BiSbound account, <b>${esc(G.me.name)}</b>? Then the sign-up buttons under events in Discord sign you up here.</p>
        ${mine ? `<p class="fineprint">It replaces your link to ${esc(mine.dname || 'another Discord account')}.</p>` : ''}
        <p class="fineprint">Only if you clicked the button in Discord yourself: that Discord account can then sign you up for events and off them.</p>
        <div class="row"><button class="btn" data-act="dlinkyes" ${d.busy ? 'disabled' : ''}>${d.busy ? 'Linking…' : 'Link it'}</button><button class="btn dark" data-act="dlinkno">Cancel</button></div>`;
    } else if (mine) {
      body = `<p>Linked to the Discord account <b>${esc(mine.dname || '')}</b>: the sign-up buttons under events in Discord sign you up here.</p>
        <p class="fineprint">That works while your last sign-in here is at most 14 days old. Type <b>/bisbound</b> in Discord to see your next events.</p>
        <div class="row"><button class="btn dark" data-act="dunlink">Unlink</button></div>`;
    } else if (G.discord && G.discord.on) {
      body = `<p>Not linked. Click a sign-up button under an event in Discord${G.discord.chName ? ` (#${esc(G.discord.chName)})` : ''}, or type <b>/bisbound</b> there, and follow its link.</p>`;
    } else return '';
    return `<section class="frame" id="discord">${head}${body}</section>`;
  }
  function renderSettings() {
    return `<div class="settings">
      ${UI.dlink ? discordCard() : ''}
      ${charCard()}
      ${listCard()}
      ${goalCard()}
      ${rulesCard()}
      <section class="frame">
        <div class="frame-title">Cloud sync<small>Same characters on every computer</small></div>
        <div id="syncBox">${syncBoxInner()}</div>
      </section>
      ${G.approved ? rosterCard() : ''}
      ${UI.dlink ? '' : discordCard()}
      <section class="frame">
        <div class="frame-title">Backup<small>Copy your characters by hand</small></div>
        <p>Copy this code and paste it on another computer under Import. Works without signing in.</p>
        <textarea readonly id="exportCode" aria-label="Export code">${esc(exportCode())}</textarea>
        <div class="row" style="margin-top:0.5rem"><button class="btn dark" data-act="copyexport">Copy code</button></div>
        <form data-form="import"><textarea name="code" placeholder="Paste a backup code here…" aria-label="Import code"></textarea>
          <div class="row" style="margin-top:0.5rem"><button class="btn" type="submit">Import</button></div></form>
      </section>
      <section class="frame">
        <div class="frame-title">Your data<small>What the site keeps, and deleting it</small></div>
        ${dataBox()}
      </section>
      <section class="frame">
        <div class="frame-title">About<small>Where the data comes from</small></div>
        <p>Gear lists from the <a href="${esc((SPECS[specKey(C)] || {}).guide || GUIDES_URL)}" target="_blank" rel="noopener">Wowhead ${esc(specLabel(C.cls, C.spec))} ${esc(CLASSES[C.cls].name)} BiS guide for WoW: Forever</a> (Phase 1) and the other <a href="${GUIDES_URL}" target="_blank" rel="noopener">class guides</a>.</p>
        <p>Always filtered for ${esc(C.name)}: ${esc(FACTIONS[factionOf(C)])} quests and reputations, and ${C.weapon === '2h' ? 'a two-hander (no one-handers or off-hands)' : 'main hand + off hand (no two-handers)'}. Your rules on top of that: ${esc(rulesSummary())}.</p>
        <div class="row"><button class="btn dark" data-act="reset">Reset ${esc(C.name)}'s progress</button></div>
      </section>
    </div>`;
  }

  function exportCode() {
    return btoa(unescape(encodeURIComponent(JSON.stringify({ v: 2, chars: L.chars, prefs: L.prefs, active: L.active }))));
  }

  /* ================= render ================= */
  const app = document.getElementById('app');
  function render() { renderApp(); syncSim(); scheduleRedraw(); }
  // Events start, close their sign-ups and end without any data changing: the page redraws itself then, so Coming up,
  // the calendar and the sign-up buttons move on without a click. A computer that slept catches up when the tab shows.
  let redrawAt = 0, redrawTimer = 0;
  function scheduleRedraw() {
    const now = Date.now();
    redrawAt = G.events.reduce((next, e) => Math.min(next, ...[e.start, closesAt(e), evEnd(e)].filter(t => t > now)), Infinity);
    clearTimeout(redrawTimer);
    if (redrawAt === Infinity) { redrawAt = 0; return; }
    redrawTimer = setTimeout(render, Math.min(redrawAt - now + 1000, 6 * 36e5)); // a second after, so the time has passed
  }
  function renderApp() {
    syncCur();
    const active = document.activeElement;
    const keepBind = active && active.dataset && active.dataset.bind;
    // Forms marked data-keep (the event form, your sign-up) keep what you typed when a guild update re-renders the page.
    const kept = [...app.querySelectorAll('form[data-keep]')].map(f => [f.dataset.keep, [...f.elements].filter(x => x.name && x.type !== 'submit').map(x => [x.name, x.type === 'checkbox' ? x.checked : x.value])]);
    const keepFocus = active && active.form && active.form.dataset.keep ? [active.form.dataset.keep, active.name, (() => { try { return [active.selectionStart, active.selectionEnd]; } catch { return null; } })()] : null;
    const foot = footer(`<a href="${GUIDES_URL}" target="_blank" rel="noopener">Wowhead class guides (WoW: Forever)</a>`);
    // Until we know who you are and what you have. Characters saved on this computer by a signed-in account show right away.
    const knownHere = !!(C && L.owner);
    if (cloudReady && ((cloud.loading && !knownHere) || (cloud.user && !cloud.charsLoaded && !C))) {
      app.innerHTML = '<p class="loading">Summoning your gear…</p>';
      return;
    }
    if (cloudReady && !cloud.user && !cloud.loading) {
      document.title = 'BiSbound';
      app.innerHTML = renderLanding() + foot;
      return;
    }
    if (cloudReady && cloud.user && SITE) {
      const a = accessState();
      if (a === 'checking') { app.innerHTML = '<p class="loading">Checking your guild…</p>'; return; }
      if (a !== 'ok') { document.title = 'BiSbound'; app.innerHTML = renderLocked(a) + foot; return; }
    }
    if (!C) {
      document.title = 'BiSbound';
      app.innerHTML = BRAND + renderFirstChar() + foot;
      return;
    }
    const infos = allSlotInfo();
    const p = progress(infos);
    const groups = planGroups(infos);
    let body = '';
    if (UI.tab === 'character') body = renderCharacter(infos, p, groups);
    else if (UI.tab === 'plan') body = renderPlan(groups);
    else if (UI.tab === 'raid') body = renderRaid(p);
    else if (UI.tab === 'sim') body = renderSim();
    else if (UI.tab === 'guild') body = renderGuild();
    else body = renderSettings();
    document.title = `${C.name} · BiSbound`;
    app.innerHTML = `
      ${BRAND}
      ${renderHeader(p)}
      ${renderTabs(p)}
      <main class="frame view${UI.tab === 'sim' ? ' simview' : ''}" role="tabpanel">${body}</main>
      ${UI.tab === 'sim' ? '' : footer(`<a href="${esc((SPECS[specKey(C)] || {}).guide || GUIDES_URL)}" target="_blank" rel="noopener">Wowhead · ${esc(specLabel(C.cls, C.spec))} ${esc(CLASSES[C.cls].name)} BiS (WoW: Forever)</a>`)}`;
    // the name box grows with the name and wraps a long first + last name onto two lines on phones;
    // browsers without field-sizing get the height set here
    const nameBox = app.querySelector('textarea.charname');
    if (nameBox && !CSS.supports('field-sizing', 'content')) {
      const fit = () => { nameBox.style.height = 'auto'; nameBox.style.height = nameBox.scrollHeight + 'px'; };
      fit();
      nameBox.addEventListener('input', fit);
    }
    if (keepBind) {
      const el = app.querySelector(`[data-bind="${keepBind}"]`);
      if (el) el.focus();
    }
    for (const [key, vals] of kept) {
      const f = app.querySelector(`form[data-keep="${CSS.escape(key)}"]`);
      if (f) for (const [n, v] of vals) { const x = f.elements[n]; if (x && !(x instanceof RadioNodeList)) { if (x.type === 'checkbox') x.checked = v; else x.value = v; } }
    }
    if (keepFocus) {
      const f = app.querySelector(`form[data-keep="${CSS.escape(keepFocus[0])}"]`);
      const x = f && f.elements[keepFocus[1]];
      if (x && x.focus) { x.focus({ preventScroll: true }); try { if (keepFocus[2] && keepFocus[2][0] != null) x.setSelectionRange(...keepFocus[2]); } catch { /* not a text field */ } }
    }
    for (const f of app.querySelectorAll('form[data-form="custom"]')) drawFind(f);
    for (const f of app.querySelectorAll('form[data-form="event"]')) evTypeChanged(f);
    const whApi = (window.WH && window.WH.Tooltips) || window.$WowheadPower;
    if (whApi && whApi.refreshLinks) {
      try { whApi.refreshLinks(); } catch { /* ignore */ }
    }
  }

  /* ================= toast ================= */
  const toastEl = document.getElementById('toast');
  let toastTimer = null;
  function toast(html, undo, ms = 6000) {
    toastEl.innerHTML = `<span>${html}</span>${undo ? '<button class="btn sm" data-undo>Undo</button>' : ''}`;
    toastEl.hidden = false;
    toastEl.style.animation = 'none'; void toastEl.offsetWidth; toastEl.style.animation = '';
    const b = toastEl.querySelector('[data-undo]');
    if (b) b.onclick = () => { undo(); toastEl.hidden = true; };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
  }

  /* ================= events ================= */
  function switchChar(id) {
    if (!L.chars[id]) return;
    L.active = id; persist(); syncCur();
    UI.slot = 'head';
    UI.bnetErr = '';
    UI.simsetEdit = false; UI.simsetErr = '';
    render();
  }
  function deleteChar(id) {
    const c = L.chars[id];
    if (!c || !confirm(`Delete ${c.name}? Their gear progress is removed from this computer${cloud.user ? ' and the cloud' : ''}. This cannot be undone.`)) return;
    delete L.chars[id];
    deletedIds.add(id);
    syncCur();
    persist();
    queuePush(id);
    toast(`${esc(c.name)} deleted`);
    render();
  }

  const actions = {
    tab(b) {
      UI.tab = b.dataset.tab;
      history.replaceState(null, '', tabHash());
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    gsub(b) {
      UI.gtab = GTABS.includes(b.dataset.sub) ? b.dataset.sub : GTABS[0];
      UI.who = null; UI.whoFrom = null;
      history.replaceState(null, '', tabHash());
      render();
    },
    slot(b) {
      UI.slot = b.dataset.slot;
      render();
      if (window.innerWidth <= 1020) {
        const panel = app.querySelector('.char-layout > section:last-child');
        if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    have(b) {
      const it = findItem(b.dataset.id);
      if (!it) return;
      const slot = b.dataset.slot || it.slot;
      const before = JSON.stringify({ have: C.have, skip: C.skip, wish: C.wish });
      const undo = () => { const o = JSON.parse(before); C.have = o.have; C.skip = o.skip; C.wish = o.wish; commit(); };
      const doneMsg = (what) => {
        const inf = slotInfo(slot);
        return inf.done === inf.cap ? `${what}, ${esc(slotName(slot))} is done ✓` : `${what} looted!`;
      };
      const here = HAND_KEYS.includes(slot) && C.weapon !== '2h' ? slotInfo(slot) : null;
      if (here && here.second.some(i => sameId(i.id, it.id))) { // you had one, in the other hand: this is the second
        C.have[it.id] = 2;
        delete C.skip[it.id];
        delete C.wish[it.id];
        commit();
        toast(doneMsg(`A second <b class="q${quality(it)}">${esc(it.name)}</b>`), undo);
        return;
      }
      if (C.have[it.id] === 2) {
        C.have[it.id] = true;
        commit();
        toast(`Removed one <b class="q${quality(it)}">${esc(it.name)}</b>: you have one left`, undo);
        return;
      }
      if (C.have[it.id]) {
        delete C.have[it.id];
        commit();
        toast(`Removed <b class="q${quality(it)}">${esc(it.name)}</b>`, undo);
        return;
      }
      C.have[it.id] = true;
      delete C.skip[it.id];
      delete C.wish[it.id];
      commit();
      toast(doneMsg(`<b class="q${quality(it)}">${esc(it.name)}</b>`), undo);
    },
    skip(b) {
      const it = findItem(b.dataset.id);
      if (!it) return;
      if (C.skip[it.id]) delete C.skip[it.id]; else { C.skip[it.id] = true; delete C.wish[it.id]; }
      commit();
    },
    wish(b) {
      const it = findItem(b.dataset.id);
      if (!it) return;
      if (C.wish[it.id]) delete C.wish[it.id]; else { C.wish[it.id] = true; delete C.skip[it.id]; }
      commit();
      toast(C.wish[it.id] ? `★ <b class="q${quality(it)}">${esc(it.name)}</b> is on your wishlist${G.approved ? ': your guild sees it' : ''}` : `Removed from your wishlist`);
    },
    simload(b) { loadSim(['goal', 'worn'].includes(b.dataset.kind) ? b.dataset.kind : 'gear'); },
    bisrun() { startBis(); },
    bisstop() { cancelBis(); },
    bisload() { loadSim('bis'); },
    bisraid(b) {
      const rec = simSet(C);
      if (!rec || (BIS && !BIS.error && BIS.key === simKey(C))) return;
      const all = LOOT.raids.map(r => r.key), on = rec.raids || all, k = b.dataset.raid;
      const next = all.filter(x => (x === k ? !on.includes(x) : on.includes(x)));
      rec.raids = next.length === all.length ? null : next;
      simStore.set(simSetKey(C), rec);
      render();
    },
    simsetedit() { UI.simsetEdit = true; UI.simsetErr = ''; render(); },
    simsetcancel() { UI.simsetEdit = false; UI.simsetErr = ''; render(); },
    simsetforget() {
      if (!confirm(`Forget ${C.name}'s WoWSims settings and best raid gear in this browser?`)) return;
      simStore.set(simSetKey(C), null);
      simStore.set(bisKey(C), null);
      simStore.set(oldRankKey(C), null);
      bisMem.delete(simKey(C));
      UI.simsetEdit = false;
      render();
    },
    ipick(b) {
      const f = b.closest('form');
      if (!f || b.getAttribute('aria-disabled') === 'true') return;
      const x = { id: Number(b.dataset.id), n: b.dataset.n, q: clampInt(b.dataset.q, 0, 7), i: b.dataset.i || null };
      pickItem(f, x);
      f.elements.name.focus({ preventScroll: true }); // Enter now adds it
    },
    iclear(b) {
      const f = b.closest('form');
      if (!f) return;
      clearPick(f);
      f.elements.name.value = '';
      f.elements.name.focus();
      drawFind(f);
    },
    delcustom(b) {
      const it = findItem(b.dataset.id);
      if (!it || !confirm(`Remove "${it.name}"?`)) return;
      C.custom = C.custom.filter(c => String(c.id) !== String(it.id));
      delete C.have[it.id]; delete C.skip[it.id];
      commit();
    },
    run(b) {
      const k = b.dataset.inst;
      C.runs[k] = Math.max(0, (C.runs[k] || 0) + Number(b.dataset.d));
      commit();
    },
    toggleside() { C.showSide = !C.showSide; commit(); },
    list(b) {
      const k = b.dataset.key;
      if ((k !== 'pre' && !raidLists(C)[k]) || listOf(C) === k) return;
      C.list = k;
      commit();
      toast(`${esc(C.name)} now follows the <b>${esc(listName(C))}</b> list: ${progress(allSlotInfo()).pct}% done.`);
    },
    goal(b) {
      const g = GOAL_BY_KEY[b.dataset.key];
      if (!g || goalOf(C).key === g.key) return;
      const before = progress(allSlotInfo()).pct;
      C.goal = g.key;
      commit();
      toast(`Goal: <b>${esc(g.label)}</b>. Your ${esc(listName(C))} bar: ${before}% → ${progress(allSlotInfo()).pct}%.`);
    },
    autoroster() {
      L.prefs.auto = L.prefs.auto === false;
      commitPrefs();
      publishAll();
      toast(L.prefs.auto ? 'Your cards on the guild roster are kept up to date every hour.' : 'Your cards on the guild roster now only change when you use the site.');
    },
    rule(b) {
      const r = RULE_BY_KEY[b.dataset.key];
      if (!r) return;
      const before = progress(allSlotInfo());
      C.rules[r.key] = !C.rules[r.key];
      commit();
      const after = progress(allSlotInfo());
      const n = guideItems(C).filter(i => i.cat === r.key && !isOwned(i)).length;
      const change = after.ups !== before.ups ? ` Upgrades to chase: ${before.ups} → ${after.ups}.` : '';
      toast(C.rules[r.key]
        ? `<b>${esc(r.label)}</b> is on: ${plural(n, 'item')} hidden.${change}`
        : `<b>${esc(r.label)}</b> is off: ${plural(n, 'item')} back on your list.${change}`);
    },
    cl(b) { const x = C.checklist.find(c => c.id === b.dataset.id); if (x) { x.done = !x.done; commit(); } },
    cldel(b) { C.checklist = C.checklist.filter(c => c.id !== b.dataset.id); commit(); },
    clreset() { C.checklist.forEach(c => { c.done = false; }); commit(); },
    ench(b) { const k = b.dataset.key; if (C.enchants[k]) delete C.enchants[k]; else C.enchants[k] = true; commit(); },
    pick(b) { switchChar(b.dataset.id); },
    specview(b) { VIEW[L.active] = b.dataset.off === '1' ? 'off' : 'main'; saveView(); UI.slot = 'head'; render(); },
    offspec() {
      UI.tab = 'settings'; history.replaceState(null, '', '#settings'); render();
      const f = app.querySelector('select[data-bind="spec2"]');
      if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); }
    },
    delchar(b) { deleteChar(b.dataset.id); },
    bnetsync() { bnetSync(); },
    addchar() { UI.addChar = true; UI.pick = null; UI.hand = false; render(); const f = app.querySelector('form[data-form="newchar"] input[name="first"]'); if (f) f.focus(); },
    cancelnew() { UI.addChar = false; UI.pick = null; UI.hand = false; render(); },
    bnetlist() { signIn({ after: UI.addChar ? 'addchar' : '' }); },
    bnetpick(b) { bnetPick(Number(b.dataset.i)); },
    pickcancel() { UI.pick = null; render(); },
    handadd() { UI.hand = true; UI.pick = null; render(); const f = app.querySelector('form[data-form="newchar"] input[name="first"]'); if (f) f.focus(); },
    syncnow() { for (const id of Object.keys(L.chars)) dirty.add(id); profileDirty = true; flush(); },
    signin() { signIn(); },
    signout() { signOutCloud(); },
    deldata() { askDelete(); },
    deldatago() { deleteEverything(); },
    deldatano() { UI.delAsk = false; render(); },
    copyexport() { copyField('exportCode', 'Backup code copied'); },
    reset() {
      if (!confirm(`Reset ALL of ${C.name}'s progress (items, wishlist, runs, checklist, notes)? This cannot be undone.`)) return;
      const R = rawC();
      const keep = { id: R.id, name: R.name, race: R.race, cls: R.cls, spec: R.spec, weapon: R.weapon, spec2: R.spec2, weapon2: R.weapon2 };
      L.chars[C.id] = migrateChar(keep, C.id);
      syncCur();
      commit();
      toast('Progress reset');
    },
    gwish() { UI.gwish = !UI.gwish; render(); },
    gcopy() { copyField('inviteLink', 'Invite link copied'); },
    grotate() { if (confirm('Make a new invite link? The old link stops working.')) guildOp(rotateInvite); },
    gapprove(b) {
      const m = G.members.find(x => x.uid === b.dataset.uid);
      if (m && !isDiscordOnly(m)) guildOp(() => setMember(m.uid, { status: 'member' })); // a Discord request: Let in with its characters
    },
    gblock(b) {
      const m = G.members.find(x => x.uid === b.dataset.uid);
      if (m && confirm(isDiscordOnly(m) ? `Block ${m.name}? Their sign-ups are deleted, and they can't sign up from Discord or ask again until an officer lets them back in.`
        : `Block ${m.name}? They lose the guild pages, even while they're in the guild in the game, until an officer lets them back in.`)) guildOp(() => blockMember(m.uid));
    },
    // lifting a block deletes the member document: a Discord-only player then asks again (an officer lets them in)
    gunblock(b) {
      const m = G.members.find(x => x.uid === b.dataset.uid);
      if (m && confirm(`Let ${m.name} back in?${m.via === 'invite' ? ' As a guest, they ask again with the invite link.'
        : isDiscordOnly(m) ? ' Their entry is deleted: they ask again in Discord (Sign up without BiSbound), and an officer lets them in.'
        : ' They join again the next time they open BiSbound.'}`)) guildOp(() => fb.fsM.deleteDoc(ref('guilds', G.gid, 'members', m.uid)));
    },
    gkick(b) {
      const m = G.members.find(x => x.uid === b.dataset.uid);
      if (m && confirm(m.status === 'pending' ? `Decline ${isDiscordOnly(m) ? discordName(m) : m.name}'s request?`
        : isDiscordOnly(m) ? `Remove ${m.name}? Their entry and sign-ups are deleted; they can ask again in Discord.` : `Remove ${m.name} from the guild?`)) guildOp(() => removeMember(m.uid));
    },
    dchars(b) {
      const u = b.dataset.uid;
      UI.dchars = UI.dchars === u ? null : u;
      render();
      const f = UI.dchars && app.querySelector(`form[data-form="dvouch"][data-uid="${CSS.escape(u)}"] input[name="names"]`);
      if (f) f.focus();
    },
    gleave() {
      const pending = G.me && G.me.status === 'pending';
      if (confirm(pending ? 'Cancel your join request?' : `Leave ${G.guild ? G.guild.name : 'the guild'}? Your characters disappear from the guild page.`)) guildOp(leaveGuild);
    },
    gclear() { guildOp(() => setProfile({ guild: null })); },
    raidopen() {
      const e = nextRaidEvent();
      Object.assign(UI, { tab: 'guild', gtab: 'calendar', edit: null, ev: e ? e.id : null, cal: e ? monthOf(e.start) : null });
      history.replaceState(null, '', tabHash());
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    calmove(b) {
      const c = UI.cal || monthOf(Date.now());
      const d = new Date(c.y, c.m + Number(b.dataset.d), 1);
      UI.cal = { y: d.getFullYear(), m: d.getMonth() };
      UI.calPick = null; UI.calYears = null;
      render();
    },
    caltoday() { UI.cal = null; UI.calPick = null; UI.calYears = null; render(); },
    calpick() {
      UI.calPick = UI.calPick == null ? (UI.cal || monthOf(Date.now())).y : null;
      UI.calYears = null;
      render();
      const f = app.querySelector('.cpm.sel') || app.querySelector('.cpm.now') || app.querySelector('.calmonth'); if (f) f.focus();
    },
    calpicky(b) { UI.calPick += Number(b.dataset.d) || 0; render(); const f = app.querySelector(`[data-act="calpicky"][data-d="${b.dataset.d}"]`); if (f) f.focus(); },
    calyears() { UI.calYears = UI.calPick - 5; render(); const f = app.querySelector('.cpm.sel') || app.querySelector('.cpm'); if (f) f.focus(); }, // the year shown sits in the second row
    calyearsmove(b) { UI.calYears += Number(b.dataset.d) || 0; render(); const f = app.querySelector(`[data-act="calyearsmove"][data-d="${b.dataset.d}"]`); if (f) f.focus(); },
    calpickyear(b) {
      const y = parseInt(b.dataset.y, 10);
      if (Number.isInteger(y)) UI.calPick = y;
      UI.calYears = null;
      render();
      const f = app.querySelector('.cpm.sel') || app.querySelector('.cpm'); if (f) f.focus();
    },
    calpickm(b) {
      const y = parseInt(b.dataset.y, 10), m = parseInt(b.dataset.m, 10);
      if (Number.isInteger(y) && m >= 0 && m < 12) UI.cal = { y, m };
      UI.calPick = null; UI.calYears = null;
      render();
      const f = app.querySelector('.calmonth'); if (f) f.focus();
    },
    evopen(b) { UI.ev = b.dataset.id; UI.edit = null; UI.gsel = null; history.replaceState(null, '', tabHash()); render(); showCalSide(); },
    evclose() { UI.ev = null; UI.gsel = null; history.replaceState(null, '', tabHash()); render(); },
    who(b) {
      UI.whoFrom = b.dataset.from && UI.gtab === 'calendar' && UI.ev ? { ev: UI.ev } : null;
      UI.who = b.dataset.id; UI.whoSet = null; UI.gtab = 'roster'; UI.tab = 'guild';
      history.replaceState(null, '', tabHash()); render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    whoclose() {
      const from = UI.whoFrom;
      UI.who = null; UI.whoFrom = null;
      if (from && G.events.some(e => e.id === from.ev)) { UI.gtab = 'calendar'; UI.ev = from.ev; }
      history.replaceState(null, '', tabHash()); render();
    },
    whoset(b) { UI.whoSet = Number(b.dataset.i) || 0; render(); },
    whoall(b) { UI.whoAll = !!b.dataset.v; render(); },
    whoretry() { const card = whoCard(UI.who); if (card) { whoLoad(card, true); render(); } },
    whosim(b) {
      const card = whoCard(UI.who), w = card ? WHO.get(cardIdOf(card)) : null, body = w && w.status === 200 ? w.body : null;
      if (card && body && whoSimSpecs(card).includes(b.dataset.spec)) loadWhoSim(card, body, b.dataset.spec);
    },
    whosimclose() { dropWhoSim(); render(); },
    evview(b) { UI.evView = b.dataset.v; UI.gsel = null; render(); },
    lootview(b) { UI.lootView = b.dataset.v; render(); },
    gargul(b) { copyField(b.dataset.for, 'Copied for Gargul. In the game: <b>/gl sr</b>, paste it and click Import.'); },
    srscope(b) { UI.srScope = b.dataset.v; UI.srSlot = ''; render(); },
    srslot(b) { UI.srSlot = b.dataset.v; render(); },
    // a card in the reserve picker: reserve it, take it off, or (one reserve) swap
    srtoggle(b) {
      const e = G.events.find(x => x.id === b.dataset.eid), id = Number(b.dataset.id);
      if (!e || !id) return;
      const mine = myReserve(e), max = srOf(e), name = esc(dropName(id));
      if (mine.includes(id)) saveReserve(e, mine.filter(x => x !== id), `${name} is off your reserves`);
      else if (mine.length < max) saveReserve(e, [...mine, id], `Reserved ${name} (${mine.length + 1} of ${max})`);
      else if (max === 1) saveReserve(e, [id], `Reserved ${name} instead`);
      else toast(`You've used all ${max} reserves: take one off first.`);
    },
    srdel(b) {
      const e = G.events.find(x => x.id === b.dataset.eid), id = Number(b.dataset.id);
      if (e) saveReserve(e, myReserve(e).filter(x => x !== id), `${esc(dropName(id))} is off your reserves`);
    },
    srdrop(b) { dropReserve(b.dataset.sid, Number(b.dataset.id)); },
    hrtoggle(b) {
      const e = G.events.find(x => x.id === b.dataset.eid), id = Number(b.dataset.id);
      if (!e || !G.officer) return;
      const hr = hrOf(e), name = dropName(id);
      if (hr.includes(id)) { saveHard(e, hr.filter(x => x !== id), `${esc(name)} is free for soft reserves`); return; }
      const n = G.reserves.filter(r => r.eid === e.id && r.items.some(i => dropOf(i) === id)).length;
      if (n && !confirm(`${n === 1 ? 'One player' : `${n} players`} reserved ${name}. Hard-reserving it takes ${n === 1 ? 'that reserve' : 'their reserves'} off. Go ahead?`)) return;
      saveHard(e, [...hr, id], `${esc(name)} is hard-reserved`);
    },
    gpick(b) {
      const e = G.events.find(x => x.id === UI.ev), u = b.dataset.uid, s = UI.gsel;
      if (!G.officer || !e) return;
      if (!s || s === u) { UI.gsel = s === u ? null : u; render(); return; }
      UI.gsel = null;
      placeInGroup(e, s, 0, u);
    },
    gslot(b) {
      const e = G.events.find(x => x.id === UI.ev), s = UI.gsel;
      if (!G.officer || !e || !s) return;
      UI.gsel = null;
      placeInGroup(e, s, Number(b.dataset.g) || 0);
    },
    gclearall() {
      const e = G.events.find(x => x.id === UI.ev);
      if (G.officer && e && confirm('Take everyone out of the groups?')) { UI.gsel = null; saveComp(e, {}, compOf(e).pub, 'Groups cleared'); }
    },
    gpub() {
      const e = G.events.find(x => x.id === UI.ev);
      if (!G.officer || !e) return;
      const c = compOf(e);
      saveComp(e, c.groups, !c.pub, c.pub ? 'Groups hidden from members' : 'Members now see the groups');
    },
    suchar(b) { saveSignup(b.closest('form'), b.dataset.who, null); },
    sustatus(b) { const f = b.closest('form'); saveSignup(f, f && f.dataset.cur, b.dataset.st); },
    awaydel(b) { removeAway(b.dataset.from, b.dataset.to); },
    evnew(b) {
      if (!G.officer) return;
      UI.edit = { id: null, date: b.dataset.date || ymd(new Date()), n: ++editSeq };
      render(); showCalSide();
      const t = app.querySelector('form[data-form="event"] [name="title"]');
      if (t) t.focus({ preventScroll: true });
    },
    evedit(b) { if (G.officer) { UI.edit = { id: b.dataset.id, n: ++editSeq }; render(); showCalSide(); } },
    evcancel() { UI.edit = null; render(); },
    evdelete(b) {
      const e = G.events.find(x => x.id === b.dataset.id);
      if (!e || !confirm(`Cancel ${e.title} on ${fmtDay(e.start)}? It's removed from the calendar, with everyone's sign-ups and reserves.`)) return;
      guildOp(async () => {
        for (const x of G.signups.filter(y => y.eid === e.id)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'signups', `${e.id}_${x.uid}`)).catch(() => {});
        await fb.fsM.deleteDoc(ref('guilds', G.gid, 'comps', e.id)).catch(() => {});
        for (const r of G.reserves.filter(y => y.eid === e.id)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'reserves', `${e.id}_${r.uid}`)).catch(() => {});
        await fb.fsM.deleteDoc(ref('guilds', G.gid, 'events', e.id));
        discordSync([e.id]);
        UI.ev = null;
        toast(`${esc(e.title)} is cancelled`);
      });
    },
    gjoincancel() { UI.join = null; history.replaceState(null, '', tabHash()); render(); },
    async dlinkyes() {
      const d = UI.dlink;
      if (!d || d.busy || !G.approved) return;
      d.busy = true; render();
      let r;
      try { r = await workerPost('discord/link', { code: d.code }); } catch { r = { status: 0 }; }
      d.busy = false;
      if (r.status === 200) {
        UI.dlink = null; history.replaceState(null, '', tabHash());
        dlinkRenewed = true;
        // it signed up from Discord without BiSbound before: the worker moved those sign-ups to you (moved: their events)
        const moved = Array.isArray(r.moved) ? r.moved.filter(x => typeof x === 'string') : null;
        const lost = Number.isInteger(r.lost) && r.lost > 0 ? r.lost : 0; // open ones that didn't move (over 16, or refused)
        if (moved) discordSync(moved);
        toast(`Linked to ${esc(r.dname || d.name)} on Discord. The sign-up buttons there sign you up here now.${!moved ? ''
          : moved.length ? ` ${moved.length === 1 ? 'Your sign-up' : `Your ${moved.length} sign-ups`} from Discord without BiSbound moved to your account.`
          : ' Your entry for signing up without BiSbound is gone: you sign up as yourself now.'}${moved && lost
          ? ` <b>${lost === 1 ? '1 sign-up' : `${lost} sign-ups`} for open events didn't move</b> (more than 16, or a Raiders-only event you can't sign up for): sign up for ${lost === 1 ? 'it' : 'those'} again on the calendar.` : ''}`, null, moved ? 12000 : 6000);
      } else {
        toast(r.error === 'code' ? 'This link is too old. Click a sign-up button in Discord again for a new one.'
          : r.error === 'member' ? 'Only members of the guild here can link their Discord account.'
          : r.error === 'stale' ? 'Your sign-in on BiSbound is more than 14 days old, and your Discord-only sign-ups move to your account as you: sign out, sign in again, then click the link in Discord again.'
          : 'Couldn\'t link it. Try again in a minute.');
      }
      render();
    },
    dlinkno() { UI.dlink = null; history.replaceState(null, '', tabHash()); render(); },
    dunlink() {
      const l = myDlink();
      if (!l || !confirm(`Unlink the Discord account ${l.dname || ''}? Its sign-up buttons then no longer sign you up.`)) return;
      guildOp(async () => { await fb.fsM.deleteDoc(ref('guilds', G.gid, 'dlinks', l.id)); toast('Discord unlinked'); });
    },
  };
  let editSeq = 0; // a new event form starts empty, even right after another one
  // On narrow screens the event panel sits below the month: bring it into view.
  function showCalSide() {
    const el = app.querySelector('.calside');
    if (el && el.getBoundingClientRect().top > innerHeight * 0.6) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function copyField(id, msg) {
    const ta = document.getElementById(id);
    if (!ta) return;
    const done = () => toast(msg);
    if (navigator.clipboard) navigator.clipboard.writeText(ta.value).then(done, () => { ta.select(); document.execCommand('copy'); done(); });
    else { ta.select(); document.execCommand('copy'); done(); }
  }

  app.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b || !app.contains(b)) return;
    const fn = actions[b.dataset.act];
    if (fn) { e.preventDefault(); fn(b, e); }
  });

  // Raid groups: drag a player onto a group, the list of players without one, or a player in a full group (swap)
  let gDrag = null;
  app.addEventListener('dragstart', e => {
    const p = e.target.closest && e.target.closest('.gpl[draggable="true"]');
    if (!p) return;
    gDrag = p.dataset.uid;
    e.dataTransfer.setData('text/plain', gDrag);
    e.dataTransfer.effectAllowed = 'move';
    p.classList.add('dragging');
  });
  app.addEventListener('dragend', () => { gDrag = null; app.querySelectorAll('.gdrop, .dragging').forEach(x => x.classList.remove('gdrop', 'dragging')); });
  app.addEventListener('dragover', e => {
    const t = gDrag && e.target.closest && e.target.closest('.gbox, .gpool');
    if (!t) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    app.querySelectorAll('.gdrop').forEach(x => x !== t && x.classList.remove('gdrop'));
    t.classList.add('gdrop');
  });
  app.addEventListener('drop', e => {
    const t = gDrag && e.target.closest && e.target.closest('.gbox, .gpool');
    const ev = G.events.find(x => x.id === UI.ev), u = gDrag;
    if (!t || !ev || !G.officer) return;
    e.preventDefault();
    gDrag = null; UI.gsel = null;
    const g = Number(t.dataset.g) || 0, onto = e.target.closest('.gpl');
    const full = g && Object.entries(compOf(ev).groups).filter(([x, k]) => k === g && x !== u).length >= 5;
    if (onto && onto.dataset.uid !== u && full) placeInGroup(ev, u, 0, onto.dataset.uid);
    else placeInGroup(ev, u, g);
  });

  app.addEventListener('error', e => {
    const i = e.target;
    if (i.tagName === 'IMG' && i.classList.contains('body')) { i.parentElement.classList.remove('has-body'); i.remove(); return; } // no full-body picture: the usual background
    if (i.tagName !== 'IMG' || !i.dataset.fallback || i.getAttribute('src') === i.dataset.fallback) return;
    i.src = i.dataset.fallback; i.classList.remove('face');
    const b = i.parentElement && i.parentElement.querySelector('.specb'); if (b) b.remove();
  }, true);
  const whProxy = document.createElement('a');
  whProxy.setAttribute('aria-hidden', 'true'); whProxy.tabIndex = -1; whProxy.className = 'whproxy';
  document.body.append(whProxy);
  let whOn = null;
  const whHide = () => { if (whOn) { whOn = null; whProxy.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); } };
  app.addEventListener('pointerover', e => {
    const el = e.pointerType === 'mouse' && e.target.closest('[data-wh-item], [data-wh-spell]');
    if (!el || el === whOn || !window.WH || !WH.Tooltips || !WH.Tooltips.triggerTooltip) return;
    whHide();
    whProxy.href = el.dataset.whItem ? `${WOWHEAD}/item=${el.dataset.whItem}` : `${WOWHEAD}/spell=${el.dataset.whSpell}`;
    whOn = el;
    const r = el.getBoundingClientRect(); // Wowhead puts the tooltip next to the link, so the link goes where the name is
    Object.assign(whProxy.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    WH.Tooltips.triggerTooltip(whProxy, { target: whProxy, clientX: e.clientX, clientY: e.clientY, pageX: e.pageX, pageY: e.pageY });
  });
  app.addEventListener('pointermove', e => { if (whOn) whProxy.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: e.clientX, clientY: e.clientY })); });
  app.addEventListener('pointerout', e => { if (whOn && !whOn.contains(e.relatedTarget)) whHide(); });
  app.addEventListener('click', whHide, true); // a click re-draws the page, so the name under the mouse goes away

  app.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.nc) { updateNewCharForm(t.form, t.dataset.nc); return; }
    if (t.dataset.bis) { bisOpt(t); return; }
    if (t.form && t.form.dataset.form === 'event') {
      if (t.name === 'type') evTypeChanged(t.form);
      if (t.name === 'title') evTitleChanged(t.form);
      if (t.name === 'size') delete t.dataset.auto; // your own pick stays
      return;
    }
    if (t.dataset.supick) {
      const sid = t.dataset.supick;
      if (G.officer) guildOp(async () => { await fb.fsM.setDoc(ref('guilds', G.gid, 'signups', sid), { pick: ['confirmed', 'bench', 'noshow'].includes(t.value) ? t.value : '' }, { merge: true }); discordSync([sid.split('_')[0]]); });
      return;
    }
    switch (t.dataset.bind) {
      case 'charName': C.name = t.value.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX) || C.name; UI.bnetErr = ''; commit(); break;
      case 'reals': C.reals = Math.max(0, parseInt(t.value, 10) || 0); commit(); break;
      case 'region': if (BNET_REGIONS[t.value]) { rawC().region = t.value; UI.bnetErr = ''; commit(); } break;
      case 'activeChar':
        if (t.value === '__new') { UI.tab = 'settings'; UI.addChar = true; history.replaceState(null, '', '#settings'); render(); const f = app.querySelector('form[data-form="newchar"] input[name="first"]'); if (f) f.focus(); }
        else switchChar(t.value);
        break;
      case 'spec': {
        const R = rawC(), v = t.value;
        if (!SPECS[`${R.cls}-${v}`] || v === R.spec) break;
        if (v === R.spec2) [R.spec, R.spec2, R.weapon, R.weapon2] = [R.spec2, R.spec, R.weapon2, R.weapon]; // swap main and off
        else R.weapon = defaultWeapon(R.cls, (R.spec = v));
        UI.slot = 'head'; commit();
        toast(`${esc(R.name)}'s main spec is now ${esc(specLabel(R.cls, R.spec))}. Items you ticked stay ticked.`);
        break;
      }
      case 'spec2': {
        const R = rawC(), v = t.value;
        preDual.delete(R);
        if (!v) { R.spec2 = null; R.weapon2 = null; VIEW[R.id] = 'main'; saveView(); UI.slot = 'head'; commit(); toast('Off spec removed'); break; }
        if (!SPECS[`${R.cls}-${v}`] || v === R.spec) break;
        R.spec2 = v; R.weapon2 = defaultWeapon(R.cls, v);
        UI.slot = 'head'; commit();
        toast(`Off spec: ${esc(specLabel(R.cls, v))}. Switch between your specs at the top.`);
        break;
      }
      case 'weapon': rawC().weapon = t.value === '1h' ? '1h' : '2h'; UI.slot = 'head'; commit(); break;
      case 'weapon2': if (rawC().spec2) { rawC().weapon2 = t.value === '1h' ? '1h' : '2h'; UI.slot = 'head'; commit(); } break;
      case 'race': if (RACES[t.value]) { C.race = t.value; commit(); } break;
      case 'gfilter': UI.gfilter = t.value; render(); break;
      default: break;
    }
  });
  app.addEventListener('input', e => {
    if (e.target.dataset.bind === 'notes') { C.notes = e.target.value; commit({ silent: true }); }
    if (e.target.dataset.bis === 'pct') bisPctShow(e.target); // while it slides; saved on release
    if (e.target.dataset.ifind != null) { clearPick(e.target.form); drawFind(e.target.form, { typing: true }); }
    if (e.target.dataset.srsearch != null) { UI.srq = e.target.value; srFilter(); }
    if (e.target.name === 'title' && e.target.form && e.target.form.dataset.form === 'event') evTitleChanged(e.target.form); // picking a suggestion
  });
  const calShift = d => { if (!app.querySelector('.calgrid')) return false; actions.calmove({ dataset: { d } }); return true; };
  const calPickClose = () => { if (UI.calPick == null) return; UI.calPick = null; UI.calYears = null; render(); const f = app.querySelector('.calmonth'); if (f) f.focus(); };
  document.addEventListener('click', e => { if (UI.calPick != null && !e.target.closest('.calmwrap')) calPickClose(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && UI.calYears != null) { UI.calYears = null; render(); const f = app.querySelector('.cpyear'); if (f) f.focus(); e.preventDefault(); return; }
    if (e.key === 'Escape' && UI.calPick != null) { calPickClose(); e.preventDefault(); return; }
    if (e.key === 'Escape' && UI.gsel) { UI.gsel = null; render(); e.preventDefault(); return; }
    if (UI.calPick != null) return; // in the picker the arrow keys stay with the buttons
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest && e.target.closest('input, select, textarea, [contenteditable]')) return; // the arrows move the caret there
    if (calShift(e.key === 'ArrowLeft' ? -1 : 1)) e.preventDefault();
  });
  let calTouch = null;
  app.addEventListener('touchstart', e => { calTouch = e.touches.length === 1 && e.target.closest('.calgrid') ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  app.addEventListener('touchend', e => {
    if (!calTouch || !e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - calTouch[0], dy = e.changedTouches[0].clientY - calTouch[1];
    calTouch = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) calShift(dx < 0 ? 1 : -1); // swipe left: next month
  }, { passive: true });
  app.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset.act === 'srtoggle') { e.preventDefault(); actions.srtoggle(e.target); return; }
    if (e.key === 'Enter' && e.target.dataset.bind === 'charName') { e.preventDefault(); e.target.blur(); } // a name has no line breaks
    if (e.key === 'Enter' && e.target.dataset.ifind != null && !e.target.form.elements.wh.value) {
      // Enter takes the first match; the next Enter adds it
      const first = e.target.form.querySelector('[data-act="ipick"]:not([aria-disabled="true"])');
      if (first) { e.preventDefault(); actions.ipick(first); }
    }
  });
  app.addEventListener('toggle', e => {
    const d = e.target;
    if (d.dataset && d.dataset.fold) { if (d.open) UI.folds.add(d.dataset.fold); else UI.folds.delete(d.dataset.fold); }
  }, true);

  app.addEventListener('submit', async e => {
    const f = e.target;
    const kind = f.dataset.form;
    if (!kind) return;
    e.preventDefault();
    if (kind === 'srfind') return; // the loot search filters as you type
    const data = Object.fromEntries(new FormData(f).entries());
    if (kind === 'simset') { saveSimSet(f, data.json); return; }
    if (kind === 'event') {
      if (!G.officer || !UI.edit) return;
      const title = String(data.title || '').trim().slice(0, 60);
      const [y, mo, d] = String(data.date || '').split('-').map(Number);
      const [h, mi] = String(data.time || '').split(':').map(Number);
      if (!title || !y || !mo || !d || !Number.isFinite(h)) return;
      const id = UI.edit.id, old = id && G.events.find(x => x.id === id);
      const base = {
        title, type: EV_TYPES[data.type] ? data.type : 'other', dur: clampInt(data.dur, 15, 1440) || 180,
        notes: String(data.notes || '').trim().slice(0, 1000), signup: !!data.signup,
        size: clampInt(data.size, 0, 100), tanks: clampInt(data.tanks, 0, 20), healers: clampInt(data.healers, 0, 20),
        close: CLOSE_OPTS.includes(Number(data.close)) ? Number(data.close) : 0,
        sr: [0, 1, 2, 3].includes(Number(data.sr)) ? Number(data.sr) : 0,
        raiders: !!data.raiders,
        ...(old && hrOf(old).length ? { hr: hrOf(old) } : {}), // the hard reserves stay
        by: (old && old.by) || uid(), at: Date.now(),
      };
      const times = id ? 1 : clampInt(data.repeat, 1, 12) || 1;
      guildOp(async () => {
        let firstId = id;
        const ids = [];
        for (let k = 0; k < times; k++) {
          const r = id ? ref('guilds', G.gid, 'events', id) : fb.fsM.doc(col('guilds', G.gid, 'events'));
          firstId = firstId || r.id;
          ids.push(r.id);
          await fb.fsM.setDoc(r, { ...base, start: new Date(y, mo - 1, d + 7 * k, h, mi || 0).getTime() }); // local time, also across summer time
        }
        // switched to or from Raiders only: its sign-ups, reserves and groups follow, so only Raiders see them (or everyone)
        if (old && old.raiders !== base.raiders) await raidersOf(id, base.raiders);
        discordSync(ids);
        Object.assign(UI, { edit: null, ev: firstId, cal: { y, m: mo - 1 } });
        toast(id ? 'Event saved' : times > 1 ? `${times} weekly events added` : 'Event added');
      });
      return;
    }
    if (kind === 'signup') { saveSignup(f, f.dataset.cur, 'keep'); return; }
    if (kind === 'dvouch') { discordVouch(f, data.names); return; }
    if (kind === 'away') { f.reset(); saveAway(data); return; }
    if (kind === 'bnetchar') {
      const x = (bnetList() || [])[Number(data.i)];
      if (!x || !SPECS[`${x.cls}-${data.spec}`]) return;
      const spec2 = data.spec2 && data.spec2 !== data.spec && SPECS[`${x.cls}-${data.spec2}`] ? data.spec2 : null;
      const c = newChar({ name: x.name, race: x.race, cls: x.cls, spec: data.spec, weapon: data.weapon, spec2 });
      c.region = x.region;
      if (x.level) { c.level = x.level; c.bnetAt = (L.bnetChars && L.bnetChars.at) || Date.now(); bnetDirty.add(c.id); }
      L.chars[c.id] = c;
      L.active = c.id;
      UI.addChar = false; UI.pick = null; UI.hand = false; UI.slot = 'head';
      if (UI.tab !== 'character') { UI.tab = 'character'; history.replaceState(null, '', '#character'); }
      syncCur();
      commit({ id: c.id });
      bnetSync(); // its gear, portrait and level: Battle.net answers from memory, it was just asked for the talents
      return;
    }
    if (kind === 'newchar') {
      const name = [data.first, data.last].map(x => String(x || '').trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, NAME_MAX);
      if (!name || !RACES[data.race] || !RACES[data.race].classes.includes(data.cls) || !SPECS[`${data.cls}-${data.spec}`]) return;
      const spec2 = data.spec2 && data.spec2 !== data.spec && SPECS[`${data.cls}-${data.spec2}`] ? data.spec2 : null;
      const c = newChar({ name, race: data.race, cls: data.cls, spec: data.spec, weapon: data.weapon, spec2 });
      L.chars[c.id] = c;
      L.active = c.id;
      UI.addChar = false; UI.pick = null; UI.hand = false;
      UI.slot = 'head';
      if (UI.tab === 'settings') { UI.tab = 'character'; history.replaceState(null, '', '#character'); }
      syncCur();
      commit({ id: c.id });
      toast(`Welcome, <b style="color:${classColor(c.cls)}">${esc(c.name)}</b>!`);
    } else if (kind === 'custom') {
      const slot = data.slot;
      if (!SLOT_BY_KEY[slot]) return;
      let name = String(data.name || '').trim();
      let wh = parseInt(data.wh, 10) || null;
      let q = data.q !== '' && data.q != null ? clampInt(data.q, 0, 7) : null;
      let icon = String(data.icon || '').replace(/[^a-z0-9_-]/gi, '') || null;
      if (!wh && whIdOf(name)) { wh = whIdOf(name); name = ''; } // a pasted link that wasn't looked up yet
      if (!wh && name) { // typed the exact name of a guide item without picking it
        const e = itemIndex().find(x => x.key === normName(name) && fitsSlot(x, slot));
        if (e) { wh = e.id; q = e.q; icon = e.i; name = e.n; }
      }
      if (!wh && !name) return;
      if (wh && onMyList(wh, slot)) { toast('That item is already on your list'); return; }
      const item = {
        id: 'c' + Date.now().toString(36), name: name.slice(0, 60), slot,
        r: RANKS[data.r] ? data.r : 'BiS', wh,
        instName: String(data.instName || '').trim().slice(0, 40) || 'Custom',
        bossName: String(data.bossName || '').trim().slice(0, 40),
      };
      f.reset(); clearPick(f); // the form keeps typed values across re-renders: empty it first
      let found = !wh || (q != null && !!icon);
      if (wh && !found) {
        const r = await whLookup(wh);
        if (r) { q = r.q; icon = r.i; if (!item.name) item.name = r.n; found = true; }
      }
      if (q != null) item.q = q;
      if (icon) item.icon = icon;
      if (!item.name) item.name = `Item #${wh}`;
      C.custom.push(item);
      commit();
      toast(found
        ? `Added <b class="q${item.q ?? 1}">${esc(item.name)}</b> to ${esc(slotName(item.slot))}`
        : `Added <b>${esc(item.name)}</b>. Wowhead has no WoW: Forever item #${wh} (yet), so it gets a ? icon.`);
    } else if (kind === 'cl') {
      const t = String(data.t || '').trim().slice(0, 80);
      if (!t) return;
      C.checklist.push({ id: 'u' + Date.now().toString(36), t, done: false });
      commit();
      const inp = app.querySelector('form[data-form="cl"] input');
      if (inp) inp.focus();
    } else if (kind === 'import') {
      try {
        const s = JSON.parse(decodeURIComponent(escape(atob(String(data.code || '').trim()))));
        if (s && s.v === 2 && s.chars) {
          const st = migrateStore(s);
          const n = Object.keys(st.chars).length;
          if (!confirm(`Import ${plural(n, 'character')}? Characters with the same name on this computer are replaced; others are kept.`)) return;
          for (const c of Object.values(st.chars)) {
            const same = Object.values(L.chars).find(x => x.name === c.name && x.id !== c.id);
            if (same) { delete L.chars[same.id]; deletedIds.add(same.id); queuePush(same.id); }
            L.chars[c.id] = c; c.updatedAt = Date.now(); queuePush(c.id);
          }
          L.prefs = st.prefs; L.prefs.updatedAt = Date.now(); profileDirty = true;
          L.active = st.active && L.chars[st.active] ? st.active : L.active;
        } else {
          const c = migrateChar(s, C ? C.id : 'main');
          if (!confirm(`Replace ${C ? C.name : 'your character'}'s progress with the imported one?`)) return;
          L.chars[c.id] = c; L.active = c.id; c.updatedAt = Date.now(); queuePush(c.id);
        }
        syncCur(); persist(); render();
        toast('Progress imported');
      } catch {
        alert("That code doesn't look right. Copy the whole backup code and try again.");
      }
    } else if (kind === 'gjoin') {
      const me = String(data.name || '').trim().slice(0, NAME_MAX);
      if (me && UI.join) guildOp(() => joinGuild(UI.join.gid, UI.join.code, me));
    }
  });

  /* ================= cloud (Firebase: Battle.net sign-in through the Worker + Firestore) ================= */
  const FB_VER = '13.4.0';
  const FB_URL = m => `https://www.gstatic.com/firebasejs/${FB_VER}/firebase-${m}.js`;
  const cloudReady = typeof FIREBASE_CONFIG === 'object' && !!FIREBASE_CONFIG && !!FIREBASE_CONFIG.apiKey;
  // charsFresh: your character list came from the cloud itself, not from this browser's copy. Only then is it safe
  // to share all your characters with the guild: one deleted on another computer (or in the database) may still be here.
  const cloud = { status: 'off', msg: cloudReady ? 'Connecting…' : 'Cloud sync is not set up yet.', at: null, user: null, loading: cloudReady, charsLoaded: false, charsFresh: false,
    bnetDocs: {}, bnetFresh: false, // bnetDocs: users/{uid}/bnet as the cloud has it ({ at, worn, avatar, level, rank } per character)
    claims: null, authAt: 0, siteGid: undefined, profileGuild: undefined, siteFresh: false, profileFresh: false, settingUp: false };
    // claims: the sign-in's guild check; siteGid: site/config, profileGuild: your profile's guild (both undefined while loading;
    // fresh: the answer came from the cloud, not this computer's copy)
  let fb = null;                 // { auth, db, authM, fsM }
  let subs = [];                 // account listeners
  let gsubs = [];                // guild listeners
  let gApprovedSubs = [];        // listeners only for approved members
  let firstChars = true;
  const dirty = new Set();
  const bnetDirty = new Set(); // characters whose Battle.net data changed (saved apart from the character)
  let profileDirty = false;
  let pushTimer = null, pushing = false, again = false;
  // Offline: the browser says so, or a save has been waiting for a while. Saves wait and go through once the connection is back.
  const net = { down: navigator.onLine === false };
  const OFFLINE_MSG = 'Offline. Your changes are saved on this computer and upload when the connection is back.';
  const pendingWork = () => !!(pushing || pushTimer || dirty.size || bnetDirty.size || profileDirty);
  const deletedIds = new Set(); // characters deleted on purpose on this page (only these are deleted in the cloud)

  function syncPillInner() {
    let label;
    if (!cloudReady) label = 'This browser only';
    else if (cloud.loading) label = 'Connecting…';
    else if (!cloud.user) label = 'Sign in to sync';
    else label = { ok: 'Synced', syncing: 'Syncing…', pending: 'Saving…', error: 'Sync error', off: 'Synced', offline: 'Offline' }[cloud.status] || 'Synced';
    return `<span class="dot"></span>${label}`;
  }
  function setSync(status, msg) {
    if (net.down && cloud.user && status !== 'error') { status = 'offline'; msg = OFFLINE_MSG; }
    cloud.status = status; cloud.msg = msg; cloud.at = new Date();
    document.querySelectorAll('[data-sync-pill]').forEach(el => { el.className = `sync-pill ${status}`; el.innerHTML = syncPillInner(); });
    const box = document.getElementById('syncBox');
    if (box) box.innerHTML = syncBoxInner();
  }
  function authErr(e) {
    const c = (e && e.code) || '';
    if (c === 'auth/invalid-custom-token' || c === 'auth/custom-token-mismatch') return 'Firebase did not accept the sign-in from Battle.net. Try again; if it keeps failing, the site owner needs to check the Worker\'s Firebase key.';
    if (c === 'auth/network-request-failed') return 'No connection. Check your internet and try again.';
    return 'Sign-in failed: ' + ((e && e.message) || e);
  }
  // Why signing in with Battle.net came back without a sign-in (the Worker's #bnet-error=…)
  const BNET_ERR = {
    denied: null, // you said no on Battle.net's page: nothing to explain
    blizzard: 'Battle.net did not confirm the sign-in. Try again in a moment.',
    'not-configured': 'Battle.net sign-in is not set up on the server yet.',
    signing: 'The sign-in server could not sign you in. The site owner needs to check the Worker\'s Firebase key.',
  };
  function fsErr(e) {
    const c = (e && e.code) || '';
    if (c === 'permission-denied') return 'The database refused access. Check that the Firestore rules are published.';
    if (c === 'unavailable') return 'Offline. Your changes are saved here and sync when you are back online.';
    return 'Sync problem: ' + ((e && e.message) || e);
  }

  async function loadFirebase() {
    if (fb) return fb;
    const [appM, authM, fsM] = await Promise.all([import(FB_URL('app')), import(FB_URL('auth')), import(FB_URL('firestore'))]);
    const app = appM.initializeApp(FIREBASE_CONFIG);
    fb = { auth: authM.getAuth(app), db: fsM.getFirestore(app), authM, fsM };
    return fb;
  }
  // Layout: users/{uid} (prefs, guild), users/{uid}/characters/{charId} and users/{uid}/bnet/{charId} (its Battle.net data, expires).
  // Guilds: guilds/{gid} (name, owner), /secret/invite (code), /members/{uid} (name, status), /chars/{uid}_{charId} (shared summary).
  const uid = () => cloud.user && cloud.user.uid;
  const ref = (...p) => fb.fsM.doc(fb.db, ...p);
  const col = (...p) => fb.fsM.collection(fb.db, ...p);
  const charRef = id => ref('users', uid(), 'characters', id);
  const bnetRef = id => ref('users', uid(), 'bnet', id);
  // The character as saved in the cloud: without its Battle.net data, which has its own document (and expiry)
  const cloudChar = c => ({ ...saveable(c), worn: undefined, avatar: undefined, level: undefined, rank: undefined, bnetAt: undefined });
  const profileRef = () => ref('users', uid());
  const setProfile = data => fb.fsM.setDoc(profileRef(), { ...data, updatedAt: Date.now() }, { merge: true });
  const syncedIds = () => (L.synced[uid()] = L.synced[uid()] || {});

  function stopAll(list) { for (const u of list) { try { u(); } catch { /* ignore */ } } list.length = 0; }

  async function initCloud() {
    if (!cloudReady) return;
    try {
      await loadFirebase();
      fb.authM.onAuthStateChanged(fb.auth, onAuth);
      if (bnetSigning) finishBnetSignIn(BNET_BACK.token);
    } catch (e) {
      cloud.loading = false;
      setSync('error', 'Could not load sign-in: ' + ((e && e.message) || e));
      render();
    }
  }

  // Accounts are Battle.net accounts: "bnet-" + the Battle.net account id. One from before (Google) is signed out.
  const isBnet = user => /^bnet-\d{1,20}$/.test(user.uid);
  let bnetSigning = !!(BNET_BACK && BNET_BACK.token);
  let bnetNote = BNET_BACK && BNET_BACK.error ? BNET_ERR[BNET_BACK.error] : null;

  function onAuth(user) {
    if (bnetSigning && (!user || !isBnet(user))) return; // a Battle.net sign-in is finishing: skip what was there before
    if (user && !isBnet(user)) { fb.authM.signOut(fb.auth); return; }
    cloud.loading = false;
    stopAll(subs);
    setGuild(null);
    cloud.user = user ? { uid: user.uid, name: user.displayName || 'you' } : null;
    Object.assign(cloud, { claims: null, authAt: 0, siteGid: undefined, profileGuild: undefined, siteFresh: false, profileFresh: false });
    cloud.charsLoaded = false;
    cloud.charsFresh = false;
    cloud.bnetDocs = {};
    cloud.bnetFresh = false;
    if (!user) {
      if (bnetNote) setSync('error', bnetNote); else setSync('off', 'Not signed in on this computer.');
      bnetNote = null;
      render();
      bnetHousekeeping();
      return;
    }
    if (L.owner && L.owner !== user.uid) {
      // characters this browser synced for another account stay with that account
      const other = L.synced[L.owner] || {};
      for (const id of Object.keys(other)) delete L.chars[id];
      syncCur();
    }
    L.owner = user.uid;
    persist();
    firstChars = true;
    G.loading = true;
    setSync('syncing', 'Loading your characters…');
    subs.push(fb.fsM.onSnapshot(col('users', user.uid, 'characters'), onChars, e => { cloud.charsLoaded = true; setSync('error', fsErr(e)); render(); }));
    subs.push(fb.fsM.onSnapshot(profileRef(), onProfile, e => {
      G.loading = false;
      if (cloud.profileGuild === undefined) { cloud.profileGuild = null; pickGuild(); }
      setSync('error', fsErr(e));
    }));
    subs.push(fb.fsM.onSnapshot(ref('site', 'config'), sn => {
      const d = sn.exists() ? sn.data() : null;
      cloud.siteGid = d && typeof d.gid === 'string' ? d.gid : null;
      cloud.siteFresh = !(sn.metadata && sn.metadata.fromCache);
      pickGuild(); render();
    }, () => { cloud.siteGid = null; pickGuild(); render(); }));
    loadClaims(user);
    subs.push(fb.fsM.onSnapshot(col('users', user.uid, 'bnet'), onBnet, e => { cloud.bnetFresh = true; setSync('error', fsErr(e)); houseWhenReady(); }));
    render();
  }

  function parseRemote(r, id) {
    try {
      const c = migrateChar(JSON.parse(r.data), id);
      c.updatedAt = Number(r.updatedAt) || c.updatedAt;
      return c;
    } catch { return null; }
  }

  function onChars(snap) {
    const first = firstChars;
    firstChars = false;
    cloud.charsLoaded = true;
    const fromCache = !!(snap.metadata && snap.metadata.fromCache); // offline: the list may be incomplete
    const seen = new Set();
    const changed = new Set();
    let removed = false;
    for (const d of snap.docs) {
      seen.add(d.id);
      syncedIds()[d.id] = true;
      if (d.metadata && d.metadata.hasPendingWrites) continue; // echo of our own save
      const r = d.data();
      const rAt = Number(r.updatedAt) || 0;
      const local = L.chars[d.id];
      if (!local || rAt > local.updatedAt) {
        const c = parseRemote(r, d.id);
        if (c) {
          // saved by a tab still on the version before dual spec: keep the off spec and save it again
          if (keepOffSpec(c, local)) { c.updatedAt = Math.max(Date.now(), rAt + 1); dirty.add(d.id); }
          takeBnet(c, local);
          L.chars[d.id] = c; changed.add(d.id);
        }
      } else {
        const remote = parseRemote(r, d.id);
        // the copy here is from before dual spec: take the off spec from the cloud
        keepOffSpec(local, remote);
        if (rAt < local.updatedAt) {
          // newer here: changes made on this computer that never reached the cloud (made offline, say), so upload them
          dirty.add(d.id);
        } else if (remote && preDual.has(remote) && local.spec2 && !preDual.has(local)) {
          // an old tab in this browser saved it without the off spec: save it again with it. Same timestamp on purpose:
          // a newer one would reach that tab through this browser's storage first, and it would upload its copy again.
          dirty.add(d.id);
        }
      }
    }
    const gone = [];
    for (const id of Object.keys(L.chars)) {
      if (seen.has(id) || dirty.has(id) || fromCache) continue;
      // synced before but gone from the cloud: deleted on another computer (or in the database)
      if (syncedIds()[id]) { delete L.chars[id]; delete syncedIds()[id]; removed = true; gone.push(id); }
      else dirty.add(id); // new on this computer: upload
    }
    // ...so it leaves the guild roster too
    if (G.approved) for (const id of gone) fb.fsM.deleteDoc(ref('guilds', G.gid, 'chars', `${uid()}_${id}`)).catch(() => {});
    if (!fromCache && !cloud.charsFresh) { cloud.charsFresh = true; publishWhenReady(); houseWhenReady(); }
    syncCur();
    persist();
    if (dirty.size) queuePush();
    else setSync('ok', first ? 'Characters loaded from the cloud.' : 'Up to date.');
    if (changed.size || removed || first) render();
    if (G.approved) for (const id of changed) publishCard(L.chars[id]).catch(() => {});
  }

  // A character from the cloud carries no Battle.net data (that has its own documents): keep this computer's, or the cloud's if newer
  function takeBnet(c, local) {
    if (hasBnet(c)) { dirty.add(c.id); bnetDirty.add(c.id); } // saved before the split: move it to its own document
    if (local && (local.bnetAt || 0) > (c.bnetAt || 0)) { c.worn = local.worn; c.avatar = local.avatar; c.level = local.level; c.rank = local.rank ?? null; c.bnetAt = local.bnetAt; }
    const r = cloud.bnetDocs[c.id];
    if (r && r.at > (c.bnetAt || 0)) setBnetFrom(c, r);
  }
  function onBnet(snap) {
    const fromCache = !!(snap.metadata && snap.metadata.fromCache);
    const seen = new Set();
    let changed = false;
    for (const d of snap.docs) {
      seen.add(d.id);
      if (d.metadata && d.metadata.hasPendingWrites) continue; // echo of our own save
      let r;
      try { r = JSON.parse(d.data().data); r.at = Number(r.at) || 0; } catch { continue; }
      cloud.bnetDocs[d.id] = r;
      const c = L.chars[d.id];
      if (c && r.at > (c.bnetAt || 0)) {
        setBnetFrom(c, r); changed = true;
        if (cloud.charsFresh && cloud.bnetFresh && hasAccess()) autoTickNote(autoTick(c));
      }
    }
    if (!fromCache) {
      for (const id of Object.keys(cloud.bnetDocs)) {
        if (seen.has(id)) continue;
        // deleted elsewhere, or expired: the same data goes here
        const c = L.chars[id];
        if (c && hasBnet(c) && c.bnetAt <= cloud.bnetDocs[id].at) { c.worn = null; c.avatar = null; c.level = null; c.rank = null; c.bnetAt = 0; changed = true; }
        delete cloud.bnetDocs[id];
      }
    }
    if (changed) { persist(); render(); }
    if (!fromCache && !cloud.bnetFresh) { cloud.bnetFresh = true; houseWhenReady(); }
  }

  function onProfile(snap) {
    const d = snap.exists() ? snap.data() : {};
    const rp = obj(d.prefs);
    if ((Number(rp.updatedAt) || 0) > (L.prefs.updatedAt || 0) && rp.raid) {
      L.prefs = { raid: { day: Number(rp.raid.day) % 7, time: String(rp.raid.time || '20:00') }, auto: rp.auto !== false, updatedAt: Number(rp.updatedAt) };
      persist();
      render();
    } else if ((L.prefs.updatedAt || 0) > (Number(rp.updatedAt) || 0)) {
      profileDirty = true;
      queuePush();
    }
    cloud.profileGuild = d.guild || null;
    cloud.profileFresh = !(snap.metadata && snap.metadata.fromCache);
    pickGuild();
    G.loading = false;
    if (UI.join && !UI.join.name) loadInviteName();
    render();
  }

  function queuePush(id) {
    if (id) dirty.add(id);
    if (!cloud.user || !fb || !hasAccess()) return; // kept until you're let in
    clearTimeout(pushTimer);
    setSync('pending', 'Saving…');
    pushTimer = setTimeout(flush, 800);
  }
  // Battle.net data: its own document per character, which the Worker's daily clean-up deletes once past expireAt
  async function saveBnet() {
    const ids = [...bnetDirty];
    bnetDirty.clear();
    try {
      for (const id of ids) {
        const c = L.chars[id];
        if (c && hasBnet(c) && c.bnetAt) {
          if (cloud.bnetDocs[id] && cloud.bnetDocs[id].at === c.bnetAt) continue; // the cloud has it already
          const r = { at: c.bnetAt, worn: c.worn, avatar: c.avatar, level: c.level, rank: c.rank ?? null };
          await fb.fsM.setDoc(bnetRef(id), { data: JSON.stringify(r), expireAt: fb.fsM.Timestamp.fromMillis(c.bnetAt + BNET_KEEP) });
          cloud.bnetDocs[id] = r;
        } else if (cloud.bnetDocs[id] || !c) {
          await fb.fsM.deleteDoc(bnetRef(id));
          delete cloud.bnetDocs[id];
        }
      }
    } catch (e) { ids.forEach(id => bnetDirty.add(id)); throw e; }
  }
  async function flush() {
    if (!cloud.user || !fb || !hasAccess()) return;
    clearTimeout(pushTimer); pushTimer = null;
    if (pushing) { again = true; return; }
    pushing = true;
    setSync('syncing', 'Saving…');
    const slow = setTimeout(() => { if (pushing) { net.down = true; setSync('offline', OFFLINE_MSG); } }, 6000);
    const ids = [...dirty];
    dirty.clear();
    const prefs = profileDirty;
    profileDirty = false;
    try {
      for (const id of ids) {
        const c = L.chars[id];
        if (!c) {
          if (!deletedIds.has(id)) continue; // gone from this computer (signed out in another tab), not deleted: keep the cloud copy
          await fb.fsM.deleteDoc(charRef(id));
          await fb.fsM.deleteDoc(bnetRef(id));
          delete cloud.bnetDocs[id];
          deletedIds.delete(id);
          delete syncedIds()[id];
          if (G.approved) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'chars', `${uid()}_${id}`)).catch(() => {});
          continue;
        }
        await fb.fsM.setDoc(charRef(id), {
          v: 2, name: c.name, race: c.race, faction: FACTIONS[factionOf(c)], cls: c.cls, spec: c.spec,
          updatedAt: c.updatedAt, data: JSON.stringify(cloudChar(c)), savedAt: fb.fsM.serverTimestamp(),
        });
        syncedIds()[id] = true;
        // the guild copy is secondary: if the guild refuses it (just removed, say), your own save still counts
        if (G.approved) await publishCard(c).catch(() => {});
      }
      if (prefs) await setProfile({ prefs: L.prefs });
      await saveBnet();
      persist();
      net.down = false; // the cloud answered, so we're connected
      setSync('ok', 'Saved to the cloud.');
    } catch (e) {
      ids.forEach(id => dirty.add(id));
      if (prefs) profileDirty = true;
      setSync('error', fsErr(e));
    } finally {
      clearTimeout(slow);
      pushing = false;
      if (again) { again = false; flush(); }
    }
  }

  // Signing in happens on Battle.net's own page, through the Worker, which sends you back here with a sign-in token.
  function signIn({ after = '' } = {}) {
    try { sessionStorage.setItem('bnetBack', location.hash); sessionStorage.setItem('bnetAfter', after); } catch { /* blocked: you come back on the first tab */ }
    setSync('syncing', 'Taking you to Battle.net…');
    if (!cloud.user) render();
    const to = location.origin + location.pathname + location.search;
    location.href = `${new URL('login', new URL(BNET_URL, location.href)).href}?to=${encodeURIComponent(to)}&chars=1`;
  }
  async function finishBnetSignIn(token) {
    setSync('syncing', 'Signing you in…');
    try {
      const { user } = await fb.authM.signInWithCustomToken(fb.auth, token);
      bnetSigning = false;
      loadClaims(user); // signing in again as the same account: its new guild check
      if (BNET_BACK.chars !== undefined) { L.bnetChars = { owner: user.uid, at: Date.now(), list: BNET_BACK.chars }; persist(); render(); }
      const tag = (await user.getIdTokenResult()).claims.battletag;
      if (typeof tag === 'string' && tag && user.displayName !== tag) {
        await fb.authM.updateProfile(user, { displayName: tag });
        if (cloud.user && cloud.user.uid === user.uid) { cloud.user.name = tag; setSync(cloud.status, cloud.msg); render(); }
      }
    } catch (e) {
      const wasSigning = bnetSigning;
      bnetSigning = false;
      if (wasSigning) {
        cloud.loading = false;
        bnetNote = authErr(e);
        onAuth(fb.auth.currentUser);
      }
    }
  }
  // Save every pending change to the cloud. Gives up after `ms` (for example when offline); returns true when all is saved.
  async function saveEverything(ms = 10000) {
    const until = Date.now() + ms;
    const work = (async () => {
      let first = true;
      while (Date.now() < until && (first || pushing || pushTimer || dirty.size || profileDirty)) {
        if (pushing) { await new Promise(r => setTimeout(r, 150)); continue; }
        first = false;
        await flush();
        if (cloud.status === 'error') return;
      }
    })();
    await Promise.race([work, new Promise(r => setTimeout(r, ms))]);
    return !pushing && !pushTimer && !dirty.size && !profileDirty && cloud.status !== 'error';
  }

  // Signing out saves everything, then removes your characters from this computer: they come back when you sign in again.
  async function signOutCloud() {
    if (!fb || !cloud.user) return;
    if (!confirm('Sign out on this computer?\n\nYour characters are saved in the cloud and disappear from this computer until you sign in again.')) return;
    setSync('syncing', 'Saving everything before you sign out…');
    if (!(await saveEverything())) {
      if (cloud.status !== 'error') { net.down = true; setSync('offline', OFFLINE_MSG); }
      alert('Your latest changes could not be saved to the cloud yet, so you are still signed in and nothing is lost.\n\nCheck your internet connection and try again.');
      return;
    }
    // stop listening first, so nothing from the cloud lands on this computer after it is cleared
    stopAll(subs);
    setGuild(null);
    clearTimeout(pushTimer); pushTimer = null;
    dirty.clear(); deletedIds.clear(); profileDirty = false;
    L = emptyStore();
    syncCur();
    UI.addChar = false; UI.slot = 'head';
    try { localStorage.removeItem(LS_V1); } catch { /* ignore */ }
    persist();
    await fb.authM.signOut(fb.auth);
    toast('Signed out. Sign in again to get your characters back.');
  }

  function syncBoxInner() {
    const time = cloud.at ? ` · ${cloud.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    if (!cloudReady) {
      return `<div class="syncstate">${esc(cloud.msg)}</div>
        <p>Progress is saved in this browser. Use the backup code below to move it by hand.</p>`;
    }
    if (cloud.loading) return `<div class="syncstate">Connecting…</div>`;
    if (cloud.user) {
      return `<div class="syncstate ${cloud.status}">● ${esc(cloud.msg)}${time}</div>
        <p>Signed in as <b>${esc(cloud.user.name)}</b>. Every change is saved to the cloud straight away and shows up on your other computers, even while both are open.</p>
        <div class="row"><button class="btn" data-act="syncnow">Sync now</button><button class="btn dark" data-act="signout">Sign out</button></div>`;
    }
    return `${cloud.status === 'error' ? `<div class="syncstate error">${esc(cloud.msg)}</div>` : ''}
      <p>Sign in with Battle.net on every computer you play on and your characters follow you. Nothing to copy or paste. Only you can see your progress; your guild sees what you share there.</p>
      <div class="row">${BNET_SIGNIN()}</div>
      <p class="fineprint">Battle.net asks you once to allow BiSbound. Use the same Battle.net account on every computer. ${BNET_NOTE}</p>`;
  }

  /* ---------- guild sync ---------- */
  // Can this sign-in use the site? ok, checking (still finding out), recheck (sign in again), none (not in the guild),
  // profile or blizzard (the guild check couldn't run), blocked (a guest an officer took out). firestore.rules decides
  // the same way; this only shows it.
  function accessState() {
    if (!SITE || !cloud.user || cloud.user.uid === WEBMASTER_UID) return 'ok';
    const c = cloud.claims;
    if (!c) return 'checking';
    if (c.guild === SITE.name && Date.now() - cloud.authAt < RECHECK_MS) return 'ok';
    if (G.me && G.me.via === 'invite' && G.me.status === 'member') return 'ok'; // a guest
    if (cloud.siteGid === undefined || cloud.profileGuild === undefined || (G.gid && !G.meKnown)) return 'checking';
    if (G.me && G.me.via === 'invite' && G.me.status === 'blocked') return 'blocked';
    if (c.guild === SITE.name || !c.gc) return 'recheck';
    if (c.gerr) return c.gerr === 'profile' ? 'profile' : 'blizzard';
    return 'none';
  }
  function hasAccess() { return accessState() === 'ok'; } // hoisted: early callers are safe
  // What the Worker put in the sign-in: the guild check (gc, guild, bis, gchar, gerr) and when it was.
  async function loadClaims(user) {
    try {
      const t = await user.getIdTokenResult();
      if (!cloud.user || cloud.user.uid !== user.uid) return;
      cloud.claims = t.claims || {};
      cloud.authAt = Date.parse(t.authTime) || 0;
    } catch {
      if (cloud.user && cloud.user.uid === user.uid) cloud.claims = {};
    }
    autoJoin();
    G.noRaider = false; // a new sign-in: Raider or not, try again
    if (G.approved && G.me && raiderNow() !== G.raider) listenApproved(true);
    if (hasAccess() && (dirty.size || bnetDirty.size || profileDirty)) queuePush();
    houseWhenReady();
    render();
  }
  // Which guild the site shows: the site's guild (site/config), else the one in your profile (from before).
  function pickGuild() {
    if (cloud.siteGid === undefined || cloud.profileGuild === undefined) return; // still loading
    setGuild(cloud.siteGid || cloud.profileGuild || null);
    autoJoin(); // the site's guild may only now be known (the webmaster's first visit)
    if (!cloud.user || cloud.user.uid !== WEBMASTER_UID || cloud.siteGid !== null) return;
    // The webmaster sets the site up, once: points it at the guild from before, or starts the guild page when there is
    // none (only on the cloud's own answer, so a stale copy on this computer can't start a second one).
    // Denied: the new rules aren't in yet; it's tried again on the next visit.
    const quiet = e => { if (!e || e.code !== 'permission-denied') setSync('error', fsErr(e)); };
    if (cloud.profileGuild) fb.fsM.setDoc(ref('site', 'config'), { gid: cloud.profileGuild }).catch(quiet);
    else if (SITE && cloud.siteFresh && cloud.profileFresh && !cloud.settingUp) {
      cloud.settingUp = true;
      render();
      const me = String((cloud.claims && cloud.claims.gchar) || (C && C.name) || 'Webmaster').slice(0, NAME_MAX);
      createGuild(SITE.name, me).catch(quiet).finally(() => { cloud.settingUp = false; render(); });
    }
  }
  // The status the sign-in gives in the site's guild: from the in-game rank (owner, officer, member); the webmaster leads.
  function rankStatus() {
    if (!SITE || !cloud.user) return null;
    if (cloud.user.uid === WEBMASTER_UID) return 'webmaster';
    const c = cloud.claims;
    if (!c || c.guild !== SITE.name || !(Date.now() - cloud.authAt < RECHECK_MS)) return null;
    return ['owner', 'officer', 'member'].includes(c.bis) ? c.bis : 'member';
  }
  // Raider or higher in the game (the sign-in's raid), an officer or the guild leader, or the webmaster: sees the
  // Raiders-only events, as firestore.rules isRaider(). Everyone else asks Firestore only for what has raiders == false.
  function raiderNow() {
    if (!cloud.user) return false;
    if (cloud.user.uid === WEBMASTER_UID) return true;
    const c = cloud.claims;
    if (!SITE || !c || c.guild !== SITE.name || !(Date.now() - cloud.authAt < RECHECK_MS)) return false;
    return c.raid === true || c.bis === 'owner' || c.bis === 'officer';
  }
  // A sign-in from before Raiders-only events (gc 1) doesn't say whether a member is a Raider: signing in again does.
  const rankUnknown = () => !!(cloud.user && cloud.user.uid !== WEBMASTER_UID && cloud.claims && SITE && cloud.claims.guild === SITE.name
    && cloud.claims.bis === 'member' && !(Number(cloud.claims.gc) >= 2) && G.me && (G.me.via || 'game') === 'game');
  // In the guild in the game: join the site's guild by yourself, and keep your status in step with your rank.
  function autoJoin() {
    if (!fb || !cloud.user || !G.gid || G.gid !== cloud.siteGid || !G.meKnown || G.joining || UI.deleting) return;
    const want = rankStatus();
    const me = G.me;
    if (!want || (me && (me.status === 'blocked' || (me.status === want && (me.via || 'game') === 'game')))) return;
    G.joining = true;
    const name = String((me && me.name) || (cloud.claims && cloud.claims.gchar) || cloud.user.name || 'Member').slice(0, NAME_MAX);
    const data = me ? { status: want, via: 'game' } : { name, status: want, via: 'game', joinedAt: fb.fsM.serverTimestamp() };
    fb.fsM.setDoc(ref('guilds', G.gid, 'members', uid()), data, { merge: true })
      .catch(e => setSync('error', fsErr(e)))
      .finally(() => { G.joining = false; });
  }
  function setGuild(gid) {
    if (gid === G.gid && (gid || !G.removed)) return;
    dropWhoSim(); // a guildmate's sim goes with the guild: sign-out, another account, another guild
    stopAll(gsubs); stopAll(gApprovedSubs);
    Object.assign(G, { gid, guild: null, me: null, meKnown: false, members: [], cards: [], events: [], signups: [], away: {}, comps: {}, reserves: [], invite: null, approved: false, officer: false, raider: false, noRaider: false, removed: false, publishSoon: false, wait: new Set() });
    if (!gid || !fb || !cloud.user) return;
    G.wait.add('guild');
    gsubs.push(fb.fsM.onSnapshot(ref('guilds', gid), s => { G.wait.delete('guild'); G.guild = s.exists() ? s.data() : null; render(); }, () => { G.wait.delete('guild'); render(); }));
    gsubs.push(fb.fsM.onSnapshot(ref('guilds', gid, 'members', uid()), onMyMember, e => setSync('error', fsErr(e))));
  }
  function onMyMember(snap) {
    const wasApproved = G.approved;
    const wasOfficer = G.officer;
    const wasStatus = G.me ? G.me.status : null;
    G.meKnown = true;
    if (!snap.exists()) {
      stopAll(gApprovedSubs);
      // in the guild in the game: about to join by yourself, so not "removed"
      const joining = !!rankStatus() && G.gid === cloud.siteGid;
      Object.assign(G, { me: null, members: [], cards: [], events: [], signups: [], away: {}, comps: {}, reserves: [], invite: null, approved: false, officer: false, removed: !joining, publishSoon: false, wait: new Set() });
      autoJoin();
      render();
      return;
    }
    G.me = snap.data();
    autoJoin();
    G.removed = false;
    G.approved = approvedStatus(G.me.status);
    G.officer = ['officer', 'owner', 'webmaster'].includes(G.me.status);
    // an officer's status changing (leader to officer, or to webmaster) restarts them too: the invite code's listener
    // was refused while the old status no longer matched the sign-in's rank; and so does becoming a Raider or not
    if (G.approved !== wasApproved || G.officer !== wasOfficer || (G.officer && G.me.status !== wasStatus)
      || (G.approved && (raiderNow() && !G.noRaider) !== G.raider)) listenApproved(wasApproved);
    render();
  }
  // The guild's lists, for an approved member. A Raider (raiderNow) gets everything; anyone else asks for the events,
  // sign-ups, reserves and raid groups with raiders == false, the only ones firestore.rules lets them read.
  let listenGen = 0;
  function listenApproved(wasApproved) {
    const gen = ++listenGen;
    stopAll(gApprovedSubs);
    G.members = []; G.cards = []; G.events = []; G.signups = []; G.away = {}; G.comps = {}; G.reserves = []; G.discord = null; G.dlinks = []; G.invite = null;
    const LISTS = ['members', 'chars', 'events', 'signups'];
    LISTS.forEach(k => G.wait.delete(k));
    G.raider = G.approved && raiderNow() && !G.noRaider;
    if (G.approved) {
      const gid = G.gid;
      LISTS.forEach(k => G.wait.add(k));
      const failed = k => () => { G.wait.delete(k); render(); };
      const only = c => (G.raider ? c : fb.fsM.query(c, fb.fsM.where('raiders', '==', false)));
      // refused although the sign-in looked like a Raider's: ask again for what everyone sees
      const lost = k => e => {
        if (gen !== listenGen) return; // an answer for lists asked for before
        if (G.raider && e && e.code === 'permission-denied') { G.noRaider = true; listenApproved(true); render(); } else failed(k)();
      };
      gApprovedSubs.push(fb.fsM.onSnapshot(col('guilds', gid, 'members'), s => { G.wait.delete('members'); G.members = s.docs.map(d => ({ uid: d.id, ...d.data() })); render(); }, failed('members')));
      gApprovedSubs.push(fb.fsM.onSnapshot(col('guilds', gid, 'chars'), s => {
        G.wait.delete('chars');
        G.cards = s.docs.map(d => d.data()).filter(x => x && x.uid);
        publishWhenReady(); // compare with what the guild already has
        render();
      }, failed('chars')));
      gApprovedSubs.push(fb.fsM.onSnapshot(only(col('guilds', gid, 'events')), s => { G.wait.delete('events'); G.events = s.docs.map(d => ({ ...d.data(), id: d.id })).filter(e => typeof e.start === 'number' && typeof e.dur === 'number'); fixRaiders(); render(); }, lost('events')));
      gApprovedSubs.push(fb.fsM.onSnapshot(only(col('guilds', gid, 'signups')), s => { G.wait.delete('signups'); G.signups = s.docs.map(d => d.data()).filter(x => x && x.eid && x.uid); fixRaiders(); render(); }, lost('signups')));
      gApprovedSubs.push(fb.fsM.onSnapshot(only(col('guilds', gid, 'comps')), s => { G.comps = Object.fromEntries(s.docs.map(d => [d.id, d.data()])); fixRaiders(); render(); }, lost('comps')));
      gApprovedSubs.push(fb.fsM.onSnapshot(only(col('guilds', gid, 'reserves')), s => {
        G.reserves = s.docs.map(d => d.data()).filter(x => x && x.eid && x.uid && Array.isArray(x.items)).map(x => ({ ...x, items: x.items.map(Number).filter(Number.isInteger) }));
        fixRaiders();
        render();
      }, lost('reserves')));
      gApprovedSubs.push(fb.fsM.onSnapshot(col('guilds', gid, 'away'), s => { G.away = Object.fromEntries(s.docs.map(d => [d.id, cleanAway(d.data())])); render(); }, () => {}));
      // the Discord bot: its settings, and the linked Discord accounts (yours; officers see everyone's)
      gApprovedSubs.push(fb.fsM.onSnapshot(ref('guilds', gid, 'bot', 'config'), s => { G.discord = s.exists() ? s.data() : null; render(); }, () => {}));
      const dq = G.officer ? col('guilds', gid, 'dlinks') : fb.fsM.query(col('guilds', gid, 'dlinks'), fb.fsM.where('uid', '==', uid()));
      gApprovedSubs.push(fb.fsM.onSnapshot(dq, s => { G.dlinks = s.docs.map(d => ({ ...d.data(), id: d.id })).filter(x => x && x.uid); renewDlink(); render(); }, () => {}));
      if (G.officer) gApprovedSubs.push(fb.fsM.onSnapshot(ref('guilds', gid, 'secret', 'invite'), s => { G.invite = s.exists() ? s.data().code : null; render(); }, () => {}));
      if (!wasApproved) G.publishSoon = true;
    }
  }
  async function raidersOf(eid, v) {
    const docs = [...G.signups.filter(x => x.eid === eid).map(x => ['signups', `${eid}_${x.uid}`]), ...G.reserves.filter(x => x.eid === eid).map(x => ['reserves', `${eid}_${x.uid}`]),
      ...(G.comps[eid] ? [['comps', eid]] : [])];
    for (const [k, id] of docs) await fb.fsM.setDoc(ref('guilds', G.gid, k, id), { raiders: v }, { merge: true }).catch(e => console.warn('raiders', k, (e && e.code) || e));
  }
  // Officers: give each sign-up, soft reserve and raid group the raiders its event has (and an event from before
  // Raiders-only events raiders: false), so the others' queries (raiders == false) find exactly theirs. Runs as the
  // lists come in; each document is tried once per page. Firestore tells the lists about a write before it's done (and not
  // again after), so whatever comes in meanwhile makes it look once more when it's done.
  const raidersTried = new Set();
  let raidersBusy = false, raidersAgain = false;
  async function fixRaiders() {
    if (!G.officer || !G.raider || G.wait.has('events') || !fb) return;
    if (raidersBusy) { raidersAgain = true; return; }
    const want = new Map(G.events.map(e => [e.id, e.raiders === true]));
    const jobs = [];
    for (const e of G.events) if (typeof e.raiders !== 'boolean') jobs.push(['events', e.id, false]);
    for (const x of G.signups) if (want.has(x.eid) && x.raiders !== want.get(x.eid)) jobs.push(['signups', `${x.eid}_${x.uid}`, want.get(x.eid)]);
    for (const x of G.reserves) if (want.has(x.eid) && x.raiders !== want.get(x.eid)) jobs.push(['reserves', `${x.eid}_${x.uid}`, want.get(x.eid)]);
    for (const [id, x] of Object.entries(G.comps)) if (want.has(id) && x.raiders !== want.get(id)) jobs.push(['comps', id, want.get(id)]);
    const todo = jobs.filter(([k, id, v]) => !raidersTried.has(`${k}/${id}:${v}`));
    if (!todo.length) return;
    raidersBusy = true; raidersAgain = false;
    const gid = G.gid;
    try {
      for (const [k, id, v] of todo) {
        raidersTried.add(`${k}/${id}:${v}`);
        if (G.gid !== gid) break;
        await fb.fsM.setDoc(ref('guilds', gid, k, id), { raiders: v }, { merge: true }).catch(e => console.warn('raiders', k, (e && e.code) || e));
      }
    } finally {
      raidersBusy = false;
      if (raidersAgain) { raidersAgain = false; fixRaiders(); }
    }
  }

  // the character itself, never the off-spec view; auto: the roster refresh may update it while you're away (Settings)
  const cardOf = c => ({ ...CORE.cardOf(L.chars[c.id] || c, uid()), auto: L.prefs.auto !== false });
  const cardKey = CORE.cardKey;
  async function publishCard(c) {
    if (!c || !G.gid) return;
    const card = cardOf(c);
    const old = G.cards.find(x => x.uid === card.uid && x.charId === card.charId);
    if (old && cardKey(old) === cardKey(card)) return; // nothing new for the guild: save a write
    await fb.fsM.setDoc(ref('guilds', G.gid, 'chars', `${uid()}_${c.id}`), card);
  }
  // Share all your characters with the guild once both lists are in: what the guild has, and your own from the cloud.
  // Sharing earlier would put back a character that was deleted elsewhere but is still in this browser.
  function publishWhenReady() {
    if (!G.publishSoon || !G.approved || G.wait.has('chars') || !cloud.charsFresh) return;
    G.publishSoon = false;
    publishAll();
  }
  async function publishAll() {
    if (!G.approved || !cloud.user) return;
    try {
      for (const c of Object.values(L.chars)) await publishCard(c);
      // remove cards of characters deleted here
      for (const card of G.cards.filter(x => x.uid === uid() && !L.chars[x.charId])) {
        await fb.fsM.deleteDoc(ref('guilds', G.gid, 'chars', `${uid()}_${card.charId}`)).catch(() => {});
      }
    } catch (e) { setSync('error', fsErr(e)); }
  }

  async function guildOp(fn) {
    try {
      if (!fb || !cloud.user) throw new Error('Sign in first.');
      await fn();
    } catch (e) {
      toast(esc(e && e.code === 'permission-denied' ? 'Not allowed: the guild refused this. The invite link may be old, or you are not an officer.' : ((e && e.message) || String(e))));
    }
    render();
  }
  const randomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join('');

  // The guild page starts by itself: on the webmaster's first visit when there is none (pickGuild). No one can delete it here.
  async function createGuild(name, me) {
    if (G.gid) throw new Error('You are already in a guild.');
    const gref = fb.fsM.doc(col('guilds'));
    const gid = gref.id;
    await fb.fsM.setDoc(gref, { name, owner: uid(), createdAt: fb.fsM.serverTimestamp() });
    await fb.fsM.setDoc(ref('guilds', gid, 'members', uid()), { name: me, status: 'webmaster', via: 'game', joinedAt: fb.fsM.serverTimestamp() });
    await fb.fsM.setDoc(ref('guilds', gid, 'secret', 'invite'), { code: randomCode() }); // officers only: after the member document
    await fb.fsM.setDoc(ref('site', 'config'), { gid });
    await setProfile({ guild: gid });
    toast(`The guild page for <b>${esc(name)}</b> is set up. Members join by themselves when they sign in.`);
  }
  async function loadInviteName() {
    if (!UI.join || !fb || !cloud.user) return;
    try {
      const s = await fb.fsM.getDoc(ref('guilds', UI.join.gid));
      UI.join.name = s.exists() ? s.data().name : 'a guild that no longer exists';
    } catch { UI.join.name = 'a guild'; }
    render();
  }
  // A guest asking to join with the invite link (an officer lets them in)
  async function joinGuild(gid, code, me) {
    try {
      // an entry from before the guild check (not in the guild in the game): make way for the guest request
      if (G.gid === gid && G.me && G.me.status !== 'blocked' && G.me.via !== 'invite') await fb.fsM.deleteDoc(ref('guilds', gid, 'members', uid()));
      await fb.fsM.setDoc(ref('guilds', gid, 'members', uid()), { name: me, status: 'pending', code, via: 'invite', joinedAt: fb.fsM.serverTimestamp() });
    } catch (e) {
      if (e && e.code === 'permission-denied') throw new Error('This invite link no longer works. Ask your guild for a new one.');
      throw e;
    }
    if (hasAccess()) await setProfile({ guild: gid }).catch(() => {});
    UI.join = null;
    history.replaceState(null, '', tabHash());
    toast('Request sent. An officer lets you in.');
  }
  // Raid groups. u goes to group g (0: out of the groups), or swaps places with other.
  function placeInGroup(e, u, g, other) {
    const c = compOf(e), groups = { ...c.groups };
    const put = (x, k) => { if (k) groups[x] = k; else delete groups[x]; };
    if (other) {
      const a = groups[u] || 0, b = groups[other] || 0;
      if (a === b) { render(); return; }
      put(u, b); put(other, a);
    } else {
      if ((groups[u] || 0) === g) { render(); return; }
      if (g && Object.entries(groups).filter(([x, k]) => k === g && x !== u).length >= 5) { toast(`Group ${g} is full. Drop on a player to swap.`); render(); return; }
      put(u, g);
    }
    saveComp(e, groups, c.pub);
  }
  function saveComp(e, groups, pub, msg) {
    if (!G.officer || !e) return;
    const ok = new Set(signupsOf(e.id).map(x => x.uid));
    const clean = Object.fromEntries(Object.entries(groups).filter(([u, g]) => ok.has(u) && Number.isInteger(g) && g >= 1 && g <= 8));
    guildOp(async () => {
      await fb.fsM.setDoc(ref('guilds', G.gid, 'comps', e.id), { groups: clean, pub: !!pub, raiders: e.raiders === true, by: uid(), at: Date.now() });
      if (msg) toast(msg);
    });
  }
  // Your soft reserves for an event: the items, or none (the document goes).
  function saveReserve(e, items, msg) {
    if (!G.approved || !G.me || !e) return;
    if (!suOpen(e)) { toast('Reserves for this event are locked: sign-ups are closed.'); render(); return; }
    const su = mySignup(e.id);
    if (!su || !SR_IN.includes(su.status)) { toast('Sign up as Coming, Late or Bench first.'); render(); return; }
    const ok = new Set(lootOf(e).map(d => d.id)), hard = new Set(hrOf(e)), max = srOf(e);
    const list = [...new Set(items.map(Number).map(dropOf))].filter(id => ok.has(id) && !hard.has(id));
    if (list.length > max) { toast(`You have ${max} reserves already: take one off first.`); render(); return; }
    const r = ref('guilds', G.gid, 'reserves', `${e.id}_${uid()}`);
    guildOp(async () => {
      if (list.length) await fb.fsM.setDoc(r, { eid: e.id, uid: uid(), name: G.me.name, char: su.char, cls: su.cls, items: list, raiders: e.raiders === true, at: Date.now() });
      else await fb.fsM.deleteDoc(r);
      if (msg) toast(msg);
    });
  }
  // Officers: take one item off someone's reserves (a mistake, say).
  function dropReserve(sid, id) {
    const r = G.reserves.find(x => `${x.eid}_${x.uid}` === sid);
    if (!G.officer || !r || !r.items.some(x => dropOf(x) === id)) return;
    const name = dropName(id);
    if (!confirm(`Take ${r.char}'s reserve on ${name} off?`)) return;
    const items = r.items.filter(x => dropOf(x) !== id), dref = ref('guilds', G.gid, 'reserves', sid);
    guildOp(async () => {
      if (items.length) await fb.fsM.setDoc(dref, { ...r, items, at: Date.now() });
      else await fb.fsM.deleteDoc(dref);
      toast(`${esc(r.char)}'s reserve on ${esc(name)} is off`);
    });
  }
  // Officers: the hard reserves of an event. An item that becomes one comes off everyone's soft reserves.
  function saveHard(e, list, msg) {
    if (!G.officer || !e) return;
    const ok = new Set(lootOf(e).map(d => d.id));
    const hr = [...new Set(list.map(Number).map(dropOf))].filter(id => ok.has(id)).slice(0, 50);
    const { id: eid, ...data } = e;
    guildOp(async () => {
      await fb.fsM.setDoc(ref('guilds', G.gid, 'events', eid), { ...data, raiders: data.raiders === true, hr });
      const set = new Set(hr);
      let off = 0;
      for (const r of G.reserves.filter(x => x.eid === eid && x.items.some(i => set.has(dropOf(i))))) {
        const items = r.items.filter(i => !set.has(dropOf(i))), dref = ref('guilds', G.gid, 'reserves', `${r.eid}_${r.uid}`);
        off += r.items.length - items.length;
        if (items.length) await fb.fsM.setDoc(dref, { ...r, items, at: Date.now() });
        else await fb.fsM.deleteDoc(dref);
      }
      if (msg) toast(msg + (off ? ` (${off === 1 ? 'one soft reserve' : `${off} soft reserves`} came off)` : ''));
    });
  }
  // Your sign-up. who: "charId|1" for the off spec. status null: coming (or still late); 'keep': only the note changes.
  function saveSignup(f, who, status) {
    const ev = f && G.events.find(x => x.id === f.dataset.eid);
    const [charId, off] = String(who || '').split('|');
    const c = L.chars[charId];
    if (!ev || !c || !G.approved || !G.me) return;
    if (!suOpen(ev)) { toast('Sign-ups for this event are closed.'); render(); return; }
    const was = mySignup(ev.id);
    const onlyNote = status === 'keep';
    if (onlyNote) { if (!was) return; status = was.status; }
    if (!status) status = was && SU_IN.includes(was.status) ? was.status : 'yes';
    if (!SU_STATUS[status]) return;
    const spec = off === '1' && c.spec2 ? c.spec2 : c.spec;
    const note = String((f.elements.note || {}).value || '').trim().slice(0, 80);
    if (was && was.status === status && was.charId === charId && was.spec === spec && was.note === note) return;
    const sits = s => s !== 'no' && s !== 'maybe';
    const doc = {
      eid: ev.id, uid: uid(), name: G.me.name, charId, char: c.name, cls: c.cls, spec, role: (SPECS[`${c.cls}-${spec}`] || {}).role || 'dps',
      status, note, raiders: ev.raiders === true,
      // an officer's confirm or bench stays while you come (or sit out) with the same character and spec
      pick: was && was.pick && sits(was.status) && sits(status) && was.charId === charId && was.spec === spec ? was.pick : '',
      // your place in line stays while you keep coming, also with another character; (re)joining puts you at the end
      at: was && was.at && (was.status === status || (SU_IN.includes(was.status) && SU_IN.includes(status))) ? was.at : Date.now(),
    };
    guildOp(async () => {
      await fb.fsM.setDoc(ref('guilds', G.gid, 'signups', `${ev.id}_${uid()}`), doc);
      discordSync([ev.id]);
      const st = myState(ev);
      if (onlyNote) { toast(note ? 'Note saved' : 'Note removed'); return; }
      toast(`${esc(ev.title)}: ${esc(st ? st.label : SU_STATUS[status])}${status === 'no' ? '' : ` as ${esc(c.name)}`}${st && st.k === 'bench' && SU_IN.includes(status) ? ' (the raid is full)' : ''}`);
    });
  }
  // Away from a day until a day: you show as Absent on those events, also the ones you already answered.
  function saveAway(data) {
    if (!G.approved || !G.me) return;
    const from = String(data.from || ''), to = String(data.to || ''), today = ymd(new Date());
    if (!YMD.test(from) || !YMD.test(to) || to < from || to < today) { toast('Pick when you leave and when you are back, from today on.'); return; }
    const note = String(data.note || '').trim().slice(0, 60);
    const list = awayList(uid()).filter(r => r.to >= today).concat({ from, to, note }).sort((a, b) => a.from.localeCompare(b.from)).slice(-20);
    guildOp(async () => {
      await fb.fsM.setDoc(ref('guilds', G.gid, 'away', uid()), { uid: uid(), name: G.me.name, list, at: Date.now() });
      const changed = [];
      for (const e of G.events.filter(x => x.signup && suOpen(x) && from <= evDay(x) && evDay(x) <= to)) {
        const m = mySignup(e.id);
        if (m && m.status !== 'no') { await fb.fsM.setDoc(ref('guilds', G.gid, 'signups', `${e.id}_${uid()}`), { ...m, status: 'no', pick: '', note: m.note || note || 'Away', raiders: e.raiders === true }); changed.push(e.id); }
      }
      discordSync(changed);
      toast(`Away ${esc(fmtRange({ from, to }))}`);
    });
  }
  function removeAway(from, to) {
    const today = ymd(new Date());
    const list = awayList(uid()).filter(r => r.to >= today && !(r.from === from && r.to === to));
    guildOp(() => (list.length ? fb.fsM.setDoc(ref('guilds', G.gid, 'away', uid()), { uid: uid(), name: G.me.name, list, at: Date.now() })
      : fb.fsM.deleteDoc(ref('guilds', G.gid, 'away', uid()))));
  }
  // what someone leaving takes along: their sign-ups (the bot's posts follow) and their Discord link
  const upcomingOf = u => G.signups.filter(x => x.uid === u).map(x => x.eid).filter(eid => { const e = G.events.find(y => y.id === eid); return e && evEnd(e) > Date.now(); });
  async function dropDlinks(u, gid = G.gid) { for (const l of G.dlinks.filter(x => x.uid === u)) await fb.fsM.deleteDoc(ref('guilds', gid, 'dlinks', l.id)).catch(() => {}); }
  // A Discord-only player declined, removed or blocked here: the bot's notice in the officers' channel says so, and a
  // declined or removed player's Battle.net ids go now (else at the bot's next daily check)
  function discordGone(u, act, name) {
    const did = (/^discord-(\d{5,25})$/.exec(u || '') || [])[1];
    if (did && G.discord) workerPost('discord/vouch', { did, act, name: String(name || '').slice(0, 100) }).catch(() => {});
  }
  async function blockMember(m) {
    const evs = upcomingOf(m);
    await fb.fsM.deleteDoc(ref('guilds', G.gid, 'away', m)).catch(() => {});
    for (const su of G.signups.filter(x => x.uid === m)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'signups', `${su.eid}_${m}`)).catch(() => {});
    for (const r of G.reserves.filter(x => x.uid === m)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'reserves', `${r.eid}_${m}`)).catch(() => {});
    await dropDlinks(m);
    discordSync(evs);
    for (const card of G.cards.filter(x => x.uid === m)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'chars', `${m}_${card.charId}`));
    await setMember(m, { status: 'blocked' });
    discordGone(m, 'blocked');
  }
  const setMember = (m, data) => fb.fsM.setDoc(ref('guilds', G.gid, 'members', m), data, { merge: true });
  async function removeMember(m) {
    const evs = upcomingOf(m), was = G.members.find(x => x.uid === m);
    const gone = was && discordUid(m) ? [was.status === 'pending' ? 'declined' : 'removed', was.status === 'pending' ? discordName(was) : was.name] : null; // (before its link goes)
    await fb.fsM.deleteDoc(ref('guilds', G.gid, 'away', m)).catch(() => {});
    for (const su of G.signups.filter(x => x.uid === m)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'signups', `${su.eid}_${m}`)).catch(() => {});
    for (const r of G.reserves.filter(x => x.uid === m)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'reserves', `${r.eid}_${m}`)).catch(() => {});
    await dropDlinks(m);
    discordSync(evs);
    for (const card of G.cards.filter(x => x.uid === m)) await fb.fsM.deleteDoc(ref('guilds', G.gid, 'chars', `${m}_${card.charId}`));
    await fb.fsM.deleteDoc(ref('guilds', G.gid, 'members', m));
    if (gone) discordGone(m, ...gone);
  }
  // Officers: let a Discord-only player in, or change the characters they sign up as. The worker looks the names up on
  // Battle.net, keeps the ones in the guild, saves them as you (firestore.rules check that you're an officer) and checks
  // the guild roster for them right away. The member list follows by itself.
  async function discordVouch(f, text) {
    const u = f && f.dataset.uid, m = G.members.find(x => x.uid === u), did = (/^discord-(\d{5,25})$/.exec(u || '') || [])[1];
    if (!G.officer || !m || !did || UI.dvBusy) return;
    const names = [];
    for (const s of String(text || '').split(/[,;\n]+/)) {
      const n = s.trim().replace(/\s+/g, ' ');
      if (n && !names.some(x => nameKey(x) === nameKey(n))) names.push(n);
    }
    if (!names.length) { toast('Type their characters: first and last name, comma-separated.'); return; }
    if (names.length > 5) { toast('At most 5 characters.'); return; }
    const asked = m.status === 'pending', who = asked ? discordName(m) : m.name;
    UI.dvBusy = u; render();
    let r;
    try { r = await workerPost('discord/vouch', { did, names, main: names[0] }); } catch { r = { status: 0 }; }
    UI.dvBusy = null;
    const list = a => (Array.isArray(a) ? a.filter(x => typeof x === 'string').map(x => `<b>${esc(x)}</b>`).join(', ') : '');
    const guild = esc(SITE ? SITE.name : 'the guild');
    if (r.status === 200) {
      if (UI.dchars === u) UI.dchars = null;
      const found = (Array.isArray(r.found) ? r.found : []).filter(x => x && typeof x.name === 'string')
        .map(x => `<b>${esc(x.name)}</b> (${esc((CLASSES[x.cls] || {}).name || 'class unknown')}${x.raider ? ', Raider rank on the roster' : ''})`).join(', ');
      const missing = list(r.missing);
      toast(`${asked ? `Let ${esc(who)} in as` : `${esc(who)} signs up as`} ${found || `<b>${esc(r.main || names[0])}</b>`}.${missing ? ` Not in ${guild} on Battle.net, so left out: ${missing}.` : ''}`, null, 10000);
    } else {
      toast(r.error === 'roster' ? `None of these is in the guild on Battle.net${list(r.missing) ? `: ${list(r.missing)}` : ''}. Check the first and last names; Battle.net only sees a guild change after they log out of the game.`
        : r.error === 'taken' ? `<b>${esc(r.name || 'That character')}</b> already signs up through Discord for someone else.`
        : r.error === 'officer' ? 'BiSbound didn\'t take you as an officer: sign in again.'
        : r.error === 'gone' ? 'This request is gone: declined, or they withdrew it.'
        : r.error === 'blizzard' ? 'Battle.net didn\'t answer. Try again in a few minutes.'
        : r.status === 400 ? 'Check the names: first and last name, comma-separated, at most 5.'
        : `Couldn't ${asked ? 'let them in' : 'save their characters'}${r.status ? ` (error ${r.status})` : ''}. Try again in a minute.`, null, 10000);
    }
    render();
  }
  async function leaveGuild() {
    const gid = G.gid;
    if (G.approved) for (const c of new Set(Object.keys(L.chars).concat(G.cards.filter(x => x.uid === uid()).map(x => x.charId)))) {
      await fb.fsM.deleteDoc(ref('guilds', gid, 'chars', `${uid()}_${c}`)).catch(() => {});
    }
    const evs = upcomingOf(uid());
    for (const su of G.signups.filter(x => x.uid === uid())) await fb.fsM.deleteDoc(ref('guilds', gid, 'signups', `${su.eid}_${su.uid}`)).catch(() => {});
    for (const r of G.reserves.filter(x => x.uid === uid())) await fb.fsM.deleteDoc(ref('guilds', gid, 'reserves', `${r.eid}_${r.uid}`)).catch(() => {});
    if (G.away[uid()]) await fb.fsM.deleteDoc(ref('guilds', gid, 'away', uid())).catch(() => {});
    await dropDlinks(uid(), gid);
    discordSync(evs);
    if (G.me) await fb.fsM.deleteDoc(ref('guilds', gid, 'members', uid()));
    if (hasAccess()) await setProfile({ guild: null }).catch(() => {});
  }
  const rotateInvite = () => fb.fsM.setDoc(ref('guilds', G.gid, 'secret', 'invite'), { code: randomCode() });

  /* ================= timers & startup ================= */
  setInterval(() => {
    const el = document.getElementById('raidTimer');
    if (el) el.innerHTML = raidTimerHTML();
    const big = document.getElementById('bigCountdown');
    if (big) { const c = countdownParts(); big.textContent = c ? c.text : guildPending() ? '…' : 'No raid planned'; big.classList.toggle('live', !!(c && c.live)); }
  }, 1000);

  window.addEventListener('pagehide', () => { if (pushTimer) flush(); });
  window.addEventListener('offline', () => {
    net.down = true;
    if (cloud.user) setSync('offline', OFFLINE_MSG);
  });
  window.addEventListener('online', () => {
    net.down = false;
    if (!cloud.user) return;
    if (pushing) setSync('syncing', 'Back online, saving your changes…'); // the waiting save goes through by itself
    else if (pendingWork()) flush();
    else setSync('ok', 'Back online.');
  });
  // Closing the tab: save the last click right away, and warn when changes are still waiting for the connection.
  window.addEventListener('beforeunload', e => {
    if (!cloud.user || !fb) return;
    if (pushTimer && !pushing) flush();
    if (net.down && pendingWork()) { e.preventDefault(); e.returnValue = ''; }
  });

  window.addEventListener('storage', e => {
    if (e.key !== LS || !e.newValue) return;
    try {
      const prev = L;
      L = migrateStore(JSON.parse(e.newValue));
      // another tab here still runs the version before dual spec: keep the off spec it doesn't know about
      // (if that tab saved a change, the cloud merge saves it again with the off spec)
      for (const [id, c] of Object.entries(L.chars)) keepOffSpec(c, prev.chars[id]);
      syncCur(); render();
    } catch { /* ignore */ }
  });

  // A new version on the site: reload this tab when you're not looking at it (or the moment you come back),
  // so a tab left open never keeps saving with old code. Never while changes are still waiting to be saved, nor
  // while a reload would end a sim: your best raid gear search, a result this browser couldn't store, or WoWSims on
  // the Sim tab (it can't say whether it's simming). Then the bar, and the reload comes once that's over.
  let newVersion = false, lastCheck = 0;
  const simBusy = () => !!(BIS && !BIS.error) || bisMem.size > 0 || (UI.tab === 'sim' && !!(SIM && SIM.frame));
  async function checkVersion(mayReload) {
    if (APP_V && !newVersion && Date.now() - lastCheck > 5 * 60e3) {
      lastCheck = Date.now();
      try {
        const html = await (await fetch(`${location.pathname}?version=${Date.now()}`, { cache: 'no-store' })).text();
        const m = /app\.js\?v=(\d+)/.exec(html);
        if (m && Number(m[1]) > APP_V) newVersion = true;
      } catch { return; }
    }
    if (!newVersion) return;
    if (mayReload && !pendingWork() && !simBusy() && !net.down) { location.reload(); return; }
    if (!document.getElementById('updatebar')) {
      const bar = document.createElement('div');
      bar.id = 'updatebar'; bar.className = 'updatebar'; bar.setAttribute('role', 'status');
      bar.innerHTML = '<span>A new version of BiSbound is out.</span><button class="btn sm" type="button">Reload</button>';
      bar.querySelector('button').onclick = () => {
        if (BIS && !BIS.error && !confirm('Reloading stops your best raid gear search. Reload anyway?')) return;
        location.reload();
      };
      document.body.appendChild(bar);
    }
  }
  document.addEventListener('visibilitychange', () => { checkVersion(true); if (!document.hidden && redrawAt && Date.now() >= redrawAt) render(); });
  setInterval(() => checkVersion(document.hidden), 15 * 60e3);

  try { localStorage.removeItem(LS_OLD_SYNC); } catch { /* ignore */ }
  let bootNote = null; // after deleting your data, the page reloads with this
  try { bootNote = sessionStorage.getItem('bisNote'); sessionStorage.removeItem('bisNote'); } catch { /* blocked */ }
  persist();
  render();
  if (bootNote) toast(esc(bootNote));
  initCloud();
  if (!cloudReady) bnetHousekeeping();
  setInterval(houseWhenReady, 6 * 3600e3); // a tab left open for days
})();
