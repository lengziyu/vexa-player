<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue";
import { HIGH_WALL_TILE_COUNT, MAX_WALL_TILES } from "../shared/contracts";
import type { MediaItem } from "../shared/contracts";
import Icon from "./Icon.vue";

const props = defineProps<{
  items: MediaItem[];
  busy: boolean;
  canReplace: boolean;
  wallCount: number;
  hiddenCount?: number;
}>();
const emit = defineEmits<{
  clear: [];
  create: [];
  append: [];
  replace: [];
  remove: [id: string];
  promote: [id: string];
}>();
const id = useId();
const root = ref<HTMLElement>(),
  trigger = ref<HTMLButtonElement>(),
  panel = ref<HTMLElement>(),
  open = ref(false);
const remaining = computed(() => Math.max(0, MAX_WALL_TILES - props.wallCount));
const overflow = computed(() => props.items.length > remaining.value);
const hiddenHint = computed(() =>
  props.hiddenCount
    ? `筛选外 ${props.hiddenCount} 个，创建或追加到播放墙时会一起加入`
    : undefined,
);
const appendHint = computed(() =>
  !remaining.value
    ? "播放墙已满"
    : overflow.value
      ? `还能追加 ${remaining.value} 个`
      : "追加到播放墙",
);
const thumbnail = (media: MediaItem) =>
  `vexa-media://thumb/${media.id}?v=${media.mtime}`;

function toggle(): void {
  open.value = !open.value;
  if (open.value) void nextTick(() => panel.value?.focus({ preventScroll: true }));
}
function close(): void {
  open.value = false;
  trigger.value?.focus({ preventScroll: true });
}
function escape(event: KeyboardEvent): void {
  if (!open.value) return;
  event.preventDefault();
  event.stopPropagation();
  close();
}
function outside(event: Event): void {
  if (open.value && event.target instanceof Node && !root.value?.contains(event.target))
    open.value = false;
}
function promote(media: MediaItem): void {
  emit("promote", media.id);
  void nextTick(() => {
    panel.value?.querySelector("ol")?.scrollTo({ top: 0 });
    panel.value?.focus({ preventScroll: true });
  });
}
function remove(media: MediaItem, index: number): void {
  emit("remove", media.id);
  void nextTick(() => {
    const buttons = panel.value?.querySelectorAll<HTMLButtonElement>(".remove-choice");
    buttons?.[Math.min(index, buttons.length - 1)]?.focus();
  });
}
onMounted(() => {
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("focusin", outside);
});
</script>

