import { defineStore } from "pinia";
import { computed, onScopeDispose, ref, watch } from "vue";
import type { MediaItem, TileState } from "../shared/contracts";
import {
  MAX_SAMPLE_EXCLUSIONS,
  MAX_WALL_TILES,
  PLAYBACK_SPEEDS,
  RANDOM_HISTORY_LIMIT,
} from "../shared/contracts";
import type { PlayerEngine } from "../player/engine";
import { randomStart } from "../core/random";
import { useLibrary } from "./library";
import { useSettings } from "./settings";
import type { WallHistoryEntry, WallSnapshot } from '../shared/wall-history';

interface ShuffleTarget {
  tile: TileState;
  automatic: boolean;
}

export const useWall = defineStore("wall", () => {
  const settings = useSettings(),
    library = useLibrary(),
    tiles = ref<TileState[]>([]),
    focused = ref<string | null>(null),
    zoomed = ref<string | null>(null),
    muted = ref(true),
    volume = ref(0.65),
    unifiedSpeed = ref(1),
    mixedAudio = ref(false),
    privacy = ref(false),
    hovered = ref<string | null>(null),
    resourceMode = ref(false),
    quality = ref<
      Record<
        string,
        { frames: number; dropped: number; ratio: number; struggling: boolean }
      >
    >({});
  const recent: string[] = [],
    engines = new Map<string, PlayerEngine>(),
    knownFailures = new Set<string>(),
    manualPaused = new Map<string, boolean>(),
    pendingPlay = new Map<
      string,
      { mediaId: string; engine: PlayerEngine; task: Promise<void> }
    >();
  const playing = computed(() =>
    tiles.value.some(
      (t) => !t.paused && t.status !== "error" && t.status !== "ended",
    ),
  );
  const pausedByAll = ref(false),
    shuffling = ref(false),
    autoNotice = ref("");
  const pendingShuffle = new Map<string, ShuffleTarget>(),
    automaticBatch = new Set<ShuffleTarget>();
  let autoTimer: ReturnType<typeof setTimeout> | undefined,
    resizeRevision = 0,
    sampleQueue = Promise.resolve();
  function cancelSampling(): void {
    clearTimeout(autoTimer);
    autoTimer = undefined;
    automaticBatch.clear();
    pendingShuffle.clear();
    resizeRevision++;
  }
  watch(() => library.sampleQuery, cancelSampling, { flush: "sync" });
  onScopeDispose(cancelSampling);
  const removed = ref<{ tile: TileState; index: number; paused: boolean } | null>(null);
  const history = ref<WallHistoryEntry[]>([]), historyError = ref('');
  let historyId: string | null = null, historyReady = false, historyRevision = 0;
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  let historyInterval: ReturnType<typeof setInterval> | undefined;
  let historyWrites: Promise<void> = Promise.resolve();
  function snapshot(): WallSnapshot {
    return {
      tiles: tiles.value.map(tile => ({ mediaId: tile.media.id, name: tile.media.name,
        progress: tile.status === 'loading' ? tile.startAt : tile.progress,
        speed: tile.speed, volume: tile.volume, muted: tile.muted, loop: tile.loop,
        locked: tile.locked, paused: !!manualPaused.get(tile.id) })),
      layout: settings.values.layout, fit: settings.values.fit,
      focusedIndex: Math.max(0, tiles.value.findIndex(tile => tile.id === focused.value)),
      muted: muted.value, volume: volume.value, mixedAudio: mixedAudio.value,
    };
  }
  function saveHistory(): Promise<void> {
    clearTimeout(historyTimer);
    if (!historyReady || !historyId || !tiles.value.length || !window.vexa?.wallHistory) return historyWrites;
    const id = historyId, value = snapshot(), revision = historyRevision;
    // Capture now, and serialize writes so an old wall cannot overwrite a later one.
    historyWrites = historyWrites.catch(() => {}).then(async () => {
      const rows = await window.vexa!.wallHistory.save(id, value);
      if (revision === historyRevision) { history.value = rows; historyError.value = ''; }
    }).catch(error => {
      historyError.value = error instanceof Error ? error.message : '历史保存失败';
    });
    return historyWrites;
  }
  function beginHistory(): void {
    if (historyReady) historyId = crypto.randomUUID().replaceAll('-', '');
  }
  async function initHistory(): Promise<void> {
    if (!window.vexa?.wallHistory || historyReady) return;
    try {
      history.value = await window.vexa.wallHistory.list();
      historyReady = true;
      historyInterval = setInterval(() => { void saveHistory(); }, 5000);
    } catch { historyError.value = '播放墙历史暂时不可用'; }
  }
  async function deleteHistory(id?: string): Promise<void> {
    clearTimeout(historyTimer);
    ++historyRevision;
    if (!id || id === historyId) historyId = null;
    // Finish already queued saves before deletion; cleared history must stay cleared.
    await historyWrites;
    if (!window.vexa?.wallHistory) return;
    if (id) history.value = await window.vexa.wallHistory.remove(id);
    else { await window.vexa.wallHistory.clear(); history.value = []; }
    historyError.value = '';
  }
  async function restoreHistory(id: string): Promise<string | null> {
    if (!window.vexa?.wallHistory) return '请在桌面版中恢复播放墙';
    await saveHistory();
    const { entry, media } = await window.vexa.wallHistory.restore(id);
    const available = new Map(media.map(item => [item.id, item]));
    const restored = entry.tiles.flatMap((saved, index) => {
      const item = available.get(saved.mediaId);
      return item ? [{ saved, item, index }] : [];
    });
    if (!restored.length) throw new Error('这组视频暂时不可用，请检查文件或外接盘');
    const previousHistoryId = historyId;
    historyId = null;
    try { await settings.set({ layout: entry.layout, fit: entry.fit }); }
    catch (error) { historyId = previousHistoryId; throw error; }
    newWall(restored.map(item => item.item));
    historyId = entry.id;
    tiles.value.forEach((tile, index) => {
      const saved = restored[index]!.saved;
      const progress = Math.min(saved.progress, Math.max(0, (tile.media.duration || 0) - .1));
      Object.assign(tile, { startAt: progress, progress, speed: saved.speed, volume: saved.volume,
        muted: saved.muted, loop: saved.loop, locked: saved.locked, paused: saved.paused || privacy.value });
      manualPaused.set(tile.id, saved.paused);
    });
    volume.value = entry.volume;
    muted.value = entry.muted;
    mixedAudio.value = entry.mixedAudio;
    pausedByAll.value = tiles.value.every(tile => tile.paused);
    focused.value = tiles.value[restored.findIndex(item => item.index === entry.focusedIndex)]?.id ?? tiles.value[0]!.id;
    sync();
    await saveHistory();
    const missing = entry.tiles.length - restored.length;
    return missing ? `已恢复 ${restored.length} 个画面，跳过 ${missing} 个不可用视频` : null;
  }
  // The periodic save captures progress. Avoid reading it here so each
  // timeupdate doesn't rebuild and serialize the entire wall.
  watch(
    () => [
      settings.values.layout, settings.values.fit, focused.value,
      muted.value, volume.value, mixedAudio.value,
      ...tiles.value.flatMap(tile => [
        tile.id, tile.media.id, tile.media.name, tile.speed, tile.volume,
        tile.muted, tile.loop, tile.locked, tile.paused,
      ]),
    ],
    () => {
      clearTimeout(historyTimer);
      if (historyReady && historyId) historyTimer = setTimeout(() => { void saveHistory(); }, 250);
    },
  );
  onScopeDispose(() => { clearTimeout(historyTimer); clearInterval(historyInterval); });
  let removalTimer: ReturnType<typeof setTimeout> | undefined;
  function dismissRemoval(): void {
    clearTimeout(removalTimer);
    removalTimer = undefined;
    removed.value = null;
  }
  onScopeDispose(dismissRemoval);
  let count = 0;
  function sourceState(media: MediaItem) {
    return {
      media,
      progress: 0,
      duration: media.duration || 0,
      playedSeconds: 0,
      status: "loading" as const,
      error: null,
      startAt: randomStart(media.duration || 0, settings.values.randomStart),
    };
  }
  function create(media: MediaItem, paused: boolean): TileState {
    const id = `tile-${++count}`;
    manualPaused.set(id, paused);
    return {
      id,
      ...sourceState(media),
      paused,
      muted: false,
      volume: 1,
      speed: unifiedSpeed.value,
      locked: false,
      loop: false,
    };
  }
  function suspended(id: string): boolean {
    return (
      (resourceMode.value && id !== tiles.value[0]?.id) ||
      (settings.values.pauseHidden && !!zoomed.value && id !== zoomed.value)
    );
  }
  function applyPause(tile: TileState): void {
    tile.paused =
      !!manualPaused.get(tile.id) ||
      suspended(tile.id) ||
      privacy.value ||
      tile.status === "error" ||
      tile.status === "ended";
    if (tile.paused && tile.status === "playing") tile.status = "paused";
  }
  function sync(): void {
    for (const tile of tiles.value) syncPlayer(tile);
  }
  function syncTile(id: string): void {
    const tile = tiles.value.find((entry) => entry.id === id);
    if (tile) syncPlayer(tile);
  }
  function syncPlayer(tile: TileState): void {
    applyPause(tile);
    const engine = engines.get(tile.id);
    if (!engine) return;
    engine.configure({
      muted:
        privacy.value ||
        muted.value ||
        tile.muted ||
        (!mixedAudio.value && tile.id !== focused.value),
      volume: tile.volume * volume.value,
      speed: tile.speed,
      loop: tile.loop,
    });
    if (tile.paused || privacy.value) {
      if (!engine.element.paused) engine.pause();
    } else if (
      engine.element.paused &&
      !(
        pendingPlay.get(tile.id)?.engine === engine &&
        pendingPlay.get(tile.id)?.mediaId === tile.media.id
      )
    ) {
      const mediaId = tile.media.id;
      const task = engine.play();
      pendingPlay.set(tile.id, { mediaId, engine, task });
      void task
        .catch((error) => {
          if (
            pendingPlay.get(tile.id)?.task !== task ||
            engines.get(tile.id) !== engine ||
            tile.media.id !== mediaId ||
            tile.status === "error" ||
            tile.paused
          )
            return;
          if ((error as DOMException).name === "NotAllowedError") {
            manualPaused.set(tile.id, true);
            tile.paused = true;
            tile.status = "paused";
          } else if (
            (error as DOMException).name !== "AbortError" &&
            engine.element.error
          ) {
            markError(tile.id, "无法播放此视频，请检查编码或文件状态");
          }
        })
        .finally(() => {
          if (pendingPlay.get(tile.id)?.task === task)
            pendingPlay.delete(tile.id);
        });
    }
  }
  // Audio controls synchronize immediately in their actions. Watching them
  // here as well would reconfigure every player twice on each volume input.
  watch(
    () => [
      privacy.value,
      resourceMode.value,
      zoomed.value,
      settings.values.pauseHidden,
      ...tiles.value.map((t) => t.id),
    ],
    sync,
  );
  function toggleResource(): void {
    resourceMode.value = !resourceMode.value;
    sync();
  }
  function register(id: string, engine: PlayerEngine): void {
    engines.set(id, engine);
    syncTile(id);
  }
  function unregister(id: string, engine: PlayerEngine): void {
    if (engines.get(id) === engine) engines.delete(id);
    engine.destroy();
  }
  function add(media: MediaItem): string | null {
    if (tiles.value.length >= MAX_WALL_TILES)
      return `最多同时播放 ${MAX_WALL_TILES} 个画面`;
    if (!tiles.value.length) beginHistory();
    const tile = create(media, pausedByAll.value || privacy.value);
    tiles.value.push(tile);
    applyPause(tile);
    focused.value ??= tiles.value[0]!.id;
    return null;
  }
  function newWall(media: MediaItem[]): void {
    if (media.length > MAX_WALL_TILES)
      throw new Error(`最多同时播放 ${MAX_WALL_TILES} 个画面，请减少选择`);
    void saveHistory();
    beginHistory();
    dismissRemoval();
    cancelSampling();
    manualPaused.clear();
    quality.value = {};
    pendingPlay.clear();
    resourceMode.value = false;
    tiles.value = media.map((m) => create(m, privacy.value));
    focused.value = tiles.value[0]?.id ?? null;
    zoomed.value = null;
    pausedByAll.value = false;
    recent.splice(0);
  }
  function remove(id: string, undoable = false): void {
    const index = tiles.value.findIndex((t) => t.id === id);
    const tile = tiles.value[index];
    if (!tile) return;
    if (tiles.value.length === 1) void saveHistory();
    if (undoable) {
      dismissRemoval();
      removed.value = { tile: { ...tile }, index, paused: !!manualPaused.get(id) };
      removalTimer = setTimeout(dismissRemoval, 8000);
    }
    detachAt(index);
    sync();
  }
  function detachAt(index: number): void {
    const { id } = tiles.value[index]!;
    manualPaused.delete(id);
    pendingShuffle.delete(id);
    pendingPlay.delete(id);
    delete quality.value[id];
    tiles.value.splice(index, 1);
    if (focused.value === id)
      focused.value =
        tiles.value[Math.min(index, tiles.value.length - 1)]?.id ?? null;
    if (zoomed.value === id) zoomed.value = null;
  }
  function restoreRemoved(): string | null {
    const entry = removed.value;
    if (!entry) return "撤销已过期";
    if (tiles.value.length >= MAX_WALL_TILES)
      return `播放墙已满，最多 ${MAX_WALL_TILES} 个画面`;
    const tile = { ...entry.tile, startAt: entry.tile.progress };
    manualPaused.set(tile.id, entry.paused || pausedByAll.value || privacy.value);
    tiles.value.splice(Math.min(entry.index, tiles.value.length), 0, tile);
    focused.value ??= tile.id;
    dismissRemoval();
    sync();
    return null;
  }
  function toggleAll(force?: boolean): void {
    const next = force ?? !playing.value;
    for (const [id, target] of pendingShuffle)
      if (target.automatic) pendingShuffle.delete(id);
    pausedByAll.value = !next;
    if (next) resourceMode.value = false;
    tiles.value.forEach((t) => {
      manualPaused.set(t.id, !next);
      if (t.status === "error") return;
      t.paused = !next;
      if (next && t.status === "ended") {
        engines.get(t.id)?.seek(0);
        t.progress = 0;
        t.playedSeconds = 0;
        t.status = "paused";
      } else if (!next && t.status !== "ended" && t.status !== "loading")
        t.status = "paused";
    });
    sync();
  }
  function toggle(id: string): void {
    const tile = tiles.value.find((t) => t.id === id);
    if (tile) {
      if (pendingShuffle.get(id)?.automatic) pendingShuffle.delete(id);
      const play = tile.paused;
      manualPaused.set(id, !play);
      if (play) {
        if (suspended(id)) {
          resourceMode.value = false;
          zoomed.value = null;
        }
        if (tile.status === "ended") {
          engines.get(id)?.seek(0);
          tile.progress = 0;
          tile.playedSeconds = 0;
          tile.status = "paused";
        }
      }
      sync();
    }
  }
  function replace(id: string, media: MediaItem): void {
    const tile = tiles.value.find((t) => t.id === id);
    if (!tile) return;
    pendingShuffle.delete(id);
    if (tile.media.id === media.id) return;
    pendingPlay.delete(id);
    delete quality.value[id];
    Object.assign(tile, sourceState(media));
    applyPause(tile);
    remember(media.id);
  }
  function remember(id: string): void {
    recent.push(id);
    if (recent.length > RANDOM_HISTORY_LIMIT) recent.shift();
  }
  function retry(id: string): void {
    const tile = tiles.value.find((t) => t.id === id);
    if (!tile) return;
    tile.error = null;
    tile.status = "loading";
    pendingShuffle.delete(id);
    pendingPlay.delete(id);
    manualPaused.set(id, false);
    if (suspended(id)) {
      resourceMode.value = false;
      zoomed.value = null;
    }
    knownFailures.delete(tile.media.id);
    applyPause(tile);
  }
  // Commit each draw before building the next exclusion list. Manual edits
  // stay synchronous and invalidate only their own pending replacements.
  function enqueueSample<T>(operation: () => Promise<T>): Promise<T> {
    const result = sampleQueue.then(operation);
    sampleQueue = result.then(() => {}, () => {});
    return result;
  }
  async function sample(amount: number): Promise<MediaItem[] | null> {
    const exclude = new Set(tiles.value.map((t) => t.media.id));
    for (const id of knownFailures) exclude.add(id);
    const items = await library.sampleMedia(amount, [...exclude], recent);
    if (!items) return null;
    for (const tile of tiles.value) exclude.add(tile.media.id);
    return items.filter((m) => !exclude.has(m.id) && !knownFailures.has(m.id));
  }
  function eligible({ tile, automatic }: ShuffleTarget): boolean {
    if (tile.locked || privacy.value) return false;
    if (!automatic) return true;
    if (suspended(tile.id)) return false;
    return tile.status === "ended"
      ? settings.values.autoNext && !tile.loop
      : !tile.paused && settings.values.switchInterval > 0;
  }
  function runShuffle(targets: ShuffleTarget[]) {
    const current = (target: ShuffleTarget) =>
      pendingShuffle.get(target.tile.id) === target && eligible(target);
    return enqueueSample(async () => {
      try {
        const active = targets.filter(current);
        if (!active.length) return null;
        const items = await sample(active.length);
        const valid = active.filter(current);
        if (!items || !valid.length) return null;
        let replaced = 0;
        for (const { tile } of valid) {
          const media = items[replaced];
          if (!media) break;
          replace(tile.id, media);
          replaced++;
        }
        return { replaced, requested: valid.length };
      } finally {
        for (const target of targets)
          if (pendingShuffle.get(target.tile.id) === target)
            pendingShuffle.delete(target.tile.id);
      }
    });
  }
  async function shuffle(only?: string) {
    if (privacy.value || (!only && shuffling.value)) return null;
    const targets = tiles.value
      .filter((tile) => !tile.locked && (!only || tile.id === only))
      .map((tile) => ({ tile, automatic: false }));
    if (!targets.length) return null;
    for (const target of targets) pendingShuffle.set(target.tile.id, target);
    if (!only) shuffling.value = true;
    try {
      return await runShuffle(targets);
    } finally {
      if (!only) shuffling.value = false;
    }
  }
  function scheduleAutomatic(tile: TileState): void {
    const target = { tile, automatic: true };
    if (pendingShuffle.has(tile.id) || !eligible(target)) return;
    pendingShuffle.set(tile.id, target);
    automaticBatch.add(target);
    // Several videos often reach the same interval within one frame.
    autoTimer ??= setTimeout(() => {
      autoTimer = undefined;
      const batch = [...automaticBatch];
      automaticBatch.clear();
      void runShuffle(batch)
        .then((result) => {
          if (result && result.replaced < result.requested)
            autoNotice.value = "可用视频不足，部分画面已保留原片";
        })
        .catch(() => { autoNotice.value = "自动换片失败，已保留原片"; });
    }, 32);
  }
  async function resize(amount: number): Promise<number | null> {
    if (!Number.isInteger(amount) || amount < 1 || amount > MAX_WALL_TILES)
      throw new Error(`画面数量应为 1～${MAX_WALL_TILES} 个`);
    if (tiles.value.filter((t) => t.locked).length > amount)
      throw new Error("请先解锁需要关闭的画面");
    const revision = ++resizeRevision;
    if (privacy.value) return null;
    if (tiles.value.length >= amount) {
      // The tile watcher synchronizes surviving players once after the batch.
      for (let i = tiles.value.length - 1; tiles.value.length > amount; i--)
        if (!tiles.value[i]!.locked) detachAt(i);
      return amount;
    }
    const initial = tiles.value.length;
    const current = () => revision === resizeRevision && tiles.value.length === initial;
    return enqueueSample(async () => {
      if (!current()) return null;
      const items = await sample(amount - initial);
      if (!items || !current()) return null;
      for (const media of items) {
        add(media);
        remember(media.id);
      }
      return tiles.value.length;
    });
  }
  function seek(id: string, seconds: number): void {
    const tile = tiles.value.find((t) => t.id === id);
    if (tile && Number.isFinite(seconds)) {
      if (pendingShuffle.get(id)?.automatic) pendingShuffle.delete(id);
      tile.progress = Math.max(0, Math.min(tile.duration, seconds));
      if (tile.status === "ended" && tile.progress < tile.duration) {
        manualPaused.set(id, true);
        tile.status = "paused";
      }
    }
    engines.get(id)?.seek(seconds);
  }
  function seekAll(delta: number): void {
    for (const t of tiles.value) seek(t.id, t.progress + delta);
  }
  function seekPercent(percent: number): void {
    if (!Number.isFinite(percent)) return;
    const ratio = Math.max(0, Math.min(100, percent)) / 100;
    for (const t of tiles.value)
      if (Number.isFinite(t.duration) && t.duration > 0 && t.status !== "error")
        seek(t.id, t.duration * ratio);
  }
  function setVolume(value: number): void {
    if (!Number.isFinite(value)) return;
    const next = Math.max(0, Math.min(1, value));
    if (volume.value === next && muted.value === (next === 0)) return;
    volume.value = next;
    muted.value = volume.value === 0;
    sync();
  }
  function toggleMute(): void {
    muted.value = !muted.value;
    sync();
  }
  function setSpeed(value: number): void {
    if (!(PLAYBACK_SPEEDS as readonly number[]).includes(value)) return;
    unifiedSpeed.value = value;
    for (const tile of tiles.value) tile.speed = value;
    sync();
  }
  function setMixedAudio(value: boolean): void {
    if (mixedAudio.value === value) return;
    mixedAudio.value = value;
    sync();
  }
  function focus(id: string): void {
    const previous = focused.value;
    if (id === previous) return;
    focused.value = id;
    if (mixedAudio.value || muted.value || privacy.value) return;
    if (previous) syncTile(previous);
    syncTile(id);
  }
  async function main(id: string): Promise<void> {
    const tile = tiles.value.find((t) => t.id === id);
    if (tile) {
      tiles.value = [tile, ...tiles.value.filter((t) => t.id !== id)];
      await settings.set({ layout: "focus" });
    }
  }
  function swap(a: string, b: string): void {
    const x = tiles.value.findIndex((t) => t.id === a),
      y = tiles.value.findIndex((t) => t.id === b);
    if (x >= 0 && y >= 0) {
      const next = [...tiles.value];
      [next[x], next[y]] = [next[y]!, next[x]!];
      tiles.value = next;
    }
  }
  function hide(): void {
    cancelSampling();
    privacy.value = true;
    muted.value = true;
    toggleAll(false);
  }
  function markError(id: string, message: string): void {
    const tile = tiles.value.find((t) => t.id === id);
    if (tile) {
      tile.error = message;
      tile.status = "error";
      tile.paused = true;
      if (pendingShuffle.get(id)?.automatic) pendingShuffle.delete(id);
      knownFailures.add(tile.media.id);
      if (knownFailures.size > MAX_SAMPLE_EXCLUSIONS - MAX_WALL_TILES)
        knownFailures.delete(knownFailures.values().next().value!);
    }
  }
  function ended(id: string): void {
    const tile = tiles.value.find((t) => t.id === id);
    if (!tile || tile.status === "error" || tile.status === "ended") return;
    const wasPlaying = !tile.paused;
    // A natural end pauses this source without changing the user's intent
    // for a pending replacement. Explicit pause and seek still take priority.
    tile.paused = true;
    tile.status = "ended";
    if (wasPlaying) scheduleAutomatic(tile);
  }
  function tick(
    id: string,
    current: number,
    duration: number,
    seeking = false,
  ): void {
    const tile = tiles.value.find((t) => t.id === id);
    if (!tile) return;
    const delta = current - tile.progress;
    if (delta > 0 && delta < 3 && !tile.paused && !seeking && !tile.locked)
      tile.playedSeconds += delta / tile.speed;
    tile.progress = current;
    if (Number.isFinite(duration)) tile.duration = duration;
    if (
      settings.values.switchInterval > 0 &&
      tile.playedSeconds >= settings.values.switchInterval &&
      !tile.paused &&
      !seeking &&
      !tile.locked &&
      !privacy.value
    ) {
      tile.playedSeconds = 0;
      scheduleAutomatic(tile);
    }
  }
  return {
    history,
    historyError,
    initHistory,
    saveHistory,
    deleteHistory,
    restoreHistory,
    tiles,
    focused,
    zoomed,
    muted,
    volume,
    unifiedSpeed,
    mixedAudio,
    privacy,
    hovered,
    resourceMode,
    quality,
    suspended,
    toggleResource,
    retry,
    playing,
    shuffling,
    autoNotice,
    register,
    unregister,
    sync,
    syncTile,
    add,
    newWall,
    remove,
    removed,
    restoreRemoved,
    toggleAll,
    toggle,
    replace,
    shuffle,
    resize,
    seek,
    seekAll,
    seekPercent,
    setVolume,
    toggleMute,
    setSpeed,
    setMixedAudio,
    focus,
    main,
    swap,
    hide,
    markError,
    ended,
    tick,
  };
});
