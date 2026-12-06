/**
 * Whole-system sync in the browser. The app's live event stream (state.tsx) calls `announceChange` for every committed
 * change in the tenant (any user, any browser tab); every mounted `useLoad` re-reads its data, and System Designer
 * changes (tabs, custom fields) re-apply without a page reload. Bursts are merged so a save that touches several
 * records refreshes the screens once.
 */
export const liveSync = new EventTarget();
let timer: ReturnType<typeof setTimeout> | null = null;
let designer = false;

export function announceChange(e: { type: string; payload?: Record<string, unknown> }) {
  if (e.type === 'data.changed' && e.payload?.area === 'designer') designer = true;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (designer) { designer = false; window.dispatchEvent(new Event('aeth:layout')); window.dispatchEvent(new Event('aeth:tabs')); }
    liveSync.dispatchEvent(new Event('change'));
  }, 400);
}