<template>
  <div
    ref="root"
    class="selection-bar"
    :class="{ expanded: open }"
    role="group"
    aria-label="已选视频操作"
    :aria-busy="busy"
    @keydown.esc="escape"
  >
    <button
      ref="trigger"
      class="selection-trigger"
      aria-label="查看已选"
      :aria-expanded="open"
      :aria-controls="open ? id : undefined"
      aria-haspopup="dialog"
      :aria-description="hiddenHint"
      :title="hiddenHint || (open ? '收起已选列表' : '查看已选，可调整首位或移除视频')"
      @click="toggle"
    >
      <span class="preview-stack" aria-hidden="true">
        <span
          v-for="media in items.slice(0, 3)"
          :key="media.id"
          class="preview"
        >
          <Icon name="film" :size="14" />
          <img
            v-if="media.thumbnail"
            :src="thumbnail(media)"
            alt=""
            @error="($event.target as HTMLImageElement).hidden = true"
          />
        </span>
      </span>
      <span class="selection-count" aria-live="polite" aria-atomic="true">
        <span>已选 <strong>{{ items.length }}</strong> / {{ MAX_WALL_TILES }}</span>
        <small v-if="hiddenCount" class="hidden-count">筛选外 {{ hiddenCount }} 个</small>
        <small v-else>{{ items.length >= HIGH_WALL_TILE_COUNT ? "多路播放较耗资源" : "查看已选" }}</small>
      </span>
      <Icon name="chevron" :size="14" />
    </button>
    <Transition name="choices">
      <section
        v-if="open"
        :id="id"
        ref="panel"
        role="dialog"
        tabindex="-1"
        aria-modal="false"
        aria-label="已选视频"
        class="selection-popover"
      >
        <header>
          <b>已选视频</b>
          <span v-if="hiddenCount" class="hidden-count" :title="hiddenHint">筛选外 {{ hiddenCount }} 个</span>
          <span>新建时首位为主画面</span>
          <button class="icon-button" aria-label="收起已选列表" @click="close">
            <Icon name="close" :size="15" />
          </button>
        </header>
        <ol>
          <li v-for="(media, index) in items" :key="media.id" class="selection-item">
            <span class="position">{{ String(index + 1).padStart(2, "0") }}</span>
            <span class="preview" aria-hidden="true">
              <Icon name="film" :size="15" />
              <img
                v-if="media.thumbnail"
                loading="lazy"
                :src="thumbnail(media)"
                alt=""
                @error="($event.target as HTMLImageElement).hidden = true"
              />
            </span>
            <span class="filename" :title="media.name">{{ media.name }}</span>
            <span v-if="index === 0" class="lead"><Icon name="focus" :size="12" />首位</span>
            <button
              v-else
              class="promote"
              :aria-label="`设为首位 ${media.name}`"
              :disabled="busy"
              @click="promote(media)"
            >
              设为首位
            </button>
            <button
              class="icon-button remove-choice"
              title="从已选中移除"
              :aria-label="`从已选移除 ${media.name}`"
              :disabled="busy"
              @click="remove(media, index)"
            >
              <Icon name="close" :size="15" />
            </button>
          </li>
        </ol>
      </section>
    </Transition>
    <button
      class="clear-choice"
      aria-label="取消选择"
      :disabled="busy"
      title="取消选择"
      @click="emit('clear')"
    >
      <Icon name="close" :size="14" /><span>取消选择</span>
    </button>
    <div class="selection-actions">
      <button
        v-if="items.length === 1 && canReplace"
        class="button secondary"
        :disabled="busy"
        aria-label="替换焦点画面"
        @click="emit('replace')"
      >
        替换焦点画面
      </button>
      <button
        v-if="wallCount"
        class="button secondary"
        aria-label="追加到播放墙"
        :aria-description="overflow ? appendHint : undefined"
        :title="overflow ? appendHint : hiddenHint || '保留正在播放的画面，追加全部已选视频'"
        :disabled="busy || overflow"
        @click="emit('append')"
      >
        <Icon v-if="!overflow" name="plus" :size="14" />{{ appendHint }}
      </button>
      <button
        class="button primary"
        aria-label="创建播放墙"
        :disabled="busy"
        :title="hiddenHint || (wallCount ? '用已选视频创建新墙，结束当前播放' : '按选择顺序创建播放墙')"
        @click="emit('create')"
      >
        <Icon name="play" :size="14" />创建播放墙
      </button>
    </div>
  </div>
</template>

