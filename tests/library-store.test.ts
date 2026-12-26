import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useLibrary } from "../src/stores/library";
import type {
  LibraryQuery,
  MediaItem,
  ScanProgress,
} from "../src/shared/contracts";
const records: MediaItem[] = Array.from({ length: 3000 }, (_, index) => ({
  id: index.toString(16).padStart(32, "0"),
  path: `${index}.mp4`,
  name: `${index}.mp4`,
  size: 1,
  mtime: 0,
  duration: 30,
  width: 1920,
  height: 1080,
  fps: 30,
  codec: "h264",
  audioCodec: null,
  status: "ready",
  thumbnail: false,
  favorite: index % 2 === 0,
  error: null,
}));
let query: ReturnType<typeof vi.fn>,
  scanListener: (event: ScanProgress) => void;
beforeEach(() => {
  setActivePinia(createPinia());
  query = vi.fn(async (input: LibraryQuery = {}) => {
    const filtered = records.filter(
      (m) =>
        (!input.search || m.name === input.search) &&
        (!input.ids || input.ids.includes(m.id)) &&
        (!input.status || input.status === "all" || input.status === m.status) &&
        (!input.favorites || m.favorite),
    );
    if (input.direction === "desc") filtered.reverse();
    return {
      total: filtered.length,
      items: filtered
        .slice(input.offset || 0, (input.offset || 0) + (input.limit || 100))
        .map((m) => ({ ...m })),
    };
  });
  vi.stubGlobal("window", {
    vexa: {
      queryLibrary: query,
      roots: async () => [],
      onScan: (callback: typeof scanListener) => {
        scanListener = callback;
        return () => {};
      },
      favorite: async () => {},
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("paged library state", () => {
  it('commits rectangular selections across unloaded pages and supports additive selection', async () => {
    const l = useLibrary(); await l.load();
    l.select(records[2]!);
    await l.selectIndices([98, 101, 302, 304, 1801]);
    expect([...l.selection.values()].map(item => item.name)).toEqual(['98.mp4', '101.mp4', '302.mp4', '304.mp4', '1801.mp4']);
    await l.selectIndices([5, 1801], true);
    expect(l.selection.size).toBe(6);
    expect(l.selection.has(records[5]!.id)).toBe(true);
    await l.selectIndices([]);
    expect(l.selection.size).toBe(0);
  });
  it("limits box selection to 32 ready videos in grid order and stops loading when full", async () => {
    const l = useLibrary();
    await l.load();
    l.itemAt(97)!.status = "pending";
    l.itemAt(98)!.status = "missing";
    query.mockClear();
    query.mockResolvedValueOnce({
      total: records.length,
      items: records.slice(100, 200).map((m, i) => i === 1 ? { ...m, status: "error" } : m),
    });
    const box = Array.from({ length: 500 }, (_, i) => 97 + i);
    expect(await l.selectIndices([100, ...box.reverse()])).toContain("已选满 32");
    expect(l.selectedItems).toEqual([records[99], records[100], ...records.slice(102, 132)]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(await l.selectIndices([2999], true)).toContain("已选满 32");
    expect(query).toHaveBeenCalledTimes(1);
    expect(l.selectedItems).toHaveLength(32);
  });
  it("preserves picks outside the drag box when adding and skips unavailable entries", async () => {
    const l = useLibrary();
    await l.load();
    l.select(records[150]!);
    l.itemAt(1)!.status = "error";
    expect(await l.selectIndices([1])).toContain("已保留原选择");
    expect(await l.selectIndices(Array.from({ length: 40 }, (_, i) => i), true)).toContain("已选满 32");
    expect(l.selectedItems).toEqual([records[150], records[0], ...records.slice(2, 32)]);
    await l.selectIndices([2, 4]);
    expect(l.selectedItems).toEqual([records[2], records[4]]);
  });
  it('does not commit an old drag selection after the filter changes mid-request', async () => {
    const l = useLibrary(); await l.load(); l.select(records[1]!);
    let finish!: (value: { total: number; items: MediaItem[] }) => void;
    query.mockImplementationOnce(() => new Promise(resolve => finish = resolve));
    const task = l.selectIndices([2999]);
    l.search = '1.mp4';
    finish({ total: 3000, items: [records[2999]!] });
    await expect(task).rejects.toThrow('列表已变化');
    expect([...l.selection.keys()]).toEqual([records[1]!.id]);
  });
  it('rejects a drag started while the old filtered page is still displayed', async () => {
    const l = useLibrary(); await l.load(); l.select(records[1]!);
    l.search = '2.mp4';
    await expect(l.selectIndices([0, 1])).rejects.toThrow('列表已变化');
    expect([...l.selection.keys()]).toEqual([records[1]!.id]);
  });
  it("loads visible ranges beyond the first page with bounded cache", async () => {
    const l = useLibrary();
    await l.load();
    for (let i = 100; i < 2900; i += 100) await l.loadRange(i, i + 30);
    expect(l.itemAt(2800)?.name).toBe("2800.mp4");
    expect(l.cachedCount).toBeLessThanOrEqual(700);
    expect(l.itemAt(0)?.name).toBe("0.mp4");
  });
  it("selects across page boundaries up to the wall limit in either direction", async () => {
    const l = useLibrary();
    await l.load();
    await l.selectRange(98, 102);
    expect(l.selection.size).toBe(5);
    expect(l.selection.has(records[102]!.id)).toBe(true);
    l.selection.clear();
    l.filters.onlyFavorites = true;
    await l.load();
    await l.selectRange(0, l.total - 1);
    expect(l.selection.size).toBe(32);
    expect([...l.selection.values()].every((m) => m.favorite)).toBe(true);
    l.selection.clear();
    await l.selectRange(102, 0);
    expect(l.selectedItems).toEqual(records.filter((m) => m.favorite).slice(71, 103).reverse());
  });
  it("fills in current sort order with one bounded read and preserves manual picks", async () => {
    const l = useLibrary();
    l.direction = "desc";
    await l.load();
    l.select(records[100]!);
    query.mockClear();
    await l.selectBatch();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.objectContaining({
      limit: 32, status: "ready", direction: "desc",
    }));
    expect(l.selectedItems).toEqual([records[100], ...records.slice(-31).reverse()]);
    expect(l.select(records[150]!)).toContain("最多选择 32");
    expect(l.selection.size).toBe(32);
    l.select(records[100]!);
    l.select(records[150]!);
    expect(l.selectedOrder.get(records[150]!.id)).toBe(32);
    l.promote(records[150]!.id);
    expect(l.selectedOrder.get(records[150]!.id)).toBe(1);
    expect(l.selectedOrder.get(records.at(-1)!.id)).toBe(2);
    expect(l.selection.size).toBe(32);
  });
  it("tracks filtered-out selections independently from visible pages, and skips unavailable files", async () => {
    const l = useLibrary();
    await l.load();
    l.select(records[2390]!);
    l.select(records[1]!);
    l.filters.onlyFavorites = true;
    await l.load();
    expect(l.hiddenCount).toBe(1);
    await l.selectBatch();
    expect(l.hiddenCount).toBe(0);
    expect(l.selectedItems[0]).toEqual(records[2390]);
    expect(l.selectedItems.every((m) => m.favorite)).toBe(true);
    l.filters.status = "missing";
    await l.load();
    expect(l.hiddenCount).toBe(32);
    expect(await l.selectBatch()).toContain("已保留原选择");
    expect(l.selection.size).toBe(32);
    l.selection.clear();
    for (const status of ["error", "pending", "missing"] as const)
      expect(l.select({ ...records[0]!, status })).toBeTruthy();
    expect(l.selection.size).toBe(0);
  });
  it("replaces a selection with a preset without changing the random playback scope", async () => {
    const l = useLibrary();
    l.randomScope = "all";
    l.filters.onlyFavorites = true;
    await l.load();
    await l.selectBatch("first", 9);
    expect(l.selectedItems).toEqual(records.filter((m) => m.favorite).slice(0, 9));
    const draw = [records[200], records[222]];
    window.vexa!.sampleMedia = vi.fn().mockResolvedValue(draw);
    expect(await l.selectBatch("random", 4)).toContain("只有 2 个");
    expect(window.vexa!.sampleMedia).toHaveBeenCalledWith({
      query: expect.objectContaining({ favorites: true, status: "ready" }),
      count: 4, exclude: [], recent: [],
    });
    expect(l.selectedItems).toEqual(draw);
    expect(l.randomScope).toBe("all");
    expect(() => l.selectBatch("first", 33)).toThrow();
  });
  it("keeps manual selections when a slow batch returns after a filter change", async () => {
    const l = useLibrary();
    await l.load();
    l.select(records[40]!);
    let release!: (page: { total: number; items: MediaItem[] }) => void;
    query.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const batch = l.selectBatch();
    l.search = "10.mp4";
    await l.load();
    release({ total: 3000, items: records.slice(0, 32) });
    expect(await batch).toContain("列表已变化");
    expect(l.selectedItems).toEqual([records[40]]);
    expect(l.selecting).toBe(false);
  });
  it("ignores obsolete page responses after the query changes", async () => {
    const l = useLibrary();
    let release!: (page: { total: number; items: MediaItem[] }) => void;
    query.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const old = l.load();
    l.search = "10.mp4";
    await l.load();
    release({ total: 3000, items: records.slice(0, 100) });
    await old;
    expect(l.total).toBe(1);
    expect(l.itemAt(0)?.name).toBe("10.mp4");
  });
  it("samples only the requested count with current or all-library filters and preserves scroll", async () => {
    const l = useLibrary();
    await l.load();
    await l.loadRange(500, 530);
    const reset = l.resetKey;
    await l.load();
    expect(l.itemAt(500)).toBeDefined();
    expect(l.resetKey).toBe(reset);
    l.filters.resolution = "fhd";
    l.filters.orientation = "portrait";
    l.filters.duration = "medium";
    l.filters.status = "ready";
    l.filters.onlyFavorites = true;
    const sample = vi.fn().mockResolvedValue([records[2001]]);
    window.vexa!.sampleMedia = sample;
    query.mockClear();
    const exclude = [records[1]!.id], recent = [records[2]!.id];
    expect(await l.sampleMedia(1, exclude, recent)).toEqual([records[2001]]);
    expect(sample).toHaveBeenCalledWith({
      count: 1, exclude, recent,
      query: expect.objectContaining({
        resolution: "fhd",
        orientation: "portrait",
        minDuration: 600.001,
        maxDuration: 1800,
        status: "ready",
        favorites: true,
      }),
    });
    l.randomScope = "all";
    await l.sampleMedia(2, [], []);
    expect(sample).toHaveBeenLastCalledWith({
      count: 2, query: {}, exclude: [], recent: [],
    });
    expect(query).not.toHaveBeenCalled();
  });
  it("discards a draw when the user changes scope or filters while it is pending", async () => {
    const l = useLibrary();
    window.vexa!.sampleMedia = vi.fn().mockResolvedValue([records[0]]);
    const first = l.sampleMedia(1, [], []);
    l.search = "10.mp4";
    expect(await first).toBeNull();
    const second = l.sampleMedia(1, [], []);
    l.randomScope = "all";
    expect(await second).toBeNull();
  });
  it("refreshes during a stream of scan progress instead of waiting for it to stop", async () => {
    vi.useFakeTimers();
    const l = useLibrary(),
      stop = l.subscribe(() => {});
    const event = {
      id: "scan",
      phase: "probe",
      discovered: 100,
      completed: 0,
      failed: 0,
      skipped: 0,
      cancelled: false,
    } as ScanProgress;
    scanListener(event);
    await vi.advanceTimersByTimeAsync(200);
    scanListener({ ...event, completed: 5 });
    await vi.advanceTimersByTimeAsync(200);
    expect(query).toHaveBeenCalled();
    stop();
  });
});
