<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue";
import { MAX_WALL_TILES } from "../shared/contracts";
import Icon from "./Icon.vue";

const props = defineProps<{
  total: number;
  busy: boolean;
  wallCount: number;
  selected: number;
}>();
type Mode = "fill" | "first" | "random";
const emit = defineEmits<{
  pick: [mode: Mode, count: number];
  pickNew: [];
}>();
const modes = [
  { id: "first", label: "顺序", icon: "grid" },
  { id: "random", label: "随机", icon: "shuffle" },
] as const;
const counts = [4, 9, 16, 24, MAX_WALL_TILES];
const remaining = computed(() => MAX_WALL_TILES - props.wallCount);
const disabled = computed(() => props.busy || !props.total);
const id = useId();
const root = ref<HTMLElement>(), trigger = ref<HTMLButtonElement>(),
  panel = ref<HTMLElement>(), open = ref(false);
function close() {
  open.value = false;
  trigger.value?.focus({ preventScroll: true });
}
function escape(event: KeyboardEvent) {
  if (!open.value) return;
  event.preventDefault();
  event.stopPropagation();
  close();
}
function toggle() {
  open.value = !open.value;
  if (open.value) void nextTick(() => panel.value?.querySelector("button")?.focus({ preventScroll: true }));
}
function pick(mode: Mode, count: number) {
  if (open.value) close();
  emit("pick", mode, count);
}
function outside(event: Event) {
  if (open.value && event.target instanceof Node && !root.value?.contains(event.target))
    open.value = false;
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
  <div ref="root" class="quick-pick" @keydown.esc="escape">
    <button
      class="fill"
      aria-label="全选当前列表"
      aria-keyshortcuts="Control+A Meta+A"
      :title="`保留当前列表的已选视频，按排序补到最多 ${MAX_WALL_TILES} 个（Ctrl / ⌘ + A）`"
      :disabled="disabled"
      @click="pick('fill', MAX_WALL_TILES)"
    >
      <Icon name="check" :size="14" />全选
      <span v-if="total > MAX_WALL_TILES">最多 {{ MAX_WALL_TILES }}</span>
    </button>
    <button
      ref="trigger"
      class="pick-toggle"
      aria-label="快捷选片"
      title="按顺序或随机选择指定数量"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-controls="open ? id : undefined"
      :disabled="disabled"
      @click="toggle"
      @keydown.down.prevent="!open && toggle()"
    >
      <Icon name="chevron" :size="16" />
    </button>
    <Transition name="pick">
      <section
        v-if="open"
        :id="id"
        ref="panel"
        class="pick-panel"
        role="dialog"
        aria-label="快捷选片"
      >
        <header>
          <b>快捷选片</b>
          <span v-if="wallCount">{{ remaining ? `播放墙还可加 ${remaining} 个` : "播放墙已满" }}</span>
        </header>
        <div v-for="mode in modes" :key="mode.id" class="pick-row">
          <span><Icon :name="mode.icon" :size="14" />{{ mode.label }}</span>
          <button
            v-for="count in counts"
            :key="count"
            :disabled="disabled"
            :aria-label="`${mode.label}选择 ${count} 个`"
            @click="pick(mode.id, count)"
          >{{ count }}</button>
        </div>
        <button
          v-if="wallCount && remaining > 0"
          class="pick-new"
          :disabled="disabled"
          aria-label="按空位随机选片"
          @click="close(); emit('pickNew')"
        >
          <Icon name="plus" :size="14" />按空位随机选，跳过墙上已有的视频
        </button>
        <p>只选当前列表中可用的视频{{ selected ? `，将替换已选的 ${selected} 个` : "，选完可再调整" }}</p>
      </section>
    </Transition>
  </div>
</template>

<style scoped>
.quick-pick {
  position: relative;
  display: flex;
  align-items: stretch;
  height: 32px;
  border: 1px solid var(--strong-line);
  border-radius: 7px;
  background: var(--panel);
  font-size: 11px;
  white-space: nowrap;
}
.quick-pick > button,
.pick-row span {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
}
.fill {
  padding: 0 10px;
  border-radius: 6px 0 0 6px;
}
.fill span {
  color: var(--accent-text);
  font-size: 10px;
}
.pick-toggle {
  border-left: 1px solid var(--line);
  border-radius: 0 6px 6px 0;
  padding: 0 5px;
}
.pick-toggle svg {
  transition: transform 0.18s var(--ease);
}
.pick-toggle[aria-expanded="true"] svg {
  transform: rotate(180deg);
}
.pick-panel {
  position: absolute;
  top: calc(100% + 7px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 32;
  width: 296px;
  padding: 14px;
  border: 1px solid var(--strong-line);
  background: var(--elevated);
  border-radius: 12px;
  box-shadow: var(--modal-shadow);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
header b {
  color: var(--text);
  font-size: 12px;
}
header span {
  color: var(--accent-text);
}
.pick-row {
  display: grid;
  grid-template-columns: 54px repeat(5, 1fr);
  gap: 6px;
  margin-top: 7px;
}
.pick-row button {
  height: 30px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--line);
  background: var(--hover);
  border-radius: 6px;
}
.pick-new {
  display: flex;
  gap: 6px;
  justify-content: center;
  align-items: center;
  width: 100%;
  margin-top: 10px;
  height: 32px;
  border-radius: 6px;
  border: 1px solid var(--strong-line);
  color: var(--accent-text);
}
.quick-pick button:enabled:is(:hover, :focus-visible, [aria-expanded="true"]) {
  color: var(--accent-text);
  background: var(--accent-wash);
}
p {
  margin: 12px 0 0;
  font-size: 10px;
  color: var(--muted);
}
.pick-enter-active, .pick-leave-active {
  transition: opacity 0.16s, translate 0.16s var(--ease);
}
.pick-enter-from, .pick-leave-to {
  opacity: 0;
  translate: 0 -5px;
}
@media (max-width: 650px) {
  .pick-panel {
    left: auto;
    right: -125px;
    transform: none;
  }
}
</style>
