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
  const KEY_V = 'batch2';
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
  // opt.top: how many rows it shows, WoWSims' 5 without it. opt.fixed: no ranking, but every lane runs that many
  // iterations at the run's seeds, and each one's mean and paired error come back as a row: for a few gear sets measured
  // closely, or many measured roughly, where WoWSims' ranking would settle more rows with each other than is needed.
  async function batch(job, s, player, gears, kind, onRound, known, pct = TARGET_PCT, opt = {}) {
    const specs = gears.map(equipment), json = specs.map(g => JSON.stringify(g));
    const fixed = Number.isInteger(opt.fixed) && opt.fixed > 0 ? Math.ceil(opt.fixed / BLOCK) * BLOCK : 0;
    const top = !fixed && Number.isInteger(opt.top) && opt.top > 0 ? opt.top : 0;
    // wowsims.com's seed for a Batch of gear sets it's given: its content, hashed (sim.ts, runBulkSim); a measured
    // Batch's has its count in it, so that a close call's check doesn't run the ranking's iterations again
    const seed = seedOf(hashString(hashString(json[0]) + hashString('{}') + hashString(json.slice(1).join(',')) + (fixed ? hashString(`fixed ${fixed}`) : '')));
    const id = `bisbound-batch-${++seq}`;
    const stones = [player.consumables && player.consumables.mhImbueId, player.consumables && player.consumables.ohImbueId].some(i => i === STONE || i === WEIGHTSTONE);
    const extra = stones ? [STONE, WEIGHTSTONE] : [];
    const raid = raidOf(s, player, gears[0], gears.flat(), extra);
    const baseRequest = {
      requestId: id, type: 'SimTypeIndividual', raid, encounter: s.encounter || {},
      simOptions: fixed ? { iterations: fixed, randomSeed: String(seed), saveAllValues: true }
        : { iterations: 0, randomSeed: String(seed), saveAllValues: true, precision: { targetErrorPct: pct, metric: PRECISION_METRIC[kind] || PRECISION_METRIC.dps } },
    };
    // everything the ranking depends on; the request's ID is only a name
    const key = engineId ? hashKey([KEY_V, engineId, kind, fixed ? `fixed ${fixed}` : `top ${top}`, JSON.stringify(Object.assign({}, baseRequest, { requestId: '' })), ...json].join('\n')) : '';
    const hit = key && known && known.get(key);
    if (hit && hit.r.every(x => x[0] < specs.length - 1)) return { seed, key, hit };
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
    const block = max => async (lane, round, tag) => {
      const start = round * BLOCK;
      const out = await runBlock(await bytesOf(lane), { requestId: `${id}-${lane}-${round}`, simOptions: { iterations: Math.min(BLOCK, max - start), randomSeed: String(seed + start), saveAllValues: true } }, job, tag);
      const res = dec('.proto.RaidSimResult', out);
      if (res.error) throw Object.assign(wsError(res.error), { lane });
      return valuesOf(res, kind);
    };
    if (fixed) {
      const values = gears.map(() => []), rounds = fixed / BLOCK;
      await runLanes(job, gears.length, rounds, id, block(fixed), async (round, live, got) => {
        live.forEach((lane, i) => { for (const v of got[i]) values[lane].push(v); });
        const end = round + 1 >= rounds;
        if (onRound) onRound({ end }, round, live.length);
        return { leave: [], end };
      });
      const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
      const rows = values.slice(1).map((v, i) => [i, mean(v), paired(values[0], v) || 0]).sort((x, y) => y[1] - x[1] || x[0] - y[0]);
      return { seed, key, fixed: { b: mean(values[0]), r: rows } };
    }
    const W = workers.filter(wk => !wk.dead).length;
    const opened = await ask('bulkRankingOpen', { session: id, workers: W, request: Object.assign({ requestId: id, baseRequest, candidates: specs.slice(1).map((gear, index) => ({ index, gear })) }, top ? { topResults: top } : {}) },
      '.proto.BulkRankingOpenRequest', '.proto.BulkRankingOpenResult', job, SESSION);
    if (opened.error) throw wsError(opened.error);
    try {
      if (opened.lanes !== gears.length) throw new Error(`WoWSims' Batch opened ${opened.lanes} lanes for ${gears.length} gear sets.`);
      let result = null;
      await runLanes(job, gears.length, Math.ceil(opened.maxIterations / BLOCK), id, block(opened.maxIterations),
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
  // The search's items are keys: an item's ID, its random suffix ("of the Owl") and its enchant in one number,
  // enchant × 10^11 + suffix × 10^6 + ID. The pool's keys have no enchant: each item gets one where it goes.
  const SUF = 1e6, ENC = 1e11;
  const iid = k => k % SUF, sfx = k => Math.floor(k / SUF) % 1e5, encOf = k => Math.floor(k / ENC), bare = k => k % ENC;
  const keyOf = (id, rs, e) => (e || 0) * ENC + (rs || 0) * SUF + id;
  const withEnc = (k, e) => (k ? bare(k) + (e || 0) * ENC : 0);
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
  // The kind of item an enchant goes on, as far as which ones fit: a slot, and in the hands a two-hander, a staff (some
  // enchants are a staff's only), a main hand, an off-hand weapon, a shield or a held item; a bow, gun or crossbow.
  function encClass(n, it) {
    if (n === 14) return it.handType === 4 ? (it.weaponType === 8 ? 'staff' : 'two') : 'main';
    if (n === 15) return it.weaponType === 7 ? 'shield' : it.weaponType === 5 ? 'held' : 'off';
    if (n === 16) return [1, 2, 3].includes(it.rangedWeaponType) ? 'scope' : 'ranged';
    return String(n);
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
  // WoWSims' Profession (proto/common.proto), by number; an export names them ("Tailoring")
  const PROFESSIONS = { 1: 'Alchemy', 2: 'Blacksmithing', 3: 'Enchanting', 4: 'Engineering', 5: 'Herbalism', 6: 'Inscription', 8: 'Leatherworking', 9: 'Mining', 10: 'Skinning', 11: 'Tailoring' };
  const profNum = p => (Number.isInteger(p) ? p : Number(Object.keys(PROFESSIONS).find(n => PROFESSIONS[n] === p)) || 0);
  // WoWSims' AreaType (proto/common.proto): an export names them too ("AreaTypeForestGrassland")
  const AREA_TYPES = ['AreaTypeUnknown', 'AreaTypeForestGrassland', 'AreaTypeMountainous', 'AreaTypeSnowy', 'AreaTypeDesert', 'AreaTypeSwamp',
    'AreaTypeWasteland', 'AreaTypeHaunted', 'AreaTypeCavernous', 'AreaTypeVolcanic', 'AreaTypeStrongholdsCities', 'AreaTypeDay', 'AreaTypeNight',
    'AreaTypeWater', 'AreaTypeSpring', 'AreaTypeSummer', 'AreaTypeAutumn', 'AreaTypeWinter'];
  const areaNum = a => (Number.isInteger(a) ? a : Math.max(0, AREA_TYPES.indexOf(a)));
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
      // by its name, else its set's ("Premier Mooncloth Hood" is of the Lieutenant Commander's Investiture)
      for (const t of [it.name || '', it.setName || '']) {
        if (HORDE_PVP.test(t)) return 2;
        if (ALLIANCE_PVP.test(t)) return 1;
      }
      // a PvP reward is one faction's: the one its sources name (Sergeant Ba'sha's cloak), the others name none
      const f = [...new Set(src.map(x => { const v = x.quest || x.soldBy || x.rep; return v ? Number(v.faction || v.factionId) || 0 : 0; }).filter(Boolean))];
      if (f.length === 1) return f[0];
    }
    const sides = src.map(x => { const v = x.quest || x.soldBy || x.rep; return v ? Number(v.faction || v.factionId) || 0 : 0; });
    return sides.length && sides.every(f => f && f === sides[0]) ? sides[0] : 0;
  }
  const FACTION = { A: 1, H: 2 }; // a guide's faction for an item, where WoWSims' sources don't say
  // The rewards of a quest you pick one of (Onyxia's head: the pendant, the ring or the talisman): items whose every
  // source is a quest, by those quests, where there are two or more. Item → its quests, and those quests → their items.
  let questChoice = null;
  function questGroups() {
    if (questChoice) return questChoice;
    const byQuests = new Map();
    for (const it of db.items.values()) {
      const src = (it.sources || []).filter(Boolean);
      if (!src.length || !src.every(x => x.quest && x.quest.id)) continue;
      const q = [...new Set(src.map(x => x.quest.id))].sort((a, b) => a - b).join(',');
      byQuests.set(q, [...(byQuests.get(q) || []), it.id]);
    }
    const of = new Map(), items = new Map();
    for (const [q, ids] of byQuests) if (ids.length > 1) { items.set(q, ids); for (const id of ids) of.set(id, q); }
    return (questChoice = { of, items });
  }
  // The search's own items: rare or better, this item level or higher, from this phase or before, and not a test item
  const WIDE_QUALITY = 3, WIDE_ILVL = 55;
  const TEST_ITEM = /^(monster - |test |\[ph\]|zz|deprecated)/i;

  /* ---------- the best gear set ---------- */
  const MAX_ROUNDS = 12;
  const CHECK_N = 5000; // a close call's own Batch: this many iterations per gear set
  const ENCH_N = 1000;  // every enchant of each kind of weapon you don't wield, once, before the rounds
  const SET_N = 600;    // each tier set piece alone, every round, to choose and order a set's pieces
  const VAR_N = 1000;   // a slot's item in its other enchants and suffixes
  const SCREEN_N = 1000, HANDS = 8, PAIRS_MAX = 1500; // the weapons: past this many pairs, the best few of each hand together
  const NEAR = 3;
  const Z95 = [1.645, 1.96, 2.128, 2.241, 2.326]; // one-sided 95 % for the best of 1 to 5 rows (Bonferroni)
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
    const profs = new Set([player.profession1, player.profession2].map(profNum).filter(Boolean)); // your WoWSims settings' professions
    const enchanter = profs.has(ENCHANTING);
    const u = m.use && typeof m.use === 'object' && Number.isInteger(m.use.cls) && Array.isArray(m.use.weapons) && Array.isArray(m.use.ranged) ? m.use : null;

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
    const B = base.map(x => (x ? keyOf(x.id, x.randomSuffix, x.enchant) : 0));
    const gearOf = keys => keys.map(k => (k ? Object.assign({ id: iid(k) }, sfx(k) ? { randomSuffix: sfx(k) } : {}, encOf(k) ? { enchant: encOf(k) } : {}) : null));

    // the items to choose from: an item with random suffixes once per suffix WoWSims knows
    const pool = new Map(), missing = [], random = [], needs = [];
    // A PvP reward WoWSims gives no faction (Premier Magus Cuffs) has a twin, the other faction's, with the same stats:
    // one of them, as the sim can't tell them apart
    const twins = new Set();
    const twinOf = it => {
      const src = (it.sources || []).filter(Boolean);
      if (!src.length || !src.every(x => x.pvp) || sideOf(it)) return '';
      return JSON.stringify([it.type, it.armorType, it.weaponType, it.handType, it.rangedWeaponType, it.quality, it.setId, it.weaponSpeed, it.scalingOptions]);
    };
    const add = (id, guideSlot, wide, fac) => {
      const it = db.items.get(id);
      if (!it) { if (!wide) missing.push(id); return; }
      const side = sideOf(it) || fac || 0; // WoWSims' sources say, else the guide
      if (side && m.faction && side !== m.faction) return; // the other faction's
      const twin = twinOf(it); // yours or the guide's first: a wide twin of one of them stays out
      if (twin) { if (wide && twins.has(twin)) return; twins.add(twin); }
      const prof = Number(it.requiredProfession) || 0; // Robe of the Archmage: a tailor's only
      if (prof && !profs.has(prof)) { if (!wide && !base.some(x => x && x.id === id)) needs.push([id, prof]); return; }
      const entry = { it, guideSlot, wide };
      if (it.randomSuffixOptions && it.randomSuffixOptions.length) {
        const options = it.randomSuffixOptions.map(Number).filter(r => db.suffixes.has(r));
        if (!options.length && !wide) random.push(id); // suffixes WoWSims doesn't know
        for (const rs of options) if (!pool.has(keyOf(id, rs))) pool.set(keyOf(id, rs), entry);
        return;
      }
      if (!pool.has(id)) pool.set(id, entry);
    };
    // yours, as you have them, and every other suffix of yours that has one; one with random suffixes and none named
    // (from your lists or Battle.net) is no real item, and its suffixes take its place
    for (const x of base) {
      if (!x) continue;
      const it = db.items.get(x.id), r = it.randomSuffixOptions && it.randomSuffixOptions.length;
      if (!r || x.randomSuffix) pool.set(keyOf(x.id, x.randomSuffix), { it, guideSlot: '', wide: false, own: true });
      if (twinOf(it)) twins.add(twinOf(it));
      if (r) add(x.id, '', false);
    }
    // the raid drops of the raids you left out (m.skip), and their zones' (m.skipZones)
    // (and the other rewards of a quest one of them is: the Head of Onyxia's pendant and talisman with its signet). Not
    // an item a vendor sells, a crafter makes or a reputation or PvP rank gives as well (Valiant's Waistguard).
    const skip = new Set((Array.isArray(m.skip) ? m.skip : []).map(Number));
    const qg = questGroups();
    for (const id of [...skip]) for (const x of qg.items.get(qg.of.get(id)) || []) skip.add(x);
    const raidOnly = it => skip.has(it.id) && !(it.sources || []).some(x => x && (x.soldBy || x.crafted || x.rep || x.pvp));
    const skipZones = new Set((Array.isArray(m.skipZones) ? m.skipZones : []).map(Number));
    const dropsIn = it => (it.sources || []).some(x => x && x.drop && skipZones.has(Number(x.drop.zoneId)));
    const listed = new Set();
    for (const p of m.pool || []) {
      const id = Number(p && p.id);
      if (!id || id >= SUF || listed.has(id) || (db.items.has(id) && raidOnly(db.items.get(id)))) continue;
      listed.add(id);
      add(id, (p && p.slot) || '', false, FACTION[p && p.fac] || 0);
    }
    // the phase most of the raids' drops have in WoWSims' database: a few of them are a later phase's there (Hyjal's
    // item level 75 drops are phase 2), and so are the Classic raids' items (Naxxramas, Ahn'Qiraj), which Forever doesn't have
    const phases = new Map();
    for (const p of m.pool || []) {
      const it = p && p.from === 'raid' && db.items.get(Number(p.id));
      if (it) phases.set(Number(it.phase) || 1, (phases.get(Number(it.phase) || 1) || 0) + 1);
    }
    const phase = [...phases].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([ph]) => ph)[0] || 1;
    // and every other item in WoWSims' database that you can use (BiSbound sends who can: m.use), as wowsims.com's
    // gear picker offers them: PvP rewards, crafted and quest items, world drops, every tier piece. Not the drops of
    // raids you left out, nor items from a later phase than the raids'. Weapons only of the kinds your gear or the
    // guide's list has (a two-hander, a one-hander, an off hand, a ranged weapon), and for a class that dual wields,
    // one-handers in both hands. Below rare or item level 55 too: an item a guide lists for any spec (m.extra), and one
    // with stats in the fight's area (the Cleansed Vilebranch Icon's spell damage in a forest).
    const kinds = new Set((m.pool || []).map(p => p && p.slot).filter(Boolean));
    if (B[14]) kinds.add(twoHand(B[14]) ? 'twohand' : 'mainhand');
    if (B[15]) kinds.add('offhand');
    if (B[16]) kinds.add('ranged');
    if (u && u.dual === true) { kinds.add('mainhand'); kinds.add('offhand'); }
    if (u) {
      const fitsKinds = it => {
        if (it.type === 14) return kinds.has('ranged');
        if (it.type !== 13) return true;
        if (it.handType === 4) return kinds.has('twohand');
        if (it.handType === 3 || it.weaponType === 5 || it.weaponType === 7) return kinds.has('offhand');
        return kinds.has('mainhand');
      };
      const extra = new Set((Array.isArray(m.extra) ? m.extra : []).map(Number));
      const areas = new Set(((s.encounter || {}).areaTypes || []).map(areaNum).filter(Boolean));
      const inArea = it => Object.values(it.scalingOptions || {}).some(o => o && (o.areaStats || []).some(a => areas.has(Number(a && a.areaType))));
      for (const it of db.items.values()) {
        const id = it.id;
        if (listed.has(id) || raidOnly(it) || id >= SUF || (Number(it.phase) || 1) > phase) continue;
        if (((Number(it.quality) || 0) < WIDE_QUALITY || ilvlOf(it) < WIDE_ILVL) && !extra.has(id) && !(inArea(it) && ilvlOf(it) >= 45)) continue;
        if (TEST_ITEM.test(it.name || '') || !usable(it, u) || !fitsKinds(it) || dropsIn(it)) continue;
        add(id, '', true);
      }
    }
    const poolSize = new Set([...pool.keys()].map(iid)).size;
    // a dual wielder: a class that does, a weapon in your off hand, or one on the guide's off-hand list
    const dual = (u && u.dual === true) || isWeapon(itemOf(B[15])) || [...pool.values()].some(p => p.guideSlot === 'offhand' && isWeapon(p.it));
    // where each item can go, in key order so the same items make the same Batches
    const opts = Array.from({ length: 17 }, () => new Set()), twos = new Set();
    for (const k of [...pool.keys()].sort((a, b) => a - b)) {
      for (const at of places(itemOf(k), dual)) (at === 'two' ? twos : opts[at]).add(k);
    }

    // What can't be worn together: two rewards of one quest (questGroups), two of an item you get once, both hands' and
    // a two-hander, two of one unique-equipped group (in any slots).
    const choice = qg.of;
    // two of one item: not unique, and not a quest's reward (which you get once), or two you have
    const twice = id => {
      const it = db.items.get(id);
      if (!it || it.unique || Number(it.limitCategory)) return false;
      const src = (it.sources || []).filter(Boolean);
      return !src.length || !src.every(x => x.quest) || base.filter(x => x && x.id === id).length >= 2;
    };
    const lc = k => (k && Number((itemOf(k) || {}).limitCategory)) || 0;
    const lcTwice = keys => { const g = new Set(); return keys.some(k => lc(k) && (g.has(lc(k)) || !g.add(lc(k)))); };
    // the first two slots that can't be together, or null
    const clash = keys => {
      if (twoHand(keys[14]) && keys[15]) return [14, 15];
      const at = new Map(), picked = new Map();
      for (let n = 0; n < 17; n++) {
        const k = keys[n];
        if (!k) continue;
        const id = iid(k), q = choice.get(id);
        if (at.has(id) && !twice(id)) return [at.get(id), n];
        at.set(id, n);
        if (q && picked.has(q) && iid(keys[picked.get(q)]) !== id) return [picked.get(q), n];
        if (q) picked.set(q, n);
      }
      // and two of one unique-equipped group (WoWSims' limitCategory), which the game lets you wear one of: two rings or
      // trinkets (the Watchers' four Signets of Brilliance, Don Julio's and Don Rodrigo's Band), which WoWSims' own Batch
      // won't pair either, or two crafted tier pieces (Artisan's Tier: Justice Gauntlets and Justice Spaulders, item
      // level 60), in any slots, as WoWSims' gear picker won't
      const group = new Map();
      for (let n = 0; n < 17; n++) {
        const g = lc(keys[n]);
        if (!g) continue;
        if (group.has(g)) return [group.get(g), n];
        group.set(g, n);
      }
      return null;
    };
    const valid = keys => !clash(keys);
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

    // The enchants: every one in WoWSims' database from this phase or before (a trainer's or a vendor's formula, a
    // reputation's, a drop's, an armor kit, an arcanum), for your class, a ring's for an enchanter only. Per kind of item
    // the ones no other beats in every stat (a proc, a haste and the like always stay).
    const catalogue = new Map();
    const plainEnc = en => !en.procKind && !(en.enchantEffects || []).length && !(en.pseudoStats || []).some(Boolean);
    const encVec = en => [...(en.stats || []), Number(en.weaponDamage) || 0];
    const beats = (a, b) => {
      const x = encVec(a), y = encVec(b);
      let more = false;
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] || 0) < (y[i] || 0)) return false;
        if ((x[i] || 0) > (y[i] || 0)) more = true;
      }
      return more || a.effectId < b.effectId; // the same stats: one of them
    };
    const choices = (n, k) => {
      const it = itemOf(k), c = encClass(n, it);
      if (!catalogue.has(c)) {
        const all = []; // per effect, its record for this kind of item (Agility is a phase 1 weapon's, a phase 2 glove's)
        for (const recs of db.enchantKinds.values()) {
          const en = recs.find(r => fitsKind(r, it) && (Number(r.phase) || 1) <= phase && (!(r.classAllowlist || []).length || (u && r.classAllowlist.includes(u.cls))));
          if (en && ((n !== 10 && n !== 11) || enchanter) && (!plainEnc(en) || encVec(en).some(v => v > 0))) all.push(en);
        }
        catalogue.set(c, all.filter(a => !plainEnc(a) || !all.some(b => b !== a && plainEnc(b) && beats(b, a))).map(en => en.effectId).sort((a, b) => a - b));
      }
      return catalogue.get(c);
    };
    // Each kind's enchant: yours on the item of that kind you wear, and for a kind you don't wear, the best of them on
    // one (below). A new item gets its kind's: a staff and a one-hander each get their own, the way you'd enchant them.
    const bestE = new Map();
    const learn = keys => keys.forEach((k, n) => { if (k) bestE.set(encClass(n, itemOf(k)), encOf(k)); });
    const dress = (n, k) => {
      if (!k) return 0;
      const e = bestE.get(encClass(n, itemOf(k))) || 0;
      return withEnc(k, e && fits(e, itemOf(k)) ? e : 0);
    };
    // the set with slot n's item in each other enchant
    const alts = (S, n) => (S[n] ? choices(n, S[n]).filter(e => e !== encOf(S[n])).map(e => apply(S, { [n]: withEnc(S[n], e) })) : []);
    // and with its item's other random suffixes ("of the Eagle" for "of the Owl"), in its enchant
    const fromOf = (S, n) => (n === 14 && twoHand(S[14]) ? twos : opts[n]);
    const sfxOf = (S, n) => {
      const out = [];
      if (S[n]) for (const k of fromOf(S, n)) if (iid(k) === iid(S[n]) && bare(k) !== bare(S[n])) out.push(apply(S, { [n]: withEnc(k, encOf(S[n])) }));
      return out;
    };
    // another item for slot n: not the one there in another suffix, which is one of its variants
    const other = (S, n) => k => !(S[n] && iid(k) === iid(S[n]) && bare(k) !== bare(S[n]));

    // The Batches: one per slot (each ring and trinket slot with the other one kept) with its items, both hands together,
    // and the tier sets' pieces together. Each gives its candidates against the set so far. And before a slot's items, its
    // item in its other enchants, then in its other suffixes (each hand's apart), each measured at VAR_N iterations: in
    // the items' Batch they'd fill the rows it shows, and each hand has its best enchant before the hands are compared.
    const groups = [];
    for (const n of [...ONE_SLOT, 10, 11, 12, 13]) {
      groups.push({ slots: [n], vars: [S => alts(S, n), S => sfxOf(S, n)], cands: async S => fresh(S, [...opts[n]].filter(other(S, n)).map(k => moveTo(S, n, dress(n, k)))) });
    }
    // Both hands: every two-hander, and every main hand with no off hand or with each off hand, each with its kind's
    // enchant, whatever you wield now. Past PAIRS_MAX pairs, the main hands alone first (with your off hand, or none),
    // then the off hands (with your main hand, or the best one), each measured at SCREEN_N iterations, and the best
    // HANDS of each together.
    groups.push({
      slots: [14, 15],
      vars: [S => alts(S, 14), S => alts(S, 15), S => sfxOf(S, 14), S => sfxOf(S, 15)],
      cands: async (S, label) => {
        const one = !!S[14] && !twoHand(S[14]);
        const out = [...twos].filter(other(S, 14)).map(k => apply(S, { 14: dress(14, k), 15: 0 }));
        const mhs = [...opts[14]].filter(other(S, 14)), ohs = [...opts[15]].filter(other(S, 15));
        if (mhs.length * (ohs.length + 1) <= PAIRS_MAX) {
          for (const mh of mhs) for (const oh of [0, ...ohs]) out.push(apply(S, { 14: dress(14, mh), 15: dress(15, oh) }));
          return fresh(S, out);
        }
        const best = (r, n, list) => {
          const seen = new Set(list.map(iid));
          let more = 0;
          for (const x of r ? r.rows : []) {
            const k = x.keys[n];
            if (k && !seen.has(iid(k)) && more < HANDS) { seen.add(iid(k)); list.push(k); more++; }
          }
          return list;
        };
        // your main hand in the off hand: with it, a main hand your off hand can't go with (a unique one, your off
        // hand's other copy) is screened too, and they can swap
        const sw = one && S[15] && opts[15].has(bare(S[14])) ? dress(15, bare(S[14])) : 0;
        const rm = await rank(S, fresh(S, mhs.map(mh => {
          const t = apply(S, { 14: dress(14, mh), 15: one ? S[15] : 0 });
          return valid(t) || !sw ? t : apply(S, { 14: dress(14, mh), 15: sw });
        })), Object.assign({}, label, { set: 'main' }), { fixed: SCREEN_N });
        const mainHands = best(rm, 14, one ? [S[14]] : []);
        const offHands = [S[15], sw].filter(Boolean);
        const mh = one ? S[14] : mainHands[0];
        if (mh && ohs.length) {
          const ro = await rank(S, fresh(S, ohs.map(oh => apply(S, { 14: mh, 15: dress(15, oh) }))),
            Object.assign({}, label, { set: 'off' }), { fixed: SCREEN_N });
          best(ro, 15, offHands);
        }
        for (const a of mainHands) for (const b of [0, ...offHands]) out.push(apply(S, { 14: a, 15: b }));
        return fresh(S, out);
      },
    });
    // The tier sets, any piece type (rings, trinkets and weapons too): per set its pieces you wear, then the others
    // best first, each alone against the set (a slot's pieces are its set's role variants: a healer's, a caster's), and
    // the set on 2, 3, … of them. And out of a set you wear: its pieces swapped for each slot's best other item, 2, 3, …
    // at a time, which one change at a time can't do when each step loses the set's bonus.
    const setPieces = new Map();
    for (const k of [...pool.keys()].sort((a, b) => a - b)) {
      const it = itemOf(k);
      if (!it.setId) continue;
      const at = [...new Set(places(it, dual).map(p => (p === 'two' ? 14 : p)))];
      if (at.length) setPieces.set(it.setId, [...(setPieces.get(it.setId) || []), { k, at }]);
    }
    const tier = [...setPieces].filter(([, ps]) => new Set(ps.map(p => iid(p.k))).size >= 2 && new Set(ps.flatMap(p => p.at)).size >= 2).sort((a, b) => a[0] - b[0]);
    const setOf = k => (k && Number(itemOf(k).setId)) || 0;
    const lastRows = Array.from({ length: 17 }, () => new Map()); // a slot's items: their mean minus the set's, in its last Batch
    // Slot n with item k. When another slot has one of k's unique-equipped group, which you can wear one of in any slot
    // (a crafted tier piece, Artisan's Tier), that slot gets its best other item from its last Batch that can go with
    // the rest, or your own there: so the piece can move to the slot where it gains most, which one change at a time
    // can't do. Not a ring's or trinket's other slot: that slot's own Batch swaps it. Those items once per round, set
    // and slot, so the same set gives the same Batch in a round (and the next best's Batches are the last round's).
    const TWIN = { 10: 11, 11: 10, 12: 13, 13: 12 }, moveAlts = new Map();
    const moveTo = (S, n, k) => {
      const t = apply(S, { [n]: k }), g = lc(k), m = g ? t.findIndex((x, i) => i !== n && lc(x) === g) : -1;
      if (m < 0 || TWIN[n] === m) return t;
      const key = round + '|' + S.join(',') + '|' + m;
      if (!moveAlts.has(key)) moveAlts.set(key, [...lastRows[m]].sort((a, b) => b[1] - a[1]).map(([x]) => dress(m, bare(x))).concat(B[m] ? [B[m]] : []));
      for (const x of moveAlts.get(key)) {
        const u = apply(t, { [m]: x });
        if (valid(u)) return u;
      }
      return t; // can't be worn: fresh() leaves it out
    };
    if (tier.length) {
      groups.push({
        slots: [], set: '*',
        cands: async (S, label) => {
          // (a crafted tier piece where you wear another in another slot: with that slot's best other item, as moveTo)
          const solo = [], at = []; // a piece alone in a slot, and which set and slot that is
          for (const [sid, ps] of tier) for (const p of ps) for (const n of p.at) {
            if (S[n] && bare(S[n]) === p.k) continue;
            const t0 = apply(S, { [n]: dress(n, p.k) }), t = moveTo(S, n, t0[n]), m = t.findIndex((k, i) => k !== t0[i]);
            if (valid(t)) { solo.push(t); at.push({ sid, n, mv: m >= 0 ? { m, k: t[m] } : null }); }
          }
          const worth = new Map(); // a set: its pieces, each with its slot and its mean minus the set's
          const r = solo.length ? await rank(S, solo, Object.assign({}, label, { set: 'pieces' }), { fixed: SET_N }) : null;
          if (r) {
            const idx = new Map(solo.map((t, i) => [t.join(','), i]));
            for (const row of r.rows) {
              const a = at[idx.get(row.keys.join(','))];
              if (!a) continue;
              if (!worth.has(a.sid)) worth.set(a.sid, []);
              worth.get(a.sid).push({ n: a.n, k: row.keys[a.n], d: row.avg - r.base, mv: a.mv });
            }
          }
          const out = [];
          for (const [sid] of tier) {
            // and never two of one unique-equipped group (crafted tier pieces, Artisan's Tier) in the set as it becomes:
            // a crafted piece in the slot of yours, or with its other slot's item it was simmed with (its move, unless a
            // piece before it took that slot), else that slot's next piece (Hyjal's), so each step can be worn. Twice:
            // without the moves first, so a move can't keep the set's crafted piece out of your crafted piece's slot
            // (fresh() drops the steps both give)
            let picks;
            for (const moves of [false, true]) {
              picks = [];
              for (let n = 0; n < 17; n++) if (setOf(S[n]) === sid) picks.push({ n, k: S[n] });
              const used = new Set(picks.map(x => x.n)), ids = new Set(picks.map(x => iid(x.k)));
              let cur = S.slice();
              for (const x of (worth.get(sid) || []).sort((a, b) => b.d - a.d || a.n - b.n)) {
                if ((x.mv && !moves) || used.has(x.n) || ids.has(iid(x.k)) || (x.n === 15 && picks.some(p => p.n === 14 && twoHand(p.k))) || (twoHand(x.k) && used.has(15))) continue;
                const mv = x.mv && !used.has(x.mv.m) ? x.mv : null;
                const t = mv ? apply(cur, { [mv.m]: mv.k, [x.n]: x.k }) : apply(cur, { [x.n]: x.k });
                if ((lc(x.k) || mv) && lcTwice(t)) continue;
                picks.push(Object.assign({}, x, { mv }));
                used.add(x.n);
                ids.add(iid(x.k));
                cur = t;
              }
              for (let j = 2; j <= picks.length; j++) {
                const ch = {};
                for (const x of picks.slice(0, j)) {
                  if (x.mv) ch[x.mv.m] = x.mv.k;
                  if (x.k !== S[x.n]) ch[x.n] = x.k;
                }
                if (Object.keys(ch).length >= 2) out.push(apply(S, ch));
              }
            }
            // (best first, and none of a unique-equipped group another slot of yours has, or an earlier one took: then
            // that slot's next best, so each step can be worn)
            const taken = new Set();
            const away = picks.filter(x => x.k === S[x.n]).map(x => ({ n: x.n, alts: [...lastRows[x.n]].filter(([k]) => setOf(k) !== sid).sort((a, b) => b[1] - a[1]) }))
              .filter(x => x.alts.length).sort((a, b) => b.alts[0][1] - a.alts[0][1]).map(x => {
                const alt = x.alts.find(([k]) => !lc(k) || !(taken.has(lc(k)) || S.some((y, i) => i !== x.n && lc(y) === lc(k))));
                if (alt && lc(alt[0])) taken.add(lc(alt[0]));
                return alt && { n: x.n, k: dress(x.n, bare(alt[0])), d: alt[1] };
              }).filter(Boolean).sort((a, b) => b.d - a.d);
            for (let j = 2; j <= away.length; j++) out.push(apply(S, Object.fromEntries(away.slice(0, j).map(x => [x.n, x.k]))));
          }
          return fresh(S, out);
        },
      });
    }

    // each Batch once per baseline, candidates and kind: the same gear sets give the same seed, and so the same ranking
    // (simmed: items in a Batch that ran, which a later failed one doesn't blame)
    const memo = new Map(), bad = new Set(), badSets = new Set(), failed = new Set(), simmed = new Set();
    // and the ones kept from earlier searches, as BiSbound sends them: { b: baseline, r: [[candidate, mean, paired error]], it: runs }
    const known = new Map();
    for (const [k, e] of Object.entries(m.known && typeof m.known === 'object' ? m.known : {})) {
      if (e && Number.isFinite(e.b) && Number.isInteger(e.it) && e.it >= 0 && Array.isArray(e.r)
        && e.r.every(x => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 0 && Number.isFinite(x[1]) && Number.isFinite(x[2]))) known.set(k, e);
    }
    let batches = 0, iterations = 0, last = 0;
    async function rank(S, list, label, opt = {}) {
      for (;;) {
        list = list.filter(t => !t.some(k => k && bad.has(iid(k))) && !badSets.has(t.join(',')));
        if (!list.length) return null;
        const id = S.join(',') + '|' + JSON.stringify(opt) + '|' + list.map(t => t.join(',')).join(';');
        // the rows, on this list: a Batch seen before comes back on the gear sets it's given now
        const out = ({ base, rows }) => ({ base, n: list.length, rows: rows.map(([i, avg, err]) => ({ keys: list[i], avg, err })) });
        if (memo.has(id)) return out(memo.get(id));
        try {
          let it = 0;
          const { result, key, hit, fixed } = await batch(job, s, player, [S, ...list].map(gearOf), kind, (d, round, lanes) => {
            it += lanes * BLOCK;
            const now = Date.now();
            if (now - last < 250 && !d.end) return;
            last = now;
            post(Object.assign({ op: 'progress', job, stage: 'batch', sets: list.length + 1, lanes, it, workers: workers.filter(wk => !wk.dead).length }, label));
          }, known, pct, opt);
          let base, rows; // rows: [candidate, mean, paired error]
          if (hit) {
            ({ b: base, r: rows, it } = hit);
            post({ op: 'cache', job, key }); // used again
          } else {
            if (fixed) ({ b: base, r: rows } = fixed);
            else {
              const avg = r => Number((r && r.dpsMetrics && r.dpsMetrics.avg) || 0);
              base = avg(result.baseline);
              rows = (result.topResults || []).map(r => [Number(r.candidateIndex) || 0, avg(r), Number(r.pairedErrorToBaseline) || 0]);
            }
            if (key) post({ op: 'cache', job, key, entry: { b: base, r: rows, it } });
          }
          iterations += it;
          batches++;
          memo.set(id, { base, rows });
          for (const t of [S, ...list]) for (const k of t) if (k) simmed.add(iid(k));
          return out({ base, rows });
        } catch (err) {
          if (!(err.lane > 0)) throw err;
          // a candidate WoWSims can't sim leaves, and so do its new items: the Batch runs again without them. Not one that
          // simmed before (the other slot's item of a crafted piece's move, moveTo): that gear set leaves alone
          const t = list[err.lane - 1];
          badSets.add(t.join(','));
          for (const k of t) if (k && !S.some(x => iid(x) === iid(k)) && !simmed.has(iid(k))) { bad.add(iid(k)); failed.add(iid(k)); }
        }
      }
    }
    // A Batch's top row, if it beats the set for sure. Out of hundreds of gear sets one tops the set by chance, and
    // WoWSims' Batch settles its rows with each other, not with the set. So a top row only a little ahead (or any, with
    // always) goes into a Batch of its own with the other rows that topped the set (a seed of its own), at CHECK_N
    // iterations each, and is in only if it beats the set there by more than 1.645 to 2.33 paired errors (95 %, for
    // the best of the rows checked). Otherwise the set keeps its item: yours, on a tie.
    const checked = new Map(); // this round's checks' rows: against which set, which gear set; gain, paired error, the bar, cleared
    const decide = async (S, r, label, always) => {
      const top = r ? r.rows.filter(x => x.avg > r.base).slice(0, 5) : [];
      if (!top.length) return null;
      const g = top[0].avg - r.base, e = top[0].err || 0;
      if (!always && g > (2 + Math.sqrt(2 * Math.log(Math.max(2, r.n)))) * e) return top[0].keys;
      post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, label, { set: 'check' }));
      const c = await rank(S, top.map(x => x.keys), Object.assign({}, label, { set: 'check' }), { fixed: CHECK_N });
      if (!c) return null;
      const z = Z95[Math.min(c.rows.length, Z95.length) - 1];
      let pick = null, lead = 0;
      for (const x of c.rows) {
        const v = x.avg - c.base - z * (x.err || 0);
        checked.set(S.join(',') + '|' + x.keys.join(','), { d: x.avg - c.base, err: x.err || 0, m: z * (x.err || 0), pass: v > 0 });
        if (v > lead) { lead = v; pick = x.keys; }
      }
      return pick;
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

    // The search starts from your gear, less what can't be worn together (the lower item of the two goes)
    let S = B.slice();
    const cleared = [];
    for (let p = clash(S), i = 0; p && i < 17; p = clash(S), i++) {
      const [a, b] = p, n = a === 14 && b === 15 && twoHand(S[14]) ? 15 : ilvlOf(itemOf(S[a])) < ilvlOf(itemOf(S[b])) ? a : b;
      cleared.push(iid(S[n]));
      S[n] = 0;
    }
    learn(S);
    // Each kind of weapon you don't wield now gets its enchant before the rounds: every one you can get for it, once,
    // at ENCH_N iterations each, on one item of that kind (of the highest item level, that can go with the other hand),
    // and the best. Your own items' enchants are their variants' Batches', each round.
    {
      const list = [], what = [];
      const worn = new Set([14, 15].filter(n => S[n]).map(n => encClass(n, itemOf(S[n]))));
      const on = (n, k, mh) => (n === 14 ? apply(S, { 14: k, 15: 0 }) : apply(S, { 14: mh, 15: k }));
      const one = new Map(); // a kind you don't wield: [slot, its item]
      const pick = (n, k, mh) => {
        const c = encClass(n, itemOf(k)), r = one.get(c);
        if (!worn.has(c) && (!r || ilvlOf(itemOf(k)) > ilvlOf(itemOf(r[1]))) && valid(on(n, k, mh))) one.set(c, [n, k]);
      };
      for (const k of [...twos, ...opts[14]]) pick(14, k, 0);
      // the off hands with your one-hander, or the main hands' one (on no off hand: a two-hander's, or none)
      const mh = S[14] && !twoHand(S[14]) ? S[14] : one.has('main') ? one.get('main')[1] : 0;
      if (mh) for (const k of opts[15]) pick(15, k, mh);
      for (const [c, [n, k]] of one) for (const e of choices(n, k)) {
        const t = on(n, withEnc(k, e), mh);
        if (valid(t) && !same(t, S)) { list.push(t); what.push({ c, e }); }
      }
      if (list.length) {
        const label = { round: 0, batch: 1, of: 1, slots: [], set: 'ench' };
        post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, label));
        const r = await rank(S, list, label, { fixed: ENCH_N });
        const idx = new Map(list.map((t, i) => [t.join(','), i])), done = new Set();
        for (const row of r ? r.rows : []) { // best first
          const w = what[idx.get(row.keys.join(','))];
          if (w && !done.has(w.c)) { done.add(w.c); bestE.set(w.c, w.e); }
        }
      }
    }

    // Two changes at once. A round that keeps the set can still miss a better one that takes two changes together, each
    // worse alone: gloves with spell hit make a ring with spell hit worth less, and so a ring with crit better, but the
    // gloves' Batch has the old ring and the ring's Batch the old gloves. So when a round keeps the set, the best few rows
    // of each of its Batches (one per item), two at a time from different Batches and slots, go into one more Batch, and
    // its top rows are checked as above.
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

    // the Batches, round after round, each one's top row in when it beats the set, until a round keeps the set
    let round = 0, converged = false;
    const seenSets = new Set([S.join(',')]);
    for (;;) {
      round++;
      checked.clear(); // a check from an earlier round, against a set the search came back to, is old news
      let changed = false;
      const near = []; // this round's best rows that didn't beat the set, while it kept the set: as changes to it
      for (let g = 0; g < groups.length; g++) {
        check();
        const grp = groups[g], label = { round, batch: g + 1, of: groups.length, slots: grp.slots, set: grp.set || '' };
        for (const [vi, vf] of (grp.vars || []).entries()) {
          const v = fresh(S, vf(S));
          if (!v.length) continue;
          const lv = Object.assign({}, label, { slots: grp.slots.length > 1 ? [grp.slots[vi % grp.slots.length]] : grp.slots, set: vi < grp.slots.length ? 'vars' : 'sfx' });
          post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, lv));
          const rv = await rank(S, v, lv, { fixed: VAR_N });
          const pv = await decide(S, rv, lv);
          if (pv) {
            S = pv;
            learn(S);
            changed = true;
          } else if (rv && rv.rows.length && !changed) near.push({ g: `${g}.${vi}`, ch: changesOf(S, rv.rows[0].keys) }); // its best, for two changes at once
        }
        post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, label));
        const r = await rank(S, await grp.cands(S, label), label);
        if (r && !grp.set && grp.slots.length === 1) {
          const n = grp.slots[0];
          lastRows[n].clear();
          for (const row of r.rows) if (iid(row.keys[n] || 0) !== iid(S[n] || 0)) lastRows[n].set(row.keys[n], row.avg - r.base);
        }
        const pick = await decide(S, r, label);
        if (pick) {
          S = pick;
          learn(S);
          changed = true;
        } else if (r && !changed) {
          const seen = new Set();
          for (const row of r.rows) {
            const ch = changesOf(S, row.keys), id = Object.entries(ch).map(([n, k]) => `${n}:${iid(k)}`).join(',');
            if (seen.has(id) || seen.size >= NEAR) continue;
            seen.add(id);
            near.push({ g, ch });
          }
        }
      }
      if (!changed) {
        check();
        const label = { round, batch: groups.length + 1, of: groups.length + 1, slots: [], set: '2' };
        post(Object.assign({ op: 'progress', job, stage: 'batch', it: 0 }, label));
        const pick = await decide(S, await rank(S, pairsOf(S, near), label), label, true);
        if (pick) {
          S = pick;
          learn(S);
          changed = true;
        }
      }
      if (!changed) { converged = true; break; }
      if (round >= MAX_ROUNDS || seenSets.has(S.join(','))) break; // a set seen before: Batches going in a circle
      seenSets.add(S.join(','));
    }

    // the next best per slot: the best other item in that slot's last Batch (another suffix or enchant of the same item isn't)
    const runners = Array.from({ length: 17 }, () => null);
    for (const grp of groups) {
      if (grp.set) continue;
      const label = { round, batch: groups.indexOf(grp) + 1, of: groups.length, slots: grp.slots, set: '' };
      const r = await rank(S, await grp.cands(S, label), label);
      if (!r) continue;
      for (const n of grp.slots) {
        if (!S[n]) continue;
        // a row the search checked on its own counts with the check's numbers (an unbiased second look); an unchecked
        // row above the set (the Batch's top rows are biased up) only when no row before it counts. A row that changes
        // this slot alone first: one that also moves the set's crafted tier piece out of another slot (moveTo) only
        // when the Batch shows none, and then with that change.
        const alone = x => grp.slots.length > 1 || x.keys.every((k, i) => i === n || k === S[i]);
        let row = null, ck = null, best = -Infinity;
        for (const only of [true, false]) {
          for (const x of r.rows) {
            if (!(x.keys[n] && iid(x.keys[n]) !== iid(S[n]) && (n !== 15 || x.keys[14] === S[14])) || alone(x) !== only) continue;
            const c2 = checked.get(S.join(',') + '|' + x.keys.join(',')), raw = x.avg - r.base;
            if (!c2 && raw > 0 && row) continue;
            const d = c2 ? c2.d : raw;
            if (d > best) { best = d; row = x; ck = c2 || null; }
          }
          if (row) break;
        }
        if (!row) continue;
        // held: the check kept your item over it (it didn't clear its bar, m)
        runners[n] = Object.assign({ id: iid(row.keys[n]), rs: sfx(row.keys[n]), d: ck ? ck.d : row.avg - r.base, err: ck ? ck.err : row.err },
          ck && !ck.pass ? { held: true, m: ck.m } : {});
        const at = alone(row) ? -1 : row.keys.findIndex((k, i) => i !== n && k !== S[i]);
        if (at >= 0) Object.assign(runners[n], { alsoAt: at, also: iid(row.keys[at]), alsoRs: sfx(row.keys[at]) });
        if (n === 14 && twoHand(row.keys[14])) runners[n].two = true; // and nothing in the off hand
        else if (n === 14 && row.keys[15] && row.keys[15] !== S[15]) Object.assign(runners[n], { with: iid(row.keys[15]), withRs: sfx(row.keys[15]) });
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

    // names and icons by item ID, the suffixes' names ("of the Owl"), and each slot's enchant's name and spell, from its
    // record for that kind of item (Superior Striking is a two-hander's Lesser Impact's effect too)
    const meta = {}, suffixes = {}, sources = {};
    const encName = x => {
      const it = x && x.enchant && db.items.get(x.id);
      const en = it && ((db.enchantKinds.get(x.enchant) || []).find(r => fitsKind(r, it)) || db.enchants.get(x.enchant));
      return en ? [en.name || '', Number(en.spellId) || 0, x.enchant] : null;
    };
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
    const enchants = { set: set.map(encName), base: base.map(encName) };
    runners.forEach(r => r && (note(r.id, r.rs), note(r.with, r.withRs), note(r.also, r.alsoRs)));
    [...needs.map(x => x[0]), ...cleared].forEach(id => note(id));
    post({
      op: 'result', job, set, twoHand: twoHand(S[14]), runners, meta, suffixes, enchants, v0: fB.avg, v: fS.avg, err: paired(fB.all, fS.all),
      stats: { base: sB, set: sS }, rounds: round, converged, batches, iterations, seed: simSeed, target: TARGET_PCT, batchTarget: pct, n0: fB.n, n: fS.n,
      race: player.race || '', missing, random, unknownWorn, failed: [...failed], link, poolSize, sources,
      needs: needs.map(([id, p]) => [id, PROFESSIONS[p] || '']), cleared,
    });
  }

  post({ op: 'loaded' });
})();
