<template>
  <p :class="{ 'is-quote': isQuote }">
    <template v-for="(part, index) in visibleParts" :key="index">
      <a v-if="part.type !== 'text'" href="javascript:;"
        @click="emit('link', { type: part.type, address: part.content })">{{ part.label }}</a>
      <template v-else>{{ part.label }}</template>
    </template>
    <span v-if="isEdited && textEnd === undefined" class="edited"> ({{ $tt('message.edit.edited') }})</span>
    <template v-if="collapsedEnd !== undefined">{{ WORD_JOINER }}<button
        class="text-expand-button"
        :class="{ 'is-expanded': isExpanded }"
        type="button"
        :aria-expanded="isExpanded"
        @click.stop="isExpanded = !isExpanded">
        <span class="text-expand-icon" :style="expandIconStyle"></span>
      </button></template>
  </p>
  <p v-if="lineLimit" ref="measurementElement" class="text-measure" aria-hidden="true" v-text="messageText"></p>
</template>

<script setup lang="ts">
/**
 * @description: 文本消息组件
 */
import { computed, ref, watch } from 'vue';
import type { CSSProperties } from 'vue';
import { THREAD_TEXT_EXPAND_ICON } from '@lib/assets';
import type { IRCKitMessageLinkClick } from '@lib/core/EventDefined';
import { getSuccessfulEditTimestamp } from '@lib/modules/message-editing';
import { IRCKitMessageComponentProps, RCKitMessageComponentRenderPosition } from '@lib/ui/interface';
import { $tt } from '../../i18n-vue';
import { formatTxtMessageContent } from '../../../helper';

const props = defineProps<IRCKitMessageComponentProps & { maxLines?: number }>();
const isQuote = computed(() => props.position === RCKitMessageComponentRenderPosition.QUOTE_INFO);
const isEdited = computed(() => !isQuote.value && !!getSuccessfulEditTimestamp(props.message));
const measurementElement = ref<HTMLParagraphElement>();
const isExpanded = ref(false);
const collapsedEnd = ref<number>();
const lineLimit = computed(() => (isQuote.value ? 0 : props.maxLines || 0));
const messageText = computed<string>(() => props.message.content.content || '');
const textEnd = computed(() => (isExpanded.value ? undefined : collapsedEnd.value));
const WORD_JOINER = '\u2060';
const expandIconStyle: CSSProperties = {
  maskImage: `url("${THREAD_TEXT_EXPAND_ICON}")`,
  WebkitMaskImage: `url("${THREAD_TEXT_EXPAND_ICON}")`,
};

const emit = defineEmits<{(event: 'link', value: IRCKitMessageLinkClick): void }>();

const contentParts = computed(() => formatTxtMessageContent(messageText.value).content);
const visibleParts = computed(() => {
  let remaining = textEnd.value ?? messageText.value.length;
  const parts: Array<{ type: string; content: string; label: string }> = [];
  for (const part of contentParts.value) {
    if (remaining <= 0) break;
    parts.push({ ...part, label: part.content.slice(0, remaining) });
    remaining -= part.content.length;
  }
  return parts;
});

interface GraphemeSegmenter {
  segment(text: string): Iterable<{ index: number }>;
}

const { Segmenter } = Intl as typeof Intl & { Segmenter?: new () => GraphemeSegmenter };
const graphemeSegmenter = Segmenter && new Segmenter();

const getTextBoundaries = (text: string): number[] => {
  if (graphemeSegmenter) return Array.from(graphemeSegmenter.segment(text), ({ index }) => index);
  let offset = 0;
  return Array.from(text, (character) => {
    const index = offset;
    offset += character.length;
    return index;
  });
};

let lastMeasurement: { width: string; text: string; maxHeight: number } | undefined;
const measureCollapsedText = (): void => {
  const element = measurementElement.value;
  if (!element || !lineLimit.value) return;
  const { width, lineHeight } = getComputedStyle(element);
  if (!parseFloat(width)) return;
  const text = messageText.value;
  const maxHeight = parseFloat(lineHeight) * lineLimit.value;
  if (lastMeasurement?.width === width && lastMeasurement.text === text && lastMeasurement.maxHeight === maxHeight) return;
  lastMeasurement = { width, text, maxHeight };
  if (element.scrollHeight <= maxHeight) {
    collapsedEnd.value = undefined;
    return;
  }

  // 在完整文本的排版宽度下二分，按钮作为行内元素参与测量。
  const prefix = document.createTextNode('');
  const button = document.createElement('span');
  button.className = 'text-expand-button';
  const boundaries = getTextBoundaries(text);
  element.style.width = width;
  element.replaceChildren(prefix, button);
  let low = 0;
  let high = boundaries.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    prefix.data = text.slice(0, boundaries[middle]) + WORD_JOINER;
    if (element.scrollHeight <= maxHeight) low = middle;
    else high = middle - 1;
  }
  element.textContent = text;
  element.style.removeProperty('width');
  collapsedEnd.value = boundaries[low];
};

watch(measurementElement, (element, _, onCleanup) => {
  lastMeasurement = undefined;
  if (!element) {
    collapsedEnd.value = undefined;
    return;
  }
  measureCollapsedText();
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(measureCollapsedText);
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  } else {
    window.addEventListener('resize', measureCollapsedText);
    onCleanup(() => window.removeEventListener('resize', measureCollapsedText));
  }
}, { flush: 'post' });

watch([() => props.message.messageUId, messageText, lineLimit], () => {
  isExpanded.value = false;
  measureCollapsedText();
}, { flush: 'post' });

</script>

<style>

.edited { color: #7C838E; font-size: 12px; user-select: none; -webkit-user-select: none; }

p {
  margin: 0;
  word-break: break-word;
  font-size: 14px;
  line-height: 22px;
  white-space: pre-wrap;
}

p.text-measure {
  height: 0;
  contain: layout;
  overflow: hidden;
  visibility: hidden;
}

.text-expand-button {
  display: inline-grid;
  width: 20px;
  height: 22px;
  place-items: center;
  margin-inline-start: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #7C838E;
  vertical-align: top;
  cursor: pointer;
}

.text-expand-button:hover {
  color: #0047FF;
}

.text-expand-button:focus-visible {
  border-radius: 50%;
  outline: 2px solid #0047FF;
  outline-offset: 1px;
}

.text-expand-icon {
  display: block;
  width: 20px;
  height: 20px;
  background-color: currentColor;
  mask-repeat: no-repeat;
  mask-position: center;
  mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-position: center;
  -webkit-mask-size: contain;
  transition: transform 160ms ease;
}

.text-expand-button.is-expanded .text-expand-icon {
  transform: rotate(180deg);
}

p.is-quote {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 1.2;
}

a {
  color: #020814;
}

a:hover {
  color: #0047FF;
}
</style>
