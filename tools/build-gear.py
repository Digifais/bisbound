#!/usr/bin/env python3
"""Build gear.js and meta.js from the Wowhead WoW: Forever BiS guides.

Usage:  python3 -I tools/build-gear.py <cache-dir>

Downloads every spec's BiS guide, reads the ranked gear tables from the guide
markup, and looks up each item's real slot, each boss's zone and each zone's
type through Wowhead's tooltip API. A raid boss Wowhead has no map for gets its
raid from the raids' loot in loot.js (tools/build-loot.py). Who can wear an item,
and which one the other faction has in its place, comes from WoWSims Forever's
item database (github.com/wowsims/forever, MIT). Results are cached
in <cache-dir>, so a second run is quick. Only the standard library is used.
"""
import bisect, json, os, re, sys, time, urllib.request, concurrent.futures as cf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '.cache')
WH = 'https://www.wowhead.com/forever/guide/classes/'
UA = {'User-Agent': 'Mozilla/5.0 (gear-tracker build script)'}

# spec key -> (class, spec label, role, guide path)
GUIDES = {
    'warrior-arms':        ('warrior', 'Arms', 'dps', 'warrior/arms/bis-gear'),
    'warrior-fury':        ('warrior', 'Fury', 'dps', 'warrior/fury/bis-gear'),
    'warrior-protection':  ('warrior', 'Protection', 'tank', 'warrior/protection/bis-gear'),
    'paladin-holy':        ('paladin', 'Holy', 'healer', 'paladin/holy/bis-gear'),
    'paladin-protection':  ('paladin', 'Protection', 'tank', 'paladin/protection/bis-gear'),
    'paladin-retribution': ('paladin', 'Retribution', 'dps', 'paladin/retribution/bis-gear'),
    'hunter-beast-mastery':('hunter', 'Beast Mastery', 'dps', 'hunter/beast-mastery/bis-gear'),
    'hunter-marksmanship': ('hunter', 'Marksmanship', 'dps', 'hunter/marksmanship/bis-gear'),
    'hunter-survival':     ('hunter', 'Survival', 'dps', 'hunter/survival/bis-gear'),
    'rogue-assassination': ('rogue', 'Assassination', 'dps', 'rogue/assassination/bis-gear'),
    'rogue-combat':        ('rogue', 'Combat', 'dps', 'rogue/combat/bis-gear'),
    'rogue-subtlety':      ('rogue', 'Subtlety', 'dps', 'rogue/subtlety/bis-gear'),
    'priest-discipline':   ('priest', 'Discipline', 'healer', 'priest/discipline/bis-gear'),
    'priest-holy':         ('priest', 'Holy', 'healer', 'priest/holy/bis-gear'),
    'priest-shadow':       ('priest', 'Shadow', 'dps', 'priest/shadow/bis-gear'),
    'shaman-elemental':    ('shaman', 'Elemental', 'dps', 'shaman/elemental/bis-gear'),
    'shaman-enhancement':  ('shaman', 'Enhancement', 'dps', 'shaman/enhancement/bis-gear'),
    'shaman-restoration':  ('shaman', 'Restoration', 'healer', 'shaman/restoration/bis-gear'),
    'mage-arcane':         ('mage', 'Arcane', 'dps', 'mage/arcane/bis-gear'),
    'mage-fire':           ('mage', 'Fire', 'dps', 'mage/fire/bis-gear'),
    'mage-frost':          ('mage', 'Frost', 'dps', 'mage/frost/bis-gear'),
    'warlock-affliction':  ('warlock', 'Affliction', 'dps', 'warlock/affliction/bis-gear'),
    'warlock-demonology':  ('warlock', 'Demonology', 'dps', 'warlock/demonology/bis-gear'),
    'warlock-destruction': ('warlock', 'Destruction', 'dps', 'warlock/destruction/bis-gear'),
    'druid-balance':       ('druid', 'Balance', 'dps', 'druid/balance/bis-gear'),
    'druid-feral-dps':     ('druid', 'Feral (cat)', 'dps', 'druid/feral/bis-gear-dps'),
    'druid-feral-tank':    ('druid', 'Feral (bear)', 'tank', 'druid/feral/bis-gear-tank'),
    'druid-restoration':   ('druid', 'Restoration', 'healer', 'druid/restoration/bis-gear'),
}

ARMOR_SECTIONS = {
    'head': 'head', 'neck': 'neck', 'shoulder': 'shoulder', 'back': 'back', 'cloak': 'back', 'chest': 'chest',
    'wrist': 'wrist', 'bracer': 'wrist', 'hand': 'hands', 'glove': 'hands', 'waist': 'waist', 'belt': 'waist',
    'leg': 'legs', 'feet': 'feet', 'boot': 'feet', 'ring': 'ring', 'finger': 'ring', 'trinket': 'trinket',
}
TOOLTIP_SLOT = {
    'Head': 'head', 'Neck': 'neck', 'Shoulder': 'shoulder', 'Back': 'back', 'Chest': 'chest', 'Robe': 'chest',
    'Wrist': 'wrist', 'Hands': 'hands', 'Waist': 'waist', 'Legs': 'legs', 'Feet': 'feet', 'Finger': 'ring',
    'Trinket': 'trinket', 'Two-Hand': 'twohand', 'Main Hand': 'mainhand', 'One-Hand': 'onehand',
    'Off Hand': 'offhand', 'Held In Off-hand': 'offhand', 'Shield': 'offhand',
    'Ranged': 'ranged', 'Thrown': 'ranged', 'Relic': 'ranged',
}
PROFESSION_SKILL = {164: 'Blacksmithing', 165: 'Leatherworking', 171: 'Alchemy', 197: 'Tailoring', 202: 'Engineering', 333: 'Enchanting'}
PROFESSIONS = ['Blacksmithing', 'Leatherworking', 'Tailoring', 'Engineering', 'Enchanting', 'Alchemy']
PVP_FACTIONS = {729, 730, 889, 890, 509, 510}
PVP_NPCS = {13216, 13217, 13218, 13219}  # Alterac Valley quartermasters (Stormpike / Frostwolf supply officers)
BG_ZONES = {2597, 3277, 3358}  # Alterac Valley, Warsong Gulch, Arathi Basin
REALS_NPC, REALS_CURRENCY, REALS_ITEM = 227853, 3469, 226404
# Hand-picked enchants in data.js (Shadow Priest) also need names and icons.
EXTRA_ITEMS, EXTRA_SPELLS = {18330, 18173, 252487}, {1249057, 20014, 1220624, 1219580}
# Zones named only in words in some guides.
ZONE_NAMES = [('lower bosses', 1583), ('blackrock spire', 1583), ('upper blackrock', 1583), ('blackrock depths', 1584),
              ('dark coffer', 1584), ('secret safe', 1584), ('scholomance', 2057), ('stratholme', 2017),
              ("sothos and jarien", 2017), ('dire maul', 2557), ('tribute', 2557), ('maraudon', 2100), ('blackmaw hold', 16554)]
PVP_WORDS = re.compile(r'warsong|alterac valley|arathi basin|silverwing|defilers|league of arathor|frostwolf|stormpike|outriders|darkspear islands|honor\b')
NPC_ZONE = {247207: 16554}  # Blackmaw Behemoth: Blackmaw Hold (Wowhead has no map for it)
T05_NPCS = {230319, 230317}  # Deliana (Ironforge) and Mokvar (Orgrimmar): the Tier 0.5 upgrade quests
VENDOR_TITLE = re.compile(r'quartermaster|supply officer|vendor|merchant', re.I)
HORDE_FACTIONS = {510, 729, 889, 76, 81, 68, 530, 911}
ALLIANCE_FACTIONS = {509, 730, 890, 72, 47, 69, 54}
HORDE_WORDS = re.compile(r'orgrimmar|thunder bluff|undercity|darkspear|frostwolf|defiler|outrider|high warlord|^raider |\bhorde\b')
ALLIANCE_WORDS = re.compile(r'ironforge|stormwind|darnassus|gnomeregan|stormpike|silverwing|highlander|arathor|theramore|^sentinel\'s|grand marshal|\balliance\b')
# PvP rank gear is one side's, and the rank says whose: in the item's name ("Premier Marshal's Plate Shoulderguards") or its
# set's ("Premier Luminous Gauntlets": "Lieutenant Commander's Aegis"). A plain Sergeant is on both sides.
HORDE_RANK = re.compile(r"^(?:premier )?(?:(?:first|senior) sergeant|(?:stone|blood) guard|legionnaire|centurion|champion|(?:lieutenant )?general|(?:high )?warlord)'s ", re.I)
ALLIANCE_RANK = re.compile(r"^(?:premier )?(?:master sergeant|sergeant major|knight-(?:lieutenant|captain|champion)|lieutenant commander|(?:field |grand )?marshal)'s ", re.I)
WOWSIMS_DB = 'https://raw.githubusercontent.com/wowsims/forever/master/assets/database/db.json'  # tools/build-loot.py reads it too
RANK_VALUE = {'BiS': 5, 'Great': 4, 'Good': 3, 'Option': 2, 'Pre-raid': 1.5, 'Situational': 1}  # data.js RANKS
PRE_RAID = re.compile(r'pre[- ]?raid', re.I)  # a guide tab or gear set for pre-raid gear
# The Warlock guides' rank column: a grade (BiS, Great, Good, Optional: within 0.1%, 0.4%, 0.8%, 1.5% of the Raid BiS
# item; "Pre-raid": a pre-raid pick more than 1.5% behind, kept to show what you upgrade from, the 'Pre-raid' rank), then
# [small] tags: "Raid BiS", "Pre-raid Technical" (the best item without raid drops, whatever it takes), "Pre-raid
# Realistic" (the best for the effort), "Pre-raid BiS" (both are this item), or "Behind in the full Raid BiS gear" (BiS
# on its own but not in the Raid BiS gear, so Great). Situational tags such as "BiS vs Demons" or "BiS in Marsh and Swamp
# areas" are notes too: the grade before the tags is the item's rank.
PRE_MARK = re.compile(r'pre[- ]?raid\s+(?:technical|bis)\b', re.I)  # the guide's pre-raid BiS: see main (not on a budget pick)
BEHIND = re.compile(r'\[small\]((?:(?!\[/small\]).)*?\bbehind\b(?:(?!\[/small\]).)*)\[/small\]', re.I | re.S)
SMALL = re.compile(r'\[small\]((?:(?!\[/small\]).)*)\[/small\]', re.I | re.S)
# a rank cell that only names the guide's pre-raid BiS: "Pre-BiS", "Budget Pre-BiS" (Balance, Arms), not "BiS / Pre-BiS"
PRE_ONLY = re.compile(r'^(?:budget[\s:/,-]+)?pre[- ]?(?:raid\s+)?bis\b', re.I)
# Arms: a grade and, in brackets, the pre-raid pick it is: "Amazing (Pre-BiS)" Timbermaw Tunic is the guide's pre-raid BiS
# chest, "Good (Budget Pre-BiS)" Savage Gladiator Chain its budget one. On the pre-raid list they rank as a "Pre-BiS"
# and a "Budget Pre-BiS" cell do (BiS, Great); the raid list keeps the grade.
PRE_NOTE = re.compile(r'\(\s*(budget[\s:/,-]+)?pre[- ]?(?:raid\s+)?bis\s*\)', re.I)
# Raids whose Wowhead tooltip says "Type: Zone": Onyxia's Lair, Molten Core, Blackwing Lair, Zul'Gurub, the two Ahn'Qiraj
# raids and Naxxramas.
RAID_ZONES = {2159, 2717, 2677, 1977, 3429, 3428, 3456}


class NoAnswer(RuntimeError):
    """Wowhead didn't answer: not a page that can't be read."""


STARTED, PATIENCE = time.time(), 12 * 60  # seconds: what isn't in by then counts as not answered, so a run always gets to its report


