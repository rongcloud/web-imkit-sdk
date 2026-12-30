import { computed } from 'vue';
import imageLoadFailedSvg from '../assets/icon/message/image-load-failed.svg?raw';
import { $t } from './i18n-vue';

export const imageLoadFailedText = $t('message.image.load-failed');

export const imageLoadFailedUrl = computed(() => {
  const label = imageLoadFailedText.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = imageLoadFailedSvg.replace('__IMAGE_LOAD_FAILED_TEXT__', () => label);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
});
