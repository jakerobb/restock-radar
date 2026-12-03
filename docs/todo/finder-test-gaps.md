# Finder test gaps

`lib/switchFinder.ts` and `lib/injectorFinder.ts` have unit tests;
`lib/roleFinder.ts` (Find a gateway or controller, 128 lines) and
`lib/nvrFinder.ts` (Find an NVR) have none, and are covered only indirectly by
`roles.test.ts` and `nvrChecks.test.ts`. The largest untested components are
`RequirementForm`, `HistoryChart` and `SpecOverridesTab`.

## Fix

Unit tests for the two finders in the style of `switchFinder.test.ts`: the
cheapest pick, pairs, a too-small controller being replaced, "can't tell"
inputs. Then component tests for the three components, starting with
`SpecOverridesTab` since it writes data.

## Static publish

No conflict. The finders run in the browser and are unaffected.
