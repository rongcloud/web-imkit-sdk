<template>
  <div v-if="status" class="rc-kit-stt-status" :class="{ 'rc-kit-stt-status-right': alignRight }">
    <div v-if="status === 'converting'" class="rc-kit-stt-converting">
      <div class="rc-kit-stt-loading">
        <div class="rc-kit-stt-loading-dot"></div>
        <div class="rc-kit-stt-loading-dot"></div>
        <div class="rc-kit-stt-loading-dot"></div>
      </div>
    </div>
    <div v-else-if="status === 'error'" class="rc-kit-stt-error">
      <rc-icon :url="SENT_STATUS_FAILED_ICON" :radius="50" :width="16" :height="16"></rc-icon>
      <span class="rc-kit-stt-error-text">{{ $tt(errorKey) }}</span>
    </div>
    <div v-else class="rc-kit-stt-success">{{ text || $tt('message.speech.to.text.empty') }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { ErrorCode } from '@rongcloud/imlib-next';
import { SENT_STATUS_FAILED_ICON } from '../../assets';
import { $tt } from '../i18n-vue';
import {
  ctx, getSpeechToTextStatus, sttErrorCodeMap, sttTextMap,
} from './context';

const props = defineProps<{ messageUId: string; alignRight?: boolean }>();
const status = computed(() => getSpeechToTextStatus(props.messageUId));
const text = computed(() => (
  sttTextMap.value[props.messageUId] ?? ctx().speechToTextStore.getSTTText(props.messageUId)
));
const errorKey = computed(() => (
  sttErrorCodeMap.value[props.messageUId] === ErrorCode.SPEECH_TO_TEXT_MESSAGE_CONTENT_UNSUPPORTED
    ? 'message.speech.to.text.unsupported'
    : 'message.speech.to.text.failed'
));
</script>