def fetch(url, path, binary=False):
    if os.path.exists(path):
        return open(path, 'rb' if binary else 'r').read()
    if time.time() - STARTED > PATIENCE: raise NoAnswer('Wowhead is too slow')
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                data = r.read()
            break
        except Exception as e:
            if getattr(e, 'code', None) == 404:
                data = b'null'
                break
            time.sleep(1.5 * (attempt + 1))
    else:
        raise NoAnswer('failed: ' + url)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'wb').write(data)
    return data if binary else data.decode('utf-8')


GUIDE_NAMES = {}  # item id -> name, from the item data the guide pages carry: names for rows the build leaves out
# quest id -> its side in the quest data the guide pages carry: 1 Alliance, 2 Horde (3 both, 0 not set). Wowhead's
# tooltips don't say; parse_source uses it for a source that names one quest per faction.
QUEST_SIDE = {}
QUEST_NAME = {}  # quest id -> name, from the same data


def mirrored(a, b):
    """Two quests that are one quest for each faction: the same name, one Alliance and one Horde ("Saving the Best for
    Last" 84200 and 9010). Unlike a pair of different quests (Saving Sharpbeak, Job Opening), they reward the same."""
    return bool(QUEST_NAME.get(a)) and QUEST_NAME.get(a) == QUEST_NAME.get(b) and {QUEST_SIDE.get(a), QUEST_SIDE.get(b)} == {1, 2}


def guide_markup(key):
    html = fetch(WH + GUIDES[key][3], os.path.join(CACHE, 'guides', key + '.html'))
    for m in re.finditer(r'WH\.Gatherer\.addData\(\s*([35])\s*,\s*\d+\s*,\s*', html):  # type 3: items, 5: quests (1 is NPCs, 6 spells)
        try:
            data, _ = json.JSONDecoder().raw_decode(html[m.end():])
        except ValueError:
            continue
        for i, d in data.items() if isinstance(data, dict) else ():
            if not (i.isdigit() and isinstance(d, dict)): continue
            if m.group(1) == '3' and d.get('name_enus'): GUIDE_NAMES.setdefault(int(i), d['name_enus'])
            if m.group(1) == '5' and d.get('_side') in (1, 2, 3): QUEST_SIDE.setdefault(int(i), d['_side'])
            if m.group(1) == '5' and d.get('name_enus'): QUEST_NAME.setdefault(int(i), d['name_enus'])
    best = None
    for m in re.finditer(r'WH\.markup\.printHtml\(', html):
        try:
            val, _ = json.JSONDecoder().raw_decode(html[m.end():])
        except ValueError:
            continue
        if '[table' in val and (best is None or len(val) > len(best)):
            best = val
    if best is None:
        raise RuntimeError('no guide markup for ' + key)
    updated = re.search(r'"dateModified"\s*:\s*"([^"]+)"', html) or re.search(r'Updated\s*(?:on)?\s*([0-9/]{8,10})', html)
    return best, (updated.group(1)[:10] if updated else '')


TABLE_OPEN = re.compile(r'\[table([^\]]*)\]')
TABLE_STOP = re.compile(r'\[h[1-6]\b|\[/tabs?\]')  # where a table with no [/table] ends, short of the next table


def find_tables(md):
    """[(attrs, body)] for each [table] in md. A table ends at its [/table]. One with no [/table] before the next table
    ends at the next table, heading or tab end, or at the end of the markup: the last tables of Arms Warrior's guide
    (Ranged) and Restoration Shaman's (Relics) have no [/table] (17 December 2026). An opener whose first row is an item
    row, not a header, starts no table: a [table] pasted twice inside one keeps its rows in that table."""
    opens = list(TABLE_OPEN.finditer(md))
    starts = [m.start() for m in opens]
    closes = [m.start() for m in re.finditer(r'\[/table\]', md)]
    stops = [m.start() for m in TABLE_STOP.finditer(md)]
    row_ends = [m.start() for m in re.finditer(r'\[/tr\]', md)]

    def after(xs, i):  # the first position in xs at or after i, else the end of the markup
        k = bisect.bisect_left(xs, i)
        return xs[k] if k < len(xs) else len(md)
    # the openers that start a table: their first row (up to its [/tr], or the next opener) isn't an item row
    real = [m.start() for m in opens if md.find('[item=', m.end(), min(after(row_ends, m.end()), after(starts, m.end()))) < 0]
    out, pos = [], 0
    for m in opens:
        if m.start() < pos:
            continue  # inside the table before it: a stray opener
        start, nxt = m.end(), after(real, m.end())
        close = after(closes, start)
        if close < nxt:
            out.append((m.group(1), md[start:close]))
            pos = close + len('[/table]')
        else:
            end = min(nxt, after(stops, start))
            out.append((m.group(1), md[start:end]))
            pos = end
    return out


def table_rows(body, with_attrs=False):
    """A [table]'s rows, each the list of its [td] cells. A row ends at [/tr]; its [tr] may be missing, which Wowhead's
    own page forgives (Shadow Priest's Head table has had Spellweaver's Turban that way since 11 December). Rows whose
    [tr] has attributes ([tr=header …]) only count with with_attrs."""
    rows = []
    for chunk in body.split('[/tr]'):
        starts = list(re.finditer(r'\[tr(?=[\]\s=])([^\]]*)\]', chunk))
        ends = [s.start() for s in starts[1:]] + [len(chunk)]
        pieces = [('', chunk[:starts[0].start()] if starts else chunk)] + [(s.group(1).strip(), chunk[s.end():e]) for s, e in zip(starts, ends)]
        for attrs, text in pieces:
            if attrs and not with_attrs:
                continue
            cells = re.findall(r'\[td[^\]]*\](.*?)\[/td\]', text, flags=re.S)
            if cells:
                rows.append(cells)
    return rows


def tab_sets(md, i):
    """The tabs of the [tabs] block that starts at md[i]: [(tab name, [(item id, source cell, slot)])], the items from
    the tab's Slot / Name / Source table (none without one); slot: section_slot of the Slot cell ("Off Hand": offhand)."""
    spans, depth, cur = [], 0, None
    for m in re.finditer(r'\[(/?)(tabs?)\b([^\]]*)\]', md[i:]):
        close, tag, attrs = m.groups()
        if tag == 'tabs':
            depth += -1 if close else 1
        elif depth == 1 and not close:
            n = re.search(r'name="?([^"\]]*)', attrs)
            cur = [n.group(1).strip() if n else '', i + m.end()]
        elif depth == 1 and close and cur:
            spans.append((cur[0], md[cur[1]:i + m.start()]))
            cur = None
        if depth == 0:
            break
    out = []
    for name, chunk in spans:
        items = []
        for _, tb in find_tables(chunk):
            rows = table_rows(tb, with_attrs=True)
            head = [strip(c).lower() for c in rows[0]] if rows else []
            if head[:1] != ['slot'] or not ({'name', 'item'} & set(head)):
                continue  # the Enchants table, or a raid's loot (Item / Slot / Boss…)
            ni = head.index('name') if 'name' in head else head.index('item')
            si = head.index('source') if 'source' in head else None
            for r in rows[1:]:
                for iid in ids('item', r[ni] if ni < len(r) else '')[:1]:
                    items.append((iid, r[si] if si is not None and si < len(r) else '', section_slot(strip(r[0]))))
            break
        out.append((name, items))
    return out


def gear_sets(md):
    """The gear sets at the top of a guide ("Phase 1 BiS", "Pre-Raid Best Options"…): ([(tab name, [(item id, source
    cell, slot)])], named). named: the block is [tabs name=gear-sets] (Restoration Druid's guide), whose set names may name
    the raid list's phase. Other guides call the block something else ("BiS Gear" in Shadow Priest's): then it's the
    first [tabs] block with two or more tabs that hold a Slot / Name / Source table (a block with one such tab is a
    single set's Gear / Enchants, not a choice of sets), and only its pre-raid sets count (see main)."""
    i = md.find('[tabs name=gear-sets]')
    if i >= 0:
        return tab_sets(md, i), True
    for m in re.finditer(r'\[tabs\b[^\]]*\]', md):
        sets = tab_sets(md, m.start())
        if sum(1 for _, items in sets if items) >= 2:
            return sets, False
    return [], False


PLANNER_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
PLANNER_SLOTS = {1: 'head', 2: 'neck', 3: 'shoulder', 5: 'chest', 6: 'waist', 7: 'legs', 8: 'feet', 9: 'wrist', 10: 'hands',
                 11: 'ring', 12: 'ring', 13: 'trinket', 14: 'trinket', 15: 'back', 16: 'mainhand', 17: 'offhand', 18: 'ranged'}


def planner_items(code):
    """The items of a Wowhead gear planner link ([gear-planner=warrior/orc/<code>]): [(planner slot, item id)], or [].
    The code is a header (character, talents) and then the gear: a count, then per item a flag (bit 0: an enchant
    follows, bit 7: a random "of the ..." suffix follows), the slot (1 head … 18 ranged, 0 ammo), the item, and those
    extras. Numbers are variable length: the leading 1 bits of the first character say how many characters follow,
    like UTF-8, and each length starts where the shorter ones end. The header's length varies, so the gear is found by
    trying each start until a count of items reads cleanly to the end (at most a short trailing section left)."""
    A = PLANNER_CHARS
    if any(c not in A for c in code): return []
    def num(i):
        b = format(A.index(code[i]), '06b')
        n = b.index('0') + 1 if '0' in b else 7
        if i + n > len(code): raise IndexError
        bits = b[n:] + ''.join(format(A.index(code[i + k]), '06b') for k in range(1, n))
        return int(bits or '0', 2) + sum(1 << (5 * j) for j in range(1, n)), i + n
    def gear(p):
        out, j, last = [], p + 1, -1
        for _ in range(A.index(code[p])):
            flag, j = num(j)
            if flag & ~0x81 or j >= len(code): return None
            slot = A.index(code[j]); j += 1
            if slot <= last or slot > 30: return None  # slots come in order
            last = slot
            item, j = num(j)
            if flag & 0x80: _, j = num(j)
            if flag & 1: _, j = num(j)
            out.append((slot, item))
        return out if len(out) >= 10 and len(code) - j <= 2 else None
    for p in range(1, len(code)):
        try:
            found = gear(p)
        except IndexError:
            continue
        if found: return found
    return []


def planner_sets(md):
    """The guide's gear planners as gear sets: [(name, [(item id, slot)])], slot as in PLANNER_SLOTS (the gear only: no
    shirt, tabard, quiver or ammo). The name is the guide tab the planner sits in ("Raid BiS", "Pre-raid Technical"),
    else the heading above it ("Raid Best In Slot Gear for Holy Paladin")."""
    out = []
    for m in re.finditer(r'\[gear-planner=\s*[a-z-]+/[a-z-]+/([A-Za-z0-9_-]+)\]', md):  # Balance Druid's has "= druid/…"
        before = md[:m.start()]
        tab = list(re.finditer(r'\[tab name="?([^"\]]*)"?[^\]]*\]', before))
        if tab and '[/tab]' not in before[tab[-1].end():]:
            name = tab[-1].group(1)
        else:
            heads = re.findall(r'\[h[234][^\]]*\](.*?)\[/h[234]\]', before)
            name = strip(heads[-1]) if heads else ''
        items = planner_items(m.group(1))
        if items: out.append((name.strip(), [(i, PLANNER_SLOTS[s]) for s, i in items if s in PLANNER_SLOTS]))
    return out


