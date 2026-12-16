/* Hand-written data for BiSbound (WoW: Forever).
 * The gear lists per spec are generated into gear.js by tools/build-gear.py from the Wowhead guides;
 * names, icons and zones come from meta.js. This file holds everything that is not in the guides.
 */

const WOWHEAD = 'https://www.wowhead.com/forever';
const GUIDES_URL = WOWHEAD + '/guides/classes';

// Rank order (higher = better). Colours follow WoW item quality colours.
const RANKS = {
  BiS:         { v: 5, label: 'BiS',         cls: 'r-bis' },
  Great:       { v: 4, label: 'Great',       cls: 'r-great' },
  Good:        { v: 3, label: 'Good',        cls: 'r-good' },
  Option:      { v: 2, label: 'Option',      cls: 'r-option' },
  // the Warlock guides' grade below Optional: a pre-raid pick more than 1.5% behind the raid gear, kept to show what you
  // upgrade from (only the guides give it: the rank picker for your own items leaves it out)
  'Pre-raid':  { v: 1.5, label: 'Pre-raid',   cls: 'r-pre', guide: true },
  Situational: { v: 1, label: 'Situational', cls: 'r-sit' },
};

// Battle.net gear sync: the regions WoW: Forever runs in, and Blizzard's equipment slots in WoWSims' order
// (the position is the slot's number in the sim), with a label and our slot for each.
const BNET_REGIONS = { eu: 'Europe', us: 'Americas', kr: 'Korea', tw: 'Taiwan' };
const BNET_SLOTS = [
  ['HEAD', 'Head', 'head'], ['NECK', 'Neck', 'neck'], ['SHOULDER', 'Shoulders', 'shoulder'], ['BACK', 'Back', 'back'],
  ['CHEST', 'Chest', 'chest'], ['WRIST', 'Wrist', 'wrist'], ['HANDS', 'Hands', 'hands'], ['WAIST', 'Waist', 'waist'],
  ['LEGS', 'Legs', 'legs'], ['FEET', 'Feet', 'feet'], ['FINGER_1', 'Ring 1', 'ring'], ['FINGER_2', 'Ring 2', 'ring'],
  ['TRINKET_1', 'Trinket 1', 'trinket'], ['TRINKET_2', 'Trinket 2', 'trinket'], ['MAIN_HAND', 'Main Hand', 'mainhand'],
  ['OFF_HAND', 'Off Hand', 'offhand'], ['RANGED', 'Ranged', 'ranged'],
];
const BNET_SLOT = Object.fromEntries(BNET_SLOTS.map(([t, , k]) => [t, k]));
const BNET_SIM = Object.fromEntries(BNET_SLOTS.map(([t], n) => [t, n]));

// What counts as done on the pre-raid bar, chosen per character. A slot is done when you own an item graded at least
// this high, or the best you can get if your rules leave nothing that good for it.
const GOALS = [
  { key: 'best',  label: 'BiS',              short: 'BiS',    v: 5, desc: 'A slot counts when you own its BiS item. If your rules hide that one (crafted, say), the best item you can get counts.' },
  { key: 'great', label: 'Great or better',  short: 'Great+', v: 4, desc: 'A Great item counts as done too. Handy when the BiS piece is a long farm.' },
  { key: 'good',  label: 'Good or better',   short: 'Good+',  v: 3, desc: 'Good and Great items count as done too: a first goal for a fresh 60 or an alt.' },
];

// Gear sources each character can switch off under Settings. A new character starts with none of them on (def: false):
// every source counts until the player leaves one out.
const RULES = [
  { key: 'craft', label: 'No crafting',             short: 'Crafted',        desc: 'Hide items made with a profession (Tailoring, Leatherworking, Blacksmithing, Engineering, Enchanting).', def: false },
  { key: 'boe',   label: 'No BoE world drops',      short: 'BoE world drop', desc: "Hide Bind-on-Equip items that drop at random from mobs anywhere in the world. You can't farm them on purpose: it takes a lucky drop or buying one from another player.", def: false },
  { key: 'pvp',   label: 'No PvP',                  short: 'PvP reward',     desc: 'Hide PvP rewards (honor and battleground reputation).', def: false },
  { key: 't05',   label: 'No Tier 0.5 quest chain', short: 'Tier 0.5 chain', desc: 'Hide the Tier 0.5 set pieces from the long quest chain. Summoned bosses like Lord Valthalak stay: anyone in your group with the chain done can summon them.', def: false },
  { key: 'reals', label: 'No Undermine Reals vendor', short: 'Reals vendor', desc: 'Hide items bought from Pix Xizzix with Tarnished Undermine Reals.', def: false },
];

