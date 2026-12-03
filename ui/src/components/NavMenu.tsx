import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

/** The links to other pages: a row where there is room for it, and a ☰ menu where there isn't. */
export function NavMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <>
      <div className="hidden items-center gap-4 md:flex">{children}</div>
      <div ref={root} className="relative self-center md:hidden">
        <button
          ref={button}
          type="button"
          aria-label="Menu"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen(!open)}
          className="cursor-pointer rounded-lg border border-line bg-surface px-3 py-1 text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <span aria-hidden>☰</span>
        </button>
        {open && (
          <div
            id={menuId}
            onClick={(e) => (e.target as Element).closest('a') && setOpen(false)}
            className="absolute right-0 z-20 mt-1 flex min-w-40 flex-col rounded-lg border border-line bg-surface py-1 shadow-lg [&>a]:px-3 [&>a]:py-2"
          >
            {children}
          </div>
        )}
      </div>
    </>
  )
}
