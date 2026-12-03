# Smaller history

`Store.History` reads every variant and every event, in all regions, on each
call, and builds the window in Go. The response includes every variant whatever
the window, so 30 days and 365 days are almost the same size (1.67 MB and
1.72 MB in December 2026). `/v1/history` also ignores `?region`, unlike the
other read endpoints.

## Fix

- Read only events inside the window (plus each variant's state at its start)
  in SQL, instead of every event.
- Leave out variants with nothing to draw in the window, if the UI can take
  their single flat point from `/v1/products` instead.

## Static publish

**Partly conflicts.** A `?region=` filter was the obvious next step, but the
static plan publishes fixed files (`history-30`, `-90`, `-365`); a region
filter would multiply them by the number of regions for little gain, since the
UI shows one region at a time but the files are cached anyway. So: make the
files smaller (fewer variants, compression), don't add a region split. The
size matters more once it's static, as the plan notes under "History file
size".