// `ranged` names the ranged/relic slot; `dual` = can dual wield; `no2h` = never uses two-handers.
const CLASSES = {
  warrior: { name: 'Warrior', color: '#C69B6D', ranged: 'Ranged', dual: true },
  paladin: { name: 'Paladin', color: '#F48CBA', ranged: 'Libram' },
  hunter:  { name: 'Hunter',  color: '#AAD372', ranged: 'Ranged', dual: true },
  rogue:   { name: 'Rogue',   color: '#FFF468', ranged: 'Ranged', dual: true, no2h: true },
  priest:  { name: 'Priest',  color: '#FFFFFF', ranged: 'Wand' },
  shaman:  { name: 'Shaman',  color: '#0070DD', ranged: 'Totem' },
  mage:    { name: 'Mage',    color: '#3FC7EB', ranged: 'Wand' },
  warlock: { name: 'Warlock', color: '#8788EE', ranged: 'Wand' },
  druid:   { name: 'Druid',   color: '#FF7C0A', ranged: 'Idol' },
};

// WoW: Forever race/class combinations (Blizzard's tables): the Classic ones plus Orc Mage, Troll Warlock,
// Undead Paladin, Human Hunter, Gnome Priest, Dwarf Shaman and the new Skyborne race, one per faction.
// Faction decides Horde/Alliance quest and reputation items.
const RACES = {
  orc:        { name: 'Orc',                 faction: 'H', classes: ['warrior', 'hunter', 'rogue', 'shaman', 'mage', 'warlock'] },
  undead:     { name: 'Undead',              faction: 'H', classes: ['warrior', 'paladin', 'rogue', 'priest', 'mage', 'warlock'] },
  tauren:     { name: 'Tauren',              faction: 'H', classes: ['warrior', 'hunter', 'shaman', 'druid'] },
  troll:      { name: 'Troll',               faction: 'H', classes: ['warrior', 'hunter', 'rogue', 'priest', 'shaman', 'mage', 'warlock'] },
  windshaper: { name: 'Windshaper Skyborne', faction: 'H', classes: ['warrior', 'hunter', 'rogue', 'shaman', 'druid'] },
  human:      { name: 'Human',               faction: 'A', classes: ['warrior', 'paladin', 'hunter', 'rogue', 'priest', 'mage', 'warlock'] },
  dwarf:      { name: 'Dwarf',               faction: 'A', classes: ['warrior', 'paladin', 'hunter', 'rogue', 'priest', 'shaman'] },
  nightelf:   { name: 'Night Elf',           faction: 'A', classes: ['warrior', 'hunter', 'rogue', 'priest', 'druid'] },
  gnome:      { name: 'Gnome',               faction: 'A', classes: ['warrior', 'rogue', 'priest', 'mage', 'warlock'] },
  highorder:  { name: 'High Order Skyborne', faction: 'A', classes: ['warrior', 'hunter', 'rogue', 'mage', 'druid'] },
};
const FACTIONS = { H: 'Horde', A: 'Alliance' };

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

// Paper-doll slots. `cap` = how many of this slot you wear. Weapon slots depend on the
// character's weapon setup: a two-hander, or main hand + off hand.
const SLOTS = [
  { key: 'head',     name: 'Head',      cap: 1, icon: 'head' },
  { key: 'neck',     name: 'Neck',      cap: 1, icon: 'neck' },
  { key: 'shoulder', name: 'Shoulders', cap: 1, icon: 'shoulder' },
  { key: 'back',     name: 'Back',      cap: 1, icon: 'chest' },
  { key: 'chest',    name: 'Chest',     cap: 1, icon: 'chest' },
  { key: 'wrist',    name: 'Wrist',     cap: 1, icon: 'wrists' },
  { key: 'hands',    name: 'Hands',     cap: 1, icon: 'hands' },
  { key: 'waist',    name: 'Waist',     cap: 1, icon: 'waist' },
  { key: 'legs',     name: 'Legs',      cap: 1, icon: 'legs' },
  { key: 'feet',     name: 'Feet',      cap: 1, icon: 'feet' },
  { key: 'ring',     name: 'Rings',     cap: 2, icon: 'finger' },
  { key: 'trinket',  name: 'Trinkets',  cap: 2, icon: 'trinket' },
  { key: 'twohand',  name: 'Two-Hand',  cap: 1, icon: 'mainhand' },
  { key: 'mainhand', name: 'Main Hand', cap: 1, icon: 'mainhand' },
  { key: 'offhand',  name: 'Off Hand',  cap: 1, icon: 'offhand' },
  { key: 'ranged',   name: 'Ranged',    cap: 1, icon: 'ranged' },
];

