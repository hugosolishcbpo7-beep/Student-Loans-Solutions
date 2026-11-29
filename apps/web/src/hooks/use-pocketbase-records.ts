import type { RecordModel } from 'pocketbase';
import { useCallback, useEffect, useRef, useState } from 'react';
import { authRequest } from '@/hooks/use-auth';
import { connectRealtime } from '@/lib/realtime-client';

type RecordsOptions = { sort?: string; leadId?: string; perPage?: number; realtime?: boolean; enabled?: boolean };
type RecordData = Record<string, unknown>;
type CollectionName = 'leads' | 'agreements';

/** Authenticated CRM data hook. No browser PocketBase client or token is used. */
export function usePocketbaseRecords<T extends RecordModel = RecordModel>(
  collection: CollectionName,
  { sort, leadId, perPage, realtime = false, enabled = true }: RecordsOptions = {},
) {
  const [records, setRecords] = useState<T[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [isLoading, setIsLoading] = useState(enabled);
  const [error, setError] = useState<unknown>(null);
  const request = useRef(0);

  const listPage = useCallback((requestedPage: number, requestedPerPage: number) =>
    authRequest({ resource: collection, operation: 'list', page: requestedPage, perPage: requestedPerPage, sort, leadId }, '/api/crm'),
  [collection, sort, leadId]);

  const load = useCallback(async () => {
    if (!enabled) { setRecords([]); setTotalItems(0); setIsLoading(false); return; }
    const current = ++request.current;
    setIsLoading(true); setError(null);
    try {
      if (perPage) {
        const result = await listPage(page, perPage);
        if (current === request.current) {
          setRecords((result.items || []) as T[]);
          setTotalPages(result.totalPages || 1);
          setTotalItems(result.totalItems || 0);
        }
      } else {
        const first = await listPage(1, 200);
        const items = [...(first.items || [])] as T[];
        const pages = Math.max(1, first.totalPages || 1);
        for (let nextPage = 2; nextPage <= pages; nextPage += 1) {
          const next = await listPage(nextPage, 200);
          items.push(...((next.items || []) as T[]));
        }
        if (current === request.current) {
          setRecords(items); setTotalPages(pages); setTotalItems(first.totalItems ?? items.length);
        }
      }
    } catch (loadError) {
      if (current === request.current) setError(loadError);
    } finally {
      if (current === request.current) setIsLoading(false);
    }
  }, [enabled, perPage, page, listPage]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!realtime || !enabled) return;
    const connection = connectRealtime({
      roomId: `crm:${collection}`,
      onMessage: message => { if (message.type === 'record' && message.collection === collection) void load(); },
    });
    return () => connection.close();
  }, [collection, realtime, enabled, load]);

  const mutate = useCallback(async (operation: 'create' | 'update' | 'delete', id?: string, data?: RecordData) => {
    const result = await authRequest({
      resource: collection, operation, ...(id ? { id } : {}), ...(data ? { data } : {}),
      ...(leadId ? { leadId } : {}),
    }, '/api/crm');
    await load();
    return result.item as T | undefined;
  }, [collection, leadId, load]);

  const create = useCallback((data: RecordData) => mutate('create', undefined, data), [mutate]);
  const update = useCallback((id: string, data: RecordData) => mutate('update', id, data), [mutate]);
  const remove = useCallback(async (id: string) => { await mutate('delete', id); }, [mutate]);

  return { records, isLoading, error, reload: load, page, setPage, totalPages, totalItems, create, update, remove };
}
