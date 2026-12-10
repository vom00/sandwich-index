import "server-only";

import { unstable_cache } from "next/cache";

import { hasAdminCredentials } from "@/lib/firebase/admin";
import { getIndexSnapshot, type IndexSnapshot } from "@/lib/stores.server";

/**
 * The landing page's figures, cached.
 *
 * `getIndexSnapshot` reads both ends of the priced range (up to 250 stores
 * each) plus a count, so an uncached landing page cost about 500 document
 * reads per view, and twice that because the metadata asks too. On
 * Firestore's free tier (50,000 reads a day) that is a hundred visitors. The
 * figures only change when a price does, so they are cached for an hour and
 * dropped early when a visitor's report changes a store's price (the recompute
 * route). Feed prices and new stores from syncs wait for the hour: syncs come
 * too often while an area fills for each one to cost a re-read.
 *
 * Kept out of `stores.server` so scripts and tests that import the data layer
 * never load `next/cache`, which only works inside a Next.js server.
 */
export const INDEX_SNAPSHOT_TAG = "index-snapshot";

const cachedIndexSnapshot: (leaderLimit: number) => Promise<IndexSnapshot> = unstable_cache(
  async (leaderLimit: number) => getIndexSnapshot(undefined, leaderLimit),
  ["index-snapshot"],
  { revalidate: 3600, tags: [INDEX_SNAPSHOT_TAG] },
);

/** What the pages show when there is no database to read: nothing measured yet. */
const EMPTY_SNAPSHOT: IndexSnapshot = {
  trackedStoreCount: 0,
  pricedStoreCount: 0,
  staleStoreCount: 0,
  lowestPriceCents: null,
  highestPriceCents: null,
  spreadCents: null,
  cheapest: [],
  priciest: [],
};

/**
 * Preview deployments have no Admin credentials (they are set for Production
 * only), and `/` and `/about` are prerendered by `next build`, so reading
 * Firestore there failed every preview build. Outside production, a build or
 * server without credentials gets the empty snapshot instead. Production is
 * unchanged: with credentials it reads as before, and without them it still
 * throws, so a broken production build fails and the live deployment stays.
 */
export async function getCachedIndexSnapshot(leaderLimit: number): Promise<IndexSnapshot> {
  if (process.env.VERCEL_ENV !== "production" && !hasAdminCredentials()) {
    console.warn("[index-snapshot] no Firebase Admin credentials outside production; showing an empty snapshot");
    return EMPTY_SNAPSHOT;
  }
  return cachedIndexSnapshot(leaderLimit);
}
