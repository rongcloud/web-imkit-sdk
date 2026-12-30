<template>
  <div
    class="rc-kit-list-pagination-status"
    :class="[
      `rc-kit-list-pagination-status-${position}`,
      {
        'rc-kit-list-pagination-status-inline': inline,
        'rc-kit-list-pagination-status-failed': status === 'failed',
      },
    ]"
    :role="status === 'failed' ? 'alert' : 'status'"
    :aria-live="status === 'failed' ? 'assertive' : 'polite'">
    <img
      v-if="status === 'loading'"
      class="rc-kit-list-pagination-status-spinner"
      :src="SENT_STATUS_SENDING_ICON"
      alt=""
      aria-hidden="true">
    <template v-else>
      <span>{{ message }}</span>
      <button
        type="button"
        :aria-label="retryLabel"
        :title="retryLabel"
        @click.stop="emit('retry')">
        <img :src="THREAD_RETRY_ICON" alt="" aria-hidden="true">
      </button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { SENT_STATUS_SENDING_ICON, THREAD_RETRY_ICON } from '../../assets';

withDefaults(defineProps<{
  status: 'loading' | 'failed';
  position: 'top' | 'bottom';
  message: string;
  retryLabel: string;
  inline?: boolean;
}>(), { inline: false });

const emit = defineEmits<{(event: 'retry'): void;
}>();
</script>
