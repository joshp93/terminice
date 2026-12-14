import { describe, expect, it } from "vitest";
import {
  readSuggestionCache,
  SUGGESTION_CACHE_TTL_MS,
  suggestionCacheKey,
  writeSuggestionCache,
} from "./suggestionCache";

describe("suggestion cache", () => {
  it("keys by directory and query so equal queries in other directories do not collide", () => {
    expect(suggestionCacheKey("D:\\one", "src")).not.toBe(suggestionCacheKey("D:\\two", "src"));
  });

  it("returns a fresh entry and drops one past its lifetime", () => {
    const cache = new Map();
    writeSuggestionCache(cache, "k", ["src/app.ts"], 1000);

    expect(readSuggestionCache(cache, "k", 1000 + SUGGESTION_CACHE_TTL_MS - 1)).toEqual([
      "src/app.ts",
    ]);
    expect(readSuggestionCache(cache, "k", 1000 + SUGGESTION_CACHE_TTL_MS)).toBeNull();
  });

  it("keeps the cache bounded by dropping the oldest entry", () => {
    const cache = new Map();
    for (let index = 0; index < 65; index += 1) {
      writeSuggestionCache(cache, `k${index}`, [], index);
    }

    expect(cache.size).toBe(64);
    expect(cache.has("k0")).toBe(false);
  });
});
