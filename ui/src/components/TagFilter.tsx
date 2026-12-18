import { useState } from 'react';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { cn } from '../lib/cn';
import { groupTags, type TagCount, type TagGroupCounts } from '../lib/filter';
import { TagGroup } from './TagGroup';
import { TextInput } from './ui/TextInput';

interface TagFilterProps {
  tags: TagCount[];
  /** For each tag prefix, how many of the products currently shown carry one of its tags. */
  groupTotals: Map<string, number>;
  /** The chosen tags; a product must carry all of them. */
  selected: string[];
  onToggle: (tag: string) => void;
  onClear: () => void;
}

/** From this many tags on, the list gets its own search box. */
const SEARCHABLE = 12;

/** A chip in the list: a plain tag or a prefix group. */
type Entry = { key: string; name: string; tag?: TagCount; group?: TagGroupCounts };

/**
 * One chip per tag the store puts on any product (black-friday, feature:4k, ...).
 * Tags written `prefix:name` are grouped behind one chip per prefix that pops up checkboxes.
 * Chips combine: choosing several narrows to products that have all of them.
 * The list can be long, so it scrolls, can be collapsed (chosen tags stay visible) and can be searched.
 */
export function TagFilter({ tags, groupTotals, selected, onToggle, onClear }: TagFilterProps) {
  // Starts collapsed below Tailwind's lg breakpoint, where the list would push the products off-screen.
  const desktop = useMediaQuery('(min-width: 64rem)');
  const [open, setOpen] = useState(desktop);
  const [search, setSearch] = useState('');
  if (tags.length === 0) {
    return null;
  }

  const needle = search.trim().toLowerCase();
  const matching = open ? tags.filter((t) => !needle || t.tag.toLowerCase().includes(needle)) : tags;
  const { plain, groups } = groupTags(matching, tags);
  // Collapsed, only what's chosen stays visible: plain chips, and the groups holding a chosen option.
  const visible = open ? plain : plain.filter((t) => selected.includes(t.tag));
  const visibleGroups = open ? groups : groups.filter((g) => g.options.some((o) => selected.includes(o.tag)));
  // Groups come first, then plain tags, each alphabetical (a group sorts by its prefix).
  // Chips with nothing to show sink to the bottom, alphabetical regardless of kind.
  const empty = (e: Entry) =>
    e.group
      ? (groupTotals.get(e.group.prefix) ?? 0) === 0 && !e.group.options.some((o) => selected.includes(o.tag))
      : e.tag?.count === 0 && !selected.includes(e.name);
  const entries = [
    ...visible.map((t): Entry => ({ key: t.tag, name: t.tag, tag: t })),
    ...visibleGroups.map((g): Entry => ({ key: `${g.prefix}:`, name: g.prefix, group: g })),
  ].sort(
    (a, b) =>
      Number(empty(a)) - Number(empty(b)) ||
      (empty(a) ? 0 : Number(!!b.group) - Number(!!a.group)) ||
      a.name.localeCompare(b.name),
  );

  return (
    <div className="mb-4 flex flex-col lg:min-h-0 lg:flex-1" role="group" aria-label="Filter by tag">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {open ? '▾' : '▸'} Tags <span className="text-muted">{tags.length}</span>
        </button>
        {selected.length > 0 && (
          <button type="button" onClick={onClear} className="cursor-pointer text-muted underline hover:text-ink">
            Clear {selected.length === 1 ? 'tag' : `${selected.length} tags`}
          </button>
        )}
        {open && tags.length >= SEARCHABLE && (
          <TextInput
            type="search"
            className="min-w-0 max-w-56 flex-1 text-sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tags"
            aria-label="Search tags"
            autoComplete="off"
          />
        )}
      </div>
      <div
        className={cn(
          'flex flex-wrap content-start gap-2',
          open && 'max-h-80 overflow-y-auto lg:max-h-none lg:min-h-0 lg:flex-1',
        )}
      >
        {entries.map((e) => {
          if (e.group) {
            const g = e.group;
            return (
              <TagGroup
                key={e.key}
                prefix={g.prefix}
                options={g.options}
                total={groupTotals.get(g.prefix) ?? 0}
                selected={selected}
                onToggle={onToggle}
              />
            );
          }
          if (!e.tag) {
            return null;
          }
          const { tag, count } = e.tag;
          const active = selected.includes(tag);
          return (
            <button
              key={e.key}
              type="button"
              aria-pressed={active}
              onClick={() => onToggle(tag)}
              className={cn(
                'cursor-pointer rounded-full border px-3 py-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                active
                  ? 'border-accent bg-accent text-on-accent'
                  : 'border-line bg-surface text-ink hover:border-accent',
                count === 0 && !active && 'opacity-50',
              )}
            >
              {tag} <span className={active ? 'opacity-80' : 'text-muted'}>{count}</span>
            </button>
          );
        })}
        {open && visible.length === 0 && visibleGroups.length === 0 && (
          <p className="text-sm text-muted">No tags match “{search}”.</p>
        )}
      </div>
    </div>
  );
}
