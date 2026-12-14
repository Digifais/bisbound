#!/usr/bin/env python3
"""Build loot.js: the loot of the WoW: Forever raids, for the Sim tab's best raid gear.

Usage:  python3 -I tools/build-loot.py [cache-dir]

The loot tables come from softres.it (its public list of every Forever raid's drops, one request), and each item's
slot, armor and weapon type, icon and class limits from WoWSims Forever's item database (github.com/wowsims/forever,
MIT), so only items the sim knows are listed. Raid drops the Wowhead guides in gear.js list that softres.it doesn't
have yet are added too. An icon neither WoWSims nor meta.js has comes from the item's Wowhead tooltip, one at a time,
kept in <cache-dir>/tt as tools/build-gear.py keeps them, so each is fetched once. The two lists are cached in
<cache-dir>/loot for an hour, so a second run is quick. Run it from anywhere: it reads gear.js and meta.js next to it and
writes loot.js. Only the standard library is used.
"""
import json, os, re, sys, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '.cache')
CACHE = os.path.join(CACHE_ROOT, 'loot')
UA = {'User-Agent': 'Mozilla/5.0 (bisbound build script)', 'Accept': 'application/json'}
SOFTRES = 'https://softres.it/gear-sim/raids'
WOWSIMS_DB = 'https://raw.githubusercontent.com/wowsims/forever/master/assets/database/db.json'
# softres.it's raid keys: the name BiSbound shows and the raid's Wowhead zone (data.js RAIDS). A raid softres.it adds
# later is listed under its own key until it's added here.
RAIDS = {
    'hyjalsummit': ('Hyjal Summit', 16597),
    'barrowdeeps': ('Barrow Deeps', 16871),
    'onyxia': ("Onyxia's Lair", 2159),
}


def fetch(url, name):
    path = os.path.join(CACHE, name)
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < 3600:
        return json.load(open(path, encoding='utf-8'))
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                data = r.read()
            break
        except Exception as e:
            if attempt == 2:
                raise RuntimeError('failed: %s (%s)' % (url, e))
            time.sleep(2 * (attempt + 1))
    os.makedirs(CACHE, exist_ok=True)
    open(path, 'wb').write(data)
    return json.loads(data)


def tooltip_icon(iid):
    """The icon on an item's Wowhead tooltip, cached where tools/build-gear.py caches tooltips ('' when there's none)."""
    path = os.path.join(CACHE_ROOT, 'tt', 'item', '%d.json' % iid)
    if not os.path.exists(path):
        time.sleep(0.5)  # one at a time, gently
        try:
            req = urllib.request.Request('https://nether.wowhead.com/forever/tooltip/item/%d' % iid, headers=UA)
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
        except Exception as e:
            if getattr(e, 'code', None) != 404:
                return ''  # try again next run
            data = b'null'
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, 'wb').write(data)
    try:
        d = json.load(open(path, encoding='utf-8')) or {}
    except ValueError:
        return ''
    return re.sub(r'[^a-z0-9_-]', '', (d.get('icon') or '').lower())


def load_js(name, const):
    text = open(os.path.join(ROOT, name), encoding='utf-8').read()
    start = text.index('const %s = ' % const) + len('const %s = ' % const)
    return json.JSONDecoder().raw_decode(text[start:])[0]


def loot_js():
    """The loot.js there is now, or None."""
    try:
        text = open(os.path.join(ROOT, 'loot.js'), encoding='utf-8').read()
        return json.loads(text[text.index('{'):text.rindex('}') + 1])
    except (OSError, ValueError):
        return None


