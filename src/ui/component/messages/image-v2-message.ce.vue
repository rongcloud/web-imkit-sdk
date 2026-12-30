<template>
  <div class="image-message-wrapper" :style="{ width: frameStyle.width }">
    <rc-file-transfer-ctrl-provider :message="message" :position="position">
      <div class="thumbnail" :class="{
        'is-quote': isQuote,
        'is-fallback': image && !image.url,
      }" :style="frameStyle">
        <img
          v-if="image"
          :key="image.key"
          ref="thumbnail"
          :src="image.url || imageLoadFailedUrl"
          :alt="image.url ? 'Image' : imageLoadFailedText"
          @error="handleImageError"
        />
      </div>
      <div slot="marked" class="marked"></div>
    </rc-file-transfer-ctrl-provider>
  </div>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { SentStatus } from '@rongcloud/engine';
import type { ImageInfo, ImageV2MessageContent } from '@rongcloud/imlib-next';
import { getAuthorizedDownloadUrl } from '@lib/helper/download';
import {
  getImageV2Dimensions, getImageV2Resource, getImageV2ResourceUrl, IMAGE_V2_THUMBNAIL_ORDER,
} from '@lib/helper/image-v2';
import { calculateImageDisplayDimensions, IMAGE_MESSAGE_MAX_EDGE } from '@lib/ui/image-display-layout';
import { imageLoadFailedText, imageLoadFailedUrl } from '@lib/ui/image-load-failed';
import { IRCKitMessageComponentProps, RCKitMessageComponentRenderPosition } from '@lib/ui/interface';

const QUOTE_FRAME_MAX_HEIGHT = 30;

const props = defineProps<IRCKitMessageComponentProps>();
const isQuote = computed(() => props.position === RCKitMessageComponentRenderPosition.QUOTE_INFO);
const content = computed(() => props.message?.content as ImageV2MessageContent | undefined);
const thumbnailResources = computed(() => IMAGE_V2_THUMBNAIL_ORDER
  .map((type) => getImageV2Resource(content.value, type))
  .filter((resource): resource is ImageInfo => !!resource));
const previewResource = computed(() => thumbnailResources.value.find((resource) => !!getImageV2ResourceUrl(resource))
  || thumbnailResources.value[0]);
const remoteUrls = computed(() => thumbnailResources.value.map(getImageV2ResourceUrl));
const thumbnailDimensions = computed(() => {
  // 保留缩略图自身的目标尺寸。图片资源选择与组件的显示尺寸约束分开计算。
  const resource = image.value?.resource || previewResource.value;
  return resource?.width > 0 && resource?.height > 0
    ? resource
    : getImageV2Dimensions(content.value);
});
const frameStyle = computed(() => {
  const { width, height } = thumbnailDimensions.value;
  const display = isQuote.value
    ? { width: (width / height) * Math.min(height, QUOTE_FRAME_MAX_HEIGHT), height: Math.min(height, QUOTE_FRAME_MAX_HEIGHT) }
    : calculateImageDisplayDimensions(width, height);
  const maxHeight = isQuote.value ? QUOTE_FRAME_MAX_HEIGHT : IMAGE_MESSAGE_MAX_EDGE;
  return {
    width: `${display.width}px`,
    maxHeight: `${maxHeight}px`,
    aspectRatio: `${display.width} / ${display.height}`,
  };
});

interface ImageCandidate {
  key: number;
  url?: string;
  resource?: ImageInfo;
  tryNext?: () => Promise<void>;
}

const thumbnail = shallowRef<HTMLImageElement>();
const image = shallowRef<ImageCandidate>();
let imageKey = 0;

const handleImageError = (event: Event) => {
  const current = image.value;
  if (!current?.url || event.currentTarget !== thumbnail.value || thumbnail.value?.getAttribute('src') !== current.url) return;
  if (current.tryNext) current.tryNext();
  else image.value = { key: ++imageKey };
};

watch([
  () => props.message?.taskId,
  () => props.message?.messageId,
  () => props.message?.messageUId,
  () => props.message?.sentStatus === SentStatus.SENT,
  () => props.message?.localMediaUrl,
  ...IMAGE_V2_THUMBNAIL_ORDER.map((_, index) => () => remoteUrls.value[index]),
], (_, __, onCleanup) => {
  const localUrl = props.message?.localMediaUrl;
  if (localUrl) {
    if (image.value?.url !== localUrl) image.value = { key: ++imageKey, url: localUrl };
    return;
  }

  const candidateUrls = new Set<string>();
  const candidates = thumbnailResources.value.filter((resource) => {
    const url = getImageV2ResourceUrl(resource);
    if (!url || candidateUrls.has(url)) return false;
    candidateUrls.add(url);
    return true;
  });
  let next = 0;
  let active = true;
  // 切换消息或离开虚拟列表时，忽略上一次加载迟到的鉴权结果。
  onCleanup(() => { active = false; });

  const loadNext = async () => {
    if (!active) return;
    image.value = undefined;
    while (next < candidates.length) {
      const resource = candidates[next++];
      const url = getImageV2ResourceUrl(resource);
      const authorizedUrl = await getAuthorizedDownloadUrl(url).catch(() => undefined);
      if (!active) return;
      if (authorizedUrl) {
        image.value = {
          key: ++imageKey, url: authorizedUrl, resource, tryNext: loadNext,
        };
        return;
      }
    }
    image.value = { key: ++imageKey };
  };

  loadNext();
}, { immediate: true });
</script>

<style src="./image-message.css"></style>

<style>
.image-message-wrapper {
  line-height: 0;
}

.thumbnail {
  position: relative;
  display: block;
  overflow: hidden;
}

.thumbnail > img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.thumbnail:not(.is-quote):not(.is-fallback) > img {
  object-fit: cover;
  object-position: center;
}

.thumbnail.is-quote > img {
  object-fit: contain;
}

.thumbnail.is-fallback > img {
  object-fit: scale-down;
}
</style>
