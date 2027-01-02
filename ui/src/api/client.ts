import { ApiError } from './errors';
import { PUBLIC } from './site';
import { readSnapshot } from './snapshot';
import type {
  BackupResult,
  AddItemRequest,
  AddItemResult,
  Derived,
  HistoryResponse,
  Me,
  OverrideChange,
  OverrideRequest,
  ProductSpecsResponse,
  SpecOverride,
  SpecsGapsResponse,
  SpecsNotExpected,
  ProductsResponse,
  RefreshResult,
  StatusResponse,
  UnifiDevicesResponse,
} from './types';

export { ApiError };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (PUBLIC) {
    return publicRequest<T>(path, init);
  }
  const res = await fetch(path, init);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `Request failed (${res.status})`;
    throw new ApiError(message, res.status);
  }
  return body as T;
}

/** Who the public site takes everybody to be: nobody, who may change nothing, so no control that changes anything is shown. */
export const PUBLIC_ME: Me = { mode: 'closed', authenticated: false, open: false, roles: [], permissions: [] };

/** The public build's requests: what the API would answer, read from the published snapshot. Nothing can be changed. */
export async function publicRequest<T>(path: string, init?: RequestInit): Promise<T> {
  if ((init?.method ?? 'GET') !== 'GET') {
    throw new ApiError("That can't be changed on the public site", 405);
  }
  if (path === '/v1/me') {
    return PUBLIC_ME as T;
  }
  return readSnapshot<T>(path);
}

export const getProducts = () => request<ProductsResponse>('/v1/products');

export const getStatus = () => request<StatusResponse>('/v1/status');

export const getDerived = () => request<Derived[]>('/v1/derived');

export const getProductSpecs = (region: string, slug: string) =>
  request<ProductSpecsResponse>(`/v1/products/${encodeURIComponent(region)}/${encodeURIComponent(slug)}/specs`);

export const getHistory = (days: number) => request<HistoryResponse>(`/v1/history?days=${days}`);

export const addItem = (req: AddItemRequest) =>
  request<AddItemResult>('/v1/items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });

/** Asks the server to read one tracked product from the store now. */
export const refreshProduct = (region: string, slug: string) =>
  request<RefreshResult>(`/v1/products/${encodeURIComponent(region)}/${encodeURIComponent(slug)}/refresh`, {
    method: 'POST',
  });

export const getMe = () => request<Me>('/v1/me');

export const putOverride = (req: OverrideRequest) =>
  request<SpecOverride>('/v1/overrides', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });

/** Every override in the database. */
export const getOverrides = () => request<SpecOverride[]>('/v1/overrides');

export const deleteOverride = (id: number) => request<null>(`/v1/overrides/${id}`, { method: 'DELETE' });

export const getOverrideHistory = (region: string, slug: string) =>
  request<OverrideChange[]>(
    `/v1/overrides/history?region=${encodeURIComponent(region)}&slug=${encodeURIComponent(slug)}`,
  );

export const getSpecsGaps = () => request<SpecsGapsResponse>('/v1/specs/gaps');

/** Says no tech specs are expected for a product (by its slug in any region; it is covered in every region). */
export const markSpecsNotExpected = (slug: string, reason = '') =>
  request<SpecsNotExpected>('/v1/specs/not-expected', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, reason }),
  });

export const unmarkSpecsNotExpected = (slug: string) =>
  request<null>(`/v1/specs/not-expected/${encodeURIComponent(slug)}`, { method: 'DELETE' });

const pinPath = (region: string, id: string) =>
  `/v1/categories/${encodeURIComponent(region)}/${encodeURIComponent(id)}/pin`;

/** Pins a category page hot, so the server reads it every minute between cycles. */
export const pinCategory = (region: string, id: string) => request<null>(pinPath(region, id), { method: 'PUT' });

export const unpinCategory = (region: string, id: string) => request<null>(pinPath(region, id), { method: 'DELETE' });

/** Has the server back up its database now. */
export const backUp = () => request<BackupResult>('/v1/backups', { method: 'POST' });

export const getUnifiDevices = () => request<UnifiDevicesResponse>('/v1/unifi-devices');
