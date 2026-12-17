#!/usr/bin/env python3
"""Compare two builds of gear.js and meta.js and say, in words, what changed in the Wowhead guides.

Usage:  python3 -I tools/guide-report.py <old gear.js> <old meta.js> <new gear.js> <new meta.js> <report.md> [build log]

Writes the report (Markdown, for the pull request) and prints changed=true or changed=false, for GitHub Actions.
A guide whose only change is its "last updated" date doesn't count. A spec that disappears or loses more than half its
items is taken for a page the build couldn't read (Wowhead changed its layout, or blocked the request): the script
then fails, so no pull request empties a list.

One exception: a guide that starts ranking raid gear keeps only a few pre-raid picks. Enhancement Shaman's did on
16 December 2026: its pre-raid list went from 55 items to 25, 36 of the old ones gone from the guide, next to a new raid
list of 60. A pre-raid list that lost more than half its items passes when all of these hold:
- the spec had no raid list before and has one now (a spec that already had one keeps the strict rule);
- some pre-raid items are left, and every slot the list had still has a pick (weapons count as one slot; one slot may
  go without);
- its lists together still name at least half as many items as before;
- the build read nearly all of the guide's ranked tables: build-gear.py logs every item in their Item column, read or
  not, as "= <spec> <ids>", and at most a tenth of them (or 2) may be on none of the lists, not counting items Wowhead
  has no page for (the build's "! ... not found" lines);
- more than half of the items that left the list are in none of those tables and on none of its lists: the guide
  dropped them. (One still in the tables is a row the build skipped; one now on the raid list only is ranked there by
  the guide, or the build misread where it comes from.)
"""
import json, re, sys

WH = 'https://www.wowhead.com/forever'
SLOTS = {'head': 'Head', 'neck': 'Neck', 'shoulder': 'Shoulders', 'back': 'Back', 'chest': 'Chest', 'wrist': 'Wrist',
         'hands': 'Hands', 'waist': 'Waist', 'legs': 'Legs', 'feet': 'Feet', 'ring': 'Ring', 'trinket': 'Trinket',
         'mainhand': 'Main hand', 'offhand': 'Off hand', 'twohand': 'Two-hand', 'ranged': 'Ranged'}


def load(path, name):
    text = open(path, encoding='utf-8').read()
    start = text.index('const %s = ' % name) + len('const %s = ' % name)
    return json.loads(text[start:text.rindex(';')])