def main():
    softres = fetch(SOFTRES, 'softres-raids.json')
    specs, meta = load_js('gear.js', 'SPECS'), load_js('meta.js', 'META')
    db = fetch(WOWSIMS_DB, 'wowsims-db.json')
    items = {i['id']: i for i in db['items']}
    raids = [r for r in softres.get('data', []) if isinstance(r, dict) and r.get('items')]
    if sum(len(r['items']) for r in raids) < 50:
        sys.exit('softres.it sent %d raids with hardly any items: not overwriting loot.js' % len(raids))

    out, unknown = {}, []
    for r in raids:
        key = str(r['id'])
        drops = {i['item_id']: i for i in r['items']}
        for it in r['items']:
            if not it.get('equippable'):
                continue
            iid = it['item_id']
            sim = items.get(iid)
            if not sim:
                unknown.append('%s (%d)' % (it.get('name'), iid))
                continue
            boss, token = it.get('boss'), None
            # a tier piece is bought with a token, and the token is what drops: list the piece under the token's boss
            for t in it.get('bought_with') or []:
                if t in drops:
                    token, boss = t, boss or drops[t].get('boss')
                    break
            if iid not in out:
                out[iid] = entry(sim, key, boss, token, drops.get(token, {}).get('name'))

    # raid drops on the guides' lists that softres.it doesn't list (yet)
    zones = {z: k for k, (_, z) in RAIDS.items()}
    guide_items = [x for spec in specs.values()
                   for l in [spec['items']] + [r['items'] for r in (spec.get('raids') or {}).values()] for x in l]
    # an item WoWSims or another guide says comes from somewhere other than a drop (reputation, a vendor, a quest, a
    # profession, PvP) isn't a raid drop because a guide put it under a "Raid" heading without a source: Elemental
    # Shaman's "Raid BiS Rings" has Warden's Signet of Brilliance, a reward from The Watchers
    not_dropped = {i['id'] for i in db['items'] if any(k != 'drop' for s in i.get('sources') or [] for k in s)}
    not_dropped |= {x['id'] for x in guide_items
                    if (x.get('src') or {}).get('k') in ('rep', 'vendor', 'quest', 'craft', 'pvp', 'dmf', 't05')}
    for it in guide_items:
        iid, src = it['id'], it.get('src') or {}
        npc = meta['npc'].get(str(src.get('npc')), {}) if src.get('npc') else {}
        raid = zones.get(src.get('zone') or npc.get('z'))
        unconfirmed = (src.get('k') == 'other' and iid not in not_dropped
                       and 'raid' in ((src.get('note') or '') + (it.get('note') or '')).lower())
        if iid in out or iid not in items or not (raid or unconfirmed):
            continue
        out[iid] = entry(items[iid], raid or '', npc.get('n'), None, None)

    # an icon WoWSims doesn't have yet: from the Wowhead tooltips in meta.js, else the item's own tooltip
    for e in out.values():
        if not e['i']:
            e['i'] = (meta['item'].get(str(e['id'])) or {}).get('i', '') or tooltip_icon(e['id'])
    raid_list = [{'key': k, 'name': RAIDS.get(k, (k, None))[0], 'zone': RAIDS.get(k, (None, None))[1]}
                 for k in [str(r['id']) for r in raids]]
    data = {'updated': time.strftime('%Y-%m-%d', time.gmtime()), 'raids': raid_list,
            'items': sorted(out.values(), key=lambda e: e['id'])}
    old = loot_js()
    if old and old.get('raids') == data['raids'] and old.get('items') == data['items']:
        print('loot.js: no change')  # and its date stays, so the daily guide check has nothing to publish
        return
    text = ('/* Generated by tools/build-loot.py: the WoW: Forever raids\' loot (softres.it) with each item\'s slot and type '
            '(WoWSims Forever). Do not edit by hand. */\nconst RAID_LOOT = ' + json.dumps(data, separators=(',', ':'), ensure_ascii=False) + ';\n')
    open(os.path.join(ROOT, 'loot.js'), 'w', encoding='utf-8').write(text)
    per = {}
    for e in out.values():
        per[e['r'] or '?'] = per.get(e['r'] or '?', 0) + 1
    print('%d raid drops: %s' % (len(out), ', '.join('%s %d' % kv for kv in sorted(per.items()))))
    if unknown:
        print('not in WoWSims yet (left out): ' + ', '.join(unknown))


def entry(sim, raid, boss, token, token_name):
    """One item: id, raid key, boss, name, icon, quality, item level and the sim's item type, armor type, weapon type,
    hand type, ranged type and class limits (WoWSims' numbers, proto/common.proto)."""
    opts = sim.get('scalingOptions') or {}
    base = opts.get('0') or next(iter(opts.values()), {})
    e = {'id': sim['id'], 'r': raid, 'b': boss or '', 'n': sim.get('name', ''), 'i': sim.get('icon', ''),
         'q': sim.get('quality', 4), 'il': base.get('ilvl', 0), 't': sim.get('type', 0)}
    for k, v in (('a', 'armorType'), ('w', 'weaponType'), ('h', 'handType'), ('rw', 'rangedWeaponType')):
        if sim.get(v):
            e[k] = sim[v]
    if sim.get('classAllowlist'):
        e['c'] = sim['classAllowlist']
    if token:
        e['tok'] = token
        e['tn'] = token_name or ''
    return e


if __name__ == '__main__':
    main()
