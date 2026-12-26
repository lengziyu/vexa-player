import { describe, it, expect } from "vitest";
import {
  MAX_SAMPLE_EXCLUSIONS,
  MAX_WALL_TILES,
  RANDOM_HISTORY_LIMIT,
} from "../src/shared/contracts";
import {
  validateLibraryQuery,
  validateMediaSampleRequest,
} from "../src/shared/library-query";
describe("library query boundary", () => {
  it("accepts combined property filters and decimal durations", () => {
    const query = {
      favorites: true,
      orientation: "portrait",
      resolution: "fhd",
      status: "ready",
      minDuration: 600.001,
      maxDuration: 1800,
      offset: 100,
      limit: 200,
      ids: ["a".repeat(32)],
    };
    expect(validateLibraryQuery(query)).toEqual(query);
  });
  it("rejects malformed, inverted, unbounded and injectable queries", () => {
    for (const query of [
      null,
      [],
      { minDuration: 10, maxDuration: 1 },
      { minDuration: NaN },
      { limit: 201 },
      { offset: 1.5 },
      { ids: "not-an-array" },
      { ids: ["../invalid"] },
      { ids: Array(MAX_WALL_TILES + 1).fill("b".repeat(32)) },
      { status: "ready OR 1=1" },
      { resolution: "8k" },
      { sort: "name; DROP TABLE media" },
      { unknown: true },
      { favorites: "true" },
      { rootId: "../../" },
      { search: "x".repeat(1001) },
    ])
      expect(() => validateLibraryQuery(query)).toThrow();
  });
  it("validates sample size, filters and both bounded ID lists", () => {
    const id = "a".repeat(32);
    const request = {
      query: { favorites: true },
      count: MAX_WALL_TILES,
      exclude: [id],
      recent: [],
    };
    expect(validateMediaSampleRequest(request)).toEqual(request);
    for (const invalid of [
      null,
      [],
      {},
      { ...request, query: undefined },
      { ...request, query: { status: "invalid" } },
      { ...request, extra: true },
      { ...request, count: MAX_WALL_TILES + 1 },
      { ...request, count: 0 },
      { ...request, count: 1.1 },
      { ...request, count: "1" },
      { ...request, recent: [null] },
      { ...request, recent: Array(RANDOM_HISTORY_LIMIT + 1).fill(id) },
      { ...request, exclude: id },
      { ...request, exclude: ["../invalid"] },
      { ...request, exclude: Array(MAX_SAMPLE_EXCLUSIONS + 1).fill(id) },
    ])
      expect(() => validateMediaSampleRequest(invalid)).toThrow();
  });
});
