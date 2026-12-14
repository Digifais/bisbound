/* BiSbound's sim engine, for the Sim tab's best raid gear.
 *
 * It runs WoWSims Forever's own sim (https://github.com/wowsims/forever, open source, MIT): the engine (lib.wasm.gz),
 * its worker (sim_worker.js, which carries Go's wasm_exec.js) and its item database (db.json), loaded from wowsims.com
 * the way wowsims.com loads them itself. The Sim tab puts this script in a frame of its own (srcdoc) with
 * sandbox="allow-scripts" and without allow-same-origin, so all of that runs in an opaque origin: it can't read
 * BiSbound's storage, cookies or guild login. It talks to BiSbound through postMessage only: WoWSims settings, gear, the
 * items to choose from and the Batches BiSbound kept from earlier searches in; progress, each Batch it runs, the gear
 * set, its stats and WoWSims' link to it out.
 *
 * It builds the gear set that sims best from your gear, the raids' drops and the guide's pre-raid list, and every choice
 * in it is made by WoWSims' Batch: the ranking wowsims.com's Batch tab runs, in WoWSims' own engine (bulkRankingOpen,
 * bulkRankingDecide and bulkRankingClose). BiSbound runs the blocks of iterations that ranking asks for on its workers,
 * as wowsims.com's own Batch runner does (ui/sim/wasm/bulk_sim/index.ts), so a Batch here ranks exactly as there.
 * Starting from your gear, each slot's items go into a Batch against the set so far (both hands together, and a tier
 * set's pieces together for their bonuses), and the Batch's top row goes in when it sims higher than the set. That
 * repeats until a whole round of Batches keeps the set. An item with random suffixes ("of the Owl") goes in once per
 * suffix. As on wowsims.com, a Batch's seed comes from its gear sets, so the same settings and items give the same set.
 * Your gear and the set are then simmed as WoWSims' Simulate button sims them: its default precision (Target ±0.1 %)
 * and one seed from your settings, in rounds on every worker as wowsims.com runs it. With that seed as WoWSims' fixed
 * RNG seed, Simulate there shows the same numbers.
 * Speed: the blocks run on every worker but one, which holds WoWSims' sessions and decides each round the moment its
 * blocks are in, so the workers run few blocks ahead that a decision then throws away. Iteration i of a run is seeded
 * seed + i whatever block it is in, so how the blocks are spread changes nothing in the result. A Batch run in an
 * earlier search, with everything that goes into it the same (see KEY_V), isn't run again: its result comes back as kept.
 */
