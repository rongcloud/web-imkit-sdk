<template>
  <div class="image-message-wrapper" :style="{ width: frameStyle.width }">
    <rc-file-transfer-ctrl-provider :message="message" :position="position">
      <div class="thumbnail" :class="{ 'is-quote': isQuote, 'is-fallback': showFallback }" :style="frameStyle">
        <img :key="thumbnailUrl" class="thumbnail-image"
          :src="showFallback ? imageLoadFailedUrl : thumbnailUrl" :alt="showFallback ? imageLoadFailedText : 'Image'"
          @load="handleImageLoad" @error="handleImageError"/>
      </div>
      <div slot="marked" class="marked"></div>
    </rc-file-transfer-ctrl-provider>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { InnerEvent } from '@lib/core/EventDefined';
import { RCKitEvent } from '@lib/core/RCKitEvent';
import { imageLoadFailedText, imageLoadFailedUrl } from '@lib/ui/image-load-failed';
import { IRCKitMessageComponentProps, RCKitMessageComponentRenderPosition } from '@lib/ui/interface';
import { ctx } from '@lib/ui/provider/context';
import { calculateImageDisplayDimensions, IMAGE_MESSAGE_MAX_EDGE } from '@lib/ui/image-display-layout';
import { formatBase64Image } from '../../../helper';

const props = defineProps<IRCKitMessageComponentProps>();
const isQuote = props.position === RCKitMessageComponentRenderPosition.QUOTE_INFO;
const thumbnailUrl = computed(() => formatBase64Image(props.message?.content?.content));
const loadFailed = ref(false);
const loadedDimensions = ref<{ width: number; height: number }>();
const showFallback = computed(() => !thumbnailUrl.value || loadFailed.value);
const thumbnailDimensions = computed(() => {
  const content = props.message?.content;
  if (loadedDimensions.value) return loadedDimensions.value;
  if (content?.thumWidth > 0 && content?.thumHeight > 0) {
    return { width: content.thumWidth, height: content.thumHeight };
  }
  return { width: 240, height: 240 };
});
const frameStyle = computed(() => {
  const { width, height } = thumbnailDimensions.value;
  if (isQuote) {
    const displayHeight = Math.min(height, 30);
    return {
      width: `${(width / height) * displayHeight}px`,
      maxHeight: '30px',
      aspectRatio: `${width} / ${height}`,
    };
  }

  const display = calculateImageDisplayDimensions(width, height);
  return {
    width: `${display.width}px`,
    maxHeight: `${IMAGE_MESSAGE_MAX_EDGE}px`,
    aspectRatio: `${display.width} / ${display.height}`,
  };
});

watch(thumbnailUrl, () => {
  loadFailed.value = false;
  loadedDimensions.value = undefined;
});

const adjustMessageListScroll = () => {
  // Safari 上图片实际高度可能晚于消息插入完成，图片就绪后通知列表重新校正一次底部位置。
  ctx().dispatch(new RCKitEvent(InnerEvent.ADJUST_MESSAGE_LIST_SCROLL));
};

const handleImageLoad = (event: Event) => {
  const image = event.currentTarget as HTMLImageElement;
  if (!props.message?.content?.thumWidth || !props.message?.content?.thumHeight) {
    loadedDimensions.value = { width: image.naturalWidth, height: image.naturalHeight };
  }
  adjustMessageListScroll();
};

const handleImageError = () => {
  if (showFallback.value) return;
  loadFailed.value = true;
  adjustMessageListScroll();
};
</script>

<style src="./image-message.css"></style>

<style>
.thumbnail > .thumbnail-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
}

.thumbnail.is-quote > .thumbnail-image {
  object-fit: contain;
}

.thumbnail.is-fallback > .thumbnail-image {
  object-fit: scale-down;
}
</style>
