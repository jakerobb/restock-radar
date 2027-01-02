import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import {
  addItem,
  backUp,
  deleteOverride,
  getDerived,
  getHistory,
  getMe,
  getOverrides,
  getOverrideHistory,
  getProductSpecs,
  getProducts,
  getSpecsGaps,
  getStatus,
  getUnifiDevices,
  markSpecsNotExpected,
  pinCategory,
  putOverride,
  refreshProduct,
  unmarkSpecsNotExpected,
  unpinCategory,
} from './client';
import { PUBLIC } from './site';
import { checkForNewSnapshot, onNewSnapshot } from './snapshot';
import type { OverrideRequest, Permission, SpecEntry } from './types';

const productsKey = ['products'] as const;

/**
 * How often the page re-reads state; the server itself polls every 5 minutes. The public site reads nothing again
 * until there is a newer snapshot (useSnapshotUpdates), since a snapshot never changes.
 */
const REFRESH_MS = PUBLIC ? false : 30_000;

/** How long what was read stays fresh: on the public site, until there is a newer snapshot. */
const fresh = (ms: number) => (PUBLIC ? Infinity : ms);

export function useProducts() {
  return useQuery({ queryKey: productsKey, queryFn: getProducts, refetchInterval: REFRESH_MS, staleTime: fresh(0) });
}

export function useStatus(enabled = true) {
  return useQuery({
    queryKey: ['status'],
    queryFn: getStatus,
    refetchInterval: REFRESH_MS,
    staleTime: fresh(0),
    enabled,
  });
}

/**
 * The last `days` of history. Switching ranges keeps showing the previous range's
 * charts until the new one arrives, so the page never flashes empty.
 */
export function useHistory(days: number) {
  return useQuery({
    queryKey: ['history', days],
    queryFn: () => getHistory(days),
    refetchInterval: REFRESH_MS,
    staleTime: fresh(0),
    placeholderData: keepPreviousData,
  });
}

export function useAddProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: addItem,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: productsKey }),
        queryClient.invalidateQueries({ queryKey: ['status'] }),
      ]),
  });
}

/** Every product's derived specs. Specs change rarely (the server re-reads them weekly), so this is fetched once and kept. */
export function useDerived() {
  return useQuery({ queryKey: ['derived'], queryFn: getDerived, staleTime: fresh(10 * 60_000) });
}

const specsQuery = (region: string, slug: string) => ({
  queryKey: ['specs', region, slug],
  queryFn: () => getProductSpecs(region, slug),
  staleTime: fresh(60_000),
});

export function useProductSpecs(region: string, slug: string) {
  return useQuery(specsQuery(region, slug));
}

/** Several products' specifications, in the order asked for; undefined for one not (or not yet) read. */
export function useSpecsOf(products: { region: string; slug: string }[]) {
  return useQueries({
    queries: products.map((p) => specsQuery(p.region, p.slug)),
    combine: (results) => ({
      specs: results.map((r): SpecEntry[] | undefined => r.data?.specs),
      isPending: results.some((r) => r.isPending),
      isError: results.some((r) => r.isError),
    }),
  });
}

/**
 * Reads one product from the store now. What came back may differ in price,
 * stock, history and specification, so every view of them is read again.
 */
export function useRefreshProduct(region: string, slug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => refreshProduct(region, slug),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: productsKey }),
        queryClient.invalidateQueries({ queryKey: ['specs', region, slug] }),
        queryClient.invalidateQueries({ queryKey: ['derived'] }),
        queryClient.invalidateQueries({ queryKey: ['overrides'] }),
        queryClient.invalidateQueries({ queryKey: ['history'] }),
      ]),
  });
}

/** Who the server takes the caller to be, and what they may do. */
export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: getMe, staleTime: 5 * 60_000, retry: false });
}

/**
 * Whether the caller may do something. False until the server has said so, so a
 * control that would be refused is never offered, even for a moment.
 */
export function useCan(permission: Permission): boolean {
  return useMe().data?.permissions.includes(permission) ?? false;
}

/** What changing an override can change: the product's specification, what is derived from it, and the history. */
function useRefreshAfterOverrideChange(region: string, slug: string) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['specs', region, slug] }),
      queryClient.invalidateQueries({ queryKey: ['derived'] }),
      queryClient.invalidateQueries({ queryKey: ['override-history', region, slug] }),
    ]);
}

/** Every override, for every product. */
export function useOverrides() {
  return useQuery({ queryKey: ['overrides'], queryFn: getOverrides });
}

export function useSaveOverride(region: string, slug: string) {
  const refresh = useRefreshAfterOverrideChange(region, slug);
  return useMutation({ mutationFn: (req: OverrideRequest) => putOverride(req), onSuccess: refresh });
}

export function useDeleteOverride(region: string, slug: string) {
  const refresh = useRefreshAfterOverrideChange(region, slug);
  return useMutation({ mutationFn: (id: number) => deleteOverride(id), onSuccess: refresh });
}

/** The changes made to a product's overrides, newest first; only those who may review them can read it. */
export function useOverrideHistory(region: string, slug: string, enabled: boolean) {
  return useQuery({
    queryKey: ['override-history', region, slug],
    queryFn: () => getOverrideHistory(region, slug),
    enabled,
  });
}

/** The products with no tech specs, and those marked as having none to expect. */
export function useSpecsGaps() {
  return useQuery({ queryKey: ['specs-gaps'], queryFn: getSpecsGaps, staleTime: fresh(5 * 60_000) });
}

/** Marks a product (in every region) as having no tech specs to expect, or takes the mark off. */
export function useSetSpecsNotExpected() {
  const queryClient = useQueryClient();
  const done = () => queryClient.invalidateQueries({ queryKey: ['specs-gaps'] });
  return {
    mark: useMutation({
      mutationFn: (v: { slug: string; reason?: string }) => markSpecsNotExpected(v.slug, v.reason),
      onSuccess: done,
    }),
    unmark: useMutation({ mutationFn: (slug: string) => unmarkSpecsNotExpected(slug), onSuccess: done }),
  };
}

/** Pins or unpins a category page hot; the status page, which says which are pinned, is read again after. */
export function usePinCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { region: string; id: string; pinned: boolean }) =>
      v.pinned ? pinCategory(v.region, v.id) : unpinCategory(v.region, v.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['status'] }),
  });
}

/** Backs up the database on demand. */
export function useBackUp() {
  return useMutation({ mutationFn: backUp });
}

/** Ubiquiti's device list, for the UniFi import; read only once it is wanted, and kept, since it changes with new models. */
export function useUnifiDevices(enabled: boolean) {
  return useQuery({ queryKey: ['unifi-devices'], queryFn: getUnifiDevices, enabled, staleTime: fresh(60 * 60_000) });
}

/**
 * On the public site, looks for a newer snapshot every 30 seconds while the page is in view (and when it comes
 * back into view), and when there is one, reads everything again from it. Mounted once, at the root.
 */
export function useSnapshotUpdates() {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!PUBLIC) {
      return;
    }
    return onNewSnapshot(
      () =>
        void queryClient.invalidateQueries({
          predicate: (q) => q.queryKey[0] !== 'snapshot' && q.queryKey[0] !== 'me',
        }),
    );
  }, [queryClient]);
  useQuery({
    queryKey: ['snapshot'],
    queryFn: async () => {
      await checkForNewSnapshot();
      return null;
    },
    enabled: PUBLIC,
    refetchInterval: 30_000,
  });
}