// Where things come from. Dungeons are matched by zone; Blackrock Spire and Dire Maul are split by boss.
const INSTANCES = {
  lbrs:     { name: 'Lower Blackrock Spire', short: 'LBRS', kind: 'dungeon' },
  ubrs:     { name: 'Upper Blackrock Spire', short: 'UBRS', kind: 'dungeon', note: '10-player dungeon.' },
  brd:      { name: 'Blackrock Depths', short: 'BRD', kind: 'dungeon' },
  strat:    { name: 'Stratholme', short: 'Strat', kind: 'dungeon' },
  scholo:   { name: 'Scholomance', short: 'Scholo', kind: 'dungeon' },
  dmn:      { name: 'Dire Maul North', short: 'DM N', kind: 'dungeon' },
  dme:      { name: 'Dire Maul East', short: 'DM E', kind: 'dungeon' },
  dmw:      { name: 'Dire Maul West', short: 'DM W', kind: 'dungeon' },
  dm:       { name: 'Dire Maul', short: 'DM', kind: 'dungeon' },
  blackmaw: { name: 'Blackmaw Hold', short: 'Blackmaw', kind: 'dungeon', note: 'New WoW: Forever dungeon.' },
  shaper:   { name: "The Shaper's Terrace", short: 'Shaper', kind: 'dungeon', note: 'New WoW: Forever dungeon.' },
  pix:      { name: 'Undermine Trader: Pix Xizzix', short: 'Reals', kind: 'vendor',
              note: 'Stranglethorn Vale, /way 28.4 75.8. Pays in Tarnished Undermine Reals: every dungeon boss (level 52+) drops them once per day: 3 from final bosses, 1 from the others. Mini-bosses drop none.',
              link: WOWHEAD + '/npc=227853/pix-xizzix' },
  t05:      { name: 'Tier 0.5 quest chain', short: 'T0.5', kind: 'long', note: 'Long, expensive quest chain. Also unlocks summoning Lord Valthalak in UBRS.' },
  quests:   { name: 'Quests', short: 'Quests', kind: 'quest' },
  vendor:   { name: 'Vendors & reputation', short: 'Vendors', kind: 'vendor' },
  world:    { name: 'Open world', short: 'World', kind: 'quest' },
  dmf:      { name: 'Darkmoon Faire', short: 'DMF', kind: 'long', note: 'Turn in Darkmoon Faire tickets.' },
  boe:      { name: 'World drops (BoE)', short: 'BoE', kind: 'other', note: 'Bind-on-Equip: a lucky world drop or the auction house.' },
  crafted:  { name: 'Crafted', short: 'Craft', kind: 'other', note: 'Craft it yourself or ask a guild crafter.' },
  pvp:      { name: 'PvP rewards', short: 'PvP', kind: 'other', note: 'Honor and battleground reputation rewards.' },
  other:    { name: 'Other sources', short: 'Other', kind: 'other' },
};

