<template>
  <rc-scrollbar-thumb-provider
    v-if="height"
    :height="height"
    :move="position"
    :scrollheight="scrollHeight"
    :ratio="ratio"
    :style="{
      opacity: visible ? 1 : 0,
      transition: 'opacity 0.5s',
      pointerEvents: visible ? 'auto' : 'none',
    }"
    @handlemove="handleMove"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave">
  </rc-scrollbar-thumb-provider>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';

const props = defineProps<{ list?: HTMLElement; content?: HTMLElement }>();

const visible = ref(false);
const height = ref(0);
const position = ref(0);
const scrollHeight = ref(0);
const ratio = ref(1);
let hovering = false;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

const show = () => {
  clearTimeout(hideTimer);
  visible.value = true;
  if (!hovering) hideTimer = setTimeout(() => { visible.value = false; }, 1000);
};

const handleMouseEnter = () => {
  hovering = true;
  show();
};

const handleMouseLeave = () => {
  hovering = false;
  show();
};

const handleMove = (event: CustomEvent<[number]>) => {
  const { list } = props;
  if (list) list.scrollTop = event.detail[0] * list.scrollHeight / 100;
};

watch([() => props.list, () => props.content], ([list, content], _, onCleanup) => {
  if (!list || !content) return;

  const syncThumb = () => {
    const { clientHeight, scrollTop } = list;
    scrollHeight.value = list.scrollHeight;
    const scrollRange = scrollHeight.value - clientHeight;
    if (clientHeight < 2 || scrollRange <= 0) {
      height.value = 0;
      visible.value = false;
      hovering = false;
      clearTimeout(hideTimer);
      return;
    }

    const proportionalHeight = Math.floor(clientHeight ** 2 / scrollHeight.value);
    height.value = Math.min(Math.max(proportionalHeight, 20), clientHeight - 1);
    const travel = (clientHeight - height.value) / height.value;
    // The thumb emits a percentage of the full content height.
    ratio.value = clientHeight * travel / scrollRange;
    position.value = Math.min(Math.max(scrollTop / scrollRange, 0), 1) * travel * 100;
  };

  const handleScroll = () => {
    syncThumb();
    if (height.value) show();
  };

  syncThumb();
  list.addEventListener('scroll', handleScroll, { passive: true });
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(syncThumb);
  observer?.observe(list);
  observer?.observe(content);
  onCleanup(() => {
    list.removeEventListener('scroll', handleScroll);
    observer?.disconnect();
    clearTimeout(hideTimer);
  });
}, { immediate: true, flush: 'post' });
</script>
