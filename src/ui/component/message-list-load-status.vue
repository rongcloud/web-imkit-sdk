<template>
  <div
    class="rc-kit-list-load-status"
    :class="`rc-kit-list-load-status-${status}`"
    :role="status === 'failed' ? 'alert' : 'status'"
    :aria-live="status === 'failed' ? 'assertive' : 'polite'">
    <div v-if="status === 'failed'" class="rc-kit-list-load-status-failed-content">
      <img class="rc-kit-list-load-status-illustration" :src="THREAD_LOAD_FAILED_ICON" alt="">
      <div class="rc-kit-list-load-status-failed-message">
        <span>{{ message }}</span>
        <button
          v-if="retryLabel"
          type="button"
          :aria-label="retryLabel"
          :title="retryLabel"
          @click="emit('retry')">
          <img :src="THREAD_RETRY_ICON" alt="">
        </button>
      </div>
    </div>
    <div v-else class="rc-kit-list-load-status-loading-content">
      <span>{{ message }}</span>
      <img class="rc-kit-list-load-status-loading-icon" :src="SENT_STATUS_SENDING_ICON" alt="" aria-hidden="true">
    </div>
  </div>
</template>

<script setup lang="ts">
import { SENT_STATUS_SENDING_ICON, THREAD_LOAD_FAILED_ICON, THREAD_RETRY_ICON } from '../../assets';

defineProps<{
  status: 'loading' | 'failed';
  message: string;
  retryLabel?: string;
}>();

const emit = defineEmits<{(event: 'retry'): void;
}>();
</script>
