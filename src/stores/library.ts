import { defineStore } from "pinia";
import { computed, reactive, ref, shallowRef } from "vue";
import { MAX_WALL_TILES } from "../shared/contracts";
import type {
  LibraryQuery,
  LibraryRoot,
  MediaItem,
  OrientationFilter,
  ResolutionFilter,
  ScanProgress,
} from "../shared/contracts";

const PAGE_SIZE = 100,
  MAX_PAGES = 7;
export interface LibraryFilters {
  duration: "all" | "short" | "medium" | "long" | "feature";
  resolution: ResolutionFilter;
  orientation: OrientationFilter;
  status: NonNullable<LibraryQuery["status"]>;
  onlyFavorites: boolean;
}
const emptyFilters = (): LibraryFilters => ({
  duration: "all",
  resolution: "all",
  orientation: "all",
  status: "all",
  onlyFavorites: false,
});

export const useLibrary = defineStore("library", () => {
  const items = ref<MediaItem[]>([]),
    roots = ref<LibraryRoot[]>([]),
    total = ref(0),
    allTotal = ref(0),
    loading = ref(false),
    selecting = ref(false),
    progress = ref<ScanProgress | null>(null);
  const search = ref(""),
    rootId = ref(""),
    favorites = ref(false),
    randomScope = ref<"current" | "all">("current"),
    sort = ref<NonNullable<LibraryQuery["sort"]>>("name"),
    direction = ref<"asc" | "desc">("asc"),
    selection = ref(new Map<string, MediaItem>()),
    filters = reactive(emptyFilters());
  const selectedItems = computed(() => [...selection.value.values()]);
  const selectedOrder = computed(() =>
    new Map(selectedItems.value.map((m, index) => [m.id, index + 1])),
  );
  const hiddenIds = shallowRef(new Set<string>());
  const hiddenCount = computed(() =>
    selectedItems.value.filter((m) => hiddenIds.value.has(m.id)).length,
  );
  const pages = shallowRef(new Map<number, MediaItem[]>()),
    revision = ref(0),
    resetKey = ref(0),
    visibleRange = ref({ start: 0, end: 0 });
  const scanning = computed(
    () =>
      !!progress.value && !["done", "cancelled"].includes(progress.value.phase),
  );
  const query = computed<LibraryQuery>(() => {
    const result: LibraryQuery = {
      search: search.value,
      rootId: rootId.value || undefined,
      favorites: favorites.value || filters.onlyFavorites,
      sort: sort.value,
      direction: direction.value,
      resolution: filters.resolution,
      orientation: filters.orientation,
      status: filters.status,
    };
    if (filters.duration === "short") result.maxDuration = 600;
    if (filters.duration === "medium") {
      result.minDuration = 600.001;
      result.maxDuration = 1800;
    }
    if (filters.duration === "long") {
      result.minDuration = 1800.001;
      result.maxDuration = 3600;
    }
    if (filters.duration === "feature") result.minDuration = 3600.001;
    return result;
  });
  const queryKey = computed(() => JSON.stringify(query.value));
  const hasFilters = computed(
    () =>
      !!search.value ||
      !!rootId.value ||
      JSON.stringify(filters) !== JSON.stringify(emptyFilters()),
  );
  const cachedCount = computed(() =>
    [...pages.value.values()].reduce((n, page) => n + page.length, 0),
  );
  const pending = new Map<number, Promise<void>>();
  const validPages = new Set<number>();
  let generation = 0,
    lastQueryKey = "",
    refreshTimer: ReturnType<typeof setTimeout> | undefined;

  function itemAt(index: number): MediaItem | undefined {
    return pages.value.get(Math.floor(index / PAGE_SIZE))?.[index % PAGE_SIZE];
  }
  function prune(): void {
    const next = new Map(pages.value),
      first = Math.floor(visibleRange.value.start / PAGE_SIZE),
      last = Math.floor(
        Math.max(visibleRange.value.start, visibleRange.value.end - 1) /
          PAGE_SIZE,
      );
    for (const key of next.keys())
      if (next.size > MAX_PAGES && key !== 0 && (key < first || key > last)) {
        next.delete(key);
        validPages.delete(key);
      }
    pages.value = next;
  }
  async function ensurePage(
    index: number,
    epoch: number,
    snapshot: LibraryQuery,
  ): Promise<void> {
    if (
      !window.vexa ||
      epoch !== generation ||
      (pages.value.has(index) && validPages.has(index))
    )
      return;
    if (pending.has(index)) return pending.get(index);
    const task = (async () => {
      const page = await window.vexa!.queryLibrary({
        ...snapshot,
        offset: index * PAGE_SIZE,
        limit: PAGE_SIZE,
      });
      if (epoch !== generation) return;
      total.value = page.total;
      const records = page.items.map((media) => reactive(media));
      const next = new Map(pages.value);
      next.set(index, records);
      validPages.add(index);
      pages.value = next;
      if (index === 0) items.value = records;
      prune();
    })();
    pending.set(index, task);
    try {
      await task;
    } finally {
      if (pending.get(index) === task) pending.delete(index);
    }
  }
  async function loadRange(start: number, end: number): Promise<void> {
    visibleRange.value = {
      start: Math.max(0, start),
      end: Math.min(total.value, end),
    };
    if (end <= start) return;
    const epoch = generation,
      snapshot = { ...query.value },
      first = Math.floor(start / PAGE_SIZE),
      last = Math.min(first + 3, Math.floor((end - 1) / PAGE_SIZE));
    await Promise.all(
      Array.from({ length: Math.max(0, last - first + 1) }, (_, i) =>
        ensurePage(first + i, epoch, snapshot),
      ),
    );
    if (epoch === generation) prune();
  }
  async function load(): Promise<void> {
    if (!window.vexa) return;
    const epoch = ++generation,
      snapshot = { ...query.value },
      key = queryKey.value;
    pending.clear();
    validPages.clear();
    revision.value++;
    if (key !== lastQueryKey) {
      pages.value = new Map();
      items.value = [];
      lastQueryKey = key;
      visibleRange.value = { start: 0, end: 0 };
      resetKey.value++;
    }
    loading.value = true;
    try {
      const selectedIds = [...selection.value.keys()];
      const [, rootRows, count, matched] = await Promise.all([
        ensurePage(0, epoch, snapshot),
        window.vexa.roots(),
        window.vexa.queryLibrary({ limit: 1 }),
        selectedIds.length
          ? window.vexa.queryLibrary({ ...snapshot, ids: selectedIds, limit: MAX_WALL_TILES })
          : null,
      ]);
      if (epoch !== generation) return;
      const visible = new Set(matched?.items.map((m) => m.id));
      hiddenIds.value = new Set(selectedIds.filter((id) => !visible.has(id)));
      for (const m of matched?.items ?? []) {
        if (selection.value.has(m.id)) selection.value.set(m.id, m);
      }
      roots.value = rootRows;
      allTotal.value = count.total;
      await loadRange(visibleRange.value.start, visibleRange.value.end);
    } finally {
      if (epoch === generation) loading.value = false;
    }
  }
  function subscribe(onError: (error: unknown) => void): () => void {
    const stop = window.vexa?.onScan((data) => {
      progress.value = data;
      const done = ["done", "cancelled"].includes(data.phase);
      if (done) {
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
      }
      if (!refreshTimer)
        refreshTimer = setTimeout(
          () => {
            refreshTimer = undefined;
            void load().catch(onError);
          },
          done ? 0 : 350,
        );
    });
    return () => {
      stop?.();
      clearTimeout(refreshTimer);
    };
  }
  async function importPaths(paths: string[], recursive = true): Promise<void> {
    if (!paths.length) return;
    if (!window.vexa) throw new Error("请在桌面应用中导入本地文件");
    await window.vexa.scan({ paths, recursive });
  }
  const sampleQuery = computed<LibraryQuery>(() =>
    randomScope.value === "current" ? query.value : {},
  );
  async function sampleMedia(
    count: number,
    exclude: string[],
    recent: string[],
  ): Promise<MediaItem[] | null> {
    if (!window.vexa) return [];
    const snapshot = sampleQuery.value;
    const items = await window.vexa.sampleMedia({
      query: { ...snapshot }, count, exclude, recent: [...recent],
    });
    return snapshot === sampleQuery.value ? items : null;
  }
  const fullMessage = `最多选择 ${MAX_WALL_TILES} 个视频，请先取消一个再选`;
  const limitMessage = `已选满 ${MAX_WALL_TILES} 个画面，可在下方调整`;
  function select(media: MediaItem): string | undefined {
    if (selecting.value) return;
    if (selection.value.delete(media.id)) return;
    if (media.status !== "ready")
      return media.status === "pending" ? "视频信息还在读取，请稍后再选" : "文件不可用，请检查后刷新文件夹";
    if (selection.value.size >= MAX_WALL_TILES) return fullMessage;
    selection.value.set(media.id, media);
  }
  function promote(id: string): void {
    const item = selection.value.get(id);
    if (item && !selecting.value)
      selection.value = new Map([[id, item], ...selection.value]);
  }
  async function selectIndices(indices: number[], additive = false): Promise<string | undefined> {
    if (!window.vexa || selecting.value || loading.value) return;
    const epoch = generation, key = queryKey.value, snapshot = { ...query.value };
    function checkList() {
      if (key !== lastQueryKey || epoch !== generation || key !== queryKey.value)
        throw new Error("列表已变化，请重新框选");
    }
    checkList();
    const wanted = [...new Set(indices)]
      .filter((index) => Number.isInteger(index) && index >= 0 && index < total.value)
      .sort((a, b) => a - b);
    const chosen = additive ? new Map(selection.value) : new Map<string, MediaItem>();
    if (chosen.size >= MAX_WALL_TILES) return limitMessage;
    selecting.value = true;
    try {
      let cursor = 0;
      // Keep the original offsets, including unavailable rows, so a box always
      // refers to the cards it covered even on pages outside the cache.
      while (cursor < wanted.length && chosen.size < MAX_WALL_TILES) {
        const index = wanted[cursor]!;
        const cached = validPages.has(Math.floor(index / PAGE_SIZE)) && itemAt(index);
        if (cached) {
          if (cached.status === "ready") chosen.set(cached.id, cached);
          cursor++;
          continue;
        }
        const limit = Math.min(PAGE_SIZE, wanted.at(-1)! - index + 1);
        const page = await window.vexa.queryLibrary({ ...snapshot, offset: index, limit });
        checkList();
        while (cursor < wanted.length && wanted[cursor]! < index + limit &&
               chosen.size < MAX_WALL_TILES) {
          const media = page.items[wanted[cursor]! - index];
          if (media?.status === "ready") chosen.set(media.id, media);
          cursor++;
        }
      }
      if (wanted.length && !chosen.size)
        return selection.value.size ? "框选范围内没有可选视频，已保留原选择" : "框选范围内没有可选视频";
      selection.value = chosen;
      if (!additive) hiddenIds.value = new Set();
      if (cursor < wanted.length) return limitMessage;
    } finally {
      selecting.value = false;
    }
  }
  // Commit a batch atomically, and never let an old query overwrite a new selection.
  async function batch(
    collect: (api: NonNullable<typeof window.vexa>, snapshot: LibraryQuery) => Promise<MediaItem[]>,
    preserve: "all" | "visible" | "none",
    count: number,
    emptyMessage = "当前列表没有可选的视频",
  ): Promise<string | undefined> {
    if (!window.vexa || selecting.value || loading.value) return;
    const epoch = generation, key = queryKey.value;
    if (key !== lastQueryKey) return;
    const kept = selectedItems.value.filter((m) =>
      preserve === "all" || (preserve === "visible" && !hiddenIds.value.has(m.id) && m.status === "ready"),
    );
    if (kept.length >= count) return limitMessage;
    selecting.value = true;
    try {
      const result = await collect(window.vexa, { ...query.value });
      if (epoch !== generation || key !== queryKey.value)
        return "列表已变化，请重新选择";
      const chosen = new Map(kept.map((m) => [m.id, m]));
      for (const media of result) {
        if (chosen.size >= count) break;
        if (media.status === "ready") chosen.set(media.id, media);
      }
      if (!result.some((m) => m.status === "ready"))
        return selection.value.size ? `${emptyMessage}，已保留原选择` : emptyMessage;
      selection.value = chosen;
      if (preserve !== "all") hiddenIds.value = new Set();
      if (chosen.size === MAX_WALL_TILES && total.value > MAX_WALL_TILES)
        return limitMessage;
      if (preserve === "none" && chosen.size < count)
        return `当前只有 ${chosen.size} 个可选视频，已全部选中`;
    } finally {
      selecting.value = false;
    }
  }
  function selectBatch(
    mode: "fill" | "first" | "random" = "fill",
    count = MAX_WALL_TILES,
    exclude: string[] = [],
  ) {
    if (!Number.isInteger(count) || count < 1 || count > MAX_WALL_TILES)
      throw new Error("选片数量超出范围");
    return batch(async (api, snapshot) => {
      if (snapshot.status !== "all" && snapshot.status !== "ready") return [];
      // Exclude unavailable files before LIMIT so they never consume slots.
      snapshot.status = "ready";
      if (mode === "random")
        return api.sampleMedia({ query: snapshot, count, exclude, recent: [] });
      return (await api.queryLibrary({ ...snapshot, limit: count })).items;
    }, mode === "fill" ? "visible" : "none", count,
      exclude.length ? "当前列表没有可追加的新视频" : undefined);
  }
  function selectRange(start: number, end: number) {
    return batch(async (api, snapshot) => {
      if (snapshot.status !== "all" && snapshot.status !== "ready") return [];
      const epoch = generation, key = queryKey.value;
      const first = Math.max(0, Math.min(start, end)),
        last = Math.min(total.value - 1, Math.max(start, end));
      if (start <= end && first === 0 && last === total.value - 1)
        return (await api.queryLibrary({ ...snapshot, status: "ready", limit: MAX_WALL_TILES })).items;
      const result: MediaItem[] = [];
      let available = MAX_WALL_TILES - selection.value.size;
      // Shift follows the direction from the anchor, including across unloaded pages.
      for (let offset = 0; offset <= last - first && available > 0;) {
        const limit = Math.min(offset === 0 ? MAX_WALL_TILES : PAGE_SIZE, last - first + 1 - offset);
        const page = await api.queryLibrary({
          ...snapshot, limit,
          offset: start <= end ? first + offset : last - offset - limit + 1,
        });
        if (epoch !== generation || key !== queryKey.value || !page.items.length) break;
        for (const media of start <= end ? page.items : page.items.reverse()) {
          if (media.status !== "ready") continue;
          result.push(media);
          if (!selection.value.has(media.id) && --available === 0) break;
        }
        offset += limit;
      }
      return result;
    }, "all", MAX_WALL_TILES);
  }
  async function favorite(media: MediaItem): Promise<void> {
    const next = !media.favorite;
    await window.vexa?.favorite(media.id, next);
    media.favorite = next;
    for (const page of pages.value.values())
      for (const cached of page)
        if (cached.id === media.id) cached.favorite = next;
    const selected = selection.value.get(media.id);
    if (selected) selected.favorite = next;
    if (query.value.favorites) await load();
  }
  function resetFilters(): void {
    search.value = "";
    rootId.value = "";
    Object.assign(filters, emptyFilters());
  }
  return {
    items,
    roots,
    total,
    allTotal,
    loading,
    selecting,
    progress,
    search,
    rootId,
    favorites,
    sort,
    direction,
    selection,
    selectedItems,
    selectedOrder,
    hiddenCount,
    filters,
    scanning,
    query,
    queryKey,
    hasFilters,
    cachedCount,
    revision,
    resetKey,
    itemAt,
    load,
    loadRange,
    subscribe,
    importPaths,
    randomScope,
    sampleQuery,
    sampleMedia,
    select,
    promote,
    selectBatch,
    selectIndices,
    selectRange,
    favorite,
    resetFilters,
  };
});