// WoW: Forever raids, suggested as event titles in the guild calendar (size: players; zone: the Wowhead zone its loot
// drops in, for an event's Loot tab). The first three opened on 9 December 2026; add new ones here as they open.
const RAIDS = [
  { name: 'Hyjal Summit', size: 20, zone: 16597 },
  { name: 'Barrow Deeps', size: 10, zone: 16871 },
  { name: "Onyxia's Lair", size: 40, zone: 2159 },
];
const ZONE_INSTANCE = { 1584: 'brd', 2017: 'strat', 2057: 'scholo', 16554: 'blackmaw', 16667: 'shaper' };
const UBRS_NPCS = [9816, 10264, 10429, 10339, 10430, 10363, 10509, 10899, 16042];
const DM_WINGS = {
  dmn: [14326, 14322, 14321, 14323, 14325, 11501, 14324, 14353],
  dme: [14354, 11490, 13280, 14327, 11492],
  dmw: [11489, 11488, 11487, 11496, 11486, 11467, 14506, 11491],
};
const STRAT_WINGS = {
  Live: [10811, 10997, 10516, 10558, 10812, 10813, 10393, 10808, 11143, 11032],
  Undead: [10435, 10436, 10437, 10438, 10439, 10440, 10809],
};
const BOSS_TAGS = {
  10509: 'Rare spawn', 9030: 'Rare spawn', 10393: 'Rare spawn', 10809: 'Rare spawn', 10808: 'Rare spawn',
  16042: 'Summoned (T0.5)', 14506: 'Summoned', 11501: 'Tribute run',
};

// Hand-picked enchants (the guide's own list for this spec is used for every other spec).
const ENCHANTS_BY_SPEC = {
  'priest-shadow': [
    { key: 'head',     slot: 'Head',      name: 'Arcanum of Focus',                    type: 'item',  id: 18330,   how: 'Libram of Focus quest (Dire Maul)' },
    { key: 'neck',     slot: 'Neck',      name: 'Enchant Necklace - Spell Power',      type: 'spell', id: 1249057, how: 'Enchanter' },
    { key: 'shoulder', slot: 'Shoulders', name: 'Shadow Mantle of the Dawn',           type: 'item',  id: 18173,   how: 'Argent Dawn Revered' },
    { key: 'back',     slot: 'Back',      name: 'Enchant Cloak - Greater Resistance',  type: 'spell', id: 20014,   how: 'Enchanter' },
    { key: 'chest',    slot: 'Chest',     name: 'Mystic Rugged Armor Kit',             type: 'item',  id: 252487,  how: 'Leatherworker' },
    { key: 'wrist',    slot: 'Wrist',     name: 'Enchant Bracer - Greater Spellpower', type: 'spell', id: 1220624, how: 'Enchanter' },
    { key: 'hands',    slot: 'Hands',     name: 'Mystic Rugged Armor Kit',             type: 'item',  id: 252487,  how: 'Leatherworker' },
    { key: 'legs',     slot: 'Legs',      name: 'Arcanum of Focus',                    type: 'item',  id: 18330,   how: 'Libram of Focus quest (Dire Maul)' },
    { key: 'feet',     slot: 'Feet',      name: 'Mystic Rugged Armor Kit',             type: 'item',  id: 252487,  how: 'Leatherworker' },
    { key: 'weapon',   slot: 'Staff',     name: 'Enchant 2H Weapon - Spellblasting',   type: 'spell', id: 1219580, how: 'Enchanter: the big one for staves' },
  ],
};

const DEFAULT_RAID_CHECKLIST = ['Gear repaired', 'Potions and food', 'Enchants on gear', 'Addons updated'];
const CLASS_CHECKLIST = {
  priest: ['Sacred Candles for Prayer of Fortitude', 'Mana potions'],
  mage: ['Arcane Powder for Arcane Brilliance', 'Mana potions'],
  druid: ['Wild Thornroot for Gift of the Wild', 'Mana potions'],
  paladin: ['Symbols of Kings', 'Mana potions'],
  shaman: ['Ankh for Reincarnation', 'Mana potions'],
  warlock: ['Soul Shards', 'Mana potions'],
  hunter: ['Ammo and pet food'],
  rogue: ['Poisons', 'Thistle Tea'],
  warrior: ['Rage potions', 'Elixirs'],
};

