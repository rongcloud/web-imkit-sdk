<template>
  <div class="rc-thread-parent-summary">
    <button
      v-if="showPortrait"
      class="rc-thread-avatar rc-thread-parent-summary-avatar"
      type="button"
      :aria-label="profile.nickname || profile.name"
      @click="handleMessageAvatarClick(context, message, profile)">
      <rc-icon :url="profile.portraitUri" :width="32" :height="32" :radius="50" :online="false"></rc-icon>
    </button>
    <div class="rc-thread-bubble-wrapper">
      <div class="rc-thread-parent-summary-header">
        <span v-if="showName">{{ profile.nickname || profile.name }}</span>
        <span class="rc-thread-parent-summary-time">{{ formatMessageTime(isRecallMessage(message)
          ? getRecalledMessageSentTime(message)
          : message.sentTime) }}</span>
      </div>
      <div class="rc-thread-parent-summary-content">{{ displayText ?? getMessageDigest(message) }}</div>
      <div class="rc-thread-parent-reply-count">{{ formatThreadReplyCount(message.threadInfo?.replyCount) }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { IRCKitConversationIconClick } from '../../core/EventDefined';
import type { IRCKitCachedMessage } from '../../modules/MessageDataModule';
import { getRecalledMessageSentTime, isRecallMessage } from '../../helper/recall-message';
import { formatMessageTime } from '../message-time';
import { formatThreadReplyCount } from '../thread-reply-count';
import { ctx, getMessageDigest, handleMessageAvatarClick } from './context';

defineProps<{
  message: IRCKitCachedMessage;
  profile: IRCKitConversationIconClick['profile'];
  showPortrait: boolean;
  showName: boolean;
  displayText?: string;
}>();

const context = ctx();
</script>
