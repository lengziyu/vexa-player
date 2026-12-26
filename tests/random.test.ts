import { describe, expect, it } from "vitest";
import { randomStart } from "../src/core/random";
describe("random selection", () => {
  it("keeps random start inside bounds, with ten seconds left", () => {
    for (const duration of [0, 5, 10, 11, 20, 60, 1000, NaN])
      for (const sample of [0, 0.5, 0.99999]) {
        const start = randomStart(duration, true, () => sample);
        expect(Number.isFinite(start)).toBe(true);
        expect(start).toBeGreaterThanOrEqual(0);
        if (duration > 10) expect(duration - start).toBeGreaterThanOrEqual(10);
      }
    expect(randomStart(1000, false)).toBe(0);
  });
});
