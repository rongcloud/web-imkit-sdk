<template>
  <div ref="instance" class="rc-kit-scrollbar-bar" @mousedown="clickTrackHandler">
    <div ref="thumb" :style="thumbStyle" @mousedown="clickThumbHandler" class="rc-kit-scrollbar-thumb"></div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue';

const emit = defineEmits<{(e: string, ...item: any[]): void,
}>();

const props = defineProps({
  height: {
    type: Number,
    require: true,
    default: 0,
  },
  move: {
    type: Number,
    require: true,
    default: 0,
  },
  scrollheight: {
    type: Number,
    require: true,
    default: 0,
  },
  ratio: {
    type: Number,
    require: true,
    default: 1,
  },
});
const thumbStyle = computed(() => ({
  height: `${props.height}px`,
  transform: `translateY(${props.move}%)`,
}));

// 动态计算偏移比率
const offsetRatio = computed(
  () => instance.value!.offsetHeight ** 2
    / props.scrollheight
    / props.ratio
    / thumb.value!.offsetHeight,
);

const thumb = ref<HTMLDivElement>();
const instance = ref<HTMLDivElement>();
let dragOffsetY: number | undefined;
let originalOnSelectStart: typeof document.onselectstart;

const clickThumbHandler = (e: MouseEvent) => {
  e.stopPropagation();
  if (e.ctrlKey || [1, 2].includes(e.button)) return;
  window.getSelection()?.removeAllRanges();

  e.stopImmediatePropagation();
  const el = e.currentTarget as HTMLDivElement;
  dragOffsetY = e.clientY - el.getBoundingClientRect().top;
  originalOnSelectStart = document.onselectstart;
  document.onselectstart = () => false;
  document.addEventListener('mousemove', mouseMoveDocumentHandler);
  document.addEventListener('mouseup', mouseUpDocumentHandler);
};

const clickTrackHandler = (e: MouseEvent) => {
  if (!thumb.value || !instance.value) return;
  const offset = Math.abs(
    (e.target as HTMLElement).getBoundingClientRect().top
    - e.clientY,
  );
  const thumbHalf = thumb.value.offsetHeight / 2;
  const thumbPositionPercentage = ((offset - thumbHalf) * 100 * offsetRatio.value)
    / instance.value.offsetHeight;

  emit('handlemove', thumbPositionPercentage);
};

const mouseMoveDocumentHandler = (e: MouseEvent) => {
  if (!instance.value || !thumb.value || dragOffsetY === undefined) return;
  const offset = e.clientY - instance.value.getBoundingClientRect().top;
  const thumbPositionPercentage = ((offset - dragOffsetY) * 100 * offsetRatio.value)
    / instance.value.offsetHeight;

  emit('handlemove', thumbPositionPercentage);
};

const mouseUpDocumentHandler = () => {
  if (dragOffsetY === undefined) return;
  dragOffsetY = undefined;
  document.removeEventListener('mousemove', mouseMoveDocumentHandler);
  document.removeEventListener('mouseup', mouseUpDocumentHandler);
  document.onselectstart = originalOnSelectStart;
};

onBeforeUnmount(mouseUpDocumentHandler);

</script>
<style>
.rc-kit-scrollbar-bar {
  position: absolute;
  right: 2px;
  bottom: 0px;
  z-index: 1;
  border-radius: 4px;
  width: 6px;
  top: 0px;
}

.rc-kit-scrollbar-thumb {
  width: 100%;
  position: relative;
  cursor: pointer;
  border-radius: inherit;
  background-color: #909399;
  opacity: .3;
}

.rc-kit-scrollbar-thumb:hover {
  background-color: #909399;
  opacity: .5;
}
</style>
