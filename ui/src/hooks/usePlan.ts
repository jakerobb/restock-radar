import { useCallback, useSyncExternalStore } from 'react';
import {
  addLine,
  changeVariant,
  ensureQty,
  lineFor,
  lineKey,
  removeLine,
  replaceLine,
  setAddOn,
  setOwned,
  setQty,
  substituteLines,
  type PlanLine,
} from '../lib/plan';
import { setDrives as giveDrives, type DriveNeed } from '../lib/drives';
import {
  createPlan,
  deletePlan,
  getActiveId,
  getDevices,
  getHosting,
  getIspMbps,
  getIspPort,
  getKeepDays,
  getPlan,
  getPlanName,
  getPlans,
  getPlugs,
  getPowering,
  renamePlan,
  selectPlan,
  setDevices,
  setHosting,
  setIspMbps,
  setIspPort,
  setKeepDays,
  setPlan,
  setPlanMoving,
  setPlugs,
  setPowering,
  subscribePlan,
} from '../lib/planStore';
import { MAX_DEVICES, type PlanDevice } from '../lib/devices';
import type { Powering } from '../lib/powering';
import type { Hosting, HostedRole, HostedWhere } from '../lib/roles';
import type { Product, Variant } from '../api/types';

/** The build plan being edited (one of several, kept in this browser), and the ways to change it. */
export function usePlan() {
  const lines = useSyncExternalStore(subscribePlan, getPlan);
  const hosting = useSyncExternalStore(subscribePlan, getHosting);
  const powering = useSyncExternalStore(subscribePlan, getPowering);
  const devices = useSyncExternalStore(subscribePlan, getDevices);
  const keepDays = useSyncExternalStore(subscribePlan, getKeepDays);
  const ispMbps = useSyncExternalStore(subscribePlan, getIspMbps);
  const ispPort = useSyncExternalStore(subscribePlan, getIspPort);
  const plugs = useSyncExternalStore(subscribePlan, getPlugs);
  const name = useSyncExternalStore(subscribePlan, getPlanName);
  const plans = useSyncExternalStore(subscribePlan, getPlans);
  const activeId = useSyncExternalStore(subscribePlan, getActiveId);
  const add = useCallback((line: PlanLine) => setPlan(addLine(getPlan(), line)), []);
  const remove = useCallback((key: string) => setPlan(removeLine(getPlan(), key)), []);
  const changeQty = useCallback((key: string, qty: number) => setPlan(setQty(getPlan(), key, qty)), []);
  const changeOwned = useCallback((key: string, owned: number) => setPlan(setOwned(getPlan(), key, owned)), []);
  /** Sets how many are owned of several lines at once, by their keys. */
  const markOwned = useCallback(
    (owned: Record<string, number>) =>
      setPlan(Object.entries(owned).reduce((plan, [key, n]) => setOwned(plan, key, n), getPlan())),
    [],
  );
  /** Puts a line in another's place, with its choice of what it plugs into and those of what plugs into it. */
  const become = useCallback(
    (key: string, next: PlanLine[], to: string) => setPlanMoving(next, [key], { row: to, host: to }),
    [],
  );
  const switchVariant = useCallback(
    (key: string, v: Variant) => {
      const line = getPlan().find((l) => lineKey(l) === key);
      if (line && v.sku !== line.sku) {
        become(key, changeVariant(getPlan(), key, v), lineKey({ ref: line.ref, sku: v.sku }));
      }
    },
    [become],
  );
  /** Says what a row's devices plug into (a line key), or with null leaves it to the checks. */
  const plugInto = useCallback((key: string, host: string | null) => {
    const next = { ...getPlugs() };
    if (host === null) {
      delete next[key];
    } else {
      next[key] = host;
    }
    setPlugs(next);
  }, []);
  /** Picks which of a product's linked products sits in the plan with it (none, with null). */
  const addOn = useCallback(
    (options: Product[], chosen: Product | null, qty: number) => setPlan(setAddOn(getPlan(), options, chosen, qty)),
    [],
  );
  /** Swaps one NVR's share of the drives (`key`, among the plan's `needs`; see shareDrives) for others, or none with null. */
  const setDrives = useCallback(
    (needs: DriveNeed[], key: string, to: PlanLine | null) => setPlan(giveDrives(getPlan(), needs, key, to)),
    [],
  );
  /** Sets how a line's switch is powered; for an adapter the store sells separately, the plan gets at least `qty` (one for each switch using it). */
  const power = useCallback((key: string, code: number, adapter: Product | null, qty: number) => {
    setPowering({ ...getPowering(), [key]: code });
    if (adapter) {
      setPlan(ensureQty(getPlan(), adapter, qty));
    }
  }, []);
  /** Makes a line another product of the same range, with the same quantity and in the same place. */
  const swapProduct = useCallback(
    (key: string, p: Product, qty: number) => {
      const line = lineFor(p, qty);
      if (line) {
        become(key, replaceLine(getPlan(), key, line), lineKey(line));
      }
    },
    [become],
  );
  /** Makes a line another (as from converting it to another region), keeping how it is powered. */
  const moveLine = useCallback(
    (key: string, to: PlanLine) => {
      become(key, replaceLine(getPlan(), key, to), lineKey(to));
      const powered = { ...getPowering() };
      const code = powered[key];
      if (code !== undefined) {
        delete powered[key];
        if (powered[lineKey(to)] === undefined) {
          powered[lineKey(to)] = code;
        }
        setPowering(powered);
      }
    },
    [become],
  );
  /**
   * Swaps lines for others, which go where the first of them was (or at the end, with none to replace). What was plugged into the old ones
   * goes on `host`, the first of the new that is a switch or gateway; with none, the first takes the old ones' own choice.
   */
  const substitute = useCallback(
    (keys: string[], to: PlanLine[], host?: string) =>
      setPlanMoving(
        substituteLines(getPlan(), keys, to),
        keys,
        host !== undefined ? { host } : { row: to[0] && lineKey(to[0]) },
      ),
    [],
  );
  /** Replaces the plan, where its controllers run (nowhere else, unless said) and the devices described in it (none, unless said). It has no footage target or internet connection. */
  const replace = useCallback(
    (next: PlanLine[], hosted: Hosting = {}, powered: Powering = {}, described: PlanDevice[] = []) => {
      setPlan(next);
      setHosting(hosted);
      setPowering(powered);
      setDevices(described);
      setKeepDays(undefined);
      setIspMbps(undefined);
      setIspPort(undefined);
      setPlugs({});
    },
    [],
  );
  /** Adds a described device, or changes the one with its id. */
  const putDevice = useCallback((d: PlanDevice) => {
    const now = getDevices();
    if (now.some((x) => x.id === d.id)) {
      setDevices(now.map((x) => (x.id === d.id ? d : x)));
    } else if (now.length < MAX_DEVICES) {
      setDevices([...now, d]);
    }
  }, []);
  const removeDevice = useCallback((id: string) => setDevices(getDevices().filter((x) => x.id !== id)), []);
  /** Runs a controller on your own machine instead of on a product; null to undo. */
  const host = useCallback((role: HostedRole, where: HostedWhere | null) => {
    const next = { ...getHosting() };
    if (where) {
      next[role] = where;
    } else {
      delete next[role];
    }
    setHosting(next);
  }, []);
  return {
    name,
    plans,
    activeId,
    rename: renamePlan,
    select: selectPlan,
    create: createPlan,
    destroy: deletePlan,
    lines,
    hosting,
    powering,
    devices,
    keepDays,
    setKeepDays,
    ispMbps,
    setIspMbps,
    ispPort,
    setIspPort,
    plugs,
    plugInto,
    putDevice,
    removeDevice,
    power,
    swapProduct,
    moveLine,
    substitute,
    add,
    remove,
    changeQty,
    changeOwned,
    markOwned,
    switchVariant,
    addOn,
    setDrives,
    replace,
    host,
  };
}