def strip(s):
    s = re.sub(r'\[/?(?:b|i|u|small|center|color[^\]]*|span[^\]]*|url[^\]]*|icon[^\]]*|br|pad)\]', ' ', s)
    s = re.sub(r'\[[^\]]*\]', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def ids(tag, s):
    return [int(x) for x in re.findall(r'(?<![a-z_])' + tag + r'=(\d+)', s)]


# A rank cell's grade is its first rank word; what follows is a note. Arms Warrior's guide: "you might see an item listed
# as Great, but (Amazing Humanoid) or (BiS Humanoid). This means the item is ranked Great and placed in the list based
# on that ranking", so "Great (BiS Elemental)" and "Fine (Great Beasts)" rank as their first word, and so do Arcane
# Mage's "Great BiS against Undead" and "Great or BiS Against Humanoids", and Shadow Priest's "BiS/Situational (vs Elves)"
# Prism of Duality (BiS, in its raid BiS set). Where two phrases start at the same place, the first listed wins.
RANK_WORDS = [
    (r'near\s+bis', 'Great'),
    # Arms, Balance: "Budget Pre-BiS", the cheaper pick under its Pre-BiS one (and "Budget BiS", "Budget Alternative BiS")
    (r'budget[\s:/,-]+(?:[\w-]+\s+)?(?:pre[- ]?(?:raid[\s:-]+)?)?(?:bis|best[\s-]+in[\s-]+slot)', 'Great'),
    # "Pre-BiS", "Pre-Raid BiS", "Pre-raid: Best in Slot": the guide's pre-raid BiS
    (r'(?:pre[- ]?(?:raid[\s:-]+)?)?(?:bis|best[\s-]+in[\s-]+slot)', 'BiS'),
    (r'great|amazing', 'Great'),  # Arms: BiS > Amazing > Great > Good > Decent/Fine > Pre-BiS ("Amazing" stays, as the note)
    (r'good', 'Good'),
    # Arcane Mage: "Bare Minimum", the rows under its Okay and Option ones
    (r'option(?:al|s)?|okay|decent|fine|replace|bare\s+minimum', 'Option'),
    (r'boe|craftable', 'Option'),  # Balance Druid's guide ends a slot's table with "BoE/Craftable" rows, below its "Good Alternative" ones
    (r'situational', 'Situational'),
]
RANK_RE = re.compile('|'.join(r'\b(%s)\b' % p for p, _ in RANK_WORDS))


def norm_rank(raw):
    """The site's rank for a rank cell, or None: a row with a rank word the build doesn't know is left out, and named
    in the guide check's report (see the end of main)."""
    t = strip(BEHIND.sub(' ', raw)).lower()  # "Great [small]Behind in the full Raid BiS gear[/small]" is Great
    t = t.replace('bis', 'bis ').strip()
    # the grade is in the words before a bracket: "Stellar (BiS Aquatic)" has a grade the build doesn't know, not BiS
    t = t.split('(')[0].strip() or t
    m = RANK_RE.search(t)
    if m: return RANK_WORDS[m.lastindex - 1][1]
    # no grade, only the item's quality: Holy Priest's "Legendary" healer staff, listed under the BiS staff and above the
    # Pre-Raid BiS one (a "Legendary BiS" would be BiS)
    if re.search(r'\blegendary\b', t): return 'Great'
    # no grade, only a target: Enhancement Shaman's "Against Undead" totem, under its Great ones
    if re.match(r'(?:against|vs)\b', t): return 'Situational'
    # the Warlock guides' "Pre-raid" grade, below Optional: "Pre-raid [small]Pre-raid Realistic[/small]" ("Pre-raid BiS"
    # and "Pre-raid Great" are BiS and Great)
    if re.match(r'pre[- ]?raid\b', t): return 'Pre-raid'
    return None


def only_there(cell):
    """Whether a rank only holds against some enemy or in some place: "BiS against Undead", "BiS in Marsh and Swamp biomes",
    not "Great BiS against Undead" or "General BiS & BiS against Elves", which rank it in general too."""
    t = strip(cell).lower().replace('bis', 'bis ')
    m = RANK_RE.search(t)
    return bool(m and re.match(r'[\s(:,-]*(?:against|vs|versus|when|only)\b|[\s(:,-]*in\s.*\b(?:biomes?|areas?|zones?)\b', t[m.end():]))


# the grade words rank_note leaves out, as the site shows the rank (Amazing, Legendary, Bare Minimum stay, as notes)
NOTE_GRADE = re.compile(r'\b(?:near\s+bis|alternative\s+bis|bis|great|good|optional|options|option|okay|decent|fine|situational)\b[\s:-]*', re.I)


def rank_note(raw):
    behind = BEHIND.search(raw)
    if behind: return strip(behind.group(1))[:40]  # "Behind in the full Raid BiS gear", BiS and all
    t = strip(raw)
    if SMALL.search(raw):  # the tags as written: "Raid BiS · Pre-raid Technical", "BiS vs Humanoids" (an Optional item)
        tags = [strip(s) for s in SMALL.findall(raw)]
        if norm_rank(raw.split('[small]')[0]) == 'Pre-raid':  # "Pre-raid [small]Pre-raid Realistic[/small]" is Realistic
            tags = [re.sub(r'^pre[- ]?raid\s+(?=technical|realistic)', '', x, flags=re.I) for x in tags]
        return ' · '.join(tags)[:40]
    if norm_rank(raw) == 'Pre-raid':  # a bare "Pre-raid"
        t = re.sub(r'^(?:pre[- ]?raid\b\s*)+', '', t, flags=re.I)
    pre = PRE_ONLY.match(t)
    if pre and pre.end() == len(t):  # "Pre-BiS" says only the rank; "Budget Pre-BiS" is the budget pick
        return 'Budget' if t.lower().startswith('budget') else ''
    if re.fullmatch(r'bis\s*/\s*pre[- ]?bis', t, re.I): return ''  # all rank, no note
    # "Amazing (BiS Humanoid)": the grade's own note, then the bracket as written: what the item is against that target,
    # or before raids ("Amazing (Pre-BiS)" is the guide's pre-raid BiS: see PRE_NOTE)
    m = re.fullmatch(r'([^(]*?)\s*\(([^)]*)\)?', t)
    if m and norm_rank(m.group(1)):
        head, inner = rank_note(m.group(1)), m.group(2).strip()
        if PRE_ONLY.fullmatch(inner): inner = 'Budget pre-raid BiS' if inner.lower().startswith('budget') else 'Pre-raid BiS'
        return ('%s (%s)' % (head, inner) if head else inner)[:40]
    # the words around the grade: "Alternative Hit BiS" is Alternative Hit, "Great BiS against Undead" is BiS against
    # Undead, "Great or BiS Against Humanoids" is BiS Against Humanoids, "BiS/Situational" is Situational
    g = NOTE_GRADE.search(t)
    if g: t = t[:g.start()] + ' ' + t[g.end():]
    t = re.sub(r'^\s*(?:(?:or|and)\b|&|/)\s*', '', t, flags=re.I)
    return re.sub(r'\s+', ' ', t).strip(' -:()/')[:40]


def faction_of(text):
    t = text.lower()
    a = 'alliance' in t or '27798.png' in t or 'side_alliance' in t
    h = 'horde' in t or 'horde.png' in t or 'side_horde' in t
    if a and not h: return 'A'
    if h and not a: return 'H'
    return None


def split_items(cell):
    """Return [(item_id, faction|None)] for an Item cell; handles 'A item / H item' cells."""
    cell = re.sub(r'\(\s*with\s+\[item=\d+[^\]]*\]\s*\)', '', cell, flags=re.I)  # "(with [item=X])" names a set partner, not a pick
    found = []
    for m in re.finditer(r'\[item=(\d+)', cell):
        before = cell[max(0, m.start() - 120):m.start()]
        after = cell[m.end():m.end() + 60]
        fac = None
        # the faction marker sits right before the item (icon/img) or right after it
        parts = re.split(r'\[item=\d+[^\]]*\]', before)
        # after an earlier item, only this item's own line: the mage guides' "[item=270225] [icon name=side_horde]
        # [/icon]\n[item=270276] [icon name=side_alliance][/icon]" marks the second item Alliance, not Horde
        pre = parts[-1].rsplit('\n', 1)[-1] if len(parts) > 1 else parts[-1]
        post = re.split(r'\[item=|\n', after)[0]
        # "[item=1] (Alliance) or [item=2] (Horde)": a "(Faction)" right after an item belongs to that item
        tag = re.match(r'\s*\((alliance|horde)\)', post, re.I)
        pre = re.sub(r'^\s*\((?:alliance|horde)\)', '', pre, flags=re.I)
        fac = ({'alliance': 'A', 'horde': 'H'}[tag.group(1).lower()] if tag else None) or faction_of(pre) or faction_of(post)
        found.append((int(m.group(1)), fac))
    if not found:
        return []
    # an item cell that only names one faction for all items keeps it; otherwise the first item wins
    seen, out = set(), []
    for i, f in found:
        if i not in seen:
            seen.add(i); out.append((i, f))
    return out


def quest_zones(cell):
    """Quest id -> its [zone=]: the one written after it, before the next quest ("[quest=84164] (Alliance) ([zone=1537])
    [quest=84172] (Horde) ([zone=1637])" is {84164: 1537, 84172: 1637}), or, in a cell that writes the zone first, the
    one written before it ("[zone=1637]: [quest=4004]")."""
    out, marks = {}, list(re.finditer(r'(?<![a-z_])quest=(\d+)', cell))
    first_zone = re.search(r'(?<![a-z_])zone=\d+', cell)
    zone_first = bool(marks and first_zone and first_zone.start() < marks[0].start())
    for k, m in enumerate(marks):
        if zone_first:
            zs = re.findall(r'(?<![a-z_])zone=(\d+)', cell[marks[k - 1].end() if k else 0:m.start()])
            z = zs[-1] if zs else None
        else:
            z = re.search(r'(?<![a-z_])zone=(\d+)', cell[m.end():marks[k + 1].start() if k + 1 < len(marks) else len(cell)])
            z = z.group(1) if z else None
        if z: out.setdefault(int(m.group(1)), int(z))
    return out


def parse_source(cell):
    raw = cell
    text = strip(cell).lower()
    zones = ids('zone', cell)
    npcs = ids('npc', cell)
    quests = ids('quest', cell)
    src = {'k': 'other'}
    cost = None
    m = re.search(r'currency=%d,(\d+)' % REALS_CURRENCY, cell) or re.search(r'items=%d,(\d+)' % REALS_ITEM, cell) \
        or re.search(r'(\d+)x?\s*\[currency=%d' % REALS_CURRENCY, cell)
    if m: cost = int(m.group(1))
    factions = ids('faction', cell)
    if re.search(r't(?:ier)?\s*0\.5', text) or 'guide=35390' in cell:
        src = {'k': 't05'}
    elif REALS_NPC in npcs or cost is not None or 'reals' in text:
        src = {'k': 'reals'}
        if cost: src['cost'] = cost
    elif 'darkmoon' in text:
        src = {'k': 'dmf'}
    elif 'pvp' in text or any(f in PVP_FACTIONS for f in factions) or re.search(r'\brank \d+\b', text) or PVP_WORDS.search(text) or 'currency=1792' in cell \
            or set(npcs) & PVP_NPCS or (set(zones) & BG_ZONES and not quests and 'quest' not in text):
        src = {'k': 'pvp'}
    elif ids('spell', cell) or ids('skill', cell) or any(p.lower() in text for p in PROFESSIONS) or 'crafted' in text or 'enchanters' in text:
        prof = next((PROFESSION_SKILL[s] for s in ids('skill', cell) if s in PROFESSION_SKILL), None) \
            or next((p for p in PROFESSIONS if p.lower() in text), None) or ('Enchanting' if 'enchanters' in text else None)
        src = {'k': 'craft'}
        if prof: src['prof'] = prof
    elif re.search(r'world\s*(drop|boe)|\bboe\b|bind on equip|random world|black market|^drop$', text):
        src = {'k': 'boe'}
    elif factions and not npcs[:1]:
        src = {'k': 'rep', 'faction': factions[0]}
    elif npcs and (re.search(r'\bvendor\b|sold by|\[money', cell, flags=re.I) or factions):
        src = {'k': 'vendor', 'npc': npcs[0]}
        if factions: src['faction'] = factions[0]
    elif npcs:
        src = {'k': 'boss', 'npc': npcs[0]}
        if len(npcs) > 1: src['alt'] = npcs[1:3]
    elif quests:
        src = {'k': 'quest', 'quest': quests[0]}
        if len(quests) > 1: src['alt'] = quests[1:3]
        # one quest per faction (Bloodseeker: "Hero of the Stormpike", "Hero of the Frostwolf"), whichever the guide names
        # first: fq gives each side its own, so the site shows a Horde character the Horde quest
        fq = {}
        for q in quests[:3]:
            if QUEST_SIDE.get(q) in (1, 2): fq.setdefault('A' if QUEST_SIDE[q] == 1 else 'H', q)
        if len(fq) == 2:
            src['fq'] = fq
            qz = quest_zones(cell)  # and each side's zone: Darkmantle's quests are in Ironforge and Orgrimmar
            fz = {f: qz[q] for f, q in fq.items() if q in qz}
            if len(fz) == 2 and fz['A'] != fz['H']: src['fz'] = fz
    elif 'tribute' in text:
        src = {'k': 'boss', 'npc': 11501, 'note': 'Tribute run'}
    elif re.search(r'zone drop|trash', text) and (zones or zone_by_name(text)):
        src = {'k': 'trash'}
    elif re.search(r'boss', text) and (zones or zone_by_name(text)):
        src = {'k': 'zone', 'note': strip(re.sub(r'\[zone=\d+\]', '', cell))[:40]}
    elif ids('object', cell):
        src = {'k': 'object', 'object': ids('object', cell)[0]}
    elif re.search(r'coffer|safe|heirloom|chest|cache', text) and (zones or zone_by_name(text)):
        src = {'k': 'object', 'note': strip(re.sub(r'\(.*?\)', '', strip(cell)))[:40]}
    elif re.search(r'vendor', text):
        src = {'k': 'vendor'}
    elif zones and not strip(re.sub(r'\[zone=\d+\]', '', cell)):
        src = {'k': 'trash'}
    elif 'quest' in text:
        src = {'k': 'quest'}
    elif ids('item', cell):
        src = {'k': 'container', 'item': ids('item', cell)[0]}
    else:
        note = strip(cell)
        if note and note != '-': src['note'] = note[:60]
    if zones: src['zone'] = zones[0]
    elif src['k'] in ('trash', 'zone', 'object', 'boss') and zone_by_name(text): src['zone'] = zone_by_name(text)
    fac = faction_of(raw)
    if fac and src['k'] in ('quest', 'vendor', 'rep', 'boss'): src['fac'] = fac
    return src


def zone_by_name(text):
    return next((z for name, z in ZONE_NAMES if name in text), None)


def old_js(name, const):
    """The lists as they are now (gear.js, meta.js), for a guide that can't be read this time, or {} without them."""
    try:
        text = open(os.path.join(ROOT, name), encoding='utf-8').read()
        start = text.index('const %s = ' % const) + len('const %s = ' % const)
        return json.loads(text[start:text.rindex(';')])
    except (OSError, ValueError):
        return {}


def raid_loot():
    """The raids' loot in loot.js (tools/build-loot.py, softres.it), or {} without it."""
    try:
        text = open(os.path.join(ROOT, 'loot.js'), encoding='utf-8').read()
        return json.loads(text[text.index('{'):text.rindex('}') + 1])
    except (OSError, ValueError):
        return {}


def raid_bosses():
    """Boss name -> raid zone, from the raids' loot in loot.js, or {} without it."""
    loot = raid_loot()
    zones = {r.get('key'): r.get('zone') for r in loot.get('raids', [])}
    return {it['b'].lower(): zones[it['r']] for it in loot.get('items', []) if it.get('b') and zones.get(it.get('r'))}


def npc_zone(id_, d, bosses):
    """An NPC's zone: its map on Wowhead, else NPC_ZONE, else the raid whose loot names it as a boss. Wowhead has no
    map for some raid bosses (Onyxia, Hyjal Summit's): without this their drops would show as open world and count as
    pre-raid gear. The tooltip's title line counts too: Valdrus Blackthorne is "The Wild King" in the raid's loot."""
    z = (d.get('map') or {}).get('zone') or NPC_ZONE.get(id_)
    if z:
        return z
    names = [d.get('name') or ''] + re.findall(r'<tr><td>([^<]+)</td></tr>', d.get('tooltip') or '')
    return next((bosses[n.strip().lower()] for n in names if n.strip().lower() in bosses), 0)


def npc_kind(id_, d):
    """What a guide's bare NPC link is when it isn't a boss, from the NPC's tooltip (its title and faction lines):
    't05' (the Tier 0.5 quests), 'pvp' (a battleground quartermaster such as the Silverwing Supply Officer), 'vendor'
    (another quartermaster or vendor), or None for a boss or rare."""
    if id_ in T05_NPCS:
        return 't05'
    text = ' '.join(re.findall(r'<td>([^<]+)</td>', d.get('tooltip') or '')).lower()  # not the name, which is in <b>
    if VENDOR_TITLE.search(text):
        return 'pvp' if PVP_WORDS.search(text) else 'vendor'
    return None


def rank_side(name):
    return 'H' if HORDE_RANK.search(name or '') else 'A' if ALLIANCE_RANK.search(name or '') else None


def item_sides():
    """Who can wear an item: {id: 'A', 'H' or '' (anyone)}, and the other side's same item: {id: id}, from WoWSims' item
    database: its faction limit, a PvP rank, or who sells it. An item it doesn't settle is left out: one from a quest (its
    side there may be Classic's: Forever gave class quests to more races) and one without a source. The answer is
    kept with the tooltips: what the database no longer says stays as it was, and all of it does when the database can't be
    read or suddenly contradicts it, as an item doesn't change sides."""
    last, path = os.path.join(CACHE, 'tt', 'sides.json'), os.path.join(CACHE, 'loot', 'wowsims-db.json')
    *was, since = json.load(open(last, encoding='utf-8')) if os.path.exists(last) else [None]
    was = [{int(i): v for i, v in x.items()} for x in was]
    def keep(side, twin, since):
        os.makedirs(os.path.dirname(last), exist_ok=True)
        with open(last + '.new', 'w', encoding='utf-8') as out: json.dump([side, twin, since], out)
        os.replace(last + '.new', last)
    AH = {1: 'A', 2: 'H'}
    try:
        side, alike = {}, {}
        for d in json.loads(fetch(WOWSIMS_DB, path))['items']:
            src = [(k, v) for x in d.get('sources') or [] for k, v in x.items()]
            kinds = {k for k, _ in src}
            f = AH.get(d.get('factionRestriction'))
            if not f and 'pvp' in kinds and not d.get('randomSuffixOptions'):  # not the green "Warlord's Axe"
                f = rank_side(d['name']) or rank_side(d.get('setName'))
            if not f and kinds - {'pvp'} and 'quest' not in kinds:
                who = {AH.get(v.get('faction'), '' if v.get('npcId') == REALS_NPC else '?') if k == 'soldBy' else AH.get(v.get('factionId'), '') if k == 'rep' else ''
                       for k, v in src if k != 'pvp'}
                f = who.pop() if len(who) == 1 else '' if who >= {'A', 'H'} or '' in who else '?'
            if f in ('A', 'H', ''): side[d['id']] = f
            o = (d.get('scalingOptions') or {}).get('0') or {}
            what = [o.get(k) for k in ('stats', 'weaponDamageMin', 'weaponDamageMax')] + [sorted(re.sub(r' \(\d+\)$', '', e.get('buffName') or '') for e in d.get('itemEffects') or [])]
            if f in ('A', 'H') and any(what):  # the same stats, effects, slot, kind, quality and level
                what += [o.get('ilvl')] + [d.get(k) for k in ('type', 'armorType', 'weaponType', 'handType', 'rangedWeaponType', 'weaponSpeed', 'quality', 'classAllowlist')]
                alike.setdefault(json.dumps(what, sort_keys=True), {'A': [], 'H': []})[f].append(d['id'])
        twin = {i: j for g in alike.values() if len(g['A']) == len(g['H']) == 1 for i, j in (g['A'] + g['H'], g['H'] + g['A'])}
        if min(list(side.values()).count(f) for f in 'AH') < 200 or len(twin) < 200: raise ValueError('hardly any item has a side')
        if was:
            moved = sum(new.get(i, x) != x for old, new in zip(was, (side, twin)) for i, x in old.items())
            if moved * 20 > sum(map(bool, was[0].values())): raise ValueError('it says something else now for %d items' % moved)
            side = {**was[0], **side}
            twin = {**{i: j for i, j in was[1].items() if i not in twin and j not in twin and {side[i], side[j]} == {'A', 'H'}}, **twin}
        keep(side, twin, None)
    except Exception as e:  # as it was last time
        if os.path.exists(path): os.remove(path)
        why = str(e) or type(e).__name__
        if not was: raise RuntimeError('WoWSims\' item database can\'t be used, and there\'s no earlier answer, so the lists stay as they are: ' + why)
        side, twin = was
        since = since or time.strftime('%Y-%m-%d', time.gmtime())
        keep(side, twin, since)
        print('~ WoWSims: held back since %s: %s' % (since, why), file=sys.stderr)
    return side, twin


def item_faction(name, tooltip):
    """The side of an item WoWSims doesn't know: from its tooltip and its name."""
    fids = {int(x) for x in re.findall(r'faction=(\d+)', tooltip or '')}
    if fids & HORDE_FACTIONS and not fids & ALLIANCE_FACTIONS: return 'H'
    if fids & ALLIANCE_FACTIONS and not fids & HORDE_FACTIONS: return 'A'
    races =re.search(r'Races:([^<]+)', tooltip or '')
    if races:
        r = races.group(1).lower()
        if re.search(r'orc|undead|tauren|troll', r) and not re.search(r'human|dwarf|night elf|gnome', r): return 'H'
        if re.search(r'human|dwarf|night elf|gnome', r) and not re.search(r'orc|undead|tauren|troll', r): return 'A'
    if 'Binds when equipped' in (tooltip or ''): return None  # anyone can trade for it ("The Lion Horn of Stormwind")
    n = (name or '').lower()
    if n.startswith('premier '): return rank_side(name)
    if HORDE_WORDS.search(n) and not ALLIANCE_WORDS.search(n): return 'H'
    if ALLIANCE_WORDS.search(n) and not HORDE_WORDS.search(n): return 'A'
    return None


WEAPON_SLOTS = ('mainhand', 'offhand', 'twohand', 'ranged')


def sub_section(base, label):
    """An h4 inside a weapon section can name the slot of the tables under it
    (Survival Hunter: "Weapons" holds "One-Handed Weapons", "Offhands" and "Two-Handed Weapons")."""
    s = label.lower()
    if section_slot(base) not in WEAPON_SLOTS or section_slot(label) not in WEAPON_SLOTS:
        return base
    if re.search(r'main[ -]?hand', s) and 'off' in s:  # one table for both hands: the item decides
        return base
    return label


def tag_tabs(md):
    """Mark each [table] inside a [tab name="X"] with tab="X" (Survival Hunter: "Full Melee" / "Melee Weaving" builds)."""
    def one(m):
        return re.sub(r'\[table\b', '[table tab="%s"' % m.group(1).replace('"', ''), m.group(0))
    return re.sub(r'\[tab name="([^"]*)"\].*?\[/tab\]', one, md, flags=re.S)


COLUMNS = (('rank', r'rank|rating|grade|tier\b|priority'), ('item', r'item|name|gear'), ('source', r'source|location|where|drop|obtain'))


def columns(rows):
    """A ranking table's columns by what they are, 'rank', 'item', 'source' or its own header, or None for another kind of
    table. The Item column is the one with the item links, and Rank the one before it, when the headers don't say."""
    head = [strip(c).lower() for c in rows[0]]
    out = list(head)
    for name, words in COLUMNS:
        at = head.index(name) if name in head else next((n for n, h in enumerate(head) if re.search(words, h) and out[n] == h), None)
        if at is not None: out[at] = name
    if 'slot' in head: return None  # a gear set
    if 'rank' in out and 'item' not in out:
        links = [sum('[item=' in (r[n] if n < len(r) else '') for r in rows[1:]) for n in range(len(head))]
        if max(links) * 2 >= len(rows) - 1 > 0 and out[links.index(max(links))] != 'rank': out[links.index(max(links))] = 'item'
    if 'item' in out and 'rank' not in out and out.index('item') > 0:
        first = [strip(r[0]) for r in rows[1:] if r]
        if first and sum(norm_rank(x) is not None for x in first) * 2 >= len(first): out[0] = 'rank'
    return out if 'rank' in out and 'item' in out else None


def tables(md):
    """Yield (section, enchant_ids, head, rows, tab, base) for every ranked table under an h3
    (or a slot-naming h4 in a weapon section). tab: the guide tab it sits in; base: its h3."""
    md = tag_tabs(md)
    parts = re.split(r'(\[h[234][^\]]*\].*?\[/h[234]\])', md, flags=re.S)
    base = section = None
    ench = []
    for part in parts:
        h = re.match(r'\[h([234])(?:[^\]]*?toc="([^"]*)")?[^\]]*\](.*?)\[/h[234]\]', part, flags=re.S)
        if h:
            if h.group(1) == '4':
                if base: section = sub_section(base, strip(h.group(3)))
            else:
                base = section = None if h.group(1) == '2' else (h.group(2) or strip(h.group(3)))
                ench = []
            continue
        section, base = section or '', base or ''
        for q in re.findall(r'\[quote[^\]]*\](.*?)\[/quote\]', part, flags=re.S):
            if 'enchant' in q.lower():
                ench += [('item', i) for i in ids('item', q)] + [('spell', i) for i in ids('spell', q)]
        for attrs, tb in find_tables(part):
            tab = re.search(r'tab="([^"]*)"', attrs)
            rows = table_rows(tb, with_attrs=True)
            if not rows: continue
            head = columns(rows)
            if not head: continue
            yield section, ench, head, rows[1:], (tab.group(1) if tab else None), base
            ench = []


def section_slot(section):
    s = section.lower()
    if 'off' in s or 'shield' in s: return 'offhand'
    if re.search(r'\b(1h|2h|weapons?|main[ -]?hand|dagger|wand|ranged|idols?|librams?|relics?|totems?)\b', s):
        if '2h' in s or 'two' in s: return 'twohand'
        if re.search(r'wand|ranged|idol|libram|relic|totem', s): return 'ranged'
        return 'mainhand'
    for k, v in ARMOR_SECTIONS.items():
        if k in s: return v
    if '2h' in s or 'two' in s: return 'twohand'
    if 'wand' in s or 'ranged' in s or 'idol' in s or 'libram' in s or 'relic' in s or 'totem' in s: return 'ranged'
    if '1h' in s or 'weapon' in s or 'main' in s: return 'mainhand'
    return None


def tooltip_slot(tt):
    m = re.search(r'<table width="100%"><tr><td>([^<]+)</td>(?:<th>(?:<!--[^>]*-->)?(?:<span[^>]*>)?([^<]*))?', tt or '')
    if not m: return None, ''
    return TOOLTIP_SLOT.get(m.group(1).strip()), (m.group(2) or '').strip()


asked, failed = set(), set()  # (kind, id): the tooltips asked for, and those Wowhead didn't answer for this time


def tooltip(kind, id_):
    """An item's, NPC's, zone's… Wowhead tooltip, or {} without one. Only a real answer stays in the cache: one that's missing
    (no page yet) or broken is asked for again on the next run."""
    path = os.path.join(CACHE, 'tt', kind, '%d.json' % id_)
    asked.add((kind, id_))
    try:
        d = json.loads(fetch('https://nether.wowhead.com/forever/tooltip/%s/%d' % (kind, id_), path))
        if isinstance(d, dict) and d.get('name'): return d
        if d is not None: failed.add((kind, id_))
    except (RuntimeError, ValueError):
        failed.add((kind, id_))
    if os.path.exists(path): os.remove(path)
    return {}


def fetch_all(kind, id_set):
    with cf.ThreadPoolExecutor(6) as ex:
        return dict(zip(sorted(id_set), ex.map(lambda i: tooltip(kind, i), sorted(id_set))))


def main():
    specs, item_ids, npc_ids, zone_ids, quest_ids, ench_ids = {}, set(), set(), set(), set(), {'item': set(), 'spell': set()}
    raw = {}
    # Items a guide shows as a Horde/Alliance pair ("[horde] item A / [alliance] item B") are faction-only in every guide.
    # (Tooltip text such as "Requires Stormpike Guard" is not enough: many Alterac Valley rewards are sold to both sides.)
    pair_fac = {}
    held = {}  # a guide that couldn't be read: why
    side_of, twin = item_sides()
    old_specs, old_meta = old_js('gear.js', 'SPECS'), old_js('meta.js', 'META')
    def read_guide(key):
        md, updated = guide_markup(key)
        rows_out, enchants = [], {}
        for tbl, (section, ench, head, rows, tab, base) in enumerate(tables(md)):
            sslot = section_slot(section)
            if ench and sslot:
                enchants.setdefault(sslot, ench)
            ri, ii, si = head.index('rank'), head.index('item'), (head.index('source') if 'source' in head else None)
            last = None  # the rank of the row above
            for n, r in enumerate(rows):
                if len(r) <= max(ri, ii): continue
                # the rank is the grade, without the [small] tags: "Great [small]Pre-raid BiS[/small]" is Great
                lead = r[ri].split('[small]')[0]
                rank = norm_rank(lead) if strip(lead) else norm_rank(r[ri])
                # A rank word the build doesn't know, or none: the table is best first, so it ranks as the row above it (Great
                # at most), else as the first row below with a grade. A row is never left out.
                word, unread = '', not rank
                if unread:
                    grades = [norm_rank(x[ri].split('[small]')[0]) for x in rows if len(x) > ri]
                    rank = last or next((g for g in grades[n:] if g), None) or 'Option'
                    if rank == 'BiS': rank = 'Great'
                    word = strip(r[ri])[:40] if re.search(r'[aeiou]', strip(r[ri]), re.I) else ''
                    print('%% %s: rank %r read as %s, from its place in the table (%s)' % (key, strip(r[ri])[:40], rank, section), file=sys.stderr)
                last = rank
                grade = RANK_VALUE[rank]
                pre_note = PRE_NOTE.search(strip(lead))  # "Amazing (Pre-BiS)": the pre-raid list's rank (see PRE_NOTE)
                # a tag calls it the guide's pre-raid BiS (a budget pick's "Budget Pre-Raid BiS" doesn't)
                mark = bool(PRE_MARK.search(strip(r[ri]))) and not re.match(r'budget\b', strip(lead), re.I) and not (pre_note and pre_note.group(1))
                pre_only = ('budget' if re.match(r'budget\b', strip(lead), re.I) else 'pre') if PRE_ONLY.fullmatch(re.sub(r'\s*\(.*$', '', strip(lead))) else ''
                pre_mark = mark or bool(PRE_ONLY.match(strip(lead)) and not re.match(r'budget\b', strip(lead), re.I)) or bool(pre_note and not pre_note.group(1))
                has_src = si is not None and si < len(r)
                src = parse_source(r[si]) if has_src else {'k': 'other'}
                rfac = faction_of(r[ri])
                cell = split_items(r[ii])
                # an item cell and a source cell listed the same way, " and " apart, give each item its own source: Balance
                # Druid's "[item=272438] and [item=278304]" from "[npc=227853] in [zone=33] and [npc=249787] in [zone=16597]"
                # (Weakness Analyzer from Stranglethorn, Prism of Duality from a raid), and "[item=12543] (Alliance) or
                # [item=12545] (Horde), and [item=22339]" from "[quest=4363] or [quest=4004], and [npc=16042] in [zone=1583]"
                srcs = [src] * len(cell)
                if has_src and len(cell) > 1:
                    sparts, iparts = (re.split(r',?\s+and\s+', x.strip()) for x in (r[si], r[ii]))
                    part = {int(i): k for k, p in enumerate(iparts) for i in re.findall(r'\[item=(\d+)', p)}
                    if 1 < len(sparts) == len(iparts):
                        srcs = [parse_source(sparts[part[iid]]) if iid in part else src for iid, _ in cell]
                    # as many items as quests, in the same order: item k comes from quest k. Shadow Priest's "[item=270225]
                    # [item=270276]" from "[quest=7862] [quest=2994]": Jewel of the Guard Captain from the Horde's Job
                    # Opening, Cleansed Vilebranch Icon from the Alliance's Saving Sharpbeak (not a quest pair for both);
                    # Songstone of Ironforge and Eye of Orgrimmar, from "The Princess's Surprise" and "The Princess Saved?"
                    for ip, sp_ in (zip(iparts, sparts) if 1 < len(sparts) == len(iparts) else [(r[ii], r[si])]):
                        gi, qs = [i for i, _ in split_items(ip)], list(dict.fromkeys(ids('quest', sp_)))
                        if len(gi) < 2 or len(qs) != len(gi) or (len(qs) == 2 and mirrored(*qs)): continue  # one quest's choices
                        # the factions the build knows must agree: all reversed, two items swap; mixed, it's left alone
                        ifac = dict(split_items(ip))
                        side = lambda q: {1: 'A', 2: 'H'}.get(QUEST_SIDE.get(q))
                        agree = [(ifac.get(i) or pair_fac.get(i)) == side(q) for i, q in zip(gi, qs) if (ifac.get(i) or pair_fac.get(i)) and side(q)]
                        if agree and not any(agree) and len(qs) == 2: qs = qs[::-1]
                        elif agree and not all(agree): continue
                        qz = quest_zones(sp_)
                        for iid, q in zip(gi, qs):
                            for k, (cid, _) in enumerate(cell):
                                if cid != iid or srcs[k].get('k') != 'quest': continue
                                one = {x: y for x, y in srcs[k].items() if x not in ('alt', 'fq', 'fz')}
                                one['quest'] = q
                                if q in qz: one['zone'] = qz[q]
                                elif len(set(qz.values())) > 1: one.pop('zone', None)  # another quest's zone
                                srcs[k] = one
                if {'H', 'A'} <= {f for _, f in cell}:
                    for iid, ifac in cell:
                        if ifac: pair_fac[iid] = ifac if pair_fac.get(iid, ifac) == ifac else ''  # '' = guides disagree
                for (iid, ifac), isrc in zip(cell, srcs):
                    rows_out.append({'id': iid, 'sec': section, 'sslot': sslot, 'r': rank, 'note': word if unread else rank_note(r[ri]), 'label': (strip(lead) or strip(r[ri]))[:40], 'tab': tab, 'base': base,
                                     'cell': [j for j, _ in cell if j != iid],  # the other items of this cell
                                     'tbl': tbl, 'row': n, 'grade': grade, 'pre_mark': pre_mark, 'pre_only': pre_only, 'cond': only_there(strip(lead) or strip(r[ri])),
                                     'src': isrc, 'fac': ifac or rfac or isrc.get('fac')})
                    item_ids.add(iid)
                for src in srcs:
                    if src.get('npc'): npc_ids.add(src['npc'])
                    if src.get('zone'): zone_ids.add(src['zone'])
                    for a in src.get('alt', []) if src['k'] == 'boss' else []: npc_ids.add(a)
                    if src.get('quest'): quest_ids.add(src['quest'])
                    quest_ids.update(src.get('fq', {}).values())
                    zone_ids.update(src.get('fz', {}).values())
                    if src.get('item'): item_ids.add(src['item'])
        for slot, lst in enchants.items():
            for kind, i in lst: ench_ids[kind].add(i)
        raw[key] = (rows_out, enchants, updated) + gear_sets(md) + (planner_sets(md),)
        for _, its in raw[key][3]: item_ids.update(i for i, *_ in its)
        for _, its in raw[key][5]: item_ids.update(i for i, _ in its)
        print(f'{key:22} rows={len(rows_out):3}', file=sys.stderr)
    row = 0  # guides that failed one after another: Wowhead isn't answering, so stop asking
    for key in GUIDES:
        try:
            if row >= 5: raise NoAnswer('not tried, as Wowhead doesn\'t answer')
            read_guide(key)
            row = 0
        except Exception as e:
            held[key] = str(e) or type(e).__name__
            raw.pop(key, None)
            row = row + 1 if isinstance(e, NoAnswer) else 0

    print(f'items={len(item_ids)} npcs={len(npc_ids)} quests={len(quest_ids)}', file=sys.stderr)
    items = fetch_all('item', item_ids | {twin[i] for i in item_ids if i in twin} | ench_ids['item'] | EXTRA_ITEMS)
    npcs = fetch_all('npc', npc_ids)
    bosses = raid_bosses()
    npc_zones = {i: npc_zone(i, d, bosses) for i, d in npcs.items() if d}
    zone_ids |= {z for z in npc_zones.values() if z}
    npc_kinds = {i: npc_kind(i, d or {}) for i, d in npcs.items()}
    quests = fetch_all('quest', quest_ids)
    zones = fetch_all('zone', zone_ids)
    spells = fetch_all('spell', ench_ids['spell'] | EXTRA_SPELLS)
    real = tooltip('currency', REALS_CURRENCY)

    meta = {'item': {}, 'npc': {}, 'zone': {}, 'quest': {}, 'spell': {},
            'currency': {REALS_CURRENCY: {'n': real.get('name', 'Tarnished Undermine Real'), 'i': re.sub(r'[^a-z0-9_-]', '', (real.get('icon') or 'inv_misc_coin_16').lower())}}}
    def add_items(items):
        for i, d in items.items():
            if not d: continue
            slot, sub = tooltip_slot(d.get('tooltip'))
            tt = d.get('tooltip') or ''
            meta['item'][i] = {'n': d.get('name', ''), 'q': d.get('quality', 1), 'i': re.sub(r'[^a-z0-9_-]', '', (d.get('icon') or 'inv_misc_questionmark').lower()),
                               's': slot or '', 't': sub, 'boe': 1 if 'Binds when equipped' in tt else 0}
            f = side_of[i] if i in side_of else item_faction(d.get('name'), tt)
            if f: meta['item'][i]['f'] = f
    add_items(items)
    def wearer(i, named=None):
        """The one side that can wear an item: WoWSims' answer, else what a guide says (a row's icon, a pair), else the tooltip's."""
        return (side_of[i] or None) if i in side_of else named or pair_fac.get(i) or (meta['item'].get(i) or {}).get('f')
    for i, d in npcs.items():
        if d: meta['npc'][i] = {'n': d.get('name', ''), 'z': npc_zones.get(i, 0)}
    for i, d in zones.items():
        if not d: continue
        tt = d.get('tooltip') or ''
        ty = re.search(r'Type: ([^<]+)', tt)
        lv = re.search(r'Level (\d+)(?:-(\d+))?', tt)
        meta['zone'][i] = {'n': d.get('name', ''), 't': 'Raid' if i in RAID_ZONES else (ty.group(1).strip() if ty else ''),
                           'lv': int((lv.group(2) or lv.group(1))) if lv else 0}
    for i, d in quests.items():
        if d: meta['quest'][i] = {'n': d.get('name', '')}
    for i, d in spells.items():
        if d: meta['spell'][i] = {'n': d.get('name', ''), 'i': re.sub(r'[^a-z0-9_-]', '', (d.get('icon') or '').lower())}

    # what Wowhead didn't answer for this time is as it was last time
    for kind, i in list(asked):
        was = (old_meta.get(kind) or {}).get(str(i))
        if was and kind in meta and i not in meta[kind]:
            meta[kind][i] = was
            failed.discard((kind, i))

    out = {}
    problems = []
    def build_list(key, rows):
        """One ranked list from a guide's rows: an item's best rank across the tabs it's in."""
        best = {}
        tabs_of = {}  # h3 -> its guide tabs, in order
        for row in rows:
            if row['tab']:
                lst = tabs_of.setdefault(row['base'], [])
                if row['tab'] not in lst: lst.append(row['tab'])
        in_tabs = {}  # (id, slot) -> [(rank value, tab, h3)]
        for row in rows:
            m = meta['item'].get(row['id'])
            if not m:
                problems.append(f'{key}: item {row["id"]} not found on Wowhead Forever'); continue
            slot = m['s']
            if slot == 'onehand':
                slot = 'offhand' if row['sslot'] == 'offhand' else 'mainhand'
            if slot in (None, ''):
                slot = row['sslot']
            if not slot:
                problems.append(f'{key}: no slot for {row["id"]} ({row["sec"]})'); continue
            src = dict(row['src'])
            # a guide that only links the NPC: a vendor or the Tier 0.5 quests, not a boss to kill out in the world
            kind = npc_kinds.get(src.get('npc')) if src['k'] == 'boss' else None
            if kind == 'vendor':
                src['k'] = 'vendor'
                src.pop('alt', None)
            elif kind:
                src = {'k': kind, **({'fac': src['fac']} if src.get('fac') else {})}
            if src['k'] in ('boss', 'vendor', 'zone') and not src.get('zone') and src.get('npc'):
                z = meta['npc'].get(src['npc'], {}).get('z')
                if z: src['zone'] = z
            if src['k'] == 'other' and m['boe']:
                src = {'k': 'boe'}
            k = (row['id'], slot)
            if row['tab']: in_tabs.setdefault(k, []).append((RANK_VALUE[row['r']], row['tab'], row['base']))
            entry = {'id': row['id'], 'slot': slot, 'r': row['r'], 'src': src}
            if row['note']: entry['note'] = row['note']
            fac = wearer(row['id'], row['fac'])
            if fac: entry['fac'] = fac
            if k not in best or RANK_VALUE[row['r']] > RANK_VALUE[best[k]['r']]:
                best[k] = entry
        # Guides with build tabs (Survival: Full Melee / Melee Weaving) are merged into one list:
        # an item that is only at its best rank in some tabs says which, unless the guide gave it a note already.
        for k, seen in in_tabs.items():
            e = best.get(k)
            if not e or e.get('note'): continue
            top = max(v for v, _, _ in seen)
            base = seen[0][2]
            tabs = [t for t in tabs_of.get(base, []) if not re.search(r'\bbis\b|raid|general', t, re.I)]  # a build's tab, not a list's
            top_tabs = [t for t in tabs if any(v == top and tt == t for v, tt, _ in seen)]
            if len(tabs) > 1 and top_tabs and len(top_tabs) < len(tabs):
                e['note'] = ' / '.join(top_tabs)
        return list(best.values())

    loot = raid_loot()
    loot_raids = {r.get('key') for r in loot.get('raids', [])}
    loot_drop = {it['id']: it for it in loot.get('items', []) if it.get('id') and it.get('r') in loot_raids}

    def raid_drop(row):
        src = row['src']
        z = src.get('zone') or (meta['npc'].get(src['npc'], {}).get('z') if src.get('npc') else None)
        if meta['zone'].get(z, {}).get('t') == 'Raid': return True
        # The raids' loot (loot.js) has it, and the guide names no other way to get it:
        # - only its tier token or a chest ("[item=279038] Unconfirmed (Raid Drop)": Shadow Priest's Pants of Conviction,
        #   from Barrow Deeps);
        # - a boss Wowhead gives no zone yet (Barrow Deeps' Darlissa), or a second boss in a raid: Enhancement's
        #   "[item=22321]/[item=278304]" from "[npc=9568]/[npc=249787]" gives both trinkets Overlord Wyrmthalak
        #   (Blackrock Spire), though Prism of Duality is Anara Chillwind's (Hyjal Summit);
        # - trash the raid's loot also calls trash (Frost Giant Belt, "Hyjal Trash" in Mount Hyjal);
        # - a quest the raid's loot lists under its boss: Onyxia Tooth Pendant is the Head of Onyxia's reward.
        # A vendor, craft or world drop (Valiant's Waistguard is also sold for Reals; Dream's Divide is a BoE) is another
        # way to get it, and so is a boss the guide places in a zone with no second boss in a raid.
        drop = loot_drop.get(row['id'])
        if not drop: return False
        k = src.get('k')
        in_raid = lambda npc: meta['zone'].get((meta['npc'].get(npc) or {}).get('z'), {}).get('t') == 'Raid'
        return (k in ('container', 'object', 'other', 'quest') or (k in ('boss', 'zone') and not z)
                or (k == 'boss' and any(in_raid(a) for a in src.get('alt', [])))
                or (k == 'trash' and (drop.get('b') or '').lower() == 'trash'))

    # ---- the lists ----
    # What a guide calls BiS is its own gear sets (gear planners, or Slot / Name / Source tables), which every guide has:
    # data, not prose. Until December 2026 the build worked BiS out from the ranking tables' wording, which the authors
    # change every few days: Fury's pre-raid list had 4 of the guide's 17 BiS items, and Arcane's raid list 7 BiS trinkets.
    # So: a list's BiS is what the guide's set wears, one per slot (two rings and trinkets), and the ranking tables only
    # grade the alternatives, Great at most.
    PRE_TAB = re.compile(r'pre[- ]?(?:raid|bis)\b', re.I)  # a pre-raid tab's or set's name
    votes = {}  # item -> [rows that say raid, rows that name another way, rows that name something]: the guides settle it together
    known = {}  # item -> a source some guide names for it
    def vote(i, src):
        v = votes.setdefault(i, [0, 0, 0])
        no_zone = not (src.get('zone') or (meta['npc'].get(src.get('npc')) or {}).get('z'))
        if raid_drop({'id': i, 'src': src}): v[0] += 1
        elif src['k'] == 'other': return
        elif src['k'] in ('boss', 'zone') and no_zone: pass  # a new raid's boss, as likely as not: no place for a pre-raid list
        elif src['k'] == 'container' or (src['k'] == 'object' and no_zone): v[2] += 1
        else: v[1] += 1
        if src['k'] != 'container': known.setdefault(i, src)
    for key in GUIDES:
        if key in raw:
            for r in raw[key][0]: vote(r['id'], r['src'])
            continue
        # a guide that can't be read this time still has its say, so the other guides' lists stay as they were
        spec = old_specs.get(key) or {'items': []}
        for lst in [spec['items']] + [r['items'] for r in (spec.get('raids') or {}).values()]:
            for it in lst: vote(it['id'], it['src'])

    def placed(i): return i in loot_drop or any(votes.get(i, ()))
    def is_raid(i):
        yes, no, _ = votes.get(i, (0, 0, 0))
        return yes > no or (i in loot_drop and not no)

    def set_kinds(key):
        """The guide's sets, raid and pre-raid: [(name, [(item, slot, source cell)])] each, the main one first. A set with
        three or more raid drops (or items no guide can place: a new phase's) is raid gear, whatever it's called ("Balanced",
        "Active BiS", "Full Melee"): the guides' raid sets have 6 to 16, their pre-raid ones 0 or 1. A set shown twice, as a
        table and a planner, counts once: the one the ranking tables agree with more."""
        rows, _, _, sets, _, planners = raw[key]
        top = {r['id'] for r in rows if r['grade'] == 5 and not r['cond']}
        whole = lambda x: len(x[1]) >= 10  # not a part of a set, or one the build couldn't read
        agrees = lambda its: sum(i in top for i, *_ in its)
        found = list(filter(whole, ((n, [(i, s, src) for i, src, s in its]) for n, its in sets)))
        tables_ = len(found)
        for n, its in filter(whole, ((n, [(i, s, None) for i, s in its]) for n, its in planners)):
            mine = {i for i, *_ in its}
            twin = next((x for x in range(tables_) if found[x][0].lower() == n.lower() and len(mine & {i for i, *_ in found[x][1]}) * 2 >= len(mine)), None)
            if twin is None: found.append((n, its))
            else:  # the copy that lost still is the guide's set: its other items come first for a slot the set can't fill
                if agrees(its) > agrees(found[twin][1]): found[twin], its = (n, its), found[twin][1]
                if mine != {i for i, *_ in found[twin][1]} or mine != {i for i, *_ in its}: found.append((found[twin][0], its))
        kinds = {'raid': [], 'pre': []}
        for n, its in found:
            named_pre = PRE_TAB.search(n)  # then an item no table lists is just that, not a new phase's
            kinds['raid' if sum(is_raid(i) or not (placed(i) or named_pre) for i, *_ in its) >= 3 else 'pre'].append((n, its))
        return kinds
    kinds_of = {key: set_kinds(key) for key in raw}

    # What the sets say about where gear belongs: a reputation whose rewards only raid sets wear (The Watchers, from Barrow
    # Deeps) is raid gear, and so is an item from a boss without a zone that only raid sets wear.
    worn = {kind: [i for k in kinds_of.values() for _, its in k[kind] for i in {i for i, *_ in its}] for kind in ('raid', 'pre')}
    in_raid_sets, in_pre_sets = set(worn['raid']), set(worn['pre'])
    faction_items = {}
    for rows, *_ in raw.values():
        for r in rows:
            if r['src'].get('k') == 'rep' and r['src'].get('faction'): faction_items.setdefault(r['src']['faction'], set()).add(r['id'])
    wearers = lambda its: sum(any(its & {i for i, *_ in s} for _, s in k['raid']) for k in kinds_of.values())  # guides
    raid_rep = {i for its in faction_items.values() if not its & in_pre_sets and wearers(its) >= 3 for i in its}
    def raid_only(i):
        """Not gear for a pre-raid list: a raid drop, a raid's reputation, or something no guide can place yet (a new phase's)."""
        if is_raid(i) or i in raid_rep or not placed(i): return True
        return not votes.get(i, (0, 1, 0))[1] and i in in_raid_sets and i not in in_pre_sets

    SINGLE = ('head', 'neck', 'shoulder', 'back', 'chest', 'wrist', 'hands', 'waist', 'legs', 'feet', 'ranged')
    LOWER = {'BiS': 'Great', 'Great': 'Good', 'Good': 'Option', 'Option': 'Pre-raid'}
    RANK_OF = {5: 'BiS', 4: 'Great', 3: 'Good', 2: 'Option', 1.5: 'Pre-raid'}

    def slot_of(i, sslot):
        m = (meta['item'].get(i) or {}).get('s')
        return ('offhand' if sslot == 'offhand' else 'mainhand') if m == 'onehand' else m or sslot

    def graded(rows, kind):
        """The ranking rows with the grades they have on this list ('r'), as copies."""
        rows = [dict(r) for r in rows]
        # a slot's raid tab and pre-raid tab each grade among their own gear: an item's grade comes from this list's tab, and
        # from the other one only if this list's doesn't have it
        sides = {}
        for r in rows:
            if r['tab']: sides.setdefault(r['base'], {}).setdefault(r['tab'], []).append(r)
        for tabs in sides.values():
            drops = {t: len({r['id'] for r in trs if is_raid(r['id'])}) for t, trs in tabs.items()}
            pre = {t for t in tabs if PRE_TAB.search(t) or (not drops[t] and max(drops.values()) >= 2)}
            if not pre or len(pre) == len(tabs): continue
            mine = pre if kind == 'pre' else set(tabs) - pre
            has = {r['id'] for t in mine for r in tabs[t]}
            here = {}
            for t in mine:
                for r in tabs[t]: here[r['id']] = max(here.get(r['id'], 0), RANK_VALUE[r['r']])
            # (a tab without any item this list's tabs have starts at the grade the slot's other pre-raid BiS items have there)
            lows = [max(here[r['id']], 1.5) for t in set(tabs) - mine for r in tabs[t] if r['id'] in has and r['grade'] == 5 and not r['cond']]
            for t in set(tabs) - mine:
                cap = 9 if any(r['id'] in has for r in tabs[t]) else min(lows, default=9)
                for r in tabs[t]:
                    r['drop'] = r['id'] in has
                    if r['drop']: cap = min(cap, max(here[r['id']], 1.5)) if not r['cond'] else cap
                    elif kind == 'raid':
                        if r['r'] == 'BiS': r['note'] = 'Pre-raid BiS: ' + r['note'] if r['note'] else 'Pre-raid BiS'
                        r['r'] = LOWER.get(r['r'], r['r'])
                        if RANK_VALUE[r['r']] > cap: r['r'] = RANK_OF[cap]
        rows = [r for r in rows if not r.get('drop')]
        if kind == 'raid':
            # A row that only says "Pre-BiS" ranks by its place, a grade under the lowest above it, and the rows from there on
            # no higher than what's above it: Holy Priest's tables start again from Great under their "Pre-Raid BiS" row.
            for tbl in dict.fromkeys(r['tbl'] for r in rows):
                low, cap = 5, 9
                for r in [r for r in rows if r['tbl'] == tbl]:
                    if r['cond']: continue
                    if r['pre_only'] and not is_raid(r['id']):
                        r['r'] = LOWER[RANK_OF[low]] if low >= 2 else 'Pre-raid'
                        cap = min(cap, RANK_VALUE[r['r']])
                        r['note'] = 'Budget pre-raid BiS' if r['pre_only'] == 'budget' else r['note'] or 'Pre-raid BiS'
                    else:
                        if RANK_VALUE[r['r']] > cap: r['r'] = RANK_OF[cap]
                        if r['grade'] >= 2: low = min(low, r['grade'])
        return rows

    def make_list(key, kind, sets):
        rows = raw[key][0]
        in_sets = {i for _, its in sets for i, *_ in its}
        if kind == 'pre': rows = [r for r in rows if r['id'] in in_sets or not raid_only(r['id'])]
        # an item a table names for one side only: the other side's own comes right after it, with the same grade
        no_side = lambda t: ', '.join(p for p in re.split(r'\s*[,;·()]\s*', t) if p and not re.search('alliance|horde', p, re.I)) if re.search('alliance|horde', t, re.I) else t
        ours = {}  # this guide's own source for an item
        for r in raw[key][0]:
            if r['src']['k'] not in ('other', 'container'): ours.setdefault(r['id'], r['src'])
        def mirror(r):
            j = twin.get(r['id'])
            return [dict(r, id=j, fac=None, cell=[], note=no_side(r['note']), label=no_side(r['label']),
                         src=dict(ours.get(j) or known.get(j) or {'k': 'pvp' if r['src']['k'] == 'pvp' else 'rep'}))] if meta['item'].get(j) else []
        named = {(r['tbl'], r['id']) for r in rows}
        rows = [x for r in rows for x in [r] + (mirror(r) if (r['tbl'], twin.get(r['id'])) not in named else [])]
        fac = lambda i: wearer(i, next((r['fac'] for r in rows if r['id'] == i and r['fac']), None))
        ids_here = {r['id'] for r in rows}
        # a planner's item named like one the tables list, and no raid drop, is that item (Arms' planner wears the crafted
        # "Shoulders of Glory" where its table picks the raid drop of that name)
        by_name = {(meta['item'].get(r['id']) or {}).get('n'): r['id'] for r in rows}
        same = lambda i: i if i in ids_here or is_raid(i) or twin.get(i) in ids_here else by_name.get((meta['item'].get(i) or {}).get('n') or GUIDE_NAMES.get(i), i)
        # (an item Wowhead has no page for can't be shown: the tables' best takes its slot, below)
        has_page = lambda i: bool(meta['item'].get(same(i)))
        main = [(same(i), s, src) for i, s, src in sets[0][1] if has_page(i)] if sets else []
        others = sets[1:]
        side = lambda n: next((f for f in ('alliance', 'horde') if f in n.lower()), None)
        joined = False
        for n, its in list(others):  # "Raid BiS Alliance" and "Raid BiS Horde": both factions' own set
            if side(sets[0][0]) and side(n) and side(n) != side(sets[0][0]):
                main += [(same(i), s, src) for i, s, src in its if has_page(i) and same(i) not in {i for i, *_ in main}]
                others.remove((n, its))
                joined = True
        best = {(i, slot_of(i, s)) for i, s, _ in main}
        if not joined: best |= {(twin[i], slot_of(twin[i], s)) for i, s, _ in main if meta['item'].get(twin.get(i))}
        mates = {}  # an item -> the other faction's half of its pair, in the same cell
        for r in rows:
            for j in r['cell']:
                if fac(r['id']) and fac(j) and fac(j) != fac(r['id']): mates.setdefault(r['id'], set()).add(j)
        for i in ids_here | {i for i, *_ in main}:
            if i in twin: mates.setdefault(i, set()).add(twin[i])
        variant = {}  # an item of another set (a build, a budget): the first that wears it
        for n, its in others:
            for i, s, _ in its:
                for j in [same(i), *mates.get(same(i), ()), twin.get(same(i))]:
                    if meta['item'].get(j): variant.setdefault((j, slot_of(j, s)), re.sub(r'\s+', ' ', n).strip())
        pre_main = {i for i, *_ in (kinds_of[key]['pre'][0][1] if kinds_of[key]['pre'] else [])}
        pre_main |= {twin[i] for i in pre_main if i in twin}

        def synth(i, s, src):
            pvp = re.search(r'\(Rank \d+\)', (items.get(i) or {}).get('tooltip') or '') or (meta['item'].get(i) or {}).get('n', '').startswith('Premier ')
            return {'id': i, 'sec': '', 'sslot': s, 'r': 'BiS', 'note': '', 'tab': None, 'base': None, 'fac': None, 'cell': [], 'tbl': -1,
                    'row': -1, 'grade': 5, 'cond': False, 'pre_mark': False, 'pre_only': '', 'label': '',
                    'src': parse_source(src) if src else dict(known[i]) if i in known else {'k': 'pvp'} if pvp else {'k': 'other'}}
        in_slot = {(r['id'], slot_of(r['id'], r['sslot'])) for r in rows}
        out_rows = []
        for i, s, src in main:
            for x in [synth(i, s, src)] + mirror(synth(i, s, src)):
                if (x['id'], slot_of(x['id'], s)) not in in_slot: in_slot.add((x['id'], slot_of(x['id'], s))); out_rows.append(x)
        for n, its in others:
            for i, s, src in its:
                for x in [synth(same(i), s, src)] + mirror(synth(same(i), s, src)) if has_page(i) else []:
                    if x['id'] not in ids_here and x['id'] not in {r['id'] for r in out_rows}: out_rows.append(x)
        out_rows += graded(rows, kind)

        # Every slot has its BiS, for both factions: where the set leaves a slot open or wears one faction's item, the
        # tables' best there is it: first the other faction's half of the set's item, then the best graded, then the first
        # listed. Weapons only in the style the set wears: a two-hander never is BiS next to a main hand and off hand set.
        usable = lambda i, f: fac(i) in (None, f)
        cells = {j for i, _ in best for j in mates.get(i, ())}
        arms = {s for _, s in best if s in ('twohand', 'mainhand', 'offhand')}
        if not arms:  # no set of this list's own: as the guide's other one (Holy Paladin has no pre-raid set)
            other = kinds_of[key]['raid' if kind == 'pre' else 'pre']
            arms = {slot_of(i, s) for i, s, _ in other[0][1]} & {'twohand', 'mainhand', 'offhand'} if other else set()
        if not arms:
            tops = [(max((r['grade'] for r in out_rows if slot_of(r['id'], r['sslot']) == s and not r['cond']), default=0), s) for s in ('twohand', 'mainhand')]
            arms = {'twohand'} if tops[0][0] >= tops[1][0] else {'mainhand', 'offhand'}
        copy = {same(i) for n, its in others if n == sets[0][0] for i, *_ in its} if sets else set()
        filled = {}  # a BiS that isn't the set's own -> the factions it's for
        for slot in SINGLE + ('ring', 'trinket') + tuple(sorted(arms)):
            size = 2 if slot in ('ring', 'trinket') else 1
            for f in 'AH':
                have = {i for i, s in best if s == slot and usable(i, f) and f in filled.get((i, s), 'AH')}
                cand = [r for r in out_rows if slot_of(r['id'], r['sslot']) == slot and usable(r['id'], f) and r['id'] not in have and not r['cond'] and meta['item'].get(r['id'])]
                grade = lambda r: RANK_VALUE[r['r']] if kind == 'raid' else 5 if r['pre_mark'] else r['grade']
                own = any(s == slot and not usable(i, f) for i, s in best)  # the set wears the other faction's item here
                cand.sort(key=lambda r: (not (own and fac(r['id']) and r['id'] in cells), r['id'] not in copy,
                                         not (own and fac(r['id']) and grade(r) == 5), -grade(r)))  # stable: table order last
                for r in cand:
                    if len(have) >= size: break
                    if r['id'] not in have: have.add(r['id']); best.add((r['id'], slot)); filled.setdefault((r['id'], slot), set()).add(f)

        only_when = {}  # an item's grade against some enemy or in some place, for its note
        def finish(r, is_best):
            k = (r['id'], slot_of(r['id'], r['sslot']))
            pre_pick = kind == 'raid' and (r['pre_mark'] or r['id'] in pre_main) and not is_raid(r['id'])
            if r['cond']:
                only_when.setdefault(k, '%s %s' % (RANK_OF.get(r['grade'], r['r']), re.sub(r'^pre-raid bis: ', '', r['note'], flags=re.I)))
                if not is_best and k not in variant: r['r'] = 'Great' if pre_pick and r['id'] in pre_main else 'Situational'
                r['note'] = ''
            if is_best:
                r['r'] = 'BiS'
                if re.fullmatch(r'(?:budget\s+)?(?:pre[- ]?raid\s+bis|alternative|raid bis)?', r['note'], re.I): r['note'] = ''
            elif k in variant: r['r'], r['note'] = 'Great', 'Also BiS' if variant[k] == sets[0][0] else 'BiS: ' + variant[k]
            elif r['r'] == 'BiS':
                r['r'] = 'Great'
                if pre_pick: r['note'] = ('Pre-raid BiS: ' + r['note'] if 'bis' not in r['note'].lower() else r['note']) if r['note'] else 'Pre-raid BiS'
                elif re.fullmatch(r'(?:pre[- ]?)?(?:raid )?bis', r['note'] or r['label'], re.I): r['note'] = 'Also BiS'  # this very list's
                elif re.search(r'\w\s+bis\b', r['label'], re.I): r['note'] = r['label']  # "Almost BiS", as the guide says it
                else: r['note'] = 'BiS: ' + r['note'] if r['note'] and 'bis' not in r['note'].lower() else r['note'] or 'Also BiS'
            elif kind == 'raid' and r['id'] in pre_main and not is_raid(r['id']): r['note'] = r['note'] or 'Pre-raid BiS'
            r['note'] = r['note'][:40]
            return r
        key_of = lambda r: (r['id'], slot_of(r['id'], r['sslot']))
        one_side = {k for k, fs in filled.items() if len(fs) == 1 and usable(k[0], 'A') and usable(k[0], 'H')}
        rest = [finish(dict(r), False) for r in out_rows if key_of(r) in one_side]  # its own grade, for the other faction
        lst = build_list(key, [finish(r, key_of(r) in best) for r in out_rows])
        for e in lst:
            if (e['id'], e['slot']) in one_side: e['fac'] = next(iter(filled[(e['id'], e['slot'])]))
        lst += [dict(e, fac='H' if filled[(e['id'], e['slot'])] == {'A'} else 'A') for e in build_list(key, rest)]
        for e in lst:
            when = only_when.get((e['id'], e['slot']))
            if when: e['note'] = (e['note'] + ' · ' + when if e.get('note') else when)[:70]
        return lst

    def missing_bis(lst):
        """The slots without a BiS item, for either faction (a two-hander, or a main hand, is enough)."""
        gone = []
        for f in 'AH':
            has = {i['slot'] for i in lst if i['r'] == 'BiS' and i.get('fac') in (None, f)}
            gone += [s for s in SINGLE + ('ring', 'trinket') if s not in has] + ([] if has & {'twohand', 'mainhand'} else ['weapon'])
        return sorted(set(gone))

    # A guide the build can't make good lists from keeps the lists it had, on its own, until a later run can; the others go
    # on. The days it has been held are kept with the saved tooltips (.cache/tt/held.json), not in gear.js, so a hold changes
    # nothing on the site. guide-report.py says so, and fails the run once one has lasted for days.
    held_file = os.path.join(CACHE, 'tt', 'held.json')
    try: held_since = {k: v for k, v in json.load(open(held_file, encoding='utf-8')).items() if isinstance(v, dict)}
    except (OSError, ValueError): held_since = {}
    today = time.strftime('%Y-%m-%d', time.gmtime())
    days = lambda since: (time.mktime(time.strptime(today, '%Y-%m-%d')) - time.mktime(time.strptime(since, '%Y-%m-%d'))) / 86400

    def build_spec(key):
        rows, enchants, updated, *_ = raw[key]
        cls, label, role, path = GUIDES[key]
        kinds, old = kinds_of[key], old_specs.get(key) or {}
        if not kinds['raid'] and not kinds['pre']: raise ValueError('none of its gear sets can be read')
        if len(rows) < 20: raise ValueError('only %d rows in its ranking tables' % len(rows))
        lost = {r['id'] for r in rows} | {i for k in kinds.values() for _, its in k for i, *_ in its}
        lost = [i for i in lost | {twin[i] for i in lost if i in twin} if ('item', i) in failed]
        for r in rows:
            npc = r['src'].get('npc')
            zone = r['src'].get('zone') or (meta['npc'].get(npc) or {}).get('z')
            lost += [zone] if ('zone', zone) in failed else [npc] if ('npc', npc) in failed else []
        if lost: raise ValueError('Wowhead didn\'t answer for %d of its items or zones' % len(set(lost)))
        spec = {'cls': cls, 'spec': label, 'role': role, 'guide': WH + path, 'updated': updated, 'items': make_list(key, 'pre', kinds['pre']),
                'enchants': {s: [[k, i] for k, i in lst] for s, lst in enchants.items()} or old.get('enchants', {})}
        checked = [('pre-raid', spec['items'], old.get('items', []))]
        if kinds['raid'] or sum(1 for i in {r['id'] for r in rows} if is_raid(i)) >= 3:
            name = kinds['raid'][0][0] if kinds['raid'] else 'Raid'
            # always 'raid': characters remember the key of the list they follow, so it doesn't follow the guide's headings
            spec['raids'] = {'raid': {'name': 'Raid', 'tab': re.sub(r'\s+for\s.*$', '', name), 'items': make_list(key, 'raid', kinds['raid'])}}
            checked.append(('raid', spec['raids']['raid']['items'], next((r['items'] for r in (old.get('raids') or {}).values()), [])))
        elif old.get('raids'): raise ValueError('its raid gear set is gone')
        lost = []  # a list that lost over a quarter of its items: (what's left, why)
        for what, lst, was in checked:
            gone = missing_bis(lst)
            if gone: raise ValueError('its %s list has no BiS for %s' % (what, ', '.join(gone)))
            if what == 'pre-raid': was = [i for i in was if not placed(i['id']) or not raid_only(i['id'])]  # raid gear leaving it is no loss
            if len(lst) * 4 < len(was) * 3: lost.append((len(lst) / len(was), 'its %s list went from %d items to %d' % (what, len(was), len(lst))))
        return spec, min(lost, default=None)

    built = {}
    for key in raw:
        try: built[key] = build_spec(key)
        except Exception as e: held[key] = str(e) or type(e).__name__
    # A list that lost more than half its items: tables the build can't read any more, or a rewrite. A guide that still says
    # so two days later means it. When more than four guides lose a quarter on the same day, it's Wowhead's pages that
    # changed: they're all held, until the pages or the build are right again.
    short = {key: (held_since.get(key) or {}).get('short', today) for key, (_, lost) in built.items() if lost}
    for key, since in short.items():
        left, why = built[key][1]
        if (left < .5 and days(since) < 2) or list(short.values()).count(since) > 4: held[key] = why

    still = {}
    for key in GUIDES:
        try:
            if key in held: raise ValueError(held[key])
            out[key] = built[key][0]
            if key in short: still[key] = {'short': short[key]}  # until the site has the shorter list
            print('%-22s pre-raid %d items, raid %d items' % (key, len(out[key]['items']), sum(len(r['items']) for r in out[key].get('raids', {}).values())), file=sys.stderr)
        except Exception as e:
            if key not in old_specs: raise
            still[key] = {'since': (held_since.get(key) or {}).get('since', today), **({'short': short.get(key) or held_since[key]['short']}
                                                                                                    if key in short or 'short' in (held_since.get(key) or {}) else {})}
            out[key] = old_specs[key]
            print('~ %s: held back since %s: %s' % (key, still[key]['since'], str(e) or type(e).__name__), file=sys.stderr)
    os.makedirs(os.path.dirname(held_file), exist_ok=True)
    json.dump(still, open(held_file, 'w', encoding='utf-8'))
    if held:  # what the kept lists still need
        for kind, was in old_meta.items():
            for i, d in was.items():
                if i.isdigit(): meta.setdefault(kind, {}).setdefault(int(i), d)

    # An item's quest source that names one side of a quest pair another guide names both of for the same item (Arms
    # Warrior's Blackhand's Breadth: only the Alliance's General Drakkisath's Demise; Fury's: it or the Horde's For The
    # Horde!) gets the pair too. Only for that item: a pair's quests may reward each side its own item. A quest with two
    # different pairs for the item is left as it is.
    lists = lambda spec: [spec['items']] + [rl['items'] for rl in (spec.get('raids') or {}).values()]
    # A mirrored pair (one quest for each faction, the same name: Darkmantle Cap's "Saving the Best for Last") is the
    # quest's, so Darkmantle Tunic's, which names only the Alliance's, gets it too.
    pairs, mirror = {}, {}
    for spec in out.values():
        for lst in lists(spec):
            for it in lst:
                s = it['src']
                for q in (s.get('fq') or {}).values():
                    pair = json.dumps({x: s[x] for x in ('fq', 'fz') if x in s}, sort_keys=True)
                    pairs.setdefault((it['id'], q), set()).add(pair)
                    if mirrored(s['fq']['A'], s['fq']['H']): mirror.setdefault(q, set()).add(pair)
    for spec in out.values():
        for lst in lists(spec):
            for it in lst:
                s = it['src']
                p = pairs.get((it['id'], s.get('quest'))) or mirror.get(s.get('quest'), ())
                if s.get('k') == 'quest' and not s.get('fq') and len(p) == 1:
                    it['src'] = dict(s, **json.loads(next(iter(p))))
    named_q = {q for spec in out.values() for lst in lists(spec) for it in lst for q in (it['src'].get('fq') or {}).values()}
    for i, d in fetch_all('quest', named_q - set(meta['quest'])).items():  # each side's name, for the site
        if d: meta['quest'][i] = {'n': d.get('name', '')}

    with open(os.path.join(ROOT, 'gear.js'), 'w') as f:
        f.write('/* Generated by tools/build-gear.py from the Wowhead WoW: Forever BiS guides. Do not edit by hand. */\n')
        f.write('const SPECS = ' + json.dumps(out, separators=(',', ':'), ensure_ascii=False) + ';\n')
    with open(os.path.join(ROOT, 'meta.js'), 'w') as f:
        f.write('/* Generated by tools/build-gear.py: names, icons, slots and zones from Wowhead. */\n')
        f.write('const META = ' + json.dumps(meta, separators=(',', ':'), ensure_ascii=False) + ';\n')
    for p in dict.fromkeys(problems): print('!', p, file=sys.stderr)
    print(f'wrote gear.js ({os.path.getsize(os.path.join(ROOT, "gear.js")) // 1024} KB) and meta.js ({os.path.getsize(os.path.join(ROOT, "meta.js")) // 1024} KB)', file=sys.stderr)


if __name__ == '__main__':
    main()
