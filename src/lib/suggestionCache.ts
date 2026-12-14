/** How long a cached suggestion list is reused. */
export const SUGGESTION_CACHE_TTL_MS = 30_000;

/** The most lists one cache keeps before dropping its oldest entry. */
const SUGGESTION_CACHE_LIMIT = 64;

/** One cached list of suggestions and when it was stored. */
export type CachedSuggestions = {
  at: number;
  paths: string[];
};

/**
 * Builds the key a suggestion list is cached under.
 *
 * @param dir - The session's working directory.
 * @param query - What has been typed after the `@`.
 * @returns The cache key.
 */
export function suggestionCacheKey(dir: string, query: string): string {
  return `${dir}\0${query}`;
}

/**
 * Reads a suggestion list from the cache when it is still fresh.
 *
 * @param cache - The cache to read.
 * @param key - The key the list was stored under.
 * @param now - The current time in milliseconds.
 * @returns A copy of the cached paths, or null when there is no fresh entry.
 */
export function readSuggestionCache(
  cache: Map<string, CachedSuggestions>,
  key: string,
  now: number,
): string[] | null {
  const cached = cache.get(key);
  if (!cached || now - cached.at >= SUGGESTION_CACHE_TTL_MS) return null;
  return [...cached.paths];
}

/**
 * Stores a suggestion list in the cache, dropping the oldest entry when full.
 *
 * @param cache - The cache to write to.
 * @param key - The key to store the list under.
 * @param paths - The paths to cache.
 * @param now - The current time in milliseconds.
 */
export function writeSuggestionCache(
  cache: Map<string, CachedSuggestions>,
  key: string,
  paths: string[],
  now: number,
): void {
  cache.set(key, { at: now, paths: [...paths] });
  while (cache.size > SUGGESTION_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}
