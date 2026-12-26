import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { useWall } from "../src/stores/wall";
import { useLibrary } from "../src/stores/library";
import { useSettings } from "../src/stores/settings";
import type { MediaItem, MediaSampleRequest } from "../src/shared/contracts";
import type { PlayerEngine } from "../src/player/engine";
import type { WallHistoryEntry, WallSnapshot } from '../src/shared/wall-history';
const media = (id: string): MediaItem => ({
  id: id.repeat(32),
  path: `${id}.mp4`,
  name: `${id}.mp4`,
  size: 100,
  mtime: 0,
  duration: 60,
  width: 1920,
  height: 1080,
  fps: 30,
  codec: "h264",
  audioCodec: null,
  status: "ready",
  thumbnail: false,
  favorite: false,
  error: null,
});
function engine(): PlayerEngine {
  const element = { paused: true, error: null } as unknown as HTMLVideoElement;
  return {
    element,
    play: vi.fn(async () => {
      Object.assign(element, { paused: false });
    }),
    pause: vi.fn(() => Object.assign(element, { paused: true })),
    seek: vi.fn(),
    configure: vi.fn(),
    destroy: vi.fn(),
  };
}
function useSample(pool: MediaItem[]) {
  const sample = vi.fn(async ({ count, exclude }: MediaSampleRequest) =>
    pool.filter((item) => !exclude.includes(item.id)).slice(0, count),
  );
  vi.stubGlobal("window", { vexa: { sampleMedia: sample } });
  return sample;
}
function deferSample() {
  let release!: (items: MediaItem[]) => void;
  const response = new Promise<MediaItem[]>((resolve) => { release = resolve; });
  const sample = useSample([]).mockReturnValueOnce(response);
  return { sample, release };
}
beforeEach(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
  }));
  vi.stubGlobal("localStorage", { setItem: () => {} });
  vi.stubGlobal("document", {
    documentElement: { dataset: {}, classList: { toggle: () => {} } },
  });
  setActivePinia(createPinia());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("playback resource controls", () => {
  it('restores history without changing the previous wall layout and keeps clear history cleared', async () => {
    let rows: WallHistoryEntry[] = [];
    const draw = deferSample();
    vi.stubGlobal('window', { vexa: {
      sampleMedia: draw.sample,
      setSettings: async () => {},
      wallHistory: {
        list: async () => rows,
        save: async (id: string, value: WallSnapshot) => {
          rows = [{ ...JSON.parse(JSON.stringify(value)), id, createdAt: 1, updatedAt: 2 }, ...rows.filter(row => row.id !== id)];
          return rows;
        },
        restore: async (id: string) => ({ entry: rows.find(row => row.id === id)!, media: [media('a'), media('b')] }),
        clear: async () => { rows = []; },
        remove: async (id: string) => rows = rows.filter(row => row.id !== id),
      },
    } });
    const w = useWall(), settings = useSettings();
    try {
      await w.initHistory();
      settings.values.layout = 'grid';
      w.newWall([media('a')]);
      w.tiles[0]!.status = 'paused'; w.tiles[0]!.progress = 25; w.tiles[0]!.loop = true;
      w.toggleAll(false); await w.saveHistory();
      const firstId = rows[0]!.id;
      w.newWall([media('b')]); settings.values.layout = 'focus'; await w.saveHistory();
      const secondId = rows[0]!.id;
      const pending = w.shuffle();
      await nextTick();
      expect(draw.sample).toHaveBeenCalledTimes(1);
      await w.restoreHistory(firstId);
      draw.release([media('c')]);
      expect(await pending).toBeNull();
      expect(rows.find(row => row.id === secondId)?.layout).toBe('focus');
      expect(w.tiles[0]).toMatchObject({ media: { id: media('a').id }, startAt: 25, loop: true, paused: true });
      w.add(media('b'));
      expect(w.tiles[1]!.paused).toBe(true);
      await w.deleteHistory();
      w.tiles[0]!.progress = 27; await nextTick(); await w.saveHistory();
      expect(rows).toEqual([]);
      expect(w.history).toEqual([]);
    } finally { w.$dispose(); }
  });
  it("keeps the current video after ending by default and only changes it after opting in", async () => {
    vi.useFakeTimers();
    const sample = useSample([media("b")]);
    const w = useWall(), s = useSettings();
    expect(s.values.autoNext).toBe(false);
    expect(s.values.switchInterval).toBe(0);
    w.newWall([media("a")]);
    w.ended(w.tiles[0]!.id);
    await vi.runAllTimersAsync();
    expect(sample).not.toHaveBeenCalled();
    expect(w.tiles[0]).toMatchObject({ media: { id: media("a").id }, paused: true, status: "ended" });
    s.values.autoNext = true;
    w.newWall([media("a")]);
    w.ended(w.tiles[0]!.id);
    await vi.runAllTimersAsync();
    expect(w.tiles[0]!.media.id).toBe(media("b").id);
    expect(w.tiles[0]!.paused).toBe(false);
  });
  it("coalesces simultaneous intervals and endings, leaving paused and locked tiles alone", async () => {
    vi.useFakeTimers();
    const sample = useSample([media("e"), media("f")]);
    const w = useWall(), s = useSettings();
    s.values.autoNext = true;
    s.values.switchInterval = 30;
    w.newWall(["a", "b", "c", "d"].map(media));
    w.tiles[2]!.locked = true;
    w.toggle(w.tiles[3]!.id);
    for (const tile of w.tiles) {
      tile.playedSeconds = 29;
      w.tick(tile.id, 1, 60);
    }
    w.ended(w.tiles[0]!.id);
    await vi.runAllTimersAsync();
    expect(sample).toHaveBeenCalledTimes(1);
    expect(sample).toHaveBeenCalledWith(expect.objectContaining({ count: 2 }));
    expect(w.tiles.map((t) => t.media.name)).toEqual(["e.mp4", "f.mp4", "c.mp4", "d.mp4"]);
    expect(w.tiles.map((t) => t.paused)).toEqual([false, false, false, true]);
    w.tiles[2]!.locked = false;
    w.tick(w.tiles[2]!.id, 1.1, 60);
    await vi.runAllTimersAsync();
    expect(sample).toHaveBeenCalledTimes(1);
  });
  it("leaves a finished tile paused on an empty draw or failure without retrying", async () => {
    vi.useFakeTimers();
    const sample = useSample([]), w = useWall();
    useSettings().values.autoNext = true;
    w.newWall([media("a")]);
    const tile = w.tiles[0]!;
    w.ended(tile.id);
    await vi.runAllTimersAsync();
    expect(tile).toMatchObject({ status: "ended", paused: true });
    expect(w.autoNotice).toContain("不足");
    w.toggle(tile.id);
    sample.mockRejectedValueOnce(new Error("failed"));
    w.ended(tile.id);
    await vi.runAllTimersAsync();
    expect(sample).toHaveBeenCalledTimes(2);
    expect(tile).toMatchObject({ status: "ended", paused: true });
    expect(w.autoNotice).toContain("失败");
  });
  it("does not let a pending automatic draw override a later pause", async () => {
    vi.useFakeTimers();
    const { sample, release } = deferSample(), w = useWall();
    useSettings().values.autoNext = true;
    w.newWall([media("a")]);
    w.ended(w.tiles[0]!.id);
    await vi.advanceTimersByTimeAsync(50);
    expect(sample).toHaveBeenCalledTimes(1);
    w.toggleAll(false);
    release([media("b")]);
    await vi.runAllTimersAsync();
    expect(w.tiles[0]).toMatchObject({ media: media("a"), paused: true, status: "ended" });
  });
  it("keeps batch draws bounded and excludes occupied, locked and failed media when expanding", async () => {
    const sample = useSample(["a", "b", "c", "d"].map(media)), w = useWall();
    w.newWall([media("a"), media("b"), media("c")]);
    w.markError(w.tiles[2]!.id, "bad codec");
    w.tiles[0]!.locked = true;
    expect(await w.shuffle()).toEqual({ replaced: 1, requested: 2 });
    expect(w.tiles.map((t) => t.media.name)).toEqual(["a.mp4", "d.mp4", "c.mp4"]);
    w.remove(w.tiles[2]!.id);
    expect(await w.resize(4)).toBe(3);
    expect(sample).toHaveBeenLastCalledWith(expect.objectContaining({
      count: 2, exclude: [media("a").id, media("d").id, media("c").id],
      recent: [media("d").id],
    }));
    w.tiles.forEach((t) => { t.locked = true; });
    expect(await w.shuffle()).toBeNull();
    expect(sample).toHaveBeenCalledTimes(2);
  });
  it("serializes concurrent draws and lets the latest request for a tile win", async () => {
    const { sample, release } = deferSample(), w = useWall();
    w.newWall([media("a"), media("b")]);
    const a = w.tiles[0]!.id, b = w.tiles[1]!.id;
    const first = w.shuffle(a);
    await nextTick();
    expect(sample).toHaveBeenCalledTimes(1);
    sample.mockResolvedValueOnce([media("d")]).mockResolvedValueOnce([media("e")]);
    const second = w.shuffle(a), other = w.shuffle(b);
    release([media("c")]);
    expect(await first).toBeNull();
    await Promise.all([second, other]);
    expect(sample).toHaveBeenLastCalledWith(expect.objectContaining({
      count: 1, exclude: [media("d").id, media("b").id],
    }));
    expect(w.tiles.map((t) => t.media.name)).toEqual(["d.mp4", "e.mp4"]);
  });
  it("ignores stale draws after edits, lock changes, and a privacy hide followed by restore", async () => {
    const { sample, release } = deferSample(), w = useWall();
    w.newWall(["a", "b", "c", "d"].map(media));
    const pending = w.shuffle();
    await nextTick();
    expect(await w.shuffle()).toBeNull();
    expect(sample).toHaveBeenCalledTimes(1);
    w.replace(w.tiles[0]!.id, media("e"));
    w.tiles[1]!.locked = true;
    w.remove(w.tiles[2]!.id, true);
    w.restoreRemoved();
    release([media("e"), media("f")]);
    expect(await pending).toEqual({ replaced: 1, requested: 1 });
    expect(w.tiles.map((t) => t.media.name)).toEqual(["e.mp4", "b.mp4", "c.mp4", "f.mp4"]);
    const next = deferSample();
    const hidden = w.shuffle();
    await nextTick();
    w.hide();
    w.privacy = false;
    next.release([media("d")]);
    expect(await hidden).toBeNull();
    expect(w.tiles.every((t) => t.paused)).toBe(true);
    expect(w.tiles[0]!.media.name).toBe("e.mp4");
  });
  it("cancels obsolete expansion when a new wall replaces the old one", async () => {
    const { release } = deferSample(), w = useWall();
    w.newWall([media("a")]);
    const pending = w.resize(3);
    await nextTick();
    w.newWall([media("b")]);
    release([media("c"), media("d")]);
    expect(await pending).toBeNull();
    expect(w.tiles.map((t) => t.media.name)).toEqual(["b.mp4"]);
  });
  it("cancels both in-flight and queued draws when their source changes", async () => {
    const { sample, release } = deferSample(), w = useWall();
    w.newWall([media("a"), media("b")]);
    const first = w.shuffle(w.tiles[0]!.id), second = w.shuffle(w.tiles[1]!.id);
    await nextTick();
    useLibrary().randomScope = "all";
    release([media("c")]);
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(sample).toHaveBeenCalledTimes(1);
  });
  it("preserves playback intent across a natural end or error during manual shuffle", async () => {
    const { release } = deferSample(), w = useWall();
    w.newWall([media("a"), media("b"), media("c")]);
    const pending = w.shuffle();
    await nextTick();
    w.ended(w.tiles[0]!.id);
    w.markError(w.tiles[1]!.id, "bad codec");
    w.toggle(w.tiles[2]!.id);
    release([media("d"), media("e"), media("f")]);
    expect(await pending).toEqual({ replaced: 3, requested: 3 });
    expect(w.tiles.map((t) => t.paused)).toEqual([false, false, true]);
    w.markError(w.tiles[0]!.id, "bad codec");
    w.hide();
    w.privacy = false;
    w.replace(w.tiles[0]!.id, media("b"));
    expect(w.tiles.every((t) => t.paused)).toBe(true);
  });
  it("shrinks in one player sync and keeps the locked tile even when it is last", async () => {
    const w = useWall(), e = engine();
    w.newWall(["a", "b", "c", "d"].map(media));
    const last = w.tiles[3]!;
    last.locked = true;
    w.register(last.id, e);
    await nextTick();
    vi.mocked(e.configure).mockClear();
    await w.resize(1);
    expect(w.tiles).toEqual([last]);
    expect(w.focused).toBe(last.id);
    expect(e.configure).toHaveBeenCalledOnce();
  });
  it("preserves individual resume after pause-all, and retries failed playback", () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    w.toggleAll(false);
    const tile = w.tiles[1]!;
    w.toggle(tile.id);
    w.replace(tile.id, media("c"));
    expect(tile.paused).toBe(false);
    w.markError(tile.id, "read error");
    w.retry(tile.id);
    const e = engine();
    w.register(tile.id, e);
    expect(e.play).toHaveBeenCalledOnce();
    expect(w.tiles[0]!.paused).toBe(true);
  });
  it("undoes a removal at the original position and progress without changing other tiles", () => {
    const w = useWall();
    w.newWall([media("a"), media("b"), media("c")]);
    const first = w.tiles[0]!, other = w.tiles[1]!, otherEngine = engine();
    w.register(other.id, otherEngine);
    first.progress = 17;
    first.volume = 0.4;
    first.muted = true;
    first.speed = 3;
    first.locked = true;
    other.progress = 9;
    w.remove(first.id, true);
    expect(w.tiles.map(t => t.media.id)).toEqual([media("b").id, media("c").id]);
    expect(w.restoreRemoved()).toBeNull();
    expect(w.tiles[0]).toMatchObject({ id: first.id, startAt: 17, progress: 17, volume: 0.4, muted: true, speed: 3, locked: true });
    expect(w.tiles[1]).toBe(other);
    expect(other.progress).toBe(9);
    expect(otherEngine.seek).not.toHaveBeenCalled();
    expect(otherEngine.play).toHaveBeenCalledTimes(1);
    expect(w.removed).toBeNull();
  });
  it("undo respects a later global pause and privacy hide", () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    const first = w.tiles[0]!;
    w.remove(first.id, true);
    w.toggleAll(false);
    w.restoreRemoved();
    expect(w.tiles.every(t => t.paused)).toBe(true);
    w.remove(first.id, true);
    w.hide();
    w.restoreRemoved();
    expect(w.tiles.every(t => t.paused)).toBe(true);
    const e = engine();
    w.register(first.id, e);
    expect(e.configure).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true }));
  });
  it("expires undo, respects capacity and clears it when creating a new wall", () => {
    vi.useFakeTimers();
    try {
      const w = useWall();
      const pool = Array.from({ length: 33 }, (_, i) => ({ ...media("a"), id: i.toString(16).padStart(32, "0") }));
      w.newWall(pool.slice(0, 32));
      w.remove(w.tiles[0]!.id, true);
      w.add(pool[32]!);
      expect(w.restoreRemoved()).toContain("已满");
      expect(w.tiles).toHaveLength(32);
      vi.advanceTimersByTime(8000);
      expect(w.removed).toBeNull();
      w.remove(w.tiles[0]!.id, true);
      w.newWall([media("b")]);
      expect(w.removed).toBeNull();
      expect(w.restoreRemoved()).toContain("过期");
    } finally { vi.useRealTimers(); }
  });
  it("accepts 32 tiles and refuses overflow without changing the existing wall", () => {
    const w = useWall();
    const pool = Array.from({ length: 33 }, (_, i) => ({
      ...media("a"),
      id: i.toString(16).padStart(32, "0"),
    }));
    w.newWall(pool.slice(0, 32));
    expect(w.tiles).toHaveLength(32);
    w.toggleAll(false);
    const ids = w.tiles.map((tile) => tile.id);
    expect(w.add(pool[32]!)).toContain("32");
    expect(() => w.newWall(pool)).toThrow("32");
    expect(w.tiles.map((tile) => tile.id)).toEqual(ids);
    expect(w.tiles.every((tile) => tile.paused)).toBe(true);
  });
  it("resizes to 32 distinct candidates, validates the count and preserves locked tiles", async () => {
    const w = useWall();
    const pool = Array.from({ length: 40 }, (_, i) => ({
      ...media("a"),
      id: i.toString(16).padStart(32, "0"),
    }));
    const sample = useSample(pool);
    w.newWall(pool.slice(0, 3));
    const first = w.tiles[0]!;
    first.locked = true;
    for (const amount of [33, Infinity, NaN, 0, -1, 1.5])
      await expect(w.resize(amount)).rejects.toThrow();
    expect(w.tiles).toHaveLength(3);
    expect(sample).not.toHaveBeenCalled();
    expect(await w.resize(32)).toBe(32);
    expect(sample).toHaveBeenCalledWith(expect.objectContaining({ count: 29 }));
    expect(new Set(w.tiles.map((tile) => tile.media.id)).size).toBe(32);
    expect(await w.resize(24)).toBe(24);
    expect(sample).toHaveBeenCalledTimes(1);
    expect(w.tiles[0]!.id).toBe(first.id);
    expect(w.tiles[0]!.locked).toBe(true);
    w.newWall(pool.slice(0, 24));
    sample.mockResolvedValueOnce([]);
    expect(await w.resize(32)).toBe(24);
  });
  it("applies 3× and 5× to engines and new tiles while preserving pause state", () => {
    const w = useWall();
    w.newWall([media("a")]);
    const e = engine();
    w.register(w.tiles[0]!.id, e);
    w.toggleAll(false);
    for (const speed of [3, 5]) {
      w.setSpeed(speed);
      expect(e.configure).toHaveBeenLastCalledWith(
        expect.objectContaining({ speed }),
      );
      expect(w.tiles[0]!.paused).toBe(true);
    }
    w.add(media("b"));
    expect(w.tiles.every((tile) => tile.speed === 5 && tile.paused)).toBe(true);
    w.setSpeed(4);
    expect(w.tiles.every((tile) => tile.speed === 5)).toBe(true);
  });
  it("applies percentage seeking to different durations while preserving pause and lock state", () => {
    const w = useWall();
    w.newWall([media("a"), { ...media("b"), duration: 120 }]);
    const first = engine(),
      second = engine();
    w.register(w.tiles[0]!.id, first);
    w.register(w.tiles[1]!.id, second);
    w.tiles[0]!.locked = true;
    w.toggle(w.tiles[1]!.id);
    w.seekPercent(25);
    expect(first.seek).toHaveBeenLastCalledWith(15);
    expect(second.seek).toHaveBeenLastCalledWith(30);
    expect(w.tiles.map((t) => t.paused)).toEqual([false, true]);
    expect(w.tiles[0]!.locked).toBe(true);
    w.seekPercent(NaN);
    expect(w.tiles.map((t) => t.progress)).toEqual([15, 30]);
    w.seekPercent(150);
    expect(w.tiles.map((t) => t.progress)).toEqual([60, 120]);
  });
  it("seeks back from ended state without losing the selected replay position", () => {
    const w = useWall();
    w.newWall([media("a")]);
    const tile = w.tiles[0]!,
      e = engine();
    w.register(tile.id, e);
    w.ended(tile.id);
    w.seekPercent(50);
    expect(tile.status).toBe("paused");
    expect(tile.paused).toBe(true);
    w.toggle(tile.id);
    expect(e.seek).toHaveBeenLastCalledWith(30);
    expect(tile.paused).toBe(false);
  });
  it("applies unified speed to current and new tiles without resuming paused streams", () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    const e = engine();
    w.register(w.tiles[0]!.id, e);
    w.toggleAll(false);
    w.setSpeed(1.5);
    w.add(media("c"));
    expect(w.tiles.every((t) => t.speed === 1.5 && t.paused)).toBe(true);
    expect(e.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ speed: 1.5 }),
    );
    w.tiles[0]!.speed = 2;
    w.replace(w.tiles[0]!.id, media("d"));
    expect(w.tiles[0]!.speed).toBe(2);
    w.setSpeed(Infinity);
    expect(w.tiles[0]!.speed).toBe(2);
    w.newWall([media("a")]);
    expect(w.tiles[0]!.speed).toBe(1.5);
  });
  it("adjusts master volume while retaining individual levels, focus routing and privacy", () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    const first = engine(),
      second = engine();
    w.register(w.tiles[0]!.id, first);
    w.register(w.tiles[1]!.id, second);
    w.tiles[0]!.volume = 0.5;
    w.setVolume(0.4);
    expect(first.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ volume: 0.2, muted: false }),
    );
    expect(second.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ volume: 0.4, muted: true }),
    );
    w.setVolume(0);
    expect(w.muted).toBe(true);
    w.hide();
    w.setVolume(0.7);
    expect(first.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: true }),
    );
    expect(w.tiles.every((t) => t.paused)).toBe(true);
  });
  it("mixes all players independently of focus and restores focus-only routing", () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    const first = engine(),
      second = engine();
    w.register(w.tiles[0]!.id, first);
    w.register(w.tiles[1]!.id, second);
    w.setVolume(0.4);
    w.tiles[0]!.volume = 0.5;
    w.toggle(w.tiles[1]!.id);
    w.setMixedAudio(true);
    expect(first.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: false, volume: 0.2 }),
    );
    expect(second.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: false, volume: 0.4 }),
    );
    expect(w.tiles[1]!.paused).toBe(true);
    w.focus(w.tiles[1]!.id);
    expect(first.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: false }),
    );
    w.add(media("c"));
    const third = engine();
    w.register(w.tiles[2]!.id, third);
    expect(third.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: false }),
    );
    w.setMixedAudio(false);
    expect(first.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: true }),
    );
    expect(second.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: false }),
    );
    expect(third.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: true }),
    );
    expect(w.tiles[1]!.paused).toBe(true);
  });
  it("syncs master volume once per change and only reroutes the two affected players on focus", async () => {
    const w = useWall();
    w.newWall(["a", "b", "c"].map(media));
    const players = w.tiles.map((tile) => {
      const player = engine();
      w.register(tile.id, player);
      return player;
    });
    await nextTick();
    for (const player of players) vi.mocked(player.configure).mockClear();
    w.setVolume(0.4);
    w.setVolume(0.4);
    await nextTick();
    for (const player of players) expect(player.configure).toHaveBeenCalledOnce();
    w.focus(w.tiles[1]!.id);
    w.focus(w.tiles[1]!.id);
    await nextTick();
    expect(players.map((player) => vi.mocked(player.configure).mock.calls.length)).toEqual([2, 2, 1]);
    expect(players[0]!.configure).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true }));
    expect(players[1]!.configure).toHaveBeenLastCalledWith(expect.objectContaining({ muted: false }));
    w.toggleMute();
    await nextTick();
    for (const player of players)
      expect(player.configure).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true }));
  });
  it("keeps individual, global and privacy muting effective in mixed audio mode", () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    const first = engine(),
      second = engine();
    w.register(w.tiles[0]!.id, first);
    w.register(w.tiles[1]!.id, second);
    w.setVolume(0.6);
    w.tiles[1]!.muted = true;
    w.setMixedAudio(true);
    expect(first.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: false }),
    );
    expect(second.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: true }),
    );
    w.muted = true;
    w.sync();
    expect(first.configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ muted: true }),
    );
    w.hide();
    w.setVolume(0.6);
    w.setMixedAudio(false);
    w.setMixedAudio(true);
    for (const e of [first, second]) {
      expect(e.configure).toHaveBeenLastCalledWith(
        expect.objectContaining({ muted: true }),
      );
      expect(e.element.paused).toBe(true);
    }
  });
  it("does not downgrade an already playing stream when play-all is requested", () => {
    const w = useWall();
    w.newWall([media("a")]);
    const tile = w.tiles[0]!,
      e = engine();
    w.register(tile.id, e);
    tile.status = "playing";
    w.toggleAll(true);
    expect(tile.status).toBe("playing");
  });
  it("restores only automatically paused tiles, preserves user pauses and global pause", () => {
    const w = useWall();
    w.newWall([media("a"), media("b"), media("c")]);
    w.toggle(w.tiles[2]!.id);
    w.toggleResource();
    expect(w.tiles.map((t) => t.paused)).toEqual([false, true, true]);
    w.toggleResource();
    expect(w.tiles.map((t) => t.paused)).toEqual([false, false, true]);
    w.toggleResource();
    w.toggleAll(false);
    w.toggleResource();
    expect(w.tiles.every((t) => t.paused)).toBe(true);
  });
  it("combines zoom and resource suspensions without resuming hidden tiles", async () => {
    const w = useWall(),
      s = useSettings();
    w.newWall([media("a"), media("b"), media("c")]);
    s.values.pauseHidden = true;
    w.zoomed = w.tiles[1]!.id;
    await nextTick();
    expect(w.tiles.map((t) => t.paused)).toEqual([true, false, true]);
    w.toggleResource();
    expect(w.tiles.every((t) => t.paused)).toBe(true);
    w.zoomed = null;
    await nextTick();
    expect(w.tiles.map((t) => t.paused)).toEqual([false, true, true]);
    w.hide();
    w.privacy = false;
    w.toggleResource();
    expect(w.tiles.every((t) => t.paused)).toBe(true);
  });
  it("keeps the main tile playing after reordering in resource mode", async () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    w.toggleResource();
    w.main(w.tiles[1]!.id);
    await nextTick();
    expect(w.tiles.map((t) => t.paused)).toEqual([false, true]);
  });
  it("keeps replaced and newly added tiles suspended until restored", () => {
    const w = useWall();
    w.newWall([media("a"), media("b")]);
    w.toggleResource();
    const id = w.tiles[1]!.id;
    w.replace(id, media("c"));
    w.add(media("d"));
    expect(w.tiles.map((t) => t.paused)).toEqual([false, true, true]);
    w.toggleResource();
    expect(w.tiles.every((t) => !t.paused)).toBe(true);
  });
  it("preserves ended state across global pause and seeks to zero on replay", () => {
    const w = useWall();
    w.newWall([media("a")]);
    const tile = w.tiles[0]!,
      e = engine();
    w.register(tile.id, e);
    w.ended(tile.id);
    w.toggleAll(false);
    expect(tile.status).toBe("ended");
    w.toggleAll(true);
    expect(e.seek).toHaveBeenCalledWith(0);
    expect(tile.paused).toBe(false);
  });
  it("ignores obsolete play failures after media replacement and preserves specific errors", async () => {
    const w = useWall();
    w.newWall([media("a")]);
    const tile = w.tiles[0]!,
      e = engine();
    let reject!: (error: Error) => void;
    e.play = () => new Promise<void>((_, r) => (reject = r));
    w.register(tile.id, e);
    w.replace(tile.id, media("b"));
    reject(Object.assign(new Error("old"), { name: "NotAllowedError" }));
    await nextTick();
    await nextTick();
    expect(tile.paused).toBe(false);
    e.play = async () => {
      throw new Error("generic");
    };
    w.sync();
    w.markError(tile.id, "具体的编码错误");
    await nextTick();
    expect(tile.error).toBe("具体的编码错误");
  });
  it("does not count explicit small seeks as playback time", () => {
    const w = useWall();
    w.newWall([media("a")]);
    const id = w.tiles[0]!.id;
    w.tick(id, 1, 60);
    w.seek(id, 2.5);
    w.tick(id, 2.6, 60);
    expect(w.tiles[0]!.playedSeconds).toBeCloseTo(1.1);
  });
});
