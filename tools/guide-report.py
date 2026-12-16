#!/usr/bin/env python3
"""Compare two builds of gear.js and meta.js and say, in words, what changed in the Wowhead guides.

Usage:  python3 -I tools/guide-report.py <old gear.js> <old meta.js> <new gear.js> <new meta.js> <report.md> [build log]

Writes the report (Markdown, for the pull request) and prints changed=true or changed=false, for GitHub Actions.
A guide whose only change is its "last updated" date doesn't count. A spec that disappears or loses more than half its
items is taken for a page the build couldn't read (Wowhead changed its layout, or blocked the request): the script
then fails, so no pull request empties a list.
"""
import json, sys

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

    broken, sections = [], []
    for key, old in old_g.items():
        new = new_g.get(key)
        if not new or len(new['items']) < len(old['items']) / 2:
            broken.append('%s: %d items before, %d now' % (key, len(old['items']), len(new['items']) if new else 0))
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
        report.append('### Check the guide\nThese look like a mistake in the guide\'s markup (such as a table row the build '
                      'can\'t read), so the item may be missing from a list:\n\n' + '\n'.join('- ' + c for c in checks))
    open(out, 'w', encoding='utf-8').write('\n\n'.join(report) + '\n')

    changed = not broken and bool(sections or meta_changed or other_meta)
    print('changed=' + ('true' if changed else 'false'))
    print('%d guide(s) changed, %d item name/icon change(s), %d broken' % (len(sections), len(meta_changed), len(broken)), file=sys.stderr)
    if broken:
        for b in broken: print('! ' + b, file=sys.stderr)
        sys.exit(1)


if __name__ == '__main__':
    main()
