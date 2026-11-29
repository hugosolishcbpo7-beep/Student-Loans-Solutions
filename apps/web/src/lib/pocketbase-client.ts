import PocketBase, { BaseAuthStore } from 'pocketbase';

const POCKETBASE_API_URL = '/hcgi/platform';

// Browser PocketBase access is anonymous and memory-only. Authentication is
// exclusively the server-managed Aetherion session cookie; never hydrate a
// PocketBase JWT from localStorage or persist one in browser storage.
const pocketbaseClient = new PocketBase(POCKETBASE_API_URL, new BaseAuthStore());
pocketbaseClient.autoCancellation(false);

export default pocketbaseClient;

export { pocketbaseClient, POCKETBASE_API_URL };