def main():
    old_g, old_m, new_g, new_m = (load(p, n) for p, n in zip(sys.argv[1:5], ('SPECS', 'META', 'SPECS', 'META')))
    out = sys.argv[5]
    log = open(sys.argv[6], encoding='utf-8').read().splitlines() if len(sys.argv) > 6 else []

    def name(i):
        m = new_m['item'].get(str(i)) or old_m['item'].get(str(i)) or {}
        return m.get('n') or 'item %s' % i

    def link(i):
        return '[%s](%s/item=%s)' % (name(i).replace('[', '(').replace(']', ')'), WH, i)

    def changes(old_items, new_items):
        before = {(it['id'], it['slot']): it for it in old_items}
        after = {(it['id'], it['slot']): it for it in new_items}
        lines = []
        for k, it in after.items():
            if k not in before:
                lines.append('- **Added:** %s (%s, %s)' % (link(it['id']), SLOTS.get(it['slot'], it['slot']), it['r']))
        for k, it in before.items():
            if k not in after:
                lines.append('- **Removed:** %s (%s, was %s)' % (link(it['id']), SLOTS.get(it['slot'], it['slot']), it['r']))
        for k, it in after.items():
            was = before.get(k)
            if not was:
                continue
            if was['r'] != it['r']:
                lines.append('- **Rank:** %s (%s): %s → %s' % (link(it['id']), SLOTS.get(it['slot'], it['slot']), was['r'], it['r']))
            elif {**was, 'r': None} != {**it, 'r': None}:
                what = [w for w, f in (('where it comes from', 'src'), ('note', 'note'), ('faction', 'fac')) if was.get(f) != it.get(f)]
                lines.append('- **Changed:** %s (%s): %s' % (link(it['id']), SLOTS.get(it['slot'], it['slot']), ', '.join(what) or 'details'))
        return lines

    def named(spec):  # every item a spec's lists name, pre-raid and raid
        return {it['id'] for it in spec['items']} | {it['id'] for rl in (spec.get('raids') or {}).values() for it in rl['items']}

    tabled, no_page = {}, {}  # build-gear.py's "= <spec> <ids>" lines: the items in a guide's ranked tables, read or not
    for l in log:
        if l.startswith('= '):
            k, _, ids = l[2:].partition(' ')
            tabled[k] = {int(i) for i in ids.split(',') if i.strip().isascii() and i.strip().isdigit()}
        m = re.match(r'! (\S+): item (\d+) not found', l)
        if m: no_page.setdefault(m.group(1), set()).add(int(m.group(2)))
    group = lambda slot: 'weapons' if slot in ('mainhand', 'offhand', 'twohand') else slot  # one weapon pick is enough

    broken, sections = [], []
    for key, old in old_g.items():
        new = new_g.get(key)
        if not new:
            broken.append('%s: %d items before, 0 now' % (key, len(old['items'])))
            continue
        short = len(new['items']) < len(old['items']) / 2  # the pre-raid list lost more than half its items
        if short:
            # fine only when the guide starts ranking raid gear (see the top)
            was, now = named(old), named(new)
            lost = {it['id'] for it in old['items']} - {it['id'] for it in new['items']}
            table = tabled.get(key, set())
            gone = lost - now - table  # left the guide: in none of its ranked tables, on none of its lists
            skipped = table - now - no_page.get(key, set())  # in the guide's ranked tables, on none of its lists
            no_pick = sorted({group(it['slot']) for it in old['items']} - {group(it['slot']) for it in new['items']})
            fails = [why for bad, why in (
                (not new['items'], 'no pre-raid items are left'),
                (len(no_pick) > 1, 'no pre-raid pick for %s' % ', '.join(SLOTS.get(x, x.title()) for x in no_pick)),
                (len(now) < len(was) / 2, 'its lists together name %d items, %d before' % (len(now), len(was))),
                (key not in tabled, "the build log doesn't list the items in the guide's tables"),
                (len(skipped) > max(2, len(table) // 10), "%d of the %d items in the guide's ranked tables are on none of "
                 "its lists (rows the build couldn't read)" % (len(skipped), len(table))),
                (key in tabled and len(gone) * 2 <= len(lost),
                 "%d of the %d items that left the list are still in the guide's tables or on its raid list"
                 % (len(lost - gone), len(lost))),
            ) if bad]
            if old.get('raids') or not new.get('raids') or fails:
                broken.append('%s: %d items before, %d now%s' % (key, len(old['items']), len(new['items']),
                              ' (it starts ranking raid gear, but %s)' % '; '.join(fails)
                              if fails and new.get('raids') and not old.get('raids') else ''))
                continue
            note = ('%d items before, %d now, as the guide starts ranking raid gear (its new raid list has %d). %d of the '
                    '%d items that left this list are in none of the guide\'s tables any more%s.'
                    % (len(old['items']), len(new['items']), sum(len(rl['items']) for rl in new['raids'].values()),
                       len(gone), len(lost), ', and every slot still has a pre-raid pick' if not no_pick
                       else '; %s has no pre-raid pick any more' % SLOTS.get(no_pick[0], no_pick[0].title())))
            print('~ %s: pre-raid list %s' % (key, note), file=sys.stderr)
        title = '%s %s' % (new['spec'], new['cls'].title())
        head = '[The guide](%s), last updated %s.' % (new['guide'], new.get('updated') or '?')
        lines = changes(old['items'], new['items'])
        if short:
            # what to look at on the guide: items that moved to the raid list only (rows the build couldn't read are
            # build-gear.py's "?" lines, under "Check the guide")
            moved = sorted(lost & now)
            lines[:0] = ['- **Shorter list:** ' + note] + (
                ['- **Check:** on the raid list only now (the guide ranks them there, or the build misread where they come '
                 'from): ' + ', '.join(link(i) for i in moved)] if moved else [])
        if old.get('enchants') != new.get('enchants'):
            lines.append('- **Enchants** changed.')
        if lines:
            sections.append('### %s, pre-raid\n%s\n\n%s' % (title, head, '\n'.join(lines)))
        # raid lists, per phase
        old_r, new_r = old.get('raids') or {}, new.get('raids') or {}
        for lk, rl in new_r.items():
            if lk not in old_r:
                sections.append('### %s, %s\n%s\n\n- **New list:** %d items, from the guide\'s *%s* ranking.'
                                % (title, rl['name'], head, len(rl['items']), rl.get('tab') or rl['name']))
            elif len(rl['items']) < len(old_r[lk]['items']) / 2:
                broken.append('%s %s: %d items before, %d now' % (key, rl['name'], len(old_r[lk]['items']), len(rl['items'])))
            else:
                lines = changes(old_r[lk]['items'], rl['items'])
                if (rl.get('tab') or '') != (old_r[lk].get('tab') or ''):
                    lines.insert(0, '- **Name:** the guide calls this ranking *%s*%s.' % (
                        rl.get('tab') or rl['name'], ' (was *%s*)' % old_r[lk]['tab'] if old_r[lk].get('tab') else ''))
                if lines:
                    sections.append('### %s, %s\n%s\n\n%s' % (title, rl['name'], head, '\n'.join(lines)))
        for lk, rl in old_r.items():
            if lk not in new_r:
                sections.append('### %s, %s\n%s\n\n- **List removed:** the guide no longer has it.' % (title, rl['name'], head))
    for key in new_g:
        if key not in old_g:
            sections.append('### %s %s\nNew guide: [%s](%s), %d items.' % (new_g[key]['spec'], new_g[key]['cls'].title(), key, new_g[key]['guide'], len(new_g[key]['items'])))

    meta_changed = sorted(i for i, m in new_m['item'].items() if i in old_m['item'] and old_m['item'][i] != m)
    other_meta = any(new_m.get(k) != old_m.get(k) for k in ('npc', 'zone', 'quest', 'spell', 'currency'))
    problems = [l.lstrip('! ') for l in log if l.startswith('!')]
    checks = [l[2:] for l in log if l.startswith('? ')]  # build-gear.py: what in a guide looks like a mistake

    report = []
    if broken:
        report.append('**Some guides could not be read**, so nothing was changed:\n\n' + '\n'.join('- ' + b for b in broken))
    else:
        if sections:
            n = len({x.split('\n', 1)[0].split(',')[0] for x in sections})
            report.append('Wowhead changed %d guide%s since the gear lists were last built. **The guide check merges this '
                          'pull request itself, which publishes the new lists on the site.**' % (n, '' if n == 1 else 's'))
            report += sections
        if meta_changed or other_meta:
            report.append('### Names and icons\n%s' % (
                '%d item%s changed name, icon or slot on Wowhead.' % (len(meta_changed), '' if len(meta_changed) == 1 else 's')
                if meta_changed else 'Boss, zone, quest or spell names changed on Wowhead.'))
    if problems:
        report.append('### Not on the lists\nThe build skipped these (usually an item Wowhead has no page for yet):\n\n'
                      + '\n'.join('- ' + p for p in problems))
    if checks:
        report.append('### Check the guide\nThe build couldn\'t place these items: a rank word it doesn\'t know, or a mistake in '
                      'the guide\'s markup (such as a table row it can\'t read). An item may be missing from a list, or be '
                      '"Removed" above for that reason rather than by the guide:\n\n' + '\n'.join('- ' + c for c in checks))
    open(out, 'w', encoding='utf-8').write('\n\n'.join(report) + '\n')

    changed = not broken and bool(sections or meta_changed or other_meta)
    print('changed=' + ('true' if changed else 'false'))
    print('%d guide(s) changed, %d item name/icon change(s), %d broken' % (len(sections), len(meta_changed), len(broken)), file=sys.stderr)
    if broken:
        for b in broken: print('! ' + b, file=sys.stderr)
        sys.exit(1)


if __name__ == '__main__':
    main()
