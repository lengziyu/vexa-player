<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "./Icon.vue";
import type { MediaItem } from "../shared/contracts";
const props = defineProps<{ media: MediaItem; order?: number; onWall: boolean }>();
const selected = computed(() => props.order !== undefined);
const unavailable = computed(() => props.media.status === "error" || props.media.status === "missing");
const emit = defineEmits<{
  select: [event: MouseEvent | KeyboardEvent];
  play: [];
  favorite: [];
  reveal: [];
}>();
const broken = ref(false);
watch(
  () => [props.media.id, props.media.thumbnail, props.media.mtime],
  () => (broken.value = false),
);
const duration = computed(() => {
  if (props.media.duration === null) return "—";
  const s = Math.floor(props.media.duration);
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  return `${hours ? hours + ":" + pad(minutes) : minutes}:${pad(s % 60)}`;
});
const size = computed(() =>
  props.media.size >= 1024 ** 3
    ? `${(props.media.size / 1024 ** 3).toFixed(1)} GB`
    : props.media.size >= 1024 ** 2
      ? `${Math.round(props.media.size / 1024 ** 2)} MB`
      : `${Math.ceil(props.media.size / 1024)} KB`,
);
const resolution = computed(() => {
  const edge = Math.min(props.media.width || 0, props.media.height || 0);
  return edge >= 2160
    ? "4K"
    : edge >= 1440
      ? "2K"
      : edge >= 1080
        ? "1080P"
        : edge >= 720
          ? "720P"
          : edge
            ? `${edge}P`
            : "—";
});
</script>
<template>
  <article
    class="library-card"
    :class="{
      selected,
      unavailable,
    }"
    tabindex="0"
    role="checkbox"
    :aria-checked="selected"
    :aria-label="media.name"
    :aria-description="order ? `已选第 ${order} 个` : onWall ? '已在播放墙' : undefined"
    :data-media-id="media.id"
    @click="emit('select', $event)"
    @keydown.space.self.prevent="emit('select', $event)"
    @keydown.enter.self.prevent="emit('play')"
    @dblclick="emit('play')"
  >
    <div class="thumb">
      <img
        v-if="media.thumbnail && !broken"
        :src="`vexa-media://thumb/${media.id}?v=${media.mtime}`"
        alt=""
        loading="lazy"
        @error="broken = true"
      />
      <div v-else class="thumb-placeholder">
        <Icon name="film" :size="30" />
      </div>
      <span v-if="media.status === 'ready' || selected" class="media-check" aria-hidden="true">
        {{ order }}
      </span>
      <span v-if="onWall" class="on-wall"><Icon name="wave" :size="12" />已在墙上</span>
      <button
        class="favorite"
        :class="{ active: media.favorite }"
        :aria-label="media.favorite ? '取消收藏' : '收藏视频'"
        @click.stop="emit('favorite')"
        @dblclick.stop
      >
        <Icon name="heart" :size="15" />
      </button>
      <span v-if="media.duration !== null" class="duration">{{ duration }}</span>
      <span v-if="!unavailable && media.status === 'ready'" class="resolution">{{ resolution }}</span>
      <span
        v-if="unavailable || media.status === 'pending'"
        class="media-error"
        :class="{ pending: media.status === 'pending' }"
        >{{ media.status === "missing" ? "文件失联" : media.status === "pending" ? "读取中…" : "读取失败" }}</span
      >
    </div>
    <div class="media-meta">
      <strong :title="media.name">{{ media.name }}</strong>
      <div>
        <span>{{ media.codec?.toUpperCase() || (media.status === 'pending' ? '等待读取' : '未知编码') }} · {{ size }}</span>
        <div class="media-tools">
          <button
            aria-label="在文件夹中显示"
            title="在文件夹中显示"
            @click.stop="emit('reveal')"
            @dblclick.stop
          >
            <Icon name="folder" :size="14" />
          </button>
          <button
            v-if="media.status === 'ready'"
            class="quick-play"
            aria-label="加入播放墙"
            :title="onWall ? '已在播放墙，点击再添加一个画面' : '加入播放墙'"
            @click.stop="emit('play')"
            @dblclick.stop
          >
            <Icon name="plus" :size="15" />
          </button>
        </div>
      </div>
    </div>
  </article>
</template>