/* ---------- Sim tab: WoWSims Forever (https://www.wowsims.com/forever/, open source, MIT) ---------- */
// The sim page for each spec; specs not listed use their class's page.
const SIM_PAGE = {
  'warrior-arms': 'warrior/dps', 'warrior-fury': 'warrior/dps', 'warrior-protection': 'warrior/protection',
  'paladin-holy': 'paladin/holy', 'paladin-protection': 'paladin/protection', 'paladin-retribution': 'paladin/retribution',
  hunter: 'hunter/dps', rogue: 'rogue/dps', mage: 'mage/dps', warlock: 'warlock/dps',
  'priest-shadow': 'priest/dps', 'priest-holy': 'priest/healer', 'priest-discipline': 'priest/healer',
  'shaman-elemental': 'shaman/elemental', 'shaman-enhancement': 'shaman/enhancement', 'shaman-restoration': 'shaman/restoration',
  'druid-balance': 'druid/balance', 'druid-feral-dps': 'druid/feralcat', 'druid-feral-tank': 'druid/feralbear', 'druid-restoration': 'druid/restoration',
};
// WoWSims' numbers for classes, races and gear slots (proto/common.proto)
const SIM_CLASS = { warrior: 1, paladin: 2, hunter: 3, rogue: 4, priest: 5, shaman: 7, mage: 8, warlock: 9, druid: 11 };
const SIM_RACE = { dwarf: 2, gnome: 3, human: 4, nightelf: 5, orc: 6, tauren: 7, troll: 8, undead: 9, highorder: 10, windshaper: 11 };
const SIM_SLOT = { head: [0], neck: [1], shoulder: [2], back: [3], chest: [4], wrist: [5], hands: [6], waist: [7], legs: [8], feet: [9],
  ring: [10, 11], trinket: [12, 13], mainhand: [14], twohand: [14], offhand: [15], ranged: [16] };