(() => {
  'use strict';
  const BASE = 'https://www.wowsims.com/forever/';
  const WASM_URL = BASE + 'lib.wasm.gz', WORKER_URL = BASE + 'sim_worker.js', DB_URL = BASE + 'assets/database/db.json';
  // The fields of WoWSims' SimItem and SimEnchant (proto/db.proto): the copy of an item or enchant a request carries,
  // since the engine holds no item database. wowsims.com makes them the same way, from db.json's items and enchants.
  const SIM_ITEM = ['id', 'name', 'type', 'armorType', 'weaponType', 'handType', 'rangedWeaponType', 'qualityModifier', 'weaponSpeed',
    'setName', 'setId', 'scalingOptions', 'itemEffects', 'limitCategory', 'unique', 'pseudoStats', 'classAllowlist', 'spellSchool'];
  const SIM_ENCHANT = ['effectId', 'name', 'type', 'stats', 'enchantEffects', 'enchantType', 'extraTypes', 'pseudoStats', 'weaponDamage', 'procKind'];
  // and of ItemRandomSuffix (proto/common.proto): the "of the Owl" part of an item, with its stats
  const SIM_SUFFIX = ['id', 'name', 'stats', 'pseudoStats', 'reducedCasterDps'];
  // Items the sim reads for a party buff or a debuff (Darkspear, Armor Shatter, Puncture Armor: ui/sim/proto/buff_items.ts)
  const BUFF_ITEMS = [12802, 12798, 13204, 13286, 9485];
  const ENCHANTING = 3; // Profession.Enchanting: only an enchanter keeps ring enchants
  // WoWSims' default precision: Simulate's Target ± (ROUND_DEFAULT_TARGET_ERROR_PCT), on the role's number
  const TARGET_PCT = 0.1;
  // a search's Batches can be rougher or finer (BiSbound's Precision slider); its two Simulate numbers stay at TARGET_PCT
  const batchPct = x => (Number.isFinite(x) && x >= 0.05 && x <= 1 ? Math.round(x * 100) / 100 : TARGET_PCT);
  const PRECISION_METRIC = { dps: 'PrecisionMetricDps', hps: 'PrecisionMetricHps', tps: 'PrecisionMetricTps' };
  const BLOCK = 100; // ROUND_BLOCK_ITERATIONS: a lane's block k runs iterations 100·k to 100·k + 99, at the seed + 100·k
  // A Batch's result is fixed by what goes into it: WoWSims' engine, the request (settings, items, seed, precision) and
  // the gear sets. BiSbound keeps each one in the browser under a key made of all of that, so a search that comes to a
  // Batch it ran before (the same search again, one after Cancel, or after a change elsewhere) takes that result as it
  // was. KEY_V changes when BiSbound changes how a Batch runs in a way the key doesn't see.
  const KEY_V = 'batch1';
  const READ_ERROR = "WoWSims couldn't read the request. Export your settings from WoWSims again and paste them here; if that doesn't help, WoWSims has changed and BiSbound needs an update.";
  const STOPPED = 'The WoWSims engine stopped. Reload the page to try again.';

  const post = m => parent.postMessage(Object.assign({ bb: 'simengine' }, m), '*');
  // workers: the ones that run blocks of iterations; session: one more, for WoWSims' sessions and round decisions, so a
  // round is decided the moment its blocks are in instead of after a block that worker is running
  let db = null, workers = [], session = null, booting = null, seq = 0, engineId = '';
  const queue = [], cancelled = new Set();
  const SESSION = 'session';

  addEventListener('message', e => {
    const m = e.data;
    if (e.source !== parent || !m || m.bb !== 'bisbound') return;
    if (m.op === 'bis') {
      bis(m).catch(err => post({ op: 'error', job: m.job, message: String((err && err.message) || err) }));
    } else if (m.op === 'cancel') {
      cancel(m.job);
    }
  });

  /* ---------- the engine ---------- */
  // cores: how many workers run blocks, as chosen on the Sim tab; without a choice, as below. BiSbound starts a new engine
  // when the choice changes, so the first search's choice holds for this one.
  function boot(cores) {
    return (booting ||= (async () => {
      if (typeof WebAssembly === 'undefined' || typeof DecompressionStream === 'undefined' || typeof Worker === 'undefined' || typeof BigInt === 'undefined') {
        throw new Error('This browser is too old for the WoWSims engine. Try a current Chrome, Edge, Firefox or Safari.');
      }
      const [bytes, data] = await Promise.all([loadEngine(), loadDb()]);
      db = data;
      engineId = hashBytes(bytes);
      const module = await WebAssembly.compile(bytes);
      readSchema(bytes);
      // a core left for the page; each worker holds its own copy of the engine (about 75 MB), so fewer on a small phone.
      // The session worker mostly waits, so it takes no core of its own.
      const n = Number.isInteger(cores) && cores > 0 ? Math.min(cores, navigator.hardwareConcurrency || cores, 64)
        : Math.max(1, Math.min(navigator.deviceMemory && navigator.deviceMemory <= 4 ? 2 : 10, (navigator.hardwareConcurrency || 2) - 1));
      const started = await Promise.allSettled(Array.from({ length: n + 1 }, () => startWorker(module)));
      const ok = started.filter(s => s.status === 'fulfilled').map(s => s.value);
      if (!ok.length) throw started[0].reason;
      // without a worker to spare, worker 0 holds the sessions too, between its blocks
      session = ok.length > 1 ? ok.pop() : ok[0];
      workers = ok;
    })().catch(err => {
      booting = null;
      throw err;
    }));
  }
  async function loadEngine() {
    const r = await fetch(WASM_URL);
    if (!r.ok) throw new Error(`Couldn't load the WoWSims engine (HTTP ${r.status}).`);
    const buf = new Uint8Array(await r.arrayBuffer());
    // gzipped on wowsims.com (the raw module is over Cloudflare's file size limit); sniffed, as wowsims.com does
    const gz = buf[0] === 0x1f && buf[1] === 0x8b;
    return gz ? new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : buf;
  }
  async function loadDb() {
    const r = await fetch(DB_URL);
    if (!r.ok) throw new Error(`Couldn't load WoWSims' item database (HTTP ${r.status}).`);
    const j = await r.json();
    const by = (list, key) => {
      const m = new Map();
      for (const x of list || []) if (x && x[key] != null && !m.has(x[key])) m.set(x[key], x);
      return m;
    };
    // One enchant effect can be listed once per item type (Stamina on boots and on shields): all of them, to see where it fits
    const kinds = new Map();
    for (const e of j.enchants || []) if (e && e.effectId != null) kinds.set(e.effectId, [...(kinds.get(e.effectId) || []), e]);
    return { items: by(j.items, 'id'), enchants: by(j.enchants, 'effectId'), enchantKinds: kinds, suffixes: by(j.randomSuffixes, 'id'),
      consumables: by(j.consumables, 'id'), effects: by(j.spellEffects, 'id'), randProp: j.itemEffectRandPropPoints || [],
      zones: by(j.zones, 'id'), npcs: by(j.npcs, 'id'), factions: by(j.factions, 'id') };
  }
  // A worker made from a blob (a page in an opaque origin can't start one from wowsims.com's URL), which loads
  // wowsims.com's worker script and is handed the compiled engine when it asks for it.
  function startWorker(module) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(WORKER_URL)});`], { type: 'text/javascript' }));
      let w;
      try {
        w = new Worker(url);
      } catch (err) {
        reject(err);
        return;
      }
      const wk = { w, job: null, dead: false, own: [] };
      const timer = setTimeout(() => reject(new Error('The WoWSims engine took too long to start.')), 120000);
      w.onmessage = ({ data }) => {
        if (!data) return;
        if (data.msg === 'wasmModuleRequest') w.postMessage({ msg: 'wasmModule', module });
        else if (data.msg === 'ready') {
          clearTimeout(timer);
          URL.revokeObjectURL(url);
          resolve(wk);
        } else if (wk.job && data.id === wk.job.id) {
          const j = wk.job;
          wk.job = null;
          if (data.stopped) wk.dead = true;
          if (data.error) j.reject(new Error(data.error));
          else j.resolve(data.outputData);
          pump();
        }
      };
      w.onerror = e => {
        e.preventDefault();
        clearTimeout(timer);
        wk.dead = true;
        const msg = e.message || 'The WoWSims engine stopped.';
        if (wk.job) {
          const j = wk.job;
          wk.job = null;
          j.reject(new Error(msg));
        }
        reject(new Error(msg));
        pump();
      };
    });
  }
  // msg: the worker's function, as raidSimJson (JSON in and out) or raidSim (protobuf bytes in and out). `at` SESSION
  // sends it to the session worker, ahead of anything else there: a session (a Batch's ranking, a Simulate's combined
  // result) lives in the worker that opened it. `tag` marks a run's blocks, so the ones a lane no longer needs can be
  // taken out of the queue.
  function call(msg, data, job, at, tag) {
    return new Promise((resolve, reject) => {
      const q = { msg, data, job, tag, resolve, reject };
      if (at !== SESSION) queue.push(q);
      else if (!session || session.dead) return reject(new Error(STOPPED));
      else session.own.push(q);
      pump();
    });
  }
  function pump() {
    const all = workers.includes(session) ? workers : [...workers, session].filter(Boolean);
    for (const wk of all) {
      if (wk.dead) while (wk.own.length) wk.own.shift().reject(new Error(STOPPED));
    }
    if (!workers.some(wk => !wk.dead)) {
      while (queue.length) queue.shift().reject(new Error(STOPPED));
      return;
    }
    for (const wk of all) {
      if (wk.dead || wk.job) continue;
      // the session worker takes only its own calls, unless it is worker 0 too
      const q = wk.own.shift() || (workers.includes(wk) ? queue.shift() : null);
      if (!q) continue;
      const id = 'bisbound-' + ++seq;
      wk.job = { id, resolve: q.resolve, reject: q.reject };
      wk.w.postMessage({ msg: q.msg, id, inputData: q.data });
    }
  }
  function unqueue(test, why) {
    for (const list of [queue, ...new Set([...workers, session].filter(Boolean).map(wk => wk.own))]) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (!test(list[i])) continue;
        list[i].reject(new Error(why));
        list.splice(i, 1);
      }
    }
  }
  function cancel(job) {
    cancelled.add(job);
    unqueue(q => q.job === job, 'cancelled');
  }

  /* ---------- WoWSims' messages, read from its engine ---------- */
  // Batch's ranking session and the presims take WoWSims' messages as protobuf bytes, not JSON. Go's protobuf code keeps
  // each .proto file's descriptor (a FileDescriptorProto) in the engine, so BiSbound reads the messages' fields from the
  // engine it runs, and what it sends always matches that engine. Messages go in as WoWSims' JSON (protojson, the form of
  // the settings export) and come out in it.
  const types = new Map(), enums = new Map();
  const utf8 = new TextEncoder(), text = new TextDecoder();
  class Rd {
    constructor(b) {
      this.b = b;
      this.p = 0;
      this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    more() { return this.p < this.b.length; }
    varint() {
      let x = 0, m = 1, c;
      do {
        if (this.p >= this.b.length) throw new Error('truncated');
        c = this.b[this.p++];
        x += (c & 127) * m;
        m *= 128;
      } while (c & 128);
      return x;
    }
    big() {
      let x = 0n, s = 0n, c;
      do {
        if (this.p >= this.b.length) throw new Error('truncated');
        c = this.b[this.p++];
        x |= BigInt(c & 127) << s;
        s += 7n;
      } while (c & 128);
      return x;
    }
    bytes() {
      const n = this.varint();
      if (this.p + n > this.b.length) throw new Error('truncated');
      this.p += n;
      return this.b.subarray(this.p - n, this.p);
    }
    fixed(n) {
      if (this.p + n > this.b.length) throw new Error('truncated');
      this.p += n;
      return this.p - n;
    }
    skip(wt) {
      if (wt === 0) this.varint();
      else if (wt === 1) this.fixed(8);
      else if (wt === 2) this.bytes();
      else if (wt === 5) this.fixed(4);
      else throw new Error('wire type ' + wt);
    }
  }
  const fieldsIn = (b, read) => {
    const r = new Rd(b);
    while (r.more()) {
      const t = r.varint(), wt = t & 7;
      if (wt === 2) read(Math.floor(t / 8), r.bytes());
      else if (wt === 0) read(Math.floor(t / 8), r.varint());
      else r.skip(wt);
    }
  };
  // descriptor.proto's DescriptorProto, FieldDescriptorProto and EnumDescriptorProto, the parts a message's fields need
  function messageDesc(b) {
    const m = { name: '', fields: [], nested: [], enums: [], mapEntry: false };
    fieldsIn(b, (n, v) => {
      if (n === 1) m.name = text.decode(v);
      else if (n === 2) m.fields.push(fieldDesc(v));
      else if (n === 3) m.nested.push(messageDesc(v));
      else if (n === 4) m.enums.push(enumDesc(v));
      else if (n === 7) fieldsIn(v, (k, x) => { if (k === 7) m.mapEntry = !!x; });
    });
    return m;
  }
  function fieldDesc(b) {
    const f = { name: '', number: 0, label: 1, type: 0, typeName: '', json: '' };
    fieldsIn(b, (n, v) => {
      if (n === 1) f.name = text.decode(v);
      else if (n === 3) f.number = v;
      else if (n === 4) f.label = v;
      else if (n === 5) f.type = v;
      else if (n === 6) f.typeName = text.decode(v);
      else if (n === 10) f.json = text.decode(v);
    });
    if (!f.json) f.json = f.name.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
    return f;
  }
  function enumDesc(b) {
    const e = { name: '', values: [] };
    fieldsIn(b, (n, v) => {
      if (n === 1) e.name = text.decode(v);
      else if (n === 2) {
        const x = { name: '', number: 0 };
        fieldsIn(v, (k, y) => { if (k === 1) x.name = text.decode(y); else if (k === 2) x.number = y; });
        e.values.push(x);
      }
    });
    return e;
  }
  // A file's descriptor starts with its name ("api.proto") and runs until its syntax ("proto3"), its last field; what
  // follows in the engine is something else, so a field that can't come next ends it too.
  function fileDesc(b, at) {
    const r = new Rd(b.subarray(at));
    const f = { name: '', pkg: '', msgs: [], enums: [] };
    let last = 0;
    while (r.more()) {
      const p = r.p, t = r.varint(), wt = t & 7, n = Math.floor(t / 8);
      if (n < last || n < 1 || n > 12 || ((n <= 9 || n === 12) && wt !== 2) || ((n === 10 || n === 11) && wt !== 0 && wt !== 2)) {
        r.p = p;
        break;
      }
      last = n;
      const v = wt === 2 ? r.bytes() : r.varint();
      if (n === 1) f.name = text.decode(v);
      else if (n === 2) f.pkg = text.decode(v);
      else if (n === 4) f.msgs.push(messageDesc(v));
      else if (n === 5) f.enums.push(enumDesc(v));
      else if (n === 12) break;
    }
    return f;
  }
  function readSchema(bytes) {
    const files = new Map(), dot = 0x2e;
    const next = new Set([0x12, 0x1a, 0x22, 0x2a, 0x32, 0x3a, 0x42, 0x62]); // the package, or the fields after it
    for (let i = 0; i + 9 < bytes.length; i++) {
      if (bytes[i] !== 0x0a) continue;
      const len = bytes[i + 1], end = i + 2 + len;
      if (len < 7 || len > 120 || end >= bytes.length || !next.has(bytes[end])) continue;
      if (bytes[end - 6] !== dot || bytes[end - 5] !== 0x70 || bytes[end - 4] !== 0x72 || bytes[end - 3] !== 0x6f || bytes[end - 2] !== 0x74 || bytes[end - 1] !== 0x6f) continue; // ".proto"
      try {
        const f = fileDesc(bytes, i), size = f.msgs.length + f.enums.length, had = files.get(f.name);
        if (size && (!had || size > had.msgs.length + had.enums.length)) files.set(f.name, f);
      } catch { /* not a descriptor after all */ }
    }
    const addEnum = (prefix, e) => enums.set(`${prefix}.${e.name}`, {
      byName: new Map(e.values.map(v => [v.name, v.number])), byNum: new Map(e.values.map(v => [v.number, v.name])),
    });
    const add = (prefix, m) => {
      const full = `${prefix}.${m.name}`, t = { fields: m.fields, byNum: new Map(), byKey: new Map(), mapEntry: m.mapEntry };
      for (const f of m.fields) {
        t.byNum.set(f.number, f);
        t.byKey.set(f.json, f);
        t.byKey.set(f.name, f);
      }
      types.set(full, t);
      m.nested.forEach(x => add(full, x));
      m.enums.forEach(x => addEnum(full, x));
    };
    for (const f of files.values()) {
      const prefix = f.pkg ? '.' + f.pkg : '';
      f.msgs.forEach(m => add(prefix, m));
      f.enums.forEach(e => addEnum(prefix, e));
    }
    for (const t of ['RaidSimRequest', 'RaidSimResult', 'BulkRankingOpenRequest', 'BulkRankingDecideResult', 'PresimResolveResult']) {
      if (!types.has('.proto.' + t)) throw new Error(`WoWSims' engine has changed (no ${t} in it), and BiSbound needs an update.`);
    }
  }

  // protobuf's wire type by field type (descriptor.proto's TYPE_DOUBLE = 1 … TYPE_SINT64 = 18)
  const WIRE = [0, 1, 5, 0, 0, 0, 1, 5, 0, 2, 3, 2, 2, 0, 0, 5, 1, 0, 0];
  const packable = t => t !== 9 && t !== 10 && t !== 11 && t !== 12;
  class Wr {
    constructor() {
      this.b = new Uint8Array(512);
      this.p = 0;
    }
    room(n) {
      if (this.p + n <= this.b.length) return;
      const b = new Uint8Array(Math.max(this.b.length * 2, this.p + n));
      b.set(this.b.subarray(0, this.p));
      this.b = b;
    }
    byte(x) {
      this.room(1);
      this.b[this.p++] = x;
    }
    varint(x) {
      if (typeof x === 'bigint' || x < 0 || x > Number.MAX_SAFE_INTEGER) {
        let v = BigInt.asUintN(64, BigInt(x));
        while (v > 127n) {
          this.byte(Number(v & 127n) | 128);
          v >>= 7n;
        }
        this.byte(Number(v));
        return;
      }
      while (x > 127) {
        this.byte((x % 128) | 128);
        x = Math.floor(x / 128);
      }
      this.byte(x);
    }
    raw(u) {
      this.room(u.length);
      this.b.set(u, this.p);
      this.p += u.length;
    }
    fixed(n, set) {
      this.room(n);
      set(new DataView(this.b.buffer, this.p, n));
      this.p += n;
    }
    done() { return this.b.slice(0, this.p); }
  }
  const real = v => (v === 'NaN' ? NaN : v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity : Number(v));
  function enumNumber(type, v) {
    if (typeof v === 'number') return v;
    const n = enums.has(type) ? enums.get(type).byName.get(v) : undefined;
    if (n !== undefined) return n;
    if (/^-?\d+$/.test(String(v))) return Number(v);
    throw new Error(`WoWSims doesn't know ${v}. ${READ_ERROR}`);
  }
  // a message as protobuf bytes, from WoWSims' JSON form of it; type as '.proto.RaidSimRequest'
  function enc(type, obj) {
    const w = new Wr();
    put(w, type, obj);
    return w.done();
  }
  function put(w, type, obj) {
    const t = types.get(type);
    if (!t) throw new Error(`WoWSims' engine has changed (no ${type.slice(1)} in it), and BiSbound needs an update.`);
    for (const [k, v] of Object.entries(obj || {})) {
      if (v == null) continue;
      const f = t.byKey.get(k);
      if (!f) throw new Error(`WoWSims doesn't know ${type.slice(7)}.${k}. ${READ_ERROR}`);
      const sub = f.type === 11 && types.get(f.typeName);
      if (sub && sub.mapEntry) {
        for (const [mk, mv] of Object.entries(v)) nested(w, f.number, s => { one(s, sub.byNum.get(1), mk); one(s, sub.byNum.get(2), mv); });
      } else if (f.label === 3) {
        if (!Array.isArray(v)) throw new Error(READ_ERROR);
        if (!packable(f.type)) v.forEach(x => one(w, f, x));
        else if (v.length) nested(w, f.number, s => v.forEach(x => scalar(s, f, x)));
      } else one(w, f, v);
    }
  }
  function nested(w, number, fill) {
    const s = new Wr();
    fill(s);
    w.varint(number * 8 + 2);
    w.varint(s.p);
    w.raw(s.b.subarray(0, s.p));
  }
  function one(w, f, v) {
    if (f.type === 11) return nested(w, f.number, s => put(s, f.typeName, v));
    if (f.type === 9 || f.type === 12) {
      // bytes as base64 (WoWSims' JSON), or as dec gives them
      const u = f.type === 9 ? utf8.encode(String(v)) : v instanceof Uint8Array ? v : Uint8Array.from(atob(v), c => c.charCodeAt(0));
      w.varint(f.number * 8 + 2);
      w.varint(u.length);
      w.raw(u);
      return;
    }
    w.varint(f.number * 8 + WIRE[f.type]);
    scalar(w, f, v);
  }
  function scalar(w, f, v) {
    switch (f.type) {
      case 1: return w.fixed(8, d => d.setFloat64(0, real(v), true));
      case 2: return w.fixed(4, d => d.setFloat32(0, real(v), true));
      case 3: case 4: return w.varint(BigInt(v));
      case 5: case 13: return w.varint(Math.trunc(Number(v)));
      case 6: return w.fixed(8, d => d.setBigUint64(0, BigInt.asUintN(64, BigInt(v)), true));
      case 16: return w.fixed(8, d => d.setBigInt64(0, BigInt.asIntN(64, BigInt(v)), true));
      case 7: return w.fixed(4, d => d.setUint32(0, Number(v) >>> 0, true));
      case 15: return w.fixed(4, d => d.setInt32(0, Number(v) | 0, true));
      case 8: return w.varint(v === true || v === 'true' ? 1 : 0);
      case 14: return w.varint(enumNumber(f.typeName, v));
      case 17: { const n = Number(v) | 0; return w.varint(((n << 1) ^ (n >> 31)) >>> 0); }
      case 18: { const n = BigInt.asIntN(64, BigInt(v)); return w.varint((n << 1n) ^ (n >> 63n)); }
    }
    throw new Error(READ_ERROR);
  }
  // a message from protobuf bytes, in WoWSims' JSON form (64-bit numbers as plain numbers)
  function dec(type, b) {
    const t = types.get(type);
    if (!t) throw new Error(`WoWSims' engine has changed (no ${type.slice(1)} in it), and BiSbound needs an update.`);
    const r = new Rd(b), o = {};
    while (r.more()) {
      const tag = r.varint(), wt = tag & 7, f = t.byNum.get(Math.floor(tag / 8));
      if (!f) {
        r.skip(wt);
        continue;
      }
      const sub = f.type === 11 && types.get(f.typeName);
      if (sub && sub.mapEntry) {
        const e = dec(f.typeName, r.bytes());
        (o[f.json] ||= {})[e[sub.byNum.get(1).json] ?? ''] = e[sub.byNum.get(2).json];
      } else if (f.label === 3) {
        const a = (o[f.json] ||= []);
        if (wt === 2 && packable(f.type)) {
          const s = new Rd(r.bytes());
          while (s.more()) a.push(get(s, f));
        } else a.push(get(r, f));
      } else o[f.json] = get(r, f);
    }
    return o;
  }
  function get(r, f) {
    switch (f.type) {
      case 11: return dec(f.typeName, r.bytes());
      case 9: return text.decode(r.bytes());
      case 12: return r.bytes().slice();
      case 1: return r.v.getFloat64(r.fixed(8), true);
      case 2: return r.v.getFloat32(r.fixed(4), true);
      case 5: return Number(BigInt.asIntN(32, r.big()));
      case 13: return r.varint();
      case 3: return Number(BigInt.asIntN(64, r.big()));
      case 4: return Number(r.big());
      case 8: return r.varint() !== 0;
      case 14: {
        const n = Number(BigInt.asIntN(32, r.big())), e = enums.get(f.typeName);
        return (e && e.byNum.get(n)) ?? n;
      }
      case 6: return Number(r.v.getBigUint64(r.fixed(8), true));
      case 16: return Number(r.v.getBigInt64(r.fixed(8), true));
      case 7: return r.v.getUint32(r.fixed(4), true);
      case 15: return r.v.getInt32(r.fixed(4), true);
      case 17: { const n = r.varint(); return n % 2 ? -(n + 1) / 2 : n / 2; }
      case 18: { const n = r.big(); return Number((n >> 1n) ^ -(n & 1n)); }
    }
    r.skip(WIRE[f.type] ?? 0);
    return undefined;
  }
  const concat = (a, b) => {
    const c = new Uint8Array(a.length + b.length);
    c.set(a);
    c.set(b, a.length);
    return c;
  };
  const wsError = e => new Error('WoWSims: ' + ((e && e.message) || (e && e.type) || 'the sim failed'));
  // a call that takes and answers protobuf bytes
  async function ask(msg, req, reqType, resType, job, at) {
    const out = await call(msg, req instanceof Uint8Array ? req : enc(reqType, req), job, at);
    if (!(out instanceof Uint8Array)) throw new Error(READ_ERROR);
    return dec(resType, out);
  }

  /* ---------- requests ---------- */
  const pick = (o, keys) => {
    const r = {};
    for (const k of keys) if (o[k] !== undefined) r[k] = o[k];
    return r;
  };
  const ids = list => (Array.isArray(list) ? list : []).map(x => x && Number(x.id)).filter(Boolean);
  // Every number in the consumables spec that names a consumable, with the spell effects those use: what wowsims.com
  // adds to a request (ui/sim/proto/proto_migration.ts).
  function consumablesOf(spec, extra = []) {
    const found = new Map(), effects = new Map();
    const add = v => {
      const c = typeof v === 'number' && db.consumables.get(v);
      if (!c || found.has(c.id)) return;
      found.set(c.id, c);
      for (const e of c.effectIds || []) if (db.effects.has(e)) effects.set(e, db.effects.get(e));
    };
    for (const v of Object.values(spec || {})) Array.isArray(v) ? v.forEach(add) : add(v);
    extra.forEach(add);
    return { consumables: [...found.values()], spellEffects: [...effects.values()] };
  }
  function database(gear, player, extra) {
    const all = [...gear, ...((player.itemSwap && player.itemSwap.items) || [])];
    const itemIds = new Set([...ids(gear), ...ids(player.itemSwap && player.itemSwap.items), ...BUFF_ITEMS]);
    const enchantIds = new Set(all.map(x => x && x.enchant).filter(Boolean));
    const suffixIds = new Set(all.map(x => x && Number(x.randomSuffix)).filter(Boolean));
    return Object.assign({
      items: [...itemIds].map(i => db.items.get(i)).filter(Boolean).map(it => pick(it, SIM_ITEM)),
      randomSuffixes: [...suffixIds].map(r => db.suffixes.get(r)).filter(Boolean).map(r => pick(r, SIM_SUFFIX)),
      enchants: [...enchantIds].map(e => db.enchants.get(e)).filter(Boolean).map(e => pick(e, SIM_ENCHANT)),
      itemEffectRandPropPoints: db.randProp,
    }, consumablesOf(player.consumables, extra));
  }
  const spec = x => Object.assign({ id: x.id }, x.randomSuffix ? { randomSuffix: x.randomSuffix } : {}, x.enchant ? { enchant: x.enchant } : {});
  const equipment = gear => ({ items: gear.map(x => (x ? spec(x) : {})) });
  // the raid: you, and your WoWSims settings' buffs and debuffs. dbGear: every item the request's sims use (a Batch's
  // candidates too); extra: consumables they use besides yours
  function raidOf(s, player, gear, dbGear, extra) {
    const p = Object.assign({}, player, { equipment: equipment(gear) });
    p.database = database(dbGear || gear, p, extra);
    return {
      parties: [{ players: [p], buffs: s.partyBuffs || {} }],
      buffs: s.raidBuffs || {},
      debuffs: s.debuffs || {},
      tanks: s.tanks || [],
      targetDummies: s.targetDummies || 0,
    };
  }
  function parse(out) {
    if (!out || (out.length === 0 && typeof out !== 'string')) throw new Error(READ_ERROR);
    const r = JSON.parse(typeof out === 'string' ? out : new TextDecoder().decode(out));
    if (r.error && r.error.message) throw new Error('WoWSims: ' + r.error.message);
    return r;
  }
  // The number ranked: the raid's DPS or HPS (an individual sim's raid is you and your pet), or a tank's threat.
  function metric(res, kind) {
    const rm = res.raidMetrics || {};
    const me = ((((rm.parties || [])[0] || {}).players || [])[0]) || {};
    const d = (kind === 'hps' ? rm.hps : kind === 'tps' ? me.threat : rm.dps) || {};
    const mine = (kind === 'hps' ? me.hps : kind === 'tps' ? me.threat : me.dps) || {};
    const all = d.allValues && d.allValues.length ? d.allValues : mine.allValues || [];
    return { avg: Number(d.avg) || 0, sd: Number(d.stdev) || 0, all };
  }
  // The standard error of the mean per-iteration difference between two runs of the same seed
  function paired(a, b) {
    const n = Math.min(a.length, b.length);
    if (n < 2) return null;
    let s = 0, s2 = 0;
    for (let i = 0; i < n; i++) {
      const d = b[i] - a[i];
      s += d;
      s2 += d * d;
    }
    const mean = s / n;
    return Math.sqrt(Math.max(0, (s2 - n * mean * mean) / (n - 1)) / n);
  }
  // WoWSims' hashString (ui/sim/utils/misc.ts), from which wowsims.com draws a Batch's seed
  function hashString(value) {
    let h1 = 0x811c9dc5, h2 = 0xcbf29ce4;
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = (Math.imul(h2, 33) ^ c) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }
  const seedOf = hash => Number('0x' + hash.slice(0, 8)) || 1;
  // Keys for the Batches kept: two 53-bit hashes (cyrb53) of a text, and one of the engine's bytes, by 32-bit word
  function cyrb53(str, seed) {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  const hashKey = str => cyrb53(str, 1) + '.' + cyrb53(str, 2);
  function hashBytes(bytes) {
    const n = bytes.length >> 2;
    const w = bytes.byteOffset % 4 ? new Int32Array(bytes.slice(0, n * 4).buffer) : new Int32Array(bytes.buffer, bytes.byteOffset, n);
    let h1 = 0xdeadbeef ^ bytes.length, h2 = 0x41c6ce57;
    for (let i = 0; i < n; i++) {
      h1 = Math.imul(h1 ^ w[i], 2654435761);
      h2 = Math.imul(h2 ^ w[i], 1597334677);
    }
    for (let i = n * 4; i < bytes.length; i++) h1 = Math.imul(h1 ^ bytes[i], 2654435761);
    return cyrb53(`${h1}.${h2}`, 3);
  }
  // A sharpening stone or weightstone follows the weapon, as a Batch candidate's does (adjustCandidateImbues in
  // sim/core/bulk/weapons.go): a stone for axes, daggers, polearms and swords, a weightstone for fists, maces and staves.
  const STONE = 12404, WEIGHTSTONE = 12643, SHARP = [1, 2, 6, 9], BLUNT = [3, 4, 8];
  const stoneFor = (imbue, x) => {
    if (imbue !== STONE && imbue !== WEIGHTSTONE) return imbue;
    const it = x && db.items.get(x.id);
    return !it ? 0 : SHARP.includes(it.weaponType) ? STONE : BLUNT.includes(it.weaponType) ? WEIGHTSTONE : 0;
  };
  function fitImbues(player, gear) {
    const c = player.consumables;
    if (!c || ![c.mhImbueId, c.ohImbueId].some(i => i === STONE || i === WEIGHTSTONE)) return player;
    return Object.assign({}, player, { consumables: Object.assign({}, c, { mhImbueId: stoneFor(c.mhImbueId, gear[14]), ohImbueId: stoneFor(c.ohImbueId, gear[15]) }) });
  }
  // WoWSims' link to a gear set (createLink in ui/features/import-export/exporters/link.ts, encodeLinkHash in
  // ui/sim/state/sim_links.ts): IndividualSimSettings in protobuf binary, zlib-deflated, in base64. It carries what a
  // link's usual categories load (all but the page's own UI settings: applyIndividualSimSettings in
  // ui/sim/state/serialization.ts), from the settings the sims ran: talents, rotation, consumables, race, buffs, debuffs
  // and fight, with this gear.
  async function linkTo(s, player, gear) {
    const p = Object.assign({}, player, { equipment: equipment(gear) });
    delete p.database;
    const settings = pick(s, ['apiVersion', 'raidBuffs', 'partyBuffs', 'debuffs', 'tanks', 'targetDummies', 'encounter', 'healingSettings']);
    const bytes = enc('.proto.IndividualSimSettings', Object.assign(settings, { player: p }));
    const z = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    let bin = '';
    for (let i = 0; i < z.length; i += 0x8000) bin += String.fromCharCode(...z.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  /* ---------- WoWSims' rounds ---------- */
  // A run of lanes in rounds, as runLanes in ui/sim/wasm/round_runner.ts (rounds.Run in sim/core/rounds/run.go) runs
  // them: each round every lane still in runs its block, block(lane, round), the blocks go out round first on every
  // worker, the next rounds' blocks of the lanes in now while a round still runs, and once a round's blocks are all in,
  // decide(round, lanes, values) says which lanes leave and whether the run ends. Only decided rounds count, so the
  // result is the one Go's own run gives, however the blocks were spread.
  async function runLanes(job, count, rounds, tag, block, decide) {
    const W = workers.filter(wk => !wk.dead).length;
    let live = Array.from({ length: count }, (_, i) => i), round = 0, inflight = 0, ended = false;
    // a lane's block of a round: it runs once issued, and the round's decision waits for it either way
    const blocks = new Map(), key = (lane, r) => lane + ':' + r;
    const slot = (lane, r) => {
      if (!blocks.has(key(lane, r))) {
        let go;
        const p = new Promise(res => { go = res; }).then(() => block(lane, r, `${tag}:${lane}`));
        p.catch(() => {});
        blocks.set(key(lane, r), { p, go, started: false });
      }
      return blocks.get(key(lane, r));
    };
    // as many blocks out as workers: this round's first, then the next rounds' of the lanes still in
    const issue = () => {
      for (let r = round; inflight < W && r < Math.min(rounds, round + 40); r++) {
        for (const lane of live) {
          if (inflight >= W) break;
          const b = slot(lane, r);
          if (b.started) continue;
          b.started = true;
          inflight++;
          b.p.finally(() => {
            inflight--;
            if (!ended) issue();
          }).catch(() => {});
          b.go();
        }
      }
    };
    try {
      for (;;) {
        if (cancelled.has(job)) throw new Error('cancelled');
        issue();
        const got = await Promise.allSettled(live.map(lane => slot(lane, round).p));
        const bad = got.find(g => g.status === 'rejected'); // the first in lane order, as on wowsims.com
        if (bad) throw bad.reason;
        live.forEach(lane => blocks.delete(key(lane, round)));
        const d = await decide(round, live, got.map(g => g.value));
        if (d.end) return;
        const gone = new Set(d.leave || []);
        if (gone.size) {
          unqueue(q => typeof q.tag === 'string' && q.tag.startsWith(tag + ':') && gone.has(Number(q.tag.slice(tag.length + 1))), 'left');
          for (const [k] of blocks) if (gone.has(Number(k.split(':')[0]))) blocks.delete(k);
          live = live.filter(lane => !gone.has(lane));
        }
        if (!live.length) return;
        round++;
      }
    } finally {
      ended = true;
      unqueue(q => typeof q.tag === 'string' && q.tag.startsWith(tag + ':'), 'left');
    }
  }
  // a request's presims (a healing model), resolved at the run's seed as on wowsims.com: the request as Go gives it back
  async function resolvePresims(bytes, seed, job) {
    const out = await call('resolvePresims', concat(bytes, enc('.proto.RaidSimRequest', { simOptions: { randomSeed: String(seed), saveAllValues: true } })), job);
    if (!(out instanceof Uint8Array)) throw new Error(READ_ERROR);
    const t = types.get('.proto.PresimResolveResult'), r = new Rd(out), num = k => t.byKey.get(k).number;
    let request = null, error = null, has = false;
    while (r.more()) {
      const tag = r.varint(), n = Math.floor(tag / 8), wt = tag & 7;
      if (n === num('request') && wt === 2) request = r.bytes().slice();
      else if (n === num('error') && wt === 2) error = dec('.proto.ErrorOutcome', r.bytes());
      else if (n === num('hasPresim') && wt === 0) has = r.varint() !== 0;
      else r.skip(wt);
    }
    if (error) throw wsError(error);
    return { request, has };
  }
  // a block's sim: the request (without sim options) and the block's own options, merged as protobuf merges a message
  // field that comes twice
  async function runBlock(bytes, options, job, tag) {
    const out = await call('raidSim', concat(bytes, enc('.proto.RaidSimRequest', options)), job, null, tag);
    if (!(out instanceof Uint8Array)) throw new Error(READ_ERROR);
    return out;
  }
  const valuesOf = (res, kind) => {
    const rm = res.raidMetrics || {}, me = ((((rm.parties || [])[0] || {}).players || [])[0]) || {};
    const d = kind === 'hps' ? rm.hps : kind === 'tps' ? me.threat : rm.dps;
    return (d && d.allValues) || [];
  };
  // a request's bytes with one more field, message bytes as they are
  const withField = (bytes, type, k, value) => {
    const w = new Wr();
    w.raw(bytes);
    w.varint(types.get(type).byKey.get(k).number * 8 + 2);
    w.varint(value.length);
    w.raw(value);
    return w.done();
  };

  /* ---------- WoWSims' Simulate ---------- */
  // Simulate's Target ± run as wowsims.com runs it on its workers (runPrecisionTargetSim in
  // ui/sim/wasm/precision_target_sim.ts, on runSingleSim in single_sim.ts), and as Go runs it in one
  // (runPrecisionTargetSim in sim/core/sim.go): one lane in rounds, each round decided by Go's rule (roundDecide), and
  // each decided round's block combined by Go in a session (raidSimResultCombination). request: Simulate's request.
  const MAX_ITERATIONS = 2 ** 31 - 1; // simMaxIterations without a Max
  const METRIC_FIELD = { dps: 'dps', hps: 'hps', tps: 'threat' };
  async function simulateRun(job, request, kind) {
    const options = request.simOptions, seed = Number(options.randomSeed), field = METRIC_FIELD[kind] || 'dps';
    const id = `bisbound-sim-${++seq}`;
    const plain = enc('.proto.RaidSimRequest', Object.assign({}, request, { requestId: id, simOptions: undefined }));
    const first = await resolvePresims(plain, seed, job);
    const base = first.has && first.request ? first.request : plain;
    const rule = { maxIterations: MAX_ITERATIONS, sim: options.precision };
    let state, pct = 0, failed = null, closed = false;
    const values = [];
    // the combination session; adds go in order and none waits for the one before, as on wowsims.com
    const combine = (msg, req, type) => call(msg, enc(type, req), job, SESSION).then(out => {
      const r = out instanceof Uint8Array && out.length ? dec(type.replace(/Request$/, 'Result'), out) : {};
      if (r.error) failed ||= wsError(r.error);
      return out;
    }, err => { failed ||= err; });
    combine('raidSimResultCombinationOpen', { session: id }, '.proto.RaidSimResultCombinationOpenRequest');
    try {
      await runLanes(job, 1, Math.ceil(MAX_ITERATIONS / BLOCK), id,
        (lane, round, tag) => runBlock(base, {
          requestId: `${id}-${round}`,
          simOptions: { iterations: Math.min(BLOCK, MAX_ITERATIONS - round * BLOCK), randomSeed: String(seed + round * BLOCK), saveAllValues: true,
            debugFirstIteration: (options.debugFirstIteration && round === 0) || undefined },
        }, job, tag).then(out => {
          const res = dec('.proto.RaidSimResult', out);
          if (res.error) throw wsError(res.error);
          return { out, res };
        }),
        async (round, live, [b]) => {
          if (failed) throw failed;
          const me = (((((b.res.raidMetrics || {}).parties || [])[0] || {}).players || [])[0] || {})[field] || {};
          const d = await ask('roundDecide', { rule, state, round, live: [0], blocks: [{ lane: 0, player: { [field]: { avg: me.avg, aggregatorData: me.aggregatorData } } }] },
            '.proto.RoundDecideRequest', '.proto.RoundDecideResult', job, SESSION);
          if (d.error) throw wsError(d.error);
          state = d.state;
          pct = Number(d.precisionError) || 0;
          call('raidSimResultCombinationAdd', withField(enc('.proto.RaidSimResultCombinationAddRequest', { session: id }), '.proto.RaidSimResultCombinationAddRequest', 'result', b.out), job, SESSION)
            .then(out => {
              const r = out instanceof Uint8Array && out.length ? dec('.proto.RaidSimResultCombinationAddResult', out) : {};
              if (r.error) failed ||= wsError(r.error);
            }, err => { failed ||= err; });
          values.push(...valuesOf(b.res, kind));
          return { leave: d.leave || [], end: !!d.end };
        });
      const out = await call('raidSimResultCombinationClose', enc('.proto.RaidSimResultCombinationCloseRequest', { session: id }), job, SESSION);
      closed = true;
      if (failed) throw failed;
      if (!(out instanceof Uint8Array)) throw new Error(READ_ERROR);
      const res = dec('.proto.RaidSimResult', out);
      if (res.error) throw wsError(res.error);
      res.errorPct = pct;
      return { res, values };
    } finally {
      if (!closed) call('raidSimResultCombinationClose', enc('.proto.RaidSimResultCombinationCloseRequest', { session: id, drop: true }), job, SESSION).catch(() => {});
    }
  }

  /* ---------- WoWSims' Batch ---------- */
  // The baseline and each candidate are the lanes of one run, ranked by WoWSims' Batch in a session: each round, every
  // lane still in runs its block of 100 iterations at the same seeds, and the session reads their values and says which
  // lanes leave and when it's done (runConcurrentBulkSim in ui/sim/wasm/bulk_sim/index.ts, on runLanes). gears: the
  // baseline, then the candidates, as 17 slots.
  // known: the Batches kept from earlier searches, by key. A Batch in it isn't run: it comes back as { hit }.
  async function batch(job, s, player, gears, kind, onRound, known, pct = TARGET_PCT) {
    const specs = gears.map(equipment), json = specs.map(g => JSON.stringify(g));
    // wowsims.com's seed for a Batch of gear sets it's given: its content, hashed (sim.ts, runBulkSim)
    const seed = seedOf(hashString(hashString(json[0]) + hashString('{}') + hashString(json.slice(1).join(','))));
    const id = `bisbound-batch-${++seq}`;
    const stones = [player.consumables && player.consumables.mhImbueId, player.consumables && player.consumables.ohImbueId].some(i => i === STONE || i === WEIGHTSTONE);
    const extra = stones ? [STONE, WEIGHTSTONE] : [];
    const raid = raidOf(s, player, gears[0], gears.flat(), extra);
    const baseRequest = {
      requestId: id, type: 'SimTypeIndividual', raid, encounter: s.encounter || {},
      simOptions: { iterations: 0, randomSeed: String(seed), saveAllValues: true, precision: { targetErrorPct: pct, metric: PRECISION_METRIC[kind] || PRECISION_METRIC.dps } },
    };
    // everything the ranking depends on; the request's ID is only a name
    const key = engineId ? hashKey([KEY_V, engineId, kind, JSON.stringify(Object.assign({}, baseRequest, { requestId: '' })), ...json].join('\n')) : '';
    const hit = key && known && known.get(key);
    if (hit && hit.r.every(x => x[0] < specs.length - 1)) return { seed, key, hit };
    const W = workers.filter(wk => !wk.dead).length;
    const opened = await ask('bulkRankingOpen', { session: id, workers: W, request: { requestId: id, baseRequest, candidates: specs.slice(1).map((gear, index) => ({ index, gear })) } },
      '.proto.BulkRankingOpenRequest', '.proto.BulkRankingOpenResult', job, SESSION);
    if (opened.error) throw wsError(opened.error);
    try {
      if (opened.lanes !== gears.length) throw new Error(`WoWSims' Batch opened ${opened.lanes} lanes for ${gears.length} gear sets.`);
      const max = opened.maxIterations;
      // a lane's request: the base request in the lane's gear and stones, without its sim options, which each block adds
      const plain = lane => {
        // with only the items its gear has: the request opened with every candidate's (as wowsims.com's does), but a lane
        // sims one gear set, and hundreds of lanes each carrying all of them would fill the memory
        const p = Object.assign({}, fitImbues(raid.parties[0].players[0], gears[lane]), { equipment: specs[lane] });
        p.database = database(gears[lane], p, extra);
        return enc('.proto.RaidSimRequest', Object.assign({}, baseRequest, { simOptions: undefined, raid: Object.assign({}, raid, { parties: [Object.assign({}, raid.parties[0], { players: [p] })] }) }));
      };
      // the presims resolve once per lane at the run's seed, when lane 0 has one, as on wowsims.com
      const first = await resolvePresims(plain(0), seed, job);
      const lanes = new Map([[0, Promise.resolve(first.has && first.request ? first.request : plain(0))]]);
      const bytesOf = lane => {
        if (!lanes.has(lane)) lanes.set(lane, first.has ? resolvePresims(plain(lane), seed, job).then(r => r.request || plain(lane)) : Promise.resolve(plain(lane)));
        return lanes.get(lane);
      };
      let result = null;
      await runLanes(job, gears.length, Math.ceil(max / BLOCK), id,
        async (lane, round, tag) => {
          const start = round * BLOCK;
          const out = await runBlock(await bytesOf(lane), { requestId: `${id}-${lane}-${round}`, simOptions: { iterations: Math.min(BLOCK, max - start), randomSeed: String(seed + start), saveAllValues: true } }, job, tag);
          const res = dec('.proto.RaidSimResult', out);
          if (res.error) throw Object.assign(wsError(res.error), { lane });
          return valuesOf(res, kind);
        },
        async (round, live, values) => {
          const d = await ask('bulkRankingDecide', { session: id, round, blocks: live.map((lane, i) => ({ lane, values: values[i] })) },
            '.proto.BulkRankingDecideRequest', '.proto.BulkRankingDecideResult', job, SESSION);
          if (d.error) throw wsError(d.error);
          if (onRound) onRound(d, round, live.length);
          if (d.end) {
            if (!d.result) throw new Error("WoWSims' Batch ended with no result.");
            result = d.result;
          }
          for (const lane of d.leave || []) lanes.delete(lane);
          return { leave: d.leave || [], end: !!d.end };
        });
      if (!result) throw new Error("WoWSims' Batch ended with no result.");
      return { result, seed, key };
    } finally {
      call('bulkRankingClose', enc('.proto.BulkRankingCloseRequest', { session: id }), job, SESSION).catch(() => {});
    }
  }

  /* ---------- items, slots and enchants ---------- */
  // WoWSims' slots: 0 head … 9 feet, 10–11 rings, 12–13 trinkets, 14 main hand, 15 off hand, 16 ranged.
  const ONE_SLOT = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 16];
  // The search's items are keys: an item's ID, or for one with a random suffix ("of the Owl") suffix × 1,000,000 + ID
  const SUF = 1e6;
  const iid = k => k % SUF, sfx = k => Math.floor(k / SUF), keyOf = (id, rs) => (rs ? rs * SUF + id : id);
  const itemOf = k => db.items.get(iid(k));
  const isWeapon = it => !!it && it.type === 13 && it.weaponType !== 5 && it.weaponType !== 7; // not a shield, not held in the off hand
  const twoHand = k => { const it = k && itemOf(k); return !!it && it.handType === 4; };
  // Whether an enchant fits an item: WoWSims' own rule (enchantAppliesToItem in ui/sim/proto/items.ts), for any item type
  // the effect is listed for.
  const fits = (effectId, it) => (db.enchantKinds.get(effectId) || []).some(en => fitsKind(en, it));
  function fitsKind(en, it) {
    if (!en || !it || ![en.type, ...(en.extraTypes || [])].includes(it.type)) return false;
    const et = en.enchantType || 0; // 1 two-hand, 2 shield, 4 staff, 5 held in the off hand
    if (et === 1 && it.handType !== 4) return false;
    if (et === 4 && it.weaponType !== 8) return false;
    if (et === 2 && it.weaponType !== 7) return false;
    if ((et === 5) !== (it.weaponType === 5)) return false;
    if (it.weaponType === 7 && et !== 2) return false;
    if (en.type === 14 && ![1, 2, 3].includes(it.rangedWeaponType)) return false;
    if (it.rangedWeaponType && it.rangedWeaponType !== 5 && en.type !== 14) return false;
    return true;
  }
  // Where an item can go: its slot, either ring or trinket slot, or for a weapon 'two' (both hands), 14 and/or 15.
  function places(it, dual) {
    const t = it.type;
    if (t >= 1 && t <= 10) return [t - 1];
    if (t === 11) return [10, 11];
    if (t === 12) return [12, 13];
    if (t === 14) return [16];
    if (t !== 13) return [];
    if (it.handType === 4) return ['two'];
    if (it.handType === 1) return [14];
    if (it.handType === 3) return isWeapon(it) && !dual ? [] : [15];
    return dual ? [14, 15] : [14];
  }

  // Who can use an item: BiSbound's rule for its own lists (canUse in app.js), on WoWSims' item fields. u: the class's
  // number, heaviest armor, weapons and ranged kinds (SIM_GEAR in data.js), and whether the spec fights in melee or at range
  // with weapons, which leaves cloth out except for cloaks.
  function usable(it, u) {
    if (it.classAllowlist && it.classAllowlist.length && !it.classAllowlist.includes(u.cls)) return false;
    const t = it.type;
    if (t >= 1 && t <= 10) { const a = it.armorType || 0; return !a || (a <= u.armor && !(u.physical && a === 1 && t !== 4)); }
    if (t === 11 || t === 12) return true;
    if (t === 13) return u.weapons.includes(it.handType === 4 && [1, 4, 9].includes(it.weaponType) ? `two:${it.weaponType}` : it.weaponType);
    if (t === 14) return u.ranged.includes(it.rangedWeaponType);
    return false;
  }
  const ilvlOf = it => Number((((it && it.scalingOptions) || {})[0] || {}).ilvl) || 0;
  // WoWSims' Profession (proto/common.proto), for "Crafted (Blacksmithing)"
  const PROFESSIONS = ['', 'Alchemy', 'Blacksmithing', 'Enchanting', 'Engineering', 'Herbalism', 'Leatherworking', 'Mining', 'Skinning', 'Tailoring'];
  // Where an item comes from, as WoWSims' database says, in a few words: its first source
  function sourceOf(it) {
    const src = (it.sources || [])[0] || {}, zone = id => ((db.zones.get(id) || {}).name || '');
    if (src.drop) {
      const npc = (db.npcs.get(src.drop.npcId) || {}).name || '', z = zone(src.drop.zoneId);
      return npc || z ? `Drop: ${[npc, z].filter(Boolean).join(' · ')}` : 'World drop';
    }
    if (src.quest) return `Quest: ${src.quest.name || 'a quest'}`;
    if (src.soldBy) return `Vendor: ${[src.soldBy.npcName, zone(src.soldBy.zoneId)].filter(Boolean).join(' · ')}`;
    if (src.crafted) return `Crafted${PROFESSIONS[src.crafted.profession] ? ` (${PROFESSIONS[src.crafted.profession]})` : ''}`;
    if (src.rep) return `Reputation${(db.factions.get(src.rep.repFactionId) || {}).name ? `: ${db.factions.get(src.rep.repFactionId).name}` : ''}`;
    if (src.pvp) return 'PvP';
    return '';
  }
  // Which faction an item is for (WoWSims' Faction: 1 Alliance, 2 Horde), or 0 for both. WoWSims marks few items
  // (factionRestriction), and no PvP reward: those go by their rank's name ("High Warlord's" is Horde's), the rest by their
  // sources, when every one of them is one faction's (a quest, a vendor, a reputation)
  // (the ranks, and the battlegrounds' sides: Frostwolf and Stormpike, Warsong's Outriders and Silverwing's Sentinels, the Defilers and the League of Arathor)
  const HORDE_PVP = /^(premier )?(high warlord's|warlord's|general's|lieutenant general's|champion's|centurion's|legionnaire's|blood guard's|stone guard's|first sergeant's|senior sergeant's|scout's|outrider's|defiler's)|\b(horde|frostwolf|warsong)\b/i;
  const ALLIANCE_PVP = /^(premier )?(grand marshal's|field marshal's|marshal's|commander's|lieutenant commander's|knight-champion's|knight-captain's|knight-lieutenant's|sergeant major's|master sergeant's|sentinel's|highlander's)|\b(alliance|stormpike|silverwing|arathor)\b/i;
  function sideOf(it) {
    if (it.factionRestriction) return Number(it.factionRestriction) || 0;
    const src = (it.sources || []).filter(Boolean);
    if (src.some(x => x.pvp)) {
      if (HORDE_PVP.test(it.name || '')) return 2;
      if (ALLIANCE_PVP.test(it.name || '')) return 1;
    }
    const sides = src.map(x => { const v = x.quest || x.soldBy || x.rep; return v ? Number(v.faction || v.factionId) || 0 : 0; });
    return sides.length && sides.every(f => f && f === sides[0]) ? sides[0] : 0;
  }
  // The search's own items: rare or better, this item level or higher, from this phase or before, and not a test item
  const WIDE_QUALITY = 3, WIDE_ILVL = 55;
  const TEST_ITEM = /^(monster - |test |\[ph\]|zz|deprecated)/i;

  /* ---------- the best gear set ---------- */
  const MAX_ROUNDS = 8;
  async function bis(m) {
    const job = m.job;
    cancelled.delete(job);
    post({ op: 'progress', job, stage: 'load' });
    await boot(m.cores);
    const check = () => { if (cancelled.has(job)) throw new Error('cancelled'); };
    check();
    const s = m.settings || {};
    const player = Object.assign({}, s.player || {});
    if (m.race) player.race = m.race;
    const kind = PRECISION_METRIC[m.metric] ? m.metric : 'dps';
    const pct = batchPct(Number(m.target)); // the Batches' Target ±
    const enchanter = [player.profession1, player.profession2].some(p => p === ENCHANTING || p === 'Enchanting');

    // your gear; an item WoWSims doesn't know yet is left out (an empty slot), and said so
    const unknownWorn = [];
    const base = Array.from({ length: 17 }, (_, n) => {
      const x = (m.gear || [])[n];
      if (!x || !Number(x.id)) return null;
      if (!db.items.has(Number(x.id))) { unknownWorn.push(Number(x.id)); return null; }
      const enchant = Number(x.enchant) && db.enchants.has(Number(x.enchant)) && (enchanter || (n !== 10 && n !== 11)) ? Number(x.enchant) : 0;
      const suffix = Number(x.randomSuffix) && db.suffixes.has(Number(x.randomSuffix)) ? Number(x.randomSuffix) : 0; // "of the Owl"
      return Object.assign({ id: Number(x.id) }, suffix ? { randomSuffix: suffix } : {}, enchant ? { enchant } : {});
    });
    const B = base.map(x => (x ? x.id : 0));
    const own = new Map(base.filter(Boolean).map(x => [x.id, x]));
    // the enchants a slot can have: yours there, then the guide's for it (BiSbound sends those), each where it fits
    const ench = Array.from({ length: 17 }, (_, n) => [base[n] && base[n].enchant, ...((m.enchants || {})[n] || [])]
      .map(Number).filter(e => e && db.enchants.has(e) && (enchanter || (n !== 10 && n !== 11))));
    const piece = (n, k) => {
      if (base[n] && base[n].id === k) return base[n]; // yours, with its random suffix and enchant
      const id = iid(k), it = db.items.get(id), x = { id };
      if (sfx(k)) x.randomSuffix = sfx(k); // a drop, with the suffix being tried
      else {
        const mine = own.get(id); // yours, from the other ring or trinket slot
        if (mine && mine.randomSuffix) x.randomSuffix = mine.randomSuffix;
      }
      const e = ench[n].find(e => fits(e, it));
      if (e) x.enchant = e;
      return x;
    };
    const gearOf = keys => keys.map((k, n) => (k ? piece(n, k) : null));
    const rsOf = k => sfx(k) || (own.get(k) || {}).randomSuffix || 0; // a drop's suffix, or yours

    // the items to choose from: an item with random suffixes once per suffix WoWSims knows
    const pool = new Map(), missing = [], random = [];
    const add = (id, guideSlot, wide) => {
      const it = db.items.get(id);
      if (!it) { if (!wide) missing.push(id); return; }
      const side = sideOf(it);
      if (side && m.faction && side !== m.faction) return; // the other faction's
      if (it.randomSuffixOptions && it.randomSuffixOptions.length) {
        const options = it.randomSuffixOptions.map(Number).filter(r => db.suffixes.has(r));
        if (!options.length && !wide) random.push(id); // suffixes WoWSims doesn't know
        for (const rs of options) pool.set(keyOf(id, rs), { it, guideSlot, wide });
        return;
      }
      pool.set(id, { it, guideSlot, wide });
    };
    const listed = new Set();
    for (const p of m.pool || []) {
      const id = Number(p && p.id);
      if (!id || id >= SUF || listed.has(id) || own.has(id)) continue;
      listed.add(id);
      add(id, (p && p.slot) || '', false);
    }
    // and every other item in WoWSims' database that you can use (BiSbound sends who can: m.use), as wowsims.com's
    // gear picker offers them: PvP rewards, crafted and quest items, world drops, every tier piece. Not the drops of
    // raids you left out (m.skip), nor items from a later phase than the raids'. Weapons only of the kinds your gear
    // or the guide's list has: a two-hander, a one-hander, an off hand, a ranged weapon.
    const u = m.use && typeof m.use === 'object' && Number.isInteger(m.use.cls) && Array.isArray(m.use.weapons) && Array.isArray(m.use.ranged) ? m.use : null;
    if (u) {
      const skip = new Set((Array.isArray(m.skip) ? m.skip : []).map(Number));
      const skipZones = new Set((Array.isArray(m.skipZones) ? m.skipZones : []).map(Number)); // and their zones' drops
      const dropsIn = it => (it.sources || []).some(x => x && x.drop && skipZones.has(Number(x.drop.zoneId)));
      // the phase most of the raids' drops have in WoWSims' database: a few of them are a later phase's there (Hyjal's
      // item level 75 drops are phase 2), and so are the Classic raids' items (Naxxramas, Ahn'Qiraj), which Forever doesn't have
      const phases = new Map();
      for (const p of m.pool || []) {
        const it = p && p.from === 'raid' && db.items.get(Number(p.id));
        if (it) phases.set(Number(it.phase) || 1, (phases.get(Number(it.phase) || 1) || 0) + 1);
      }
      const phase = [...phases].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([ph]) => ph)[0] || 1;
      const kinds = new Set((m.pool || []).map(p => p && p.slot).filter(Boolean));
      if (B[14]) kinds.add(twoHand(B[14]) ? 'twohand' : 'mainhand');
      if (B[15]) kinds.add('offhand');
      if (B[16]) kinds.add('ranged');
      const fitsKinds = it => {
        if (it.type === 14) return kinds.has('ranged');
        if (it.type !== 13) return true;
        if (it.handType === 4) return kinds.has('twohand');
        if (it.handType === 3 || it.weaponType === 5 || it.weaponType === 7) return kinds.has('offhand');
        return kinds.has('mainhand');
      };
      const profs = [player.profession1, player.profession2];
      for (const it of db.items.values()) {
        const id = it.id;
        if (listed.has(id) || own.has(id) || skip.has(id) || id >= SUF) continue;
        if ((Number(it.quality) || 0) < WIDE_QUALITY || ilvlOf(it) < WIDE_ILVL || (Number(it.phase) || 1) > phase) continue;
        if (TEST_ITEM.test(it.name || '') || !usable(it, u) || !fitsKinds(it) || dropsIn(it)) continue;
        if (it.requiredProfession && !profs.includes(it.requiredProfession) && !profs.includes(PROFESSIONS[it.requiredProfession])) continue;
        add(id, '', true);
      }
    }
    const poolSize = new Set([...pool.keys(), ...own.keys()].map(iid)).size;
    // a dual wielder: a weapon in your off hand, or one on the guide's off-hand list
    const dual = isWeapon(itemOf(B[15])) || [...pool.values()].some(p => p.guideSlot === 'offhand' && isWeapon(p.it));
    // where each item can go, in key order so the same items make the same Batches
    const opts = Array.from({ length: 17 }, () => new Set()), twos = new Set();
    for (const k of [...pool.keys(), ...own.keys()].sort((a, b) => a - b)) {
      for (const at of places(itemOf(k), dual)) (at === 'two' ? twos : opts[at]).add(k);
    }

    const valid = keys => {
      const seen = new Set();
      for (const k of keys) {
        if (!k) continue;
        if (itemOf(k).unique) { if (seen.has(iid(k))) return false; seen.add(iid(k)); }
      }
      const one = (a, b) => keys[a] && keys[b] && iid(keys[a]) === iid(keys[b]);
      // and two rings or trinkets of one unique-equipped group (WoWSims' limitCategory: the Watchers' four Signets of
      // Brilliance, Don Julio's and Don Rodrigo's Band), which WoWSims' own Batch won't pair either
      const lc = n => (keys[n] && Number((itemOf(keys[n]) || {}).limitCategory)) || 0;
      const group = (a, b) => lc(a) !== 0 && lc(a) === lc(b);
      if (one(10, 11) || one(12, 13) || group(10, 11) || group(12, 13)) return false; // two of one ring or trinket: no
      return !(twoHand(keys[14]) && keys[15]);
    };
    const apply = (keys, ch) => {
      const t = keys.slice();
      for (const [n, k] of Object.entries(ch)) t[n] = k;
      if (twoHand(t[14])) t[15] = 0;
      return t;
    };
    const same = (a, b) => a.every((k, n) => k === b[n]);
    const fresh = (S, list) => {
      const seen = new Set([S.join(',')]);
      return list.filter(t => valid(t) && !seen.has(t.join(',')) && seen.add(t.join(',')));
    };

    // The Batches: one per slot (each ring and trinket slot with the other one kept), both hands together, and per tier
    // set its pieces together. Each gives its candidates against the set so far.
    const groups = [];
    for (const n of [...ONE_SLOT, 10, 11, 12, 13]) {
      groups.push({ slots: [n], cands: S => fresh(S, [...opts[n]].map(k => apply(S, { [n]: k }))) });
    }
    groups.push({
      slots: [14, 15],
      cands: S => {
        const out = [...twos].map(k => apply(S, { 14: k, 15: 0 }));
        if (!S[14] || twoHand(S[14])) { // from a two-hander: a one-hander with none, or each off hand of yours or the guide's
          const ohs = [0, ...[...opts[15]].filter(k => own.has(k) || (pool.get(k) && !pool.get(k).wide))];
          for (const mh of opts[14]) for (const oh of ohs) out.push(apply(S, { 14: mh, 15: oh }));
        } else {
          for (const mh of opts[14]) out.push(apply(S, { 14: mh }));
          for (const oh of opts[15]) out.push(apply(S, { 15: oh }));
        }
        return fresh(S, out);
      },
    });
    const sets = new Map();
    for (const k of [...pool.keys(), ...own.keys()]) {
      const it = itemOf(k);
      if (!it.setId || !(it.type >= 1 && it.type <= 10)) continue;
      const bySlot = sets.get(it.setId) || new Map();
      bySlot.set(it.type - 1, [...(bySlot.get(it.type - 1) || []), k].sort((a, b) => a - b));
      sets.set(it.setId, bySlot);
    }
    // A set's pieces together, in one Batch for every set: too many to try each mix (a set of 8 pieces has 247), so per set
    // its slots in order (the ones you wear it in first, then each piece's last row in its slot's Batch, best first,
    // then the ones with no row there, by item level) and the set on the first 2, 3, … of them, with the piece that
    // looked best in each slot. One change at a time is the slots' own Batches.
    const tier = [...sets].filter(([, bySlot]) => bySlot.size >= 2).sort((a, b) => a[0] - b[0]);
    const lastRows = Array.from({ length: 17 }, () => new Map()); // a slot's items: their mean minus the set's, in its last Batch
    const score = (n, k) => (lastRows[n].has(k) ? lastRows[n].get(k) : -Infinity);
    const desc = (x, y) => (x === y ? 0 : y > x ? 1 : -1);
    // in slot n, piece a before piece b; [n, a] before [m, b] across slots
    const better = n => (a, b) => desc(score(n, a), score(n, b)) || desc(ilvlOf(itemOf(a)), ilvlOf(itemOf(b))) || a - b;
    const first = S => ([n, a], [m, b]) => (a === S[n] ? 0 : 1) - (b === S[m] ? 0 : 1) || desc(score(n, a), score(m, b))
      || desc(ilvlOf(itemOf(a)), ilvlOf(itemOf(b))) || n - m;
    if (tier.length) {
      groups.push({
        slots: [], set: '*',
        cands: S => {
          const out = [];
          for (const [, bySlot] of tier) {
            const pick = [...bySlot].map(([n, keys]) => [n, keys.includes(S[n]) ? S[n] : keys.slice().sort(better(n))[0]]);
            pick.sort(first(S));
            for (let k = 2; k <= pick.length; k++) {
              const ch = Object.fromEntries(pick.slice(0, k).filter(([n, key]) => key !== S[n]));
              if (Object.keys(ch).length >= 2) out.push(apply(S, ch));
            }
          }
          return fresh(S, out);
        },
      });
    }

    // each Batch once per baseline and candidates: the same gear sets give the same seed, and so the same ranking
    const memo = new Map(), bad = new Set(), failed = new Set();
    // and the ones kept from earlier searches, as BiSbound sends them: { b: baseline, r: [[candidate, mean, paired error]], it: runs }
    const known = new Map();
    for (const [k, e] of Object.entries(m.known && typeof m.known === 'object' ? m.known : {})) {
      if (e && Number.isFinite(e.b) && Number.isInteger(e.it) && e.it >= 0 && Array.isArray(e.r)
        && e.r.every(x => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 0 && Number.isFinite(x[1]) && Number.isFinite(x[2]))) known.set(k, e);
    }
    let batches = 0, iterations = 0, last = 0;
    const rank = async (S, list, label) => {
      for (;;) {
        list = list.filter(t => !t.some(k => k && bad.has(iid(k))));
        if (!list.length) return null;
        const id = S.join(',') + '|' + list.map(t => t.join(',')).join(';');
        if (memo.has(id)) return memo.get(id);
        try {
          let it = 0;
          const { result, key, hit } = await batch(job, s, player, [S, ...list].map(gearOf), kind, (d, round, lanes) => {
            it += lanes * BLOCK;
            const now = Date.now();
            if (now - last < 250 && !d.end) return;
            last = now;
            post(Object.assign({ op: 'progress', job, stage: 'batch', sets: list.length + 1, lanes, it, workers: workers.filter(wk => !wk.dead).length }, label));
          }, known, pct);
          let base, rows; // rows: [candidate, mean, paired error]
          if (hit) {
            ({ b: base, r: rows, it } = hit);
            post({ op: 'cache', job, key }); // used again
          } else {
            const avg = r => Number((r && r.dpsMetrics && r.dpsMetrics.avg) || 0);
            base = avg(result.baseline);
            rows = (result.topResults || []).map(r => [Number(r.candidateIndex) || 0, avg(r), Number(r.pairedErrorToBaseline) || 0]);
            if (key) post({ op: 'cache', job, key, entry: { b: base, r: rows, it } });
          }
          iterations += it;
          batches++;
          const out = { base, rows: rows.map(([i, avg, err]) => ({ keys: list[i], avg, err })) };
          memo.set(id, out);
          return out;
        } catch (err) {
          if (!(err.lane > 0)) throw err;
          // a candidate WoWSims can't sim: its new items are left out, and the Batch runs again without them
          for (const k of list[err.lane - 1]) if (k && !S.includes(k)) { bad.add(iid(k)); failed.add(iid(k)); }
        }
      }
    };

    // your gear, as Simulate sims it, first: it also tells whether the settings sim at all
    const simSeed = seedOf(hashString(JSON.stringify(s)));
    const prec = { targetErrorPct: TARGET_PCT, metric: PRECISION_METRIC[kind] };
    post({ op: 'progress', job, stage: 'base' });
    const simulate = keys => {
      const g = gearOf(keys);
      return simulateRun(job, {
        type: 'SimTypeIndividual', raid: raidOf(s, fitImbues(player, g), g), encounter: s.encounter || {},
        simOptions: { iterations: 0, randomSeed: String(simSeed), debugFirstIteration: true, saveAllValues: true, precision: prec },
      }, kind).then(({ res, values }) => {
        check();
        const m = metric(res, kind);
        if (!m.all.length) m.all = values;
        return Object.assign(m, { n: Number(res.iterationsDone) || 0, pct: Number(res.errorPct) || 0 });
      });
    };
    const fB = await simulate(B);
    if (!(fB.avg > 0)) throw new Error(`WoWSims gives your gear 0 ${kind.toUpperCase()}. Check your WoWSims settings: rotation, talents and fight.`);

    // Two changes at once. A round that keeps the set can still miss a better one that takes two changes together, each
    // worse alone: gloves with spell hit make a ring with spell hit worth less, and so a ring with crit better, but the
    // gloves' Batch has the old ring and the ring's Batch the old gloves. So when a round keeps the set, the best few rows
    // of each of its Batches, two at a time from different Batches and slots, go into one more Batch. Out of a thousand
    // pairs one can top the set by chance, so the ones that topped it go into a small Batch of their own, with its own
    // seed: its top row in when it beats the set there by more than its paired error, and the rounds go on from there.
    const NEAR = 3;
    const changesOf = (S, keys) => Object.fromEntries(keys.map((k, n) => [n, k]).filter(([n, k]) => k !== S[n]));
    const pairsOf = (S, near) => {
      const out = [];
      for (let i = 0; i < near.length; i++) {
        for (let j = i + 1; j < near.length; j++) {
          const a = near[i], b = near[j];
          if (a.g === b.g || Object.keys(a.ch).some(n => n in b.ch)) continue; // one Batch's rows, or the same slot
          out.push(apply(S, Object.assign({}, a.ch, b.ch)));
        }
      }
      return fresh(S, out);
    };

    // the Batches, round after round, each one's top row in when it sims higher than the set, until a round keeps the set
    let S = B.slice(), round = 0;
    const seenSets = new Set([S.join(',')]);
    for (;;) {
      round++;
      let changed = false;
      const near = []; // this round's best rows that didn't beat the set, while it kept the set: as changes to it
      for (let g = 0; g < groups.length; g++) {
        check();
        const grp = groups[g], label = { round, batch: g + 1, of: groups.length, slots: grp.slots, set: grp.set || '' };
        post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, label));
        const r = await rank(S, grp.cands(S), label);
        if (r && !grp.set && grp.slots.length === 1) {
          const n = grp.slots[0];
          lastRows[n].clear();
          for (const row of r.rows) if (row.keys[n] !== S[n]) lastRows[n].set(row.keys[n], row.avg - r.base);
        }
        if (r && r.rows.length && r.rows[0].avg > r.base) {
          S = r.rows[0].keys;
          changed = true;
        } else if (r && !changed) {
          for (const row of r.rows.slice(0, NEAR)) near.push({ g, ch: changesOf(S, row.keys) });
        }
      }
      if (!changed) {
        check();
        const label = { round, batch: groups.length + 1, of: groups.length + 1, slots: [], set: '2' };
        post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, label));
        const r = await rank(S, pairsOf(S, near), label);
        const top = r ? r.rows.filter(x => x.avg > r.base).map(x => x.keys) : [];
        if (top.length) {
          const again = Object.assign({}, label, { set: '2+' });
          post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, again));
          const c = await rank(S, top, again);
          if (c && c.rows.length && c.rows[0].avg - c.base > (c.rows[0].err || 0)) {
            S = c.rows[0].keys;
            changed = true;
          }
        }
      }
      if (!changed || round >= MAX_ROUNDS || seenSets.has(S.join(','))) break; // a set seen before: Batches going in a circle
      seenSets.add(S.join(','));
    }

    // the next best per slot: the best other item in that slot's last Batch (another suffix of the same item isn't)
    const runners = Array.from({ length: 17 }, () => null);
    for (const grp of groups) {
      if (grp.set) continue;
      const r = await rank(S, grp.cands(S), { round, batch: groups.indexOf(grp) + 1, of: groups.length, slots: grp.slots, set: '' });
      if (!r) continue;
      for (const n of grp.slots) {
        if (!S[n]) continue;
        const row = r.rows.find(x => x.keys[n] && iid(x.keys[n]) !== iid(S[n]) && (n !== 15 || x.keys[14] === S[14]));
        if (!row) continue;
        runners[n] = { id: iid(row.keys[n]), rs: rsOf(row.keys[n]), d: row.avg - r.base, err: row.err };
        if (n === 14 && twoHand(row.keys[14])) runners[n].two = true; // and nothing in the off hand
        else if (n === 14 && row.keys[15] && row.keys[15] !== S[15]) Object.assign(runners[n], { with: iid(row.keys[15]), withRs: rsOf(row.keys[15]) });
      }
    }

    // the set as Simulate sims it, at your gear's seed, and both sets' stats as WoWSims' character sheet shows them
    // (CharacterStats in ui/features/character-stats): computeStats on the raid the sims ran, asked as updateCharacterStats
    // in ui/sim/sim.ts asks it, and what the sheet adds on top, Hunter's Mark's ranged attack power (getDebuffStats in
    // ui/sim/player/player.ts, spell 14325's 90). The healing priest's sheet adds crit too, but healers' gear isn't searched.
    post({ op: 'progress', job, stage: 'final' });
    const stats = keys => {
      const g = gearOf(keys);
      return call('computeStatsJson', JSON.stringify({ raid: raidOf(s, fitImbues(player, g), g), encounter: s.encounter || {} }), job).then(out => {
        const r = parse(out);
        if (r.errorResult) throw new Error('WoWSims: ' + r.errorResult);
        const f = ((((((r.raidStats || {}).parties || [])[0] || {}).players || [])[0]) || {}).finalStats || {};
        const st = (f.stats || []).slice();
        if ((s.debuffs || {}).huntersMark && st.length > 15) st[15] += 90;
        return { s: st, p: f.pseudoStats || [] };
      });
    };
    const [fS, sB, sS] = await Promise.all([same(S, B) ? fB : simulate(S), stats(B), stats(S)]);
    check();
    const link = await linkTo(s, fitImbues(player, gearOf(S)), gearOf(S)).catch(() => '');

    // names and icons by item ID, and the suffixes' names ("of the Owl")
    const meta = {}, suffixes = {}, sources = {};
    const note = (id, rs) => {
      const it = id && db.items.get(id);
      if (it && !meta[id]) meta[id] = [it.name || '', it.icon || '', Number.isInteger(it.quality) ? it.quality : 4];
      if (it && !sources[id] && [...pool.values()].some(p => p.wide && p.it === it)) sources[id] = sourceOf(it) || '?';
      const r = rs && db.suffixes.get(rs);
      if (r && r.name) suffixes[rs] = r.name;
    };
    const set = gearOf(S);
    set.forEach(x => x && note(x.id, x.randomSuffix));
    base.forEach(x => x && note(x.id, x.randomSuffix));
    runners.forEach(r => r && (note(r.id, r.rs), note(r.with, r.withRs)));
    post({
      op: 'result', job, set, twoHand: twoHand(S[14]), runners, meta, suffixes, v0: fB.avg, v: fS.avg, err: paired(fB.all, fS.all),
      stats: { base: sB, set: sS }, rounds: round, batches, iterations, seed: simSeed, target: TARGET_PCT, batchTarget: pct, n0: fB.n, n: fS.n,
      race: player.race || '', missing, random, unknownWorn, failed: [...failed], link, poolSize, sources,
    });
  }

  post({ op: 'loaded' });
})();
