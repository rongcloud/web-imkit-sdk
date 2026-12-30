import { $tt } from './i18n-vue';

export function formatThreadReplyCount(count = 0): string {
  return $tt('thread.message.reply-count', count > 99 ? '99+' : count);
}