<style scoped>
.selection-bar {
  --rail: 216px;
  --available: calc(100vw - var(--rail) - 24px);
  position: fixed;
  z-index: 35;
  inset-inline: var(--rail) 0;
  bottom: 22px;
  width: max-content;
  max-width: var(--available);
  margin-inline: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  border: 1px solid var(--strong-line);
  border-radius: 15px;
  background: var(--elevated);
  box-shadow: var(--modal-shadow), 0 4px 14px #0001;
  animation: appear 0.22s var(--ease);
}
.selection-bar.expanded {
  z-index: 48;
}
.selection-trigger,
.clear-choice,
.selection-actions,
header,
.selection-item,
.lead {
  display: flex;
  align-items: center;
  gap: 8px;
}
.selection-trigger {
  text-align: left;
  padding: 3px 7px;
  gap: 11px;
  border-radius: 8px;
  color: var(--muted);
}
.selection-trigger:hover,
.selection-trigger[aria-expanded="true"],
.clear-choice:hover,
.promote:hover {
  color: var(--accent-text);
  background: var(--accent-wash);
}
.selection-trigger > svg {
  transform: rotate(180deg);
  transition: transform 0.2s var(--ease);
}
.expanded .selection-trigger > svg {
  transform: none;
}
.preview-stack {
  display: flex;
  isolation: isolate;
  padding-left: 1px;
}
.preview {
  display: grid;
  place-items: center;
  position: relative;
  flex-shrink: 0;
  width: 48px;
  height: 30px;
  overflow: hidden;
  border-radius: 5px;
  color: var(--accent-text);
  background: var(--bg);
}
.preview img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.preview-stack .preview {
  width: 36px;
  height: 29px;
  border: 1.5px solid var(--elevated);
  box-shadow: 0 2px 5px #0002;
  z-index: 3;
  transition: transform 0.18s var(--ease);
}
.preview-stack .preview:nth-child(2) {
  z-index: 2;
  margin-left: -26px;
  transform: rotate(5deg);
}
.preview-stack .preview:nth-child(3) {
  z-index: 1;
  margin-left: -26px;
  transform: rotate(10deg);
}
.selection-trigger:hover .preview-stack .preview:first-child {
  transform: translate(-2px, -1px) rotate(-5deg);
}
.selection-count {
  display: grid;
  gap: 2px;
  line-height: 1.35;
}
.selection-count > span {
  color: var(--text);
}
.selection-count strong {
  color: var(--accent-text);
  font-size: 14px;
}
.selection-count small,
header span {
  color: var(--muted);
  font-size: 10px;
}
.selection-count .hidden-count,
header .hidden-count {
  color: var(--accent-text);
}
.clear-choice {
  height: 32px;
  padding: 0 8px;
  color: var(--muted);
  border-radius: 7px;
}
.clear-choice svg {
  display: none;
}
.selection-actions {
  padding-left: 14px;
  border-left: 1px solid var(--strong-line);
}
.selection-actions .button {
  height: 35px;
  padding: 0 13px;
}
.selection-actions .secondary:disabled {
  opacity: 1;
  background: none;
  border-color: transparent;
  color: var(--muted);
}
.selection-popover {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 50%;
  translate: -50% 0;
  display: flex;
  flex-direction: column;
  width: min(436px, var(--available));
  max-height: min(414px, calc(100dvh - 130px));
  border: 1px solid var(--strong-line);
  border-radius: 14px;
  background: var(--elevated);
  box-shadow: var(--modal-shadow);
}
.selection-popover:focus {
  outline: none;
}
header {
  padding: 8px 9px 8px 16px;
  border-bottom: 1px solid var(--line);
}
header b {
  font-size: 12px;
  font-weight: 600;
}
header .icon-button {
  margin-left: auto;
}
ol {
  padding: 6px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  margin: 0;
  list-style: none;
}
.selection-item {
  padding: 6px 3px 6px 6px;
  border-radius: 8px;
}
.selection-item:hover,
.selection-item:focus-within {
  background: var(--hover);
}
.position {
  width: 20px;
  color: var(--muted);
  font-size: 10px;
  text-align: center;
}
.filename {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lead,
.promote {
  width: 58px;
  font-size: 10px;
  gap: 4px;
  justify-content: center;
  border-radius: 6px;
  height: 26px;
}
.lead {
  color: var(--accent-text);
  background: var(--accent-wash);
}
.promote {
  color: var(--muted);
}
.remove-choice {
  width: 27px;
  height: 27px;
}
.choices-enter-active,
.choices-leave-active {
  transition: opacity 0.17s, transform 0.17s var(--ease);
}
.choices-enter-from,
.choices-leave-to {
  transform: translateY(5px);
  opacity: 0;
}
@keyframes appear {
  from { opacity: 0; transform: translateY(7px); }
}
@media (max-width: 1200px) {
  .selection-bar { --rail: 190px; }
}
@media (max-width: 980px) {
  .selection-bar { --rail: 72px; }
}
@media (max-width: 730px) {
  .selection-bar { gap: 4px; padding: 7px; }
  .selection-actions { padding-left: 8px; gap: 5px; }
  .selection-actions .button { padding: 0 8px; gap: 4px; }
  .preview-stack, .clear-choice span { display: none; }
  .clear-choice svg { display: block; }
}
@media (max-width: 650px) {
  .selection-bar { --rail: 55px; }
}
@media (max-width: 540px) {
  .selection-bar { flex-wrap: wrap; justify-content: space-between; bottom: 12px; }
  .selection-count { display: flex; align-items: center; gap: 8px; }
  .selection-actions { padding: 0; border: 0; flex-wrap: wrap; flex-grow: 1; }
  .selection-actions .button { flex: 1; font-size: 10px; }
  .selection-popover { max-height: min(360px, calc(100dvh - 160px)); }
  .selection-item { gap: 5px; }
}
@media (max-width: 400px) {
  .selection-item .preview { display: none; }
  header span { white-space: normal; }
}
@media (prefers-reduced-motion: reduce) {
  .selection-bar { animation: none; }
  .selection-trigger > svg, .preview-stack .preview,
  .choices-enter-active, .choices-leave-active { transition: none; }
}
</style>
