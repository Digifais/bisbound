#!/usr/bin/env python3
"""Compare two builds of gear.js and meta.js and say, in words, what changed in the Wowhead guides.

Usage:  python3 -I tools/guide-report.py <old gear.js> <old meta.js> <new gear.js> <new meta.js> <report.md> [build log]

Writes the report (Markdown, for the pull request) and prints changed=true or changed=false, for GitHub Actions.
A guide whose only change is its "last updated" date doesn't count. Nothing in the report needs doing: the build settles
what it can't read by itself. A guide it can't make good lists from keeps the lists it had (build-gear.py logs it,
with the day that began) and is tried again on the next run, while the others go on. Someone is only needed when that
doesn't pass: the script prints stale=<guides> once a guide has been held for STALE days, for the workflow to fail on after it
has published the rest. It fails itself, so nothing is published, when a third of the guides are held at once: then Wowhead
changed its pages or blocked the build.
"""
import datetime, json, sys

STALE = 3  # days
LONGEST = 60000  # characters: GitHub's pull request texts hold 65536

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
        # an item can be on a list twice, once for each faction (BiS for the one that can't wear the set's item): when it
        # was or is, it's compared faction by faction
        twice = {(it['id'], it['slot']) for items in (old_items, new_items) for it in items
                 if sum((x['id'], x['slot']) == (it['id'], it['slot']) for x in items) > 1}
        def by_key(items):
            return {(it['id'], it['slot'], f): dict(it, fac=f) if f else it for it in items
                    for f in ((it.get('fac') or 'AH') if (it['id'], it['slot']) in twice else ('',))}
        before, after = by_key(old_items), by_key(new_items)
        slot = lambda k: SLOTS.get(k[1], k[1]) + {'A': ', Alliance', 'H': ', Horde', '': ''}[k[2]]
        lines = []
        for k, it in after.items():
            if k not in before:
                lines.append('- **Added:** %s (%s, %s)' % (link(it['id']), slot(k), it['r']))
        for k, it in before.items():
            if k not in after:
                lines.append('- **Removed:** %s (%s, was %s)' % (link(it['id']), slot(k), it['r']))
        for k, it in after.items():
            was = before.get(k)
            if not was:
                continue
            if was['r'] != it['r']:
                lines.append('- **Rank:** %s (%s): %s → %s' % (link(it['id']), slot(k), was['r'], it['r']))
            elif {**was, 'r': None} != {**it, 'r': None}:
                what = [w for w, f in (('where it comes from', 'src'), ('note', 'note'), ('faction', 'fac')) if was.get(f) != it.get(f)]
                lines.append('- **Changed:** %s (%s): %s' % (link(it['id']), slot(k), ', '.join(what) or 'details'))
        return lines

    broken, sections = [], []
    for key, old in old_g.items():
        new = new_g.get(key)
        if not new:
            broken.append('%s: %d items before, 0 now' % (key, len(old['items'])))
            continue
        title = '%s %s' % (new['spec'], new['cls'].title())
        head = '[The guide](%s), last updated %s.' % (new['guide'], new.get('updated') or '?')
        lines = changes(old['items'], new['items'])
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

    # ('f', an item's faction, doesn't come from Wowhead, and the lists' own lines say it)
    meta_changed = sorted(i for i, m in new_m['item'].items() if i in old_m['item'] and {**old_m['item'][i], 'f': None} != {**m, 'f': None})
    other_meta = any(new_m.get(k) != old_m.get(k) for k in ('npc', 'zone', 'quest', 'spell', 'currency'))
    problems = [l.lstrip('! ') for l in log if l.startswith('!')]
    held, why = {}, {}  # build-gear.py's "~ <guide>: held back since <day>: <why>" lines
    for l in log:
        if l.startswith('~ ') and ': held back since ' in l:
            k, _, rest = l[2:].partition(': held back since ')
            held[k], _, why[k] = rest.partition(': ')
    today = datetime.datetime.now(datetime.timezone.utc).date()
    stale = [k for k, since in held.items() if (today - datetime.date.fromisoformat(since)).days >= STALE]
    sides = held.pop('WoWSims', None)  # its item database: who can wear an item
    if len(held) * 3 >= len(new_g):
        broken.append('%d of the %d guides can\'t be read: Wowhead changed its pages, or blocks the build (%s)'
                      % (len(held), len(new_g), '; '.join(sorted(set(why.values())))[:200]))

    report = []
    if broken:
        report.append('**Some guides could not be read**, so nothing was changed:\n\n' + '\n'.join('- ' + b for b in broken))
    else:
        if sections:
            n = len({x.split('\n', 1)[0].split(',')[0] for x in sections})
            report.append('The gear lists of %d guide%s changed. **The guide check merges this '
                          'pull request itself, which publishes the new lists on the site.**' % (n, '' if n == 1 else 's'))
            report += sections
        if meta_changed or other_meta:
            report.append('### Names and icons\n%s' % (
                '%d item%s changed name, icon or slot on Wowhead.' % (len(meta_changed), '' if len(meta_changed) == 1 else 's')
                if meta_changed else 'Boss, zone, quest or spell names changed on Wowhead.'))
    if held:
        report.append('### Held back\nThese guides couldn\'t be read well enough this time, so they keep the lists they had. Every '
                      'run tries them again:\n\n' + '\n'.join('- %s %s, since %s: %s' % (new_g[k]['spec'], new_g[k]['cls'].title(), since, why.get(k, '?'))
                                                          for k, since in held.items()))
    if sides:
        report.append('### WoWSims\nIts item database couldn\'t be used, so who can wear an item stays as it was. Every run tries again. Since %s: %s' % (sides, why['WoWSims']))
    if problems:
        report.append('### No Wowhead page yet\nThe guides name these, but Wowhead has no page for them. They join the lists by '
                      'themselves once it does:\n\n' + '\n'.join('- ' + p for p in problems[:30])
                      + ('\n- and %d more' % (len(problems) - 30) if len(problems) > 30 else ''))
    text = '\n\n'.join(report) + '\n'
    if len(text) > LONGEST:  # GitHub refuses a longer pull request text: only the BiS changes, else only how many
        note = '\n\n(%d changes, too many to list here%s.)'
        n = sum(l.startswith('- **') for l in text.splitlines())
        def only_bis(t): return '\n'.join(l for l in t.splitlines() if not l.startswith('- **') or 'BiS' in l or l.startswith('- **New list'))
        text = '\n\n'.join([report[0]] + [only_bis(x) for x in report[1:] if '- **' in only_bis(x) or not x.startswith('### ') or '- **' not in x]) + note % (n, ': these are the BiS ones') + '\n'
        if len(text) > LONGEST:
            text = report[0] + '\n\n' + '\n'.join('- %s: %d changes' % (x.split('\n', 1)[0].lstrip('# '), sum(l.startswith('- **') for l in x.splitlines()))
                                                 for x in report[1:] if x.startswith('### ') and '- **' in x) + note % (n, '') + '\n'
            text += ''.join('\n' + x + '\n' for x in report[1:] if x.startswith(('### Held back', '### WoWSims', '### No Wowhead')))
    open(out, 'w', encoding='utf-8').write(text[:LONGEST])

    changed = not broken and bool(sections or meta_changed or other_meta)
    print('changed=' + ('true' if changed else 'false'))
    if stale and not broken: print('stale=' + ' '.join(stale))
    print('%d guide(s) changed, %d item name/icon change(s), %d broken' % (len(sections), len(meta_changed), len(broken)), file=sys.stderr)
    if broken:
        for b in broken: print('! ' + b, file=sys.stderr)
        sys.exit(1)


if __name__ == '__main__':
    main()