// Each sim's name, and the name its spec's settings have in a WoWSims export (Player's spec in proto/api.proto)
const SIM_SPEC = {
  'warrior/dps': ['dpsWarrior', 'DPS Warrior'], 'warrior/protection': ['protectionWarrior', 'Protection Warrior'],
  'paladin/holy': ['holyPaladin', 'Holy Paladin'], 'paladin/protection': ['protectionPaladin', 'Protection Paladin'],
  'paladin/retribution': ['retributionPaladin', 'Retribution Paladin'], 'hunter/dps': ['hunter', 'Hunter'], 'rogue/dps': ['rogue', 'Rogue'],
  'mage/dps': ['mage', 'Mage'], 'warlock/dps': ['warlock', 'Warlock'], 'priest/dps': ['dpsPriest', 'DPS Priest'], 'priest/healer': ['healerPriest', 'Healer Priest'],
  'shaman/elemental': ['elementalShaman', 'Elemental Shaman'], 'shaman/enhancement': ['enhancementShaman', 'Enhancement Shaman'],
  'shaman/restoration': ['restorationShaman', 'Restoration Shaman'], 'druid/balance': ['balanceDruid', 'Balance Druid'],
  'druid/feralcat': ['feralCatDruid', 'Feral Cat Druid'], 'druid/feralbear': ['feralBearDruid', 'Feral Bear Druid'], 'druid/restoration': ['restorationDruid', 'Restoration Druid'],
};
// WoWSims pages that only plan gear: WoWSims doesn't simulate healing yet, so the Sim tab can't find best gear for these
const SIM_PLANNER = new Set(['paladin/holy', 'priest/healer', 'shaman/restoration', 'druid/restoration']);
// What each class can wear and wield, for the Sim tab's best raid gear, in WoWSims' numbers (proto/common.proto). As in
// WoW Forever, whose guides give rogues axes and druids polearms.
// armor: the heaviest ArmorType (1 cloth, 2 leather, 3 mail, 4 plate). weapons: WeaponType (1 axe, 2 dagger, 3 fist,
// 4 mace, 5 held in the off hand, 6 polearm, 7 shield, 8 staff, 9 sword); 'two:N' is the two-handed kind of an axe, mace
// or sword. ranged: RangedWeaponType (1 bow, 2 crossbow, 3 gun, 4 thrown, 5 wand, 6 idol, 7 libram, 8 totem).
const SIM_GEAR = {
  warrior: { armor: 4, weapons: [1, 2, 3, 4, 6, 7, 8, 9, 'two:1', 'two:4', 'two:9'], ranged: [1, 2, 3, 4] },
  paladin: { armor: 4, weapons: [1, 4, 5, 6, 7, 9, 'two:1', 'two:4', 'two:9'], ranged: [7] },
  hunter: { armor: 3, weapons: [1, 2, 3, 6, 8, 9, 'two:1', 'two:9'], ranged: [1, 2, 3, 4] },
  rogue: { armor: 2, weapons: [1, 2, 3, 4, 9], ranged: [1, 2, 3, 4] },
  priest: { armor: 1, weapons: [2, 4, 5, 8], ranged: [5] },
  shaman: { armor: 3, weapons: [1, 2, 3, 4, 5, 7, 8, 'two:1', 'two:4'], ranged: [8] },
  mage: { armor: 1, weapons: [2, 5, 8, 9], ranged: [5] },
  warlock: { armor: 1, weapons: [2, 5, 8, 9], ranged: [5] },
  druid: { armor: 2, weapons: [2, 3, 4, 5, 6, 8, 'two:4'], ranged: [6] },
};
// The stats WoWSims' character sheet shows for each sim (displayStats in ui/specs/*/*/spec.ts, as of December 2026): the
// Stat numbers, then the PseudoStat numbers (proto/common.proto). The Sim tab shows the best gear's stats with these.
const SIM_STATS = {
  'druid/balance': [[29, 30, 2, 3, 5, 6, 10, 12, 31, 13], [15, 22, 13]],
  'druid/feralbear': [[29, 39, 2, 1, 0, 14, 27, 28, 38, 22, 35, 33, 34, 32, 36], [12, 14, 20, 4, 27]],
  'druid/feralcat': [[29, 0, 1, 2, 3, 13, 14, 30, 20], [12, 14, 20, 27]],
  'druid/restoration': [[29, 30, 2, 3, 13, 4, 5, 31], [15, 22]],
  'hunter/dps': [[29, 30, 2, 0, 1, 3, 13, 31, 14, 15, 20], [12, 14, 20, 24, 25, 21, 27]],
  'mage/dps': [[29, 30, 2, 3, 13, 5, 8, 7, 6, 12], [13, 6, 7, 8, 15, 22]],
  'paladin/holy': [[29, 30, 2, 3, 13, 4, 5, 31], [15, 22]],
  'paladin/protection': [[29, 39, 30, 27, 28, 38, 2, 0, 5, 9, 1, 14, 24, 22, 32, 33, 34, 35, 36], [12, 14, 20, 13, 15, 16, 4, 5, 27]],
  'paladin/retribution': [[0, 1, 3, 14, 5, 31, 30, 29, 2, 9, 12], [12, 14, 20, 17, 22, 15, 13, 9, 27]],
  'priest/dps': [[29, 30, 31, 13, 2, 3, 5, 11, 9, 12], [13, 15, 22, 11, 9]],
  'priest/healer': [[29, 30, 2, 3, 13, 4, 5, 31], [15, 22]],
  'rogue/dps': [[29, 2, 1, 0, 14, 20, 12], [12, 14, 28, 29, 20, 27, 13, 15]],
  'shaman/elemental': [[29, 30, 2, 3, 5, 7, 10, 12, 31], [15, 22, 13]],
  'shaman/enhancement': [[29, 2, 0, 1, 3, 13, 30, 14, 20, 5, 7, 10, 12], [12, 14, 20, 13, 15, 22, 27]],
  'shaman/restoration': [[29, 30, 2, 3, 13, 4, 5, 31], [15, 22]],
  'warlock/dps': [[29, 30, 2, 3, 5, 11, 7, 12, 31], [13, 15, 22]],
  'warrior/dps': [[29, 2, 0, 1, 14, 20], [12, 14, 28, 29, 20, 27]],
  'warrior/protection': [[29, 39, 27, 28, 38, 2, 0, 1, 14, 24, 22, 32, 33, 34, 35, 36], [12, 14, 28, 29, 20, 16, 4, 5, 27]],
};
// WoWSims' enchant IDs for the enchants the guides recommend, from its database (assets/database/db.json:
// enchants by itemId / spellId). Regenerate with tools/sim-enchants.py when the guides' enchants change.
const SIM_ENCHANTS = { 'item:18173': 2487, 'item:18330': 2544, 'item:252487': 8492, 'spell:13746': 884, 'spell:13948': 931, 'spell:20014': 1888, 'spell:20028': 1893, 'spell:1219580': 7662, 'spell:1220624': 7665, 'spell:1248498': 8209, 'spell:1248607': 8211, 'spell:1248805': 8217, 'spell:1249057': 8218, 'spell:1328948': 8737 };

