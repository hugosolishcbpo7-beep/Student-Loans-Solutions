export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

let tenantHeader: string | null = null;
export const setActingTenant = (id: string | null) => { tenantHeader = id; };
/** Headers for a direct fetch (PDF viewers) acting in the same tenant as `api()`. */
export const tenantHeaders = (): Record<string, string> => (tenantHeader ? { 'x-aetherion-tenant': tenantHeader } : {});

export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    credentials: 'same-origin',
    headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(tenantHeader ? { 'x-aetherion-tenant': tenantHeader } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const ct = r.headers.get('content-type') ?? '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok && r.status !== 202) {
    const e = (data as any)?.error ?? {};
    if (r.status === 401 && e.code !== 'invalid_credentials' && e.code !== 'mfa_required' && !path.startsWith('/auth/')) window.dispatchEvent(new Event('aeth:unauthorized'));
    throw new ApiError(r.status, e.code ?? 'error', e.message ?? `HTTP ${r.status}`, e.details ?? (data as any));
  }
  return data as T;
}

export const money = (minor: number, cur = 'USD') => new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format((minor ?? 0) / 100);
export const when = (d?: string | null) => (d ? new Date(d).toLocaleString() : '—');

/** Authenticated, tenant-aware file download (exports, documents). */
export async function download(path: string, filename: string) {
  const r = await fetch(`/api${path}`, { credentials: 'same-origin', headers: tenantHeader ? { 'x-aetherion-tenant': tenantHeader } : {} });
  if (!r.ok) throw new ApiError(r.status, 'download_failed', `Download failed (HTTP ${r.status})`);
  const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
