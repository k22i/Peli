import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { QueryClient, type Query } from "@tanstack/react-query";
import type {
  AsyncStorage,
  PersistedClient,
  PersistQueryClientOptions,
} from "@tanstack/react-query-persist-client";

import { Service as Store } from "@bindings/store";
import { isIOS } from "@/lib/platform";

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: {
      // Keep this query's data across restarts. Set it on addon and sync
      // data, not on fast-changing or per-session data.
      persist?: boolean;
    };
  }
}

const minute = 60 * 1000;
const day = 24 * 60 * minute;

// Cap persisted detail queries (addon-meta, tmdb) so scrolling hundreds of
// anime/title cards doesn't bloat peli-query-cache and stall JSON.stringify.
const maxPersistedDetails = 60;

// Bump when the shape of persisted data changes; older caches are dropped.
export const cacheBuster = "1";

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Non-persisted queries (search, Live TV EPG, title-meta, etc.) are
        // reclaimed quickly once inactive; persisted queries explicitly opt in
        // to gcTime: 7 * day so hydrated data survives across restarts.
        gcTime: isIOS() ? 2 * minute : 10 * minute,
        staleTime: 60 * 1000,
      },
    },
  });
}

// Queries keyed "secrets" hold tokens from the keychain (lib/secrets.ts) and
// are never written to disk, even if marked meta.persist.
export function shouldPersistQuery(query: Query) {
  return (
    query.meta?.persist === true &&
    query.state.status === "success" &&
    query.queryKey[0] !== "secrets"
  );
}

function isDetailQuery(queryKey: readonly unknown[]): boolean {
  const head = queryKey[0];
  return head === "addon-meta" || head === "tmdb";
}

function serializePersistedClient(client: PersistedClient): string {
  const queries = client.clientState.queries;
  let detailCount = 0;
  for (const q of queries) {
    if (isDetailQuery(q.queryKey)) detailCount++;
  }
  if (detailCount <= maxPersistedDetails) {
    return JSON.stringify(client);
  }
  const core: typeof queries = [];
  const details: typeof queries = [];
  for (const q of queries) {
    if (isDetailQuery(q.queryKey)) details.push(q);
    else core.push(q);
  }
  details.sort((a, b) => (b.state.dataUpdatedAt ?? 0) - (a.state.dataUpdatedAt ?? 0));
  return JSON.stringify({
    ...client,
    clientState: {
      ...client.clientState,
      queries: [...core, ...details.slice(0, maxPersistedDetails)],
    },
  });
}

// The persisted cache lives in the Go store's cache bucket (#14), not
// localStorage, so it isn't capped at the webview's ~5 MB.
const storeCache: AsyncStorage = {
  getItem: (key) => Store.CacheGet(key),
  setItem: (key, value) => Store.CacheSet(key, value),
  removeItem: (key) => Store.CacheDelete(key),
};

export function createPersistOptions(
  storage: AsyncStorage = storeCache,
): Omit<PersistQueryClientOptions, "queryClient"> {
  return {
    persister: createAsyncStoragePersister({
      storage,
      key: "peli-query-cache",
      throttleTime: 3000,
      serialize: serializePersistedClient,
    }),
    maxAge: 7 * day,
    buster: cacheBuster,
    dehydrateOptions: { shouldDehydrateQuery: shouldPersistQuery },
  };
}
