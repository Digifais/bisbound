/* BiSbound: the BiS maths, shared by the site (app.js) and the roster refresh every hour (tools/roster-refresh.mjs).
   It needs data.js, gear.js and meta.js before it, and loot.js too where the raids' loot should place the guides'
   unconfirmed raid drops (see fixSources); nothing else: no page, no storage. A character goes in, its
   progress, upgrades and guild card come out, so the site and the refresh always count the same way. */
'use strict';
const CORE = (() => {
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  // Character names in WoW: Forever have a first and a last name. firestore.rules allows the same length.
  const NAME_MAX = 40;
  const AVATAR_URL = /^https:\/\/render\.worldofwarcraft\.com\/[\w./-]{1,200}\.(?:jpe?g|png)$/i; // a portrait from Battle.net
  const ICON_NAME = /^[a-z0-9_-]{1,80}$/; // an icon as the Battle.net sync gives it: a file name, or for WoW: Forever a number
  const SLOT_BY_KEY = Object.fromEntries(SLOTS.map(s => [s.key, s]));
  const CAT_OF = { craft: 'craft', boe: 'boe', pvp: 'pvp', t05: 't05', reals: 'reals' };
  const RULE_BY_KEY = Object.fromEntries(RULES.map(r => [r.key, r]));
  const GOAL_BY_KEY = Object.fromEntries(GOALS.map(g => [g.key, g]));
  const goalOf = c => GOAL_BY_KEY[c && c.goal] || GOALS[0];
  // the same character judged against the best you can get, whatever its goal (for the guild, so members compare)
  const strictView = c => new Proxy(c, { get: (t, k) => (k === 'goal' ? 'best' : t[k]) });
  const ENCH_SLOTS = ['BACK', 'CHEST', 'WRIST', 'HANDS', 'FEET', 'MAIN_HAND']; // what an enchanter can enchant (shields aside)
  // The character's own name is its name on Battle.net (WoW: Forever names are first + last, without a realm).
  const BNET_PART = /^\p{L}{2,24}$/u;
  const bnetName = c => String(c.name || '').trim().replace(/\s+/g, ' ');
  const bnetNameOk = n => { const p = n.split(' '); return p.length === 2 && p.every(x => BNET_PART.test(x)); };

  /* ================= specs & characters ================= */
  const specKey = c => `${c.cls}-${c.spec}`;
  const specsOf = cls => Object.keys(SPECS).filter(k => SPECS[k].cls === cls).map(k => k.slice(cls.length + 1));
  // Which list a character follows (c.list): 'pre', or a raid list of its spec ('p1': Phase 1). A spec without that raid
  // list (an off spec, say) follows the pre-raid list.
  const raidLists = c => (SPECS[specKey(c)] || {}).raids || {};
  // A raid list under another key than the one the character remembers is still its raid list: two hunter guides' key went
  // from 'raid' to 'p1' on 24 December 2026, which moved everyone on them back to the pre-raid list.
  const listOf = c => {
    const keys = Object.keys(raidLists(c));
    return !c.list || c.list === 'pre' || !keys.length ? 'pre' : keys.includes(c.list) ? c.list : keys[0];
  };
  const factionOf = c => RACES[c.race].faction;
  // A quest source that names one quest per faction (fq: Bloodseeker's "Hero of the Stormpike" and "Hero of the
  // Frostwolf"; fz: each one's zone, where they differ), for a character of faction fac: that side's quest and zone.
  // Without a faction it stays as it is (both shown).
  const factionSrc = (src, fac) => {
    if (!src || !src.fq || !src.fq[fac]) return src;
    const { fq, fz, ...rest } = src;
    return { ...rest, quest: fq[fac], ...(fz && fz[fac] ? { zone: fz[fac] } : {}) };
  };
  const rangedName = c => CLASSES[c.cls].ranged;
  const slotName = (key, c) => (key === 'ranged' ? rangedName(c) : SLOT_BY_KEY[key].name);

  function defaultWeapon(cls, spec) {
    if (CLASSES[cls].no2h) return '1h';
    const items = (SPECS[`${cls}-${spec}`] || { items: [] }).items;
    const best = k => Math.max(0, ...items.filter(i => i.slot === k).map(i => (RANKS[i.r] || RANKS.Option).v));
    if (!items.some(i => i.slot === 'twohand')) return '1h';
    return best('twohand') >= best('mainhand') ? '2h' : '1h';
  }
  function defaultChecklist(cls) {
    return DEFAULT_RAID_CHECKLIST.concat(CLASS_CHECKLIST[cls] || []).map((t, i) => ({ id: 'd' + i, t, done: false }));
  }

  // Copies saved by a version of the app from before dual spec (they have no off-spec field at all).
  // Their missing off spec means "didn't know about it", not "removed", so it's taken from a newer copy.
  const preDual = new WeakSet();
  function parseWorn(w) {
    const wn = obj(w);
    return Array.isArray(wn.items) ? { at: Number(wn.at) || 0, items: wn.items.filter(x => x && BNET_SLOT[x.slot] && Number(x.id)).slice(0, BNET_SLOTS.length)
      .map(x => ({ slot: x.slot, id: Number(x.id), name: String(x.name || '').slice(0, 80), q: Number.isInteger(x.q) ? x.q : null, i: ICON_NAME.test(x.i) ? x.i : '', ench: Number(x.ench) || 0 })) } : null;
  }
  function migrateChar(s, id) {
    s = obj(s);
    const legacy = !s.cls && ('charName' in s || 'have' in s); // the single Shadow Priest tracker
    const cls = CLASSES[s.cls] ? s.cls : (legacy ? 'priest' : 'warrior');
    const c = {
      v: 2,
      id: String(s.id || id),
      updatedAt: Number(s.updatedAt) || 0,
      name: String(s.name || s.charName || 'Adventurer').trim().slice(0, NAME_MAX) || 'Adventurer',
      race: RACES[s.race] ? s.race : (legacy ? 'undead' : Object.keys(RACES).find(r => RACES[r].classes.includes(cls))),
      cls,
      spec: s.spec,
      weapon: s.weapon,
      spec2: s.spec2 || null,   // off spec (dual spec), or null
      weapon2: s.weapon2 || null,
      have: obj(s.have), skip: obj(s.skip), wish: obj(s.wish), runs: obj(s.runs), enchants: obj(s.enchants),
      reals: Math.max(0, parseInt(s.reals, 10) || 0),
      checklist: Array.isArray(s.checklist) ? s.checklist.filter(x => x && x.id && x.t) : defaultChecklist(cls),
      notes: String(s.notes || ''),
      custom: Array.isArray(s.custom) ? s.custom.filter(x => x && x.id && x.name) : [],
      showSide: !!s.showSide,
      rules: {},
      goal: GOAL_BY_KEY[s.goal] ? s.goal : 'best',
      list: typeof s.list === 'string' && /^(pre|raid|p\d{1,2})$/.test(s.list) ? s.list : 'pre', // gear list, see listOf
      region: BNET_REGIONS[s.region] ? s.region : BNET_REGIONS[obj(s.bnet).region] ? s.bnet.region : 'eu', // Battle.net region, for the gear sync
      worn: null, // { at, items: [{ slot, id, name, q, i, ench }] }: what the character wore in the game at the last sync (i: icon)
      avatar: AVATAR_URL.test(s.avatar) ? s.avatar : null, // the character's portrait from the last Battle.net sync
      level: Number.isInteger(s.level) && s.level > 0 && s.level <= 100 ? s.level : null, // its level then; null: shown as 60
      rank: gameRank(s.rank), // its rank in the site's guild then (0: the guild master); null: not in it, or not known
      tickAt: Number(s.tickAt) || 0, // the worn gear of this time (worn.at) is ticked: see tickWorn
    };
    c.worn = parseWorn(s.worn);
    // when its Battle.net data (worn, avatar, level, rank) was fetched: Blizzard's API terms allow keeping it 30 days at most
    c.bnetAt = Number(s.bnetAt) || (c.worn ? c.worn.at : 0);
    if (!SPECS[specKey(c)]) c.spec = legacy ? 'shadow' : specsOf(cls)[0];
    if (c.weapon !== '1h' && c.weapon !== '2h') c.weapon = legacy ? '2h' : defaultWeapon(c.cls, c.spec);
    if (CLASSES[cls].no2h) c.weapon = '1h';
    if (!c.spec2 || c.spec2 === c.spec || !SPECS[`${cls}-${c.spec2}`]) { c.spec2 = null; c.weapon2 = null; }
    else if (CLASSES[cls].no2h) c.weapon2 = '1h';
    else if (c.weapon2 !== '1h' && c.weapon2 !== '2h') c.weapon2 = defaultWeapon(cls, c.spec2);
    const r = obj(s.rules);
    for (const rule of RULES) c.rules[rule.key] = rule.key in r ? !!r[rule.key] : rule.def;
    // the old tracker called the staff slot "weapon" and the wand slot "wand"
    for (const x of c.custom) { if (x.slot === 'weapon') x.slot = 'twohand'; if (x.slot === 'wand') x.slot = 'ranged'; }
    if (!legacy) {
      if (!('spec2' in s)) preDual.add(c);
      // keep anything a newer version of the app added, so a tab still on this version doesn't wipe it when it saves
      for (const k of Object.keys(s)) if (!(k in c)) c[k] = s[k];
    }
    return c;
  }
  // Dual spec: ticks, wishlist, rules and notes belong to the character; only the spec and weapon choice differ.
  function asSpec(c, off) {
    if (!c || !off || !c.spec2) return c;
    return new Proxy(c, {
      get: (t, k) => (k === 'spec' ? t.spec2 : k === 'weapon' ? t.weapon2 : k === 'isOff' ? true : t[k]),
      set: (t, k, v) => { if (k === 'spec') t.spec2 = v; else if (k === 'weapon') t.weapon2 = v; else t[k] = v; return true; },
    });
  }

  /* ================= where items come from ================= */
  // The guides' source column, made clearer where it doesn't place an item (Wowhead calls many of WoW: Forever's new
  // raid drops "Unconfirmed" or "Unknown"). In this order: a raid drop the raids' loot list knows (loot.js, softres.it)
  // goes to its raid and boss; an item another guide places takes that guide's source; an item made from a recipe is
  // crafted, a Darkmoon card comes from the Faire, a reputation reward a guide names only in words is one. What's still
  // unplaced gets a note that says so. Runs once, when this file loads, so the site and the roster refresh place (and
  // rule out) every item the same way.
  const RECIPE = /^(Pattern|Formula|Schematic|Plans|Recipe|Design|Manual|Technique): /;
  const PROF_OF = { Formula: 'Enchanting', Schematic: 'Engineering', Plans: 'Blacksmithing', Design: 'Jewelcrafting' };
  const REP_NOTE = /\b(exalted|revered|honored|friendly|reputation)\b/i;
  const unplaced = s => s.k === 'other' || s.k === 'container' || (s.k === 'object' && !s.zone);
  function fixSources() {
    const loot = typeof RAID_LOOT === 'object' && RAID_LOOT ? RAID_LOOT : {};
    const raidZone = Object.fromEntries((loot.raids || []).map(r => [r.key, r.zone]));
    const drops = new Map((loot.items || []).filter(x => raidZone[x.r]).map(x => [x.id, x]));
    const npcOf = new Map(); // NPC name → id, 0 when two NPCs share it
    for (const [id, m] of Object.entries(META.npc || {})) if (m && m.n) npcOf.set(m.n, npcOf.has(m.n) ? 0 : Number(id));
    const lists = [];
    for (const sp of Object.values(SPECS)) lists.push(sp.items || [], ...Object.values(sp.raids || {}).map(r => r.items || []));
    // the bosses the guides name in each zone, for a loot list name that's spelled a little differently
    // ("Kathris the Haunted" is "Kathris" to Wowhead, "Bandalar" is "Bandalar, Summit Guardian")
    const zoneNpcs = new Map();
    for (const list of lists) for (const i of list) if (i.src && i.src.k === 'boss' && i.src.npc && i.src.zone) (zoneNpcs.get(i.src.zone) || zoneNpcs.set(i.src.zone, new Set()).get(i.src.zone)).add(i.src.npc);
    const bossOf = (name, zone) => {
      if (npcOf.get(name)) return npcOf.get(name);
      const near = [...(zoneNpcs.get(zone) || [])].filter(id => {
        const n = (META.npc[id] || {}).n || '';
        return n && (name.startsWith(n + ' ') || n.startsWith(name + ',') || n.startsWith(name + ' '));
      });
      return near.length === 1 ? near[0] : 0;
    };
    // what all the guides together say about an item
    const known = new Map(), repNote = new Map(), raidNote = new Set();
    for (const list of lists) {
      for (const i of list) {
        const s = i.src || (i.src = { k: 'other' });
        if (!unplaced(s)) { if (!known.has(i.id)) known.set(i.id, s); continue; }
        if (s.k === 'other' && REP_NOTE.test(s.note || '') && !repNote.has(i.id)) repNote.set(i.id, s.note);
        if (s.k === 'other' && /\braid\b/i.test(s.note || '')) raidNote.add(i.id);
      }
    }
    const place = (id, s) => {
      if (!unplaced(s)) return s;
      const d = drops.get(id);
      if (d) {
        const zone = raidZone[d.r];
        if (/^trash$/i.test(d.b || '')) return { k: 'trash', zone };
        const npc = d.b && bossOf(d.b, zone);
        return npc ? { k: 'boss', npc, zone } : { k: 'zone', zone, note: d.b || 'Raid drop' };
      }
      if (known.has(id)) return { ...known.get(id) };
      const from = s.k === 'container' && s.item ? (META.item[s.item] || {}).n || '' : '';
      const recipe = RECIPE.exec(from);
      if (recipe) return PROF_OF[recipe[1]] ? { k: 'craft', prof: PROF_OF[recipe[1]] } : { k: 'craft' };
      if (/ Deck$/.test(from)) return { k: 'dmf' };
      if (repNote.has(id)) return { k: 'rep', note: repNote.get(id) };
      if (s.k !== 'other') return s; // from a container, or an object somewhere: the row says which
      if (raidNote.has(id) || !s.note || /^\s*(unconfirmed|unknown)\b/i.test(s.note)) {
        return { k: 'other', note: raidNote.has(id) ? 'Raid drop, boss not known yet' : "Where it comes from isn't known yet" };
      }
      return s; // the guide's own words
    };
    for (const list of lists) for (const i of list) i.src = place(i.id, i.src);
  }
  fixSources();

  /* ================= gear ================= */
  const itemCache = new Map();
  function guideItems(c) {
    const lk = listOf(c);
    const k = `${specKey(c)}|${factionOf(c)}|${lk}`;
    if (!itemCache.has(k)) {
      const sp = SPECS[specKey(c)];
      const fac = factionOf(c);
      itemCache.set(k, (sp ? (lk === 'pre' ? sp.items : sp.raids[lk].items) : []).filter(i => !i.fac || i.fac === fac).map((i, n) => ({
        id: i.id, slot: i.slot, r: i.r, src: factionSrc(i.src, fac), note: i.note || '', n,
        name: (META.item[i.id] || {}).n || `Item #${i.id}`,
        cat: CAT_OF[i.src.k] || null,
        cost: i.src.cost || 0,
      })));
    }
    return itemCache.get(k);
  }
  function allItems(c) {
    return guideItems(c).concat(c.custom.map((x, n) => ({ ...x, custom: true, n: 1000 + n, src: { k: 'custom' }, cost: 0, cat: null })));
  }
  const rankV = it => (RANKS[it.r] || RANKS.Option).v;
  const isOwned = (it, c) => !!c.have[it.id];
  // Some one-handers are on both the main-hand and the off-hand list. One copy fills one hand; have[id] === 2 means you have two.
  const HAND_KEYS = ['mainhand', 'offhand'];
  const hasTwo = (it, c) => c.have[it.id] === 2;
  const sameId = (a, b) => a != null && b != null && String(a) === String(b);
  function handPicks(c) {
    // the best way to wear what you own in your two hands, a single copy in one hand only (ties: main hand first)
    const own = k => allItems(c).filter(i => i.slot === k && isOwned(i, c));
    let best = { v: -1, mainhand: null, offhand: null };
    for (const a of [...own('mainhand'), null]) for (const b of [...own('offhand'), null]) {
      if (a && b && sameId(a.id, b.id) && !hasTwo(a, c)) continue;
      const v = (a ? rankV(a) : 0) + (b ? rankV(b) : 0);
      if (v > best.v) best = { v, mainhand: a ? a.id : null, offhand: b ? b.id : null };
    }
    return best;
  }
  const isSkipped = (it, c) => !!c.skip[it.id];
  const isWished = (it, c) => !!c.wish[it.id];
  const isExcluded = (it, c) => !!(it.cat && c.rules[it.cat]);
  const isPursuable = (it, c) => !isExcluded(it, c) && !isSkipped(it, c);
  const byRank = (a, b) => rankV(b) - rankV(a) || a.n - b.n;

  function activeSlots(c) {
    return SLOTS.filter(s => (s.key === 'twohand' ? c.weapon === '2h' : (s.key === 'mainhand' || s.key === 'offhand') ? c.weapon !== '2h' : true));
  }
  function slotInfo(key, c) {
    const cap = SLOT_BY_KEY[key].cap;
    const items = allItems(c).filter(i => i.slot === key);
    // your only copy of an item that is in your other hand doesn't count here: you'd need a second one
    const other = key === 'mainhand' ? 'offhand' : key === 'offhand' ? 'mainhand' : null;
    const taken = other && c.weapon !== '2h' ? handPicks(c)[other] : null;
    const has = i => isOwned(i, c) && !(sameId(i.id, taken) && !hasTwo(i, c));
    const second = items.filter(i => isOwned(i, c) && !has(i));
    const owned = items.filter(has).sort(byRank);
    const equipped = owned.slice(0, cap);
    const worst = equipped.length < cap ? 0 : rankV(equipped[cap - 1]);
    const pool = items.filter(i => has(i) || isPursuable(i, c)).sort(byRank);
    const target = pool.slice(0, cap).map(rankV);
    const posDone = [];
    const goalV = goalOf(c).v; // a lower goal than the best you can get counts an item of that grade as done
    for (let i = 0; i < cap; i++) posDone.push(target[i] === undefined ? true : !!equipped[i] && rankV(equipped[i]) >= Math.min(target[i], goalV));
    const open = items.filter(i => !has(i) && isPursuable(i, c));
    const upgrades = open.filter(i => rankV(i) > worst).sort(byRank);
    const sidegrades = worst > 0 ? open.filter(i => rankV(i) === worst).sort(byRank) : [];
    return { key, cap, items, owned, equipped, best: pool.slice(0, cap), worst, target, posDone, done: posDone.filter(Boolean).length, upgrades, sidegrades, has, second };
  }
  function allSlotInfo(c) { return Object.fromEntries(activeSlots(c).map(s => [s.key, slotInfo(s.key, c)])); }
  function progress(infos, c) {
    let done = 0, total = 0, ups = 0;
    for (const s of activeSlots(c)) { done += infos[s.key].done; total += s.cap; ups += infos[s.key].upgrades.length; }
    return { done, total, ups, pct: Math.round((done / total) * 100) };
  }

  // The guide's enchants, one per slot
  function enchantList(c) {
    if (ENCHANTS_BY_SPEC[specKey(c)]) return ENCHANTS_BY_SPEC[specKey(c)];
    const sp = SPECS[specKey(c)] || { enchants: {} };
    const out = [];
    for (const s of SLOTS) {
      for (const [type, id] of (sp.enchants[s.key] || []).slice(0, 1)) {
        const m = (META[type] || {})[id] || {};
        out.push({ key: s.key, slot: slotName(s.key, c), name: m.n || `${type} #${id}`, type, id, how: '' });
      }
    }
    return out;
  }

  /* ================= Battle.net ================= */
  // The Worker's answer for a character (tools/bnet-worker.js) as the site keeps it: { worn, avatar, level, rank }
  function bnetData(body, at) {
    const items = (Array.isArray(body && body.items) ? body.items : []).filter(x => x && BNET_SLOT[x.slot] && Number(x.id));
    return {
      worn: { at, items: items.map(x => ({ slot: x.slot, id: Number(x.id), name: String(x.name || '').slice(0, 80),
        q: Number.isInteger(x.quality) ? x.quality : null, i: ICON_NAME.test(x.icon) ? x.icon : '', ench: Number((x.enchants || [])[0]) || 0 })) },
      avatar: AVATAR_URL.test(body && body.avatar) ? body.avatar : null,
      level: Number.isInteger(body && body.level) && body.level > 0 && body.level <= 100 ? body.level : null,
      rank: gameRank(body && body.rank),
    };
  }
  // A rank in the guild in the game, as Blizzard numbers them: 0 (the guild master) to 9; null for anything else
  function gameRank(v) { return Number.isInteger(v) && v >= 0 && v <= 9 ? v : null; }
  // Tick the gear a character wears (worn items as bnetData gives them), on its main and off spec's lists, as the
  // Battle.net sync does: it only adds, never unticks. The guide's enchant for a slot counts as done when the item worn
  // there has it. Changes the character; says what it ticked, the worn items on neither list, and the enchants it ticked.
  function tickWorn(ch, worn) {
    const views = [ch].concat(ch.spec2 ? [asSpec(ch, true)] : []); // the off spec's list counts too: gear is per character
    const byWh = new Map();
    for (const v of views) for (const it of allItems(v)) {
      const wh = Number(it.custom ? it.wh : it.id);
      if (wh && !byWh.has(wh)) byWh.set(wh, it);
    }
    const count = new Map();
    for (const x of worn) count.set(Number(x.id), (count.get(Number(x.id)) || 0) + 1);
    const added = [], other = [];
    for (const [wh, n] of count) {
      const it = byWh.get(wh);
      if (!it) { other.push(wh); continue; }
      const want = n >= 2 ? 2 : true; // the same weapon in both hands
      if (ch.have[it.id] === 2 || (ch.have[it.id] && want === true)) continue;
      ch.have[it.id] = want;
      delete ch.skip[it.id];
      delete ch.wish[it.id];
      added.push(it);
    }
    let ench = 0;
    for (const v of views) for (const e of enchantList(v)) {
      const eff = SIM_ENCHANTS[`${e.type}:${e.id}`];
      const k = (v.isOff ? v.spec + ':' : '') + e.key;
      if (!eff || ch.enchants[k]) continue;
      const slot = e.key === 'twohand' || e.key === 'weapon' ? 'mainhand' : e.key; // Blizzard calls any weapon "main hand"
      if (worn.some(x => BNET_SLOT[x.slot] === slot && Number(x.ench) === eff)) { ch.enchants[k] = true; ench++; }
    }
    return { added, other, ench };
  }

  /* ================= the guild's card ================= */
  // What a character shares with its guild: guilds/{gid}/chars/{owner}_{charId} (firestore.rules)
  function specNeeds(c) {
    const infos = allSlotInfo(strictView(c)); // upgrades don't depend on the goal; the guild's % is always to the best
    const needs = new Set();
    for (const s of activeSlots(c)) for (const it of infos[s.key].upgrades) if (!it.custom) needs.add(it.id);
    return { p: progress(infos, c), needs };
  }
  function cardOf(c, owner) {
    const main = specNeeds(c);
    const off = c.spec2 ? specNeeds(asSpec(c, true)) : null;
    const secondIds = new Set(c.weapon === '2h' ? [] : HAND_KEYS.flatMap(k => slotInfo(k, c).second.map(i => String(i.id))));
    const wish = Object.keys(c.wish).map(Number).filter(n => n && (!c.have[n] || secondIds.has(String(n))));
    // readiness for raid night. Enchants: of the gear Battle.net last saw on the character, the slots an enchanter can
    // enchant; without that, the guide's enchants ticked on the Raid Prep tab. And the raid checklist from Raid Prep.
    const worn = c.worn && Array.isArray(c.worn.items) ? c.worn.items.filter(x => ENCH_SLOTS.includes(x.slot)) : [];
    const wornEnch = worn.length ? [worn.filter(x => x.ench).length, worn.length] : null;
    const ench = v => { const l = enchantList(v), pre = v.isOff ? v.spec + ':' : ''; return [l.filter(e => c.enchants[pre + e.key]).length, l.length]; };
    const cl = Array.isArray(c.checklist) ? c.checklist : [];
    return {
      uid: owner, charId: c.id, name: c.name, race: c.race, cls: c.cls, spec: c.spec, faction: factionOf(c),
      pct: main.p.pct, done: main.p.done, total: main.p.total, needs: [...main.needs], wish, list: listOf(c),
      // off spec: what only the off spec needs ("OS" for the guild), and its progress
      spec2: c.spec2 || null, pct2: off ? off.p.pct : null, needs2: off ? [...off.needs].filter(id => !main.needs.has(id)) : [],
      ench: wornEnch || ench(c), ench2: c.spec2 ? wornEnch || ench(asSpec(c, true)) : null, enchBy: wornEnch ? 'bnet' : 'prep',
      cl: [cl.filter(x => x.done).length, cl.length],
      rank: gameRank(c.rank), // its rank in the guild in the game, from Battle.net: the roster names some (app.js GAME_RANKS)
      updatedAt: Date.now(),
    };
  }
  // A card's content, to see whether it changed (auto: the roster refresh may update it, see tools/roster-refresh.mjs)
  const cardKey = x => JSON.stringify([x.name, x.race, x.cls, x.spec, x.pct, x.done, x.total, x.needs, x.wish, x.spec2 || null, x.pct2 ?? null, x.needs2 || [], x.list || 'pre', x.ench || null, x.ench2 || null, x.enchBy || null, x.cl || null, x.auto !== false, x.rank ?? null]);

  return {
    obj, NAME_MAX, AVATAR_URL, ICON_NAME, SLOT_BY_KEY, CAT_OF, RULE_BY_KEY, GOAL_BY_KEY, goalOf, strictView, ENCH_SLOTS,
    BNET_PART, bnetName, bnetNameOk, specKey, specsOf, raidLists, listOf, factionOf, factionSrc, rangedName, slotName,
    defaultWeapon, defaultChecklist, preDual, parseWorn, migrateChar, asSpec,
    guideItems, allItems, rankV, isOwned, HAND_KEYS, hasTwo, sameId, handPicks, isSkipped, isWished, isExcluded, isPursuable,
    byRank, activeSlots, slotInfo, allSlotInfo, progress, enchantList, bnetData, gameRank, tickWorn, specNeeds, cardOf, cardKey,
  };
})();
