<template>
  <div
    v-if="opened"
    class="rc-kit-msg-list"
    :ref="viewportRef"
    style="position: relative; overflow: hidden; height: 100%; min-height: 0; box-sizing: border-box;">
    <div
      class="rc-kit-msg-list-scroll"
      :ref="listRef"
      style="height: 100%; overflow-y: scroll; overflow-x: hidden; overflow-anchor: none; scrollbar-width: none; box-sizing: border-box;"
      @scroll="emit('scroll', $event)"
      @touchstart.capture.passive="emit('touchstart', $event)"
      @touchmove.capture.passive="emit('touchmove', $event)"
      @touchend="emit('touchend', $event)"
      @touchcancel.capture.passive="emit('touchcancel', $event)"
      @wheel.passive="emit('wheel', $event)"
      @keydown="emit('keydown', $event)">
      <div :ref="boxRef" style="padding: 10px;">
        <div
          v-if="topSpacerHeight"
          class="rc-kit-msg-list-spacer"
          :style="{ height: `${topSpacerHeight}px` }"
        ></div>
        <div
          v-for="{ item, index, key } in items"
          :key="key"
          class="rc-kit-msg-list-box"
          :style="{ display: 'flex', alignItems: 'center', marginBottom: index === itemCount - 1 ? '0' : '10px' }"
          :class="typeof item !== 'string' && isEditing(item) ? 'rc-kit-msg-list-box-edit' : undefined"
          :data-virtual-index="index"
          :data-virtual-is-last="index === itemCount - 1 ? 'true' : undefined">
          <slot :item="item" :index="index"></slot>
        </div>
        <div
          v-if="bottomSpacerHeight"
          class="rc-kit-msg-list-spacer"
          :style="{ height: `${bottomSpacerHeight}px` }"
        ></div>
      </div>
    </div>
    <slot name="overlay"></slot>
  </div>
</template>

<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue';
import type { IRCKitCachedMessage } from '../../modules/MessageDataModule';

export type IMessageListViewItem = string | IRCKitCachedMessage;

export interface IVirtualMessageListViewItem {
  item: IMessageListViewItem;
  index: number;
  key: string;
}

type ElementRefCallback = (element: Element | ComponentPublicInstance | null) => void;
type IsEditing = (message: IRCKitCachedMessage) => boolean;

interface IMessageListViewProps {
  opened: boolean;
  items: IVirtualMessageListViewItem[];
  itemCount: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  viewportRef?: ElementRefCallback;
  listRef: ElementRefCallback;
  boxRef?: ElementRefCallback;
  isEditing: IsEditing;
}

defineProps<IMessageListViewProps>();

const emit = defineEmits<{(event: 'scroll', value: Event): void;
  (event: 'touchstart', value: TouchEvent): void;
  (event: 'touchmove', value: TouchEvent): void;
  (event: 'touchend', value: TouchEvent): void;
  (event: 'touchcancel', value: TouchEvent): void;
  (event: 'wheel', value: WheelEvent): void;
  (event: 'keydown', value: KeyboardEvent): void;
}>();
</script>
