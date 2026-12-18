import { useEffect, useRef, useState } from 'react';
import { useCombobox } from '../hooks/useCombobox';
import { useRegion } from '../hooks/useRegion';
import { cn } from '../lib/cn';
import { FLAG_URLS } from '../lib/flags';
import { REGIONS, regionName } from '../lib/region';

export function Flag({ region }: { region: string }) {
  const src = FLAG_URLS[REGIONS[region]?.flag ?? ''];
  if (!src) {
    return <span aria-hidden className="inline-block h-3.5 w-[1.1667rem] rounded-[2px] bg-line" />;
  }
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      className="h-3.5 w-[1.1667rem] shrink-0 rounded-[2px] border border-line object-cover"
    />
  );
}

/** A dropdown choosing which store's products the site shows; nothing when there is only one to choose. */
export function RegionPicker() {
  const { region, regions, setRegion } = useRegion();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const choose = (id: string) => {
    setRegion(id);
    setOpen(false);
  };
  const combo = useCombobox({ items: regions, open, onOpen: () => show(), onPick: choose, selectOnly: true });
  const show = () => {
    combo.setActive(Math.max(0, regions.indexOf(region)));
    setOpen(true);
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  if (regions.length < 2) {
    return null;
  }

  return (
    <div ref={root} className="relative min-w-0">
      <button
        type="button"
        {...combo.inputProps}
        onKeyDown={(e) => (e.key === 'Escape' ? setOpen(false) : combo.inputProps.onKeyDown(e))}
        aria-label="Store region"
        onClick={() => (open ? setOpen(false) : show())}
        className="flex max-w-full cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1 text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Flag region={region} />
        <span className="truncate max-[26rem]:sr-only md:max-xl:sr-only">{regionName(region)}</span>
        <span aria-hidden className="text-muted">
          ▾
        </span>
      </button>
      {open && (
        <ul
          {...combo.listProps}
          aria-label="Store region"
          className="absolute right-0 z-20 mt-1 min-w-48 overflow-hidden rounded-lg border border-line bg-surface py-1 shadow-lg"
        >
          {regions.map((id, i) => (
            <li
              key={id}
              {...combo.optionProps(i)}
              onClick={() => choose(id)}
              className={cn(
                'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
                i === combo.current && 'bg-line/40',
                id === region && 'font-semibold',
              )}
            >
              <Flag region={id} />
              <span>{regionName(id)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
