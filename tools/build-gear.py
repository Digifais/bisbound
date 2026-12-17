#!/usr/bin/env python3
"""Build gear.js and meta.js from the Wowhead WoW: Forever BiS guides.

Usage:  python3 -I tools/build-gear.py <cache-dir>

Downloads every spec's BiS guide, reads the ranked gear tables from the guide
markup, and looks up each item's real slot, each boss's zone and each zone's
type through Wowhead's tooltip API. A raid boss Wowhead has no map for gets its
raid from the raids' loot in loot.js (tools/build-loot.py). Results are cached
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
RANK_VALUE = {'BiS': 5, 'Great': 4, 'Good': 3, 'Option': 2, 'Pre-raid': 1.5, 'Situational': 1}  # data.js RANKS
PRE_RAID = re.compile(r'pre[- ]?raid', re.I)  # a guide tab or gear set for pre-raid gear
PRE_SET = re.compile(r'pre[- ]?(?:raid|bis)\b', re.I)  # a gear set or planner for pre-raid gear ("Pre-Raid", "Full Melee Pre-BiS")
# The Warlock guides' rank column: a grade (BiS, Great, Good, Optional: within 0.1%, 0.4%, 0.8%, 1.5% of the Raid BiS
# item; "Pre-raid": a pre-raid pick more than 1.5% behind, kept to show what you upgrade from, the 'Pre-raid' rank), then
# [small] tags: "Raid BiS", "Pre-raid Technical" (the best item without raid drops, whatever it takes), "Pre-raid
# Realistic" (the best for the effort), "Pre-raid BiS" (both are this item), or "Behind in the full Raid BiS gear" (BiS
# on its own but not in the Raid BiS gear, so Great). Situational tags such as "BiS vs Demons" or "BiS in Marsh and Swamp
# areas" are notes too: the grade before the tags is the item's rank.
PRE_MARK = re.compile(r'pre[- ]?raid\s+(?:technical|bis)\b', re.I)  # the guide's pre-raid BiS: see main (not on a budget pick)
BEHIND = re.compile(r'\[small\]((?:(?!\[/small\]).)*?\bbehind\b(?:(?!\[/small\]).)*)\[/small\]', re.I | re.S)
SMALL = re.compile(r'\[small\]((?:(?!\[/small\]).)*)\[/small\]', re.I | re.S)
RAID_MARK = re.compile(r'(?<![\w-])(?<!pre )raid\s+bis\b', re.I)  # a "Raid BiS" tag, not "Pre-raid BiS"
# a rank cell that only names the guide's pre-raid BiS: "Pre-BiS", "Budget Pre-BiS" (Balance, Arms), not "BiS / Pre-BiS"
PRE_ONLY = re.compile(r'^(?:budget[\s:/,-]+)?pre[- ]?(?:raid\s+)?bis\b', re.I)
# Arms: a grade and, in brackets, the pre-raid pick it is: "Amazing (Pre-BiS)" Timbermaw Tunic is the guide's pre-raid BiS
# chest, "Good (Budget Pre-BiS)" Savage Gladiator Chain its budget one. On the pre-raid list they rank as a "Pre-BiS"
# and a "Budget Pre-BiS" cell do (BiS, Great); the raid list keeps the grade.
PRE_NOTE = re.compile(r'\(\s*(budget[\s:/,-]+)?pre[- ]?(?:raid\s+)?bis\s*\)', re.I)
# Raids whose Wowhead tooltip says "Type: Zone": Onyxia's Lair, Molten Core, Blackwing Lair, Zul'Gurub, the two Ahn'Qiraj
# raids and Naxxramas.
RAID_ZONES = {2159, 2717, 2677, 1977, 3429, 3428, 3456}


def fetch(url, path, binary=False):
    if os.path.exists(path):
        return open(path, 'rb' if binary else 'r').read()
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
        raise RuntimeError('failed: ' + url)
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


def table_items(md):
    """The items in the Item column of every table with a Rank and an Item column (header cells that contain the words;
    rows whose [tr] has attributes too), whether the build can read their rows or not. For the guide check
    (tools/guide-report.py): an item in these tables that is on none of the lists was skipped by the build (a rank word
    or a header it can't read), not dropped by the guide."""
    found = set()
    for _, tb in find_tables(md):
        rows = table_rows(tb, with_attrs=True)
        head = [strip(c).lower() for c in rows[0]] if rows else []
        col = next((n for n, h in enumerate(head) if 'item' in h), None)
        if col is None or not any('rank' in h for h in head):
            continue
        for r in rows[1:]:
            if len(r) > col:
                found.update(i for i, _ in split_items(r[col]))
    return found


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


def item_faction(name, tooltip):
    fids = {int(x) for x in re.findall(r'faction=(\d+)', tooltip or '')}
    if fids & HORDE_FACTIONS and not fids & ALLIANCE_FACTIONS: return 'H'
    if fids & ALLIANCE_FACTIONS and not fids & HORDE_FACTIONS: return 'A'
    races =re.search(r'Races:([^<]+)', tooltip or '')
    if races:
        r = races.group(1).lower()
        if re.search(r'orc|undead|tauren|troll', r) and not re.search(r'human|dwarf|night elf|gnome', r): return 'H'
        if re.search(r'human|dwarf|night elf|gnome', r) and not re.search(r'orc|undead|tauren|troll', r): return 'A'
    n = (name or '').lower()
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
        if not section:
            continue
        for q in re.findall(r'\[quote[^\]]*\](.*?)\[/quote\]', part, flags=re.S):
            if 'enchant' in q.lower():
                ench += [('item', i) for i in ids('item', q)] + [('spell', i) for i in ids('spell', q)]
        for attrs, tb in find_tables(part):
            tab = re.search(r'tab="([^"]*)"', attrs)
            rows = table_rows(tb)
            if not rows: continue
            head = [strip(c).lower() for c in rows[0]]
            if 'rank' not in head or 'item' not in head:
                continue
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


def tooltip(kind, id_):
    path = os.path.join(CACHE, 'tt', kind, '%d.json' % id_)
    data = fetch('https://nether.wowhead.com/forever/tooltip/%s/%d' % (kind, id_), path)
    try:
        return json.loads(data) or {}
    except ValueError:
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
    tabled, unknown_rank = {}, {}  # a guide's ranked-table items, read or not; rows left out for a rank word the build doesn't know: (word, section, id)
    for key in GUIDES:
        md, updated = guide_markup(key)
        tabled[key] = table_items(md)
        print('= %s %s' % (key, ','.join(map(str, sorted(tabled[key])))), file=sys.stderr)  # for guide-report.py
        rows_out, enchants = [], {}
        for tbl, (section, ench, head, rows, tab, base) in enumerate(tables(md)):
            sslot = section_slot(section)
            if ench and sslot:
                enchants.setdefault(sslot, ench)
            ri, ii, si = head.index('rank'), head.index('item'), (head.index('source') if 'source' in head else None)
            for n, r in enumerate(rows):
                if len(r) <= max(ri, ii): continue
                # the rank is the grade, without the [small] tags: "Great [small]Pre-raid BiS[/small]" is Great
                lead = r[ri].split('[small]')[0]
                rank = norm_rank(lead) if strip(lead) else norm_rank(r[ri])
                if not rank:  # named in the guide check's report (see the end of main)
                    unknown_rank.setdefault(key, []).extend(((strip(lead) or strip(r[ri]))[:40], section, i) for i, _ in split_items(r[ii]))
                    continue
                grade = RANK_VALUE[rank]
                pre_note = PRE_NOTE.search(strip(lead))  # "Amazing (Pre-BiS)": the pre-raid list's rank (see PRE_NOTE)
                # a tag calls it the guide's pre-raid BiS (a budget pick's "Budget Pre-Raid BiS" doesn't)
                mark = bool(PRE_MARK.search(strip(r[ri]))) and not re.match(r'budget\b', strip(lead), re.I) and not (pre_note and pre_note.group(1))
                tags = strip(BEHIND.sub(' ', r[ri]))
                # a rank cell that says the item is in the guide's raid BiS ("Raid BiS", "BiS / Pre-BiS"), or only in its pre-raid BiS
                raid_mark = bool(RAID_MARK.search(tags) or re.match(r'bis\s*/\s*pre', tags, re.I))
                pre_only = bool(PRE_ONLY.match(strip(lead)))
                pre_r = ('Great' if pre_note.group(1) else 'BiS') if pre_note else None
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
                    rows_out.append({'id': iid, 'sec': section, 'sslot': sslot, 'r': rank, 'note': rank_note(r[ri]), 'tab': tab, 'base': base,
                                     'cell': [j for j, _ in cell if j != iid],  # the other items of this cell
                                     'tbl': tbl, 'row': n, 'grade': grade, 'mark': mark, 'raid_mark': raid_mark, 'pre_only': pre_only, 'pre_r': pre_r,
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
        print(f'{key:22} rows={len(rows_out):3}', file=sys.stderr)

    print(f'items={len(item_ids)} npcs={len(npc_ids)} quests={len(quest_ids)}', file=sys.stderr)
    items = fetch_all('item', item_ids | ench_ids['item'] | EXTRA_ITEMS)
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
            f = item_faction(d.get('name'), tt)
            if f: meta['item'][i]['f'] = f
    add_items(items)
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
            fac = row['fac'] or pair_fac.get(row['id']) or m.get('f')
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
            tabs = tabs_of.get(base, [])
            top_tabs = [t for t in tabs if any(v == top and tt == t for v, tt, _ in seen)]
            if len(tabs) > 1 and top_tabs and len(top_tabs) < len(tabs):
                e['note'] = ' / '.join(top_tabs)
        return list(best.values())

    loot = raid_loot()
    loot_ids = {it.get('id') for it in loot.get('items', [])}  # the raids' drops
    loot_raids = {r.get('key') for r in loot.get('raids', []) if r.get('zone')}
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

    checks = []  # for the guide check's report: what in a guide looks like a mistake
    for key, (rows, enchants, updated, sets, named, planners) in raw.items():
        cls, label, role, path = GUIDES[key]
        # An item in one of the guide's pre-raid gear sets but in none of its ranked tables: usually a table row Wowhead's
        # markup lost (a missing [tr] cost Shadow Priest's Spellweaver's Turban on 11 December), so worth a look. (A raid
        # set can be ahead of the tables: a guide that doesn't rank raid drops yet may already show its raid BiS.)
        # (a row left out for its rank word has its own line: see the end of main)
        in_rows, unranked = {r['id'] for r in rows} | {i for *_, i in unknown_rank.get(key, [])}, {}
        for n, its in (x for x in sets if PRE_RAID.search(x[0])):
            for i, *_ in its:
                if i not in in_rows and n not in unranked.setdefault(i, []): unranked[i].append(n)
        for i, ns in unranked.items():
            item = (meta['item'].get(i) or {}).get('n') or 'item %d' % i
            checks.append('%s %s: %s is in the guide\'s gear set%s %s but in none of its ranked tables'
                          % (label, cls.title(), item, 's' if len(ns) > 1 else '', ' and '.join('"%s"' % n for n in ns)))
        out[key] = {'cls': cls, 'spec': label, 'role': role, 'guide': WH + path, 'updated': updated, 'items': [],
                    'enchants': {s: [[k, i] for k, i in lst] for s, lst in enchants.items()}}
        # A guide whose ranked tables have raid drops ranks for raiding (Restoration Druid since Phase 1: Onyxia, Hyjal
        # Summit and the pre-raid pieces in one table per slot). That ranking becomes the raid list, and the pre-raid list
        # is the same tables without the raid gear. Guides without raid drops keep one list, all tabs merged, as before.
        # raid sets name the raid list's phase (its key: 'p1'…) only in a gear-sets block: a key that changes moves everyone
        # on that list back to the pre-raid list (core.js listOf), so a guide's other blocks don't get to change it
        raid_sets = [(n, its) for n, its in sets if not PRE_RAID.search(n)] if named else []
        pre_sets = [(n, its) for n, its in sets if PRE_RAID.search(n)]
        # raid gear: drops in a raid, or comes from somewhere Wowhead doesn't know yet. In a guide that ranks for raiding
        # those are the new Phase items (pre-raid gear is long documented), so they stay off the pre-raid list.
        is_raid = lambda r: raid_drop(r) or r['src']['k'] == 'other'
        # the items the rank column calls the best without raid drops ("Pre-raid Technical", "Pre-raid BiS") are BiS on the
        # pre-raid list, and so is anything their table grades above them that isn't a raid drop: a craft that needs raid
        # materials (the Demonheart pieces), or a world drop the guide rates a little higher. The raid list keeps the grades.
        def pre_best(rows):
            low = {}
            for r in rows:
                if r['mark']: low[r['tbl']] = min(low.get(r['tbl'], 9), r['grade'])
            up = lambda r: dict(r, r=r['pre_r']) if r.get('pre_r') and RANK_VALUE[r['pre_r']] > r['grade'] else r
            return [dict(r, r='BiS') if r['mark'] or r['grade'] > low.get(r['tbl'], 9) else up(r) for r in rows]
        if sum(1 for r in rows if raid_drop(r)) < 3:
            out[key]['items'] = build_list(key, pre_best(rows))
            continue
        # guide tabs around the ranked tables: the ones with raid drops are the raid list, the others pre-raid
        tabs = {r['tab'] for r in rows if r['tab']}
        raid_tabs = {t for t in tabs if not PRE_RAID.search(t) and sum(1 for r in rows if r['tab'] == t and raid_drop(r)) >= 3}
        raid_rows = [r for r in rows if not raid_tabs or not r['tab'] or r['tab'] in raid_tabs]
        pre_rows = [dict(r) for r in pre_best(rows) if not (r['tab'] in raid_tabs or is_raid(r))]  # copies: their ranks change below
        # The raid list ranks for raiding, so the guide's pre-raid picks rank under the raid gear that replaces them:
        # - a slot's pre-raid tab next to its raid tab (Elemental Shaman's "Pre-Raid BiS Head"): one grade lower;
        # - a "Pre-BiS" or "Budget Pre-BiS" cell (Balance Druid, Arms Warrior), and a BiS row that isn't a raid drop listed
        #   under raid drops graded BiS that already fill the slot (Fury Warrior's Lionheart Helm under Thaloruun), unless
        #   a "Raid BiS" tag or the guide's raid gear set keeps it: one grade below the lowest grade listed above it (the
        #   'Pre-raid' rank under Optional). Only rows listed under them: a raid drop whose source cell names no raid zone
        #   (Shadow Priest's "BoE Raid Drop (Hyjal Summit)" Dream's Divide) is listed first, above the raid drops it equals.
        #   A "Pre-BiS" row's table is in order of strength (Balance Druid's guide says so), so the rows listed under it
        #   rank no higher.
        # The guide's raid BiS is its first gear set that isn't for pre-raid gear and holds raid drops: a Slot / Name /
        # Source table, else a gear planner (most guides show their sets only as planners). Its items never rank as
        # pre-raid picks; where the tables grade one lower (Shadow Priest's Key to the Kingdom: "the best option
        # available from raids", Great under a PvP staff), the tables' grade stands. The raid list gets the ones the
        # tables don't list, as BiS: Arms Warrior's guide, "being live-updated for Raid BiS", wears raid gear in its
        # planner where its tables have none so far. Those count as listed first in their slot's tables, so the pre-raid
        # picks there rank under them, except one faction's item (a Grand Marshal's weapon): the other faction keeps its
        # pick. A planner's item that isn't a raid drop, named like one the tables list, is that item (Arms Warrior's
        # planner wears 273946, a crafted "Shoulders of Glory", where its table and text pick the Hyjal Summit drop of
        # that name), and an item that asks for a PvP rank in its tooltip ("Requires Grand Marshal / High Warlord (Rank
        # 14)") comes from PvP. An item Wowhead has no tooltip for is left to build_list, which reports it.
        raid_of = {r['id'] for r in rows if raid_drop(r)} | loot_ids
        raid_name, raid_set = next(((n, its) for n, its in [(n, [(i, s, src) for i, src, s in its]) for n, its in sets]
                                    + [(n, [(i, s, None) for i, s in its]) for n, its in planners]
                                    if not PRE_SET.search(n) and len({i for i, _, _ in its} & raid_of) >= 3), ('', []))
        raid_ids = {i for i, _, _ in raid_set}
        in_tables = {r['id'] for r in rows}
        items.update(fetch_all('item', {i for i, _, _ in raid_set} - set(items)))
        name = lambda i: (items.get(i) or {}).get('name')
        named = {name(r['id']): r['id'] for r in rows if name(r['id'])}
        unlisted = []  # (id, slot, source cell); an item worn twice (a one-hander in both hands, a ring in both ring
        for i, s, src in raid_set:  # slots) is in twice: it fills two slots (build_list keeps one row per slot)
            if i in in_tables: continue
            if name(i) in named and i not in raid_of:
                raid_ids.add(named[name(i)])
            else:
                unlisted.append((i, s, src))
        add_items({i: items.get(i) for i, _, _ in unlisted if i not in meta['item']})
        def set_slot(i, s):  # the table slot (section_slot) an unlisted raid BiS item fills
            m = (meta['item'].get(i) or {}).get('s') or ''
            return ('offhand' if s == 'offhand' else 'mainhand') if m == 'onehand' else m or s
        ahead = {}
        for i, s, _ in unlisted:
            if i in meta['item'] and not (pair_fac.get(i) or meta['item'][i].get('f')):  # the faction build_list gives it
                k = set_slot(i, s)
                ahead[k] = ahead.get(k, 0) + 1
        paired = ({r['base'] for r in rows if r['tab'] and PRE_RAID.search(r['tab'])}
                  & {r['base'] for r in rows if r['tab'] and not PRE_RAID.search(r['tab'])})
        lower = {5: 'Great', 4: 'Good', 3: 'Option', 2: 'Pre-raid'}
        def raid_best(rows):
            out = []
            for tbl in dict.fromkeys(r['tbl'] for r in rows):
                trs = [r for r in rows if r['tbl'] == tbl]
                cells = [[r for r in trs if r['row'] == n] for n in dict.fromkeys(r['row'] for r in trs)]
                size = 2 if trs[0]['sslot'] in ('ring', 'trinket') else 1
                # picks: the raid drops graded BiS listed so far (a Horde/Alliance pair is one), after the raid BiS the
                # tables don't list
                picks, low, top = ahead.get(trs[0]['sslot'], 0), 5, 9
                for c in cells:
                    full = picks >= size
                    raid = [r for r in c if r['grade'] == 5 and is_raid(r)]
                    picks += 1 if {'H', 'A'} <= {r['fac'] for r in raid} else len(raid)
                    for r in (dict(r) for r in c):
                        if r['tab'] and PRE_RAID.search(r['tab']) and r['base'] in paired:
                            if r['r'] == 'BiS': r['note'] = r['note'] or 'Pre-raid BiS'
                            r['r'] = lower.get(RANK_VALUE[r['r']], r['r'])
                        elif r['pre_only'] or (r['grade'] == 5 and full and not is_raid(r) and not r['raid_mark']
                                               and r['id'] not in raid_ids):
                            r['r'] = lower[low]
                            r['note'] = 'Budget pre-raid BiS' if r['note'] == 'Budget' else r['note'] or 'Pre-raid BiS'
                            if r['pre_only']: top = min(top, RANK_VALUE[r['r']])
                        elif RANK_VALUE[r['r']] > top:
                            r['r'] = next(k for k, v in RANK_VALUE.items() if v == top)
                        out.append(r)
                    if c[0]['grade'] >= 2: low = min(low, c[0]['grade'])
            return out
        # the guide's pre-raid sets: the first is the pre-raid BiS; the others ("Low Effort") name the items they use
        if pre_sets:
            best_ids = {i for i, *_ in pre_sets[0][1]}
            # an item only the set names (its row left out: see the end of main) needs its tooltip, like a raid set's
            extra = best_ids - set(meta['item'])
            if extra:
                items.update(fetch_all('item', extra - set(items)))
                add_items({i: items.get(i) for i in extra})
            # a set names one faction's item where the guide's row has both (Eye of Orgrimmar / Songstone of Ironforge)
            fac = lambda r: r['fac'] or pair_fac.get(r['id']) or (meta['item'].get(r['id']) or {}).get('f')
            facs = {r['id']: fac(r) for r in pre_rows}
            best_ids |= {j for r in pre_rows if r['id'] in best_ids and facs[r['id']]
                         for j in r['cell'] if facs.get(j) and facs[j] != facs[r['id']]}
            listed = {r['id'] for r in pre_rows}
            # an item on several rows of a slot's table (a "Good Alternative" and a "Pre-BiS" one): only its best rows
            # become BiS, so the list keeps that row's note and source
            top = {}
            for r in pre_rows:
                if r['id'] in best_ids:
                    k = (r['id'], r['sslot'])
                    top[k] = max(top.get(k, 0), RANK_VALUE[r['r']])
            for r in pre_rows:
                if r['id'] in best_ids and RANK_VALUE[r['r']] == top[(r['id'], r['sslot'])]:
                    r['r'] = 'BiS'
            for i, src, slot in pre_sets[0][1]:
                if i not in listed:
                    listed.add(i)
                    pre_rows.append({'id': i, 'sec': '', 'sslot': slot, 'r': 'BiS', 'note': '', 'tab': None, 'base': None,
                                     'src': parse_source(src), 'fac': None, 'cell': [], 'tbl': None, 'row': None, 'grade': 5, 'mark': False,
                                     'raid_mark': False, 'pre_only': False})
            for n, its in pre_sets[1:]:
                tag = re.sub(r'^\s*pre[- ]?raid\s*', '', n, flags=re.I).strip() or n
                for r in pre_rows:
                    if r['id'] in {i for i, *_ in its} and not r['note'] and r['id'] not in best_ids:
                        r['note'] = tag[:40]
        out[key]['items'] = build_list(key, pre_rows)
        names = sorted(raid_tabs) or [n for n, _ in raid_sets]
        phase = next((m.group(1) for n in names for m in [re.search(r'phase\s*(\d+)', n, re.I)] if m), None)
        lk = 'p' + phase if phase else 'raid'
        raid_list = raid_best(raid_rows)
        for i, s, src in unlisted:
            pvp = re.search(r'\(Rank \d+\)', (items.get(i) or {}).get('tooltip') or '')
            raid_list.append({'id': i, 'sec': '', 'sslot': s, 'r': 'BiS', 'note': '', 'tab': None, 'base': None,
                              'src': parse_source(src) if src else {'k': 'pvp'} if pvp else {'k': 'other'}, 'fac': None, 'cell': [], 'tbl': None,
                              'row': None, 'grade': 5, 'mark': False, 'raid_mark': False, 'pre_only': False})
        # tab: what the guide calls its raid ranking (its raid tabs, else its raid gear set: "Raid BiS", "Tier 1 BiS", a
        # heading up to "for": "Raid Best In Slot Gear [for Holy Paladin in WoW: Forever]"). The phase and the list's key
        # come from the tabs and named sets only, so a character's chosen list keeps its key.
        out[key]['raids'] = {lk: {'name': 'Phase %s raid' % phase if phase else 'Raid',
                                  'tab': ' / '.join(names) or re.sub(r'\s+for\s.*$', '', raid_name),
                                  'items': build_list(key, raid_list)}}
        print(f'{key:22} pre-raid {len(out[key]["items"])} items, {out[key]["raids"][lk]["name"]} {len(out[key]["raids"][lk]["items"])} items', file=sys.stderr)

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

    # Rows the build left out, for the guide check's report: a rank word it doesn't know (Arms Warrior's "Amazing" and four
    # other words dropped 14 items on 16 December, and the pull requests blamed the guides), whether or not the item is on
    # a list from another row; and items in a guide's ranked tables that are on none of its lists for another reason (a
    # row it couldn't read). Items Wowhead has no page for are already named, as problems.
    for key, (rows, *_) in raw.items():
        gcls, glabel = GUIDES[key][:2]
        iname = lambda i: (meta['item'].get(i) or {}).get('n') or GUIDE_NAMES.get(i) or 'item %d' % i
        words = {}
        for w, sec, i in unknown_rank.get(key, []):
            words.setdefault(w, []).append('%s (%s)' % (iname(i), sec) if sec else iname(i))
        if words:
            n = sum(len(v) for v in words.values())
            checks.append('%s %s: %s left out, as the build doesn\'t know %s rank word. %s'
                          % (glabel, gcls.title(), '1 row is' if n == 1 else '%d rows are' % n, 'its' if n == 1 else 'their',
                             '; '.join('"%s": %s' % (w, ', '.join(v)) for w, v in words.items())))
        on_lists = {it['id'] for it in out[key]['items']} | {it['id'] for rl in (out[key].get('raids') or {}).values() for it in rl['items']}
        read, skipped = {r['id'] for r in rows}, {i for *_, i in unknown_rank.get(key, [])}
        missing = sorted(i for i in tabled.get(key, set()) - on_lists - skipped if i not in read or meta['item'].get(i))
        by_why = {}
        for i in missing:
            by_why.setdefault('the build read the row but put it on no list' if i in read else "the build couldn't read the row", []).append(iname(i))
        if missing:
            checks.append('%s %s: %s in the guide\'s ranked tables but on none of its lists. %s'
                          % (glabel, gcls.title(), '1 item is' if len(missing) == 1 else '%d items are' % len(missing),
                             '; '.join('%s%s: %s' % (w[0].upper(), w[1:], ', '.join(ns)) for w, ns in by_why.items())))

    with open(os.path.join(ROOT, 'gear.js'), 'w') as f:
        f.write('/* Generated by tools/build-gear.py from the Wowhead WoW: Forever BiS guides. Do not edit by hand. */\n')
        f.write('const SPECS = ' + json.dumps(out, separators=(',', ':'), ensure_ascii=False) + ';\n')
    with open(os.path.join(ROOT, 'meta.js'), 'w') as f:
        f.write('/* Generated by tools/build-gear.py: names, icons, slots and zones from Wowhead. */\n')
        f.write('const META = ' + json.dumps(meta, separators=(',', ':'), ensure_ascii=False) + ';\n')
    for p in problems: print('!', p, file=sys.stderr)
    for c in checks: print('?', c, file=sys.stderr)
    print(f'wrote gear.js ({os.path.getsize(os.path.join(ROOT, "gear.js")) // 1024} KB) and meta.js ({os.path.getsize(os.path.join(ROOT, "meta.js")) // 1024} KB)', file=sys.stderr)


if __name__ == '__main__':
    main()
