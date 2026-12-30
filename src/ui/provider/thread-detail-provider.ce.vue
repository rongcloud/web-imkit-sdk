<template>
  <aside class="rc-thread-detail">
    <header class="rc-thread-detail-header">
      <span class="rc-thread-detail-title">{{ title }}</span>
      <button
        class="rc-thread-detail-close"
        type="button"
        :aria-label="closeLabel"
        :title="closeLabel"
        @click="closeThread"
        @mouseenter="closeHover = true"
        @mouseleave="closeHover = false">
        <img :src="closeHover ? MODAL_CLOSE_HOVER_ICON : MODAL_CLOSE_ICON" alt="">
      </button>
    </header>

    <MessageListView
      class="rc-thread-replies"
      :opened="!!thread"
      :items="viewItems"
      :item-count="viewItems.length"
      :top-spacer-height="0"
      :bottom-spacer-height="0"
      :viewport-ref="setViewportRef"
      :list-ref="setListRef"
      :box-ref="setMessageBoxRef"
      :is-editing="isVisibleEditor"
      @scroll="handleScroll">
      <template #default="{ item }">
        <div v-if="typeof item === 'string'" class="rc-thread-root-message rc-thread-parent-unavailable">
          <div class="rc-thread-parent-status">
            {{ item === THREAD_PARENT_RECALLED ? $tt('thread.detail.parent-recalled') : $tt('thread.detail.parent-deleted') }}
          </div>
          <div class="rc-thread-parent-reply-count">
            {{ formatThreadReplyCount(rootMessage?.threadInfo?.replyCount ?? missingParentReplyCount) }}
          </div>
        </div>
        <div
          v-else
          class="rc-thread-list-item"
          :class="{ 'rc-thread-root-message': isParentMessage(item) }"
          :data-thread-message-uid="item.messageUId">
          <ThreadParentSummary
            v-if="isParentMessage(item) && (isRecallMessage(item) || isGreyMessage(item.messageType))"
            :message="item"
            :profile="profileFor(item)"
            :show-portrait="showPortrait(item)"
            :show-name="showName(item)"
            :display-text="isRecallMessage(item) ? undefined : $tt('message-type.unknown')" />
          <div v-else-if="isGreyMessage(item.messageType)" class="rc-thread-root-grey">
            <rc-grey-message-provider
              :message="item"
              :position="RCKitMessageComponentRenderPosition.MESSAGE_LIST">
            </rc-grey-message-provider>
          </div>
          <div v-else class="rc-thread-message-row">
            <rc-icon
              v-if="showPortrait(item)"
              class="rc-thread-avatar"
              :url="profileFor(item).portraitUri"
              :width="32"
              :height="32"
              :radius="50"
              :online="false">
            </rc-icon>
            <div class="rc-thread-bubble-wrapper">
              <rc-message-edit-provider
                v-if="isVisibleEditor(item)"
                :draft="threadEdits.get(item.messageUId)?.draft ?? ''"
                :selected-emoji="editorEmoji"
                @draft="setEditDraft(item.messageUId, $event.detail[0])"
                @cancel="cancelEdit(item.messageUId)"
                @confirm="submitEdit(item.messageUId)"
                @emoji-toggle="handleReactionClick(item, $event, 'edit')"
                @before-resize="captureEditScroll"
                @resize="restoreEditScroll">
              </rc-message-edit-provider>
              <rc-message-bubble
                v-else
                class="rc-thread-message-bubble"
                :showname="showName(item)"
                :align="false"
                :message="item"
                :reaction="canShowReactionEntry(item)"
                :message-uid="item.messageUId"
                :profile="profileFor(item)"
                :is-h5="isMobile"
                :show-sent-status="handleShowSentStatus(item)"
                :bubble-color-style="bubbleColor(item)"
                :content-layout="getMessageBubbleContentLayout(item.messageType)"
                :has-quote="!!item.quoteInfo"
                :has-reactions="isReactionEnabled && item.reactions.length > 0"
                :menu-active="messageMenuStyle.display === 'block' && currentMenuMessage?.messageUId === item.messageUId"
                :reaction-board-active="reactionPanelStyle.display !== 'none' && reactionTargetMessage?.messageUId === item.messageUId"
                :is-item-hover="hoveredMessageUId === item.messageUId"
                @menu-click="handleMessageMenuClick(item, $event)"
                @reaction-click="handleReactionClick(item, $event)"
                @sent-status-click="handleResendMessage(item, $event)"
                @contextmenu.prevent.native="handleMessageMenuClick(item, $event)"
                @touchstart.passive="handleMessageTouchStart(item, $event)"
                @touchmove.passive="longPressTouchMove"
                @touchend="longPressTouchEnd"
                @touchcancel.passive="longPressTouchCancel"
                @mouseenter="hoveredMessageUId = item.messageUId"
                @mouseleave="hoveredMessageUId = ''">
                <rc-quote-info-view-provider
                  v-if="item.quoteInfo"
                  slot="quote"
                  :quote-info="item.quoteInfo"
                  :legacy="item.messageType === MessageType.REFERENCE">
                </rc-quote-info-view-provider>
                <component
                  slot="content"
                  v-bind="item.messageType === MessageType.TEXT || item.messageType === MessageType.REFERENCE
                    ? { maxLines: 10 } : {}"
                  @link="handleMessageLinkClick(context, $event)"
                  @click="handleMessageBubbleClick(context, item)"
                  :is="getMessageComponentTag(item.messageType)"
                  :message="item"
                  :position="RCKitMessageComponentRenderPosition.MESSAGE_LIST">
                </component>
                <rc-message-reactions-provider
                  v-if="isReactionEnabled && item.reactions.length"
                  slot="reactions"
                  :reactions="item.reactions"
                  :align="false"
                  :message="item">
                </rc-message-reactions-provider>
              </rc-message-bubble>
              <SpeechToTextStatus
                v-if="item.messageType === MessageType.HQ_VOICE && item.messageUId"
                class="rc-thread-speech-to-text"
                :message-u-id="item.messageUId" />
              <div v-if="isParentMessage(item) && !isVisibleEditor(item)" class="rc-thread-parent-reply-count">
                {{ formatThreadReplyCount(item.threadInfo?.replyCount) }}
              </div>
              <template v-if="!isMobile && !isVisibleEditor(item)">
                <div v-if="threadEdits.get(item.messageUId)?.status === RCKitMessageEditStatus.UPDATING"
                  class="rc-kit-edit-status rc-thread-edit-status" role="status">
                  <img class="edit-spinner" :src="MESSAGE_EDIT_UPDATING_ICON" alt="" aria-hidden="true">
                  <span>{{ $tt('message.edit.updating') }}</span>
                </div>
                <button v-else-if="threadEdits.get(item.messageUId)?.status === RCKitMessageEditStatus.FAILED"
                  class="rc-kit-edit-status rc-thread-edit-status edit-retry" type="button" @click.stop="submitEdit(item.messageUId)">
                  <img :src="MESSAGE_EDIT_FAILED_ICON" alt="" aria-hidden="true">
                  <span>{{ $tt('message.edit.retry') }}</span>
                </button>
              </template>
            </div>
          </div>
        </div>
      </template>
      <template #overlay>
        <MessageListScrollbar :key="thread.requestId" :list="listElement" :content="messageBoxElement" />
        <MessageListPaginationStatus
          v-if="initialLoadSucceeded && (loadingBeforeRequestId === thread.requestId || failedBeforeRequestId === thread.requestId)"
          :status="loadingBeforeRequestId === thread.requestId ? 'loading' : 'failed'"
          position="top"
          :message="$tt('list.pagination.load-failed')"
          :retry-label="$tt('list.pagination.retry')"
          @retry="retryThreadPagination('top')">
        </MessageListPaginationStatus>
        <MessageListPaginationStatus
          v-if="initialLoadSucceeded && (loadingAfterRequestId === thread.requestId || failedAfterRequestId === thread.requestId)"
          :status="loadingAfterRequestId === thread.requestId ? 'loading' : 'failed'"
          position="bottom"
          :message="$tt('list.pagination.load-failed')"
          :retry-label="$tt('list.pagination.retry')"
          @retry="retryThreadPagination('bottom')">
        </MessageListPaginationStatus>
        <MessageListLoadStatus
          v-if="initialLoadFailed || isInitialLoading"
          :status="initialLoadFailed ? 'failed' : 'loading'"
          :message="$tt(initialLoadFailed ? 'thread.detail.load-failed' : 'thread.detail.loading')"
          :retry-label="initialLoadFailed ? $tt('thread.detail.retry') : undefined"
          @retry="retryInitialMessages">
        </MessageListLoadStatus>
        <div
          v-if="isMobile && messageMenuStyle.display === 'block'"
          class="rc-thread-message-menu-mask"
          @click.stop="hideMessageMenu">
        </div>
        <div
          v-if="messageMenuStyle.display === 'block'"
          ref="messageMenuElement"
          class="rc-thread-message-menu"
          :style="{ top: `${messageMenuStyle.top}px`, left: `${messageMenuStyle.left}px` }"
          @click.stop>
          <div v-if="messageMenu.length" class="rc-thread-message-menu-items">
            <rc-message-list-menu-item
              v-for="item in messageMenu"
              :key="item.id"
              :icon="item.icon"
              :id="item.id"
              :label="item.label"
              @click="handleMenuItemClick(item.id, item.message, $event)">
            </rc-message-list-menu-item>
          </div>
        </div>
        <div
          v-if="reactionPanelStyle.display !== 'none'"
          ref="reactionPanelElement"
          class="rc-thread-reaction-panel"
          :style="{ top: `${reactionPanelStyle.top}px`, left: `${reactionPanelStyle.left}px` }"
          @click.stop>
          <rc-character-emoji-panel-provider @select="handleReactionEmojiClick($event.detail[0])">
          </rc-character-emoji-panel-provider>
        </div>
        <rc-read-receipt-modal
          v-if="showReadReceiptModal"
          :message="readReceiptMessage"
          :visible="showReadReceiptModal"
          :read-users="readUsers"
          :unread-count="unreadCount"
          :read-count="readCount"
          :unread-users="unreadUsers"
          :read-loading="readLoading"
          :unread-loading="unreadLoading"
          :position="readReceiptPosition"
          @close="handleCloseReadReceiptModal"
          @read-status-scroll="handleReadReceiptScroll">
        </rc-read-receipt-modal>
      </template>
    </MessageListView>
    <rc-input-provider
      v-if="initialLoadSucceeded"
      class="rc-thread-input"
      :conversation="thread.conversation"
      mode="thread"
      :thread-context="threadInputContext">
    </rc-input-provider>
  </aside>
</template>

<script setup lang="ts">
import {
  computed, nextTick, onMounted, onUnmounted, ref, shallowReactive, watch,
} from 'vue';
import type { ComponentPublicInstance } from 'vue';
import {
  batchGetThreadMessageCounts,
  ConversationType,
  GroupReadReceiptVersion,
  getThreadMessages,
  MessageDirection,
  MessageType,
  SentStatus,
  ThreadParentMessageStatus,
} from '@rongcloud/imlib-next';
import { RCKitEvent } from '@lib/core/RCKitEvent';
import { LogTag } from '@lib/enums/LogTag';
import {
  FileUploadProgressEvent, InsertNewMessagesEvent, InnerEvent, MessageStateChangeEvent,
  MessageReadReceiptInfoV5ChangeEvent, MessagesDeletedEvent, RCKitEvents,
  ThreadMessageChangeEvent, ThreadMessageModifiedEvent, ThreadMessageReactionChangeEvent,
} from '@lib/core/EventDefined';
import { RCKitMessageEditStatus } from '@lib/enums/RCKitMessageEditStatus';
import { RCKitQuoteMessageStatus } from '@lib/enums/RCKitQuoteMessageStatus';
import { createRCKitCacheMessage, normalizeColor } from '@lib/helper';
import { getRecallTargetUId, isRecallMessage } from '@lib/helper/recall-message';
import { IRCKitCachedMessage, IRCKitQuoteInfo, THREAD_REPLY_COUNT_REFRESH_DELAY } from '@lib/modules/MessageDataModule';
import type { QuotePreviewChange } from '@lib/modules/MessageDataModule';
import { getSuccessfulEditTimestamp } from '@lib/modules/message-editing';
import { IRCKitMessageBubbleCfg } from '@lib/modules/BubbleModule';
import { canReactToMessage, RCKitMessageMenuID } from '@lib/modules/MessageMenu';
import { RCKitMessageComponentRenderPosition } from '@lib/ui/interface';
import {
  MESSAGE_EDIT_FAILED_ICON, MESSAGE_EDIT_UPDATING_ICON, MODAL_CLOSE_ICON, MODAL_CLOSE_HOVER_ICON,
} from '../../assets';
import { isMobileDevice } from '../../helper';
import type { IRCKitLanguageEntries } from '../../languages';
import { $t, $tt } from '../i18n-vue';
import { formatThreadReplyCount } from '../thread-reply-count';
import {
  calculateReadReceiptFallbackLayout,
  calculateReadReceiptLayout,
} from '../read-receipt-layout';
import type { IReadReceiptPosition } from '../read-receipt-layout';
import {
  closeThread,
  ctx,
  getMessageBubbleContentLayout,
  getMessageComponentTag,
  getSelectedGroupMember,
  getSpeechToTextStatus,
  handleDeleteMessage,
  handleMessageBubbleClick,
  handleMessageLinkClick,
  handleShowSentStatus,
  handleRecallMessage,
  hideSpeechToText,
  isGreyMessage,
  openedThread,
  shouldShowDeletedReplyAlert,
  showSpeechToText,
} from './context';
import MessageListView from './message-list-view.vue';
import MessageListScrollbar from './message-list-scrollbar.vue';
import MessageListLoadStatus from '../component/message-list-load-status.vue';
import MessageListPaginationStatus from '../component/message-list-pagination-status.vue';
import SpeechToTextStatus from './speech-to-text-status.vue';
import ThreadParentSummary from './thread-parent-summary.vue';
import { useReadReceipt } from './use-read-receipt';
import {
  createLongPressSyntheticEvent, longPressTouchCancel, longPressTouchEnd, longPressTouchMove, longPressTouchStart,
} from '../long-press';

const THREAD_PARENT_RECALLED = '__thread-parent-recalled__';
const THREAD_PARENT_DELETED = '__thread-parent-deleted__';
// Millisecond timestamp far in the future, used to query the latest thread replies with beforeCount.
const LATEST_THREAD_MESSAGES_TIMESTAMP = 9999999999999;

const context = ctx();
const {
  visible: showReadReceiptModal,
  message: readReceiptMessage,
  readUsers,
  unreadUsers,
  readCount,
  unreadCount,
  readLoading,
  unreadLoading,
  open: openReadReceiptModal,
  close: closeReadReceiptModal,
  handleScroll: handleReadReceiptScrollData,
} = useReadReceipt(context);
const props = defineProps<{ thread: NonNullable<typeof openedThread.value> }>();
const thread = computed(() => props.thread);
const getThreadUnavailableScope = (): string => {
  const { conversation, rootMessageUId } = thread.value;
  return JSON.stringify([
    conversation.conversationType,
    conversation.targetId,
    conversation.channelId || '',
    rootMessageUId,
  ]);
};
let threadUnavailableScope = getThreadUnavailableScope();
let threadProviderMounted = false;
const closeHover = ref(false);
const title = $t('thread.detail.title');
const closeLabel = $t('thread.detail.close');
const messages = ref<IRCKitCachedMessage[]>([]);
const pendingThreadReplies = new Map<number, IRCKitCachedMessage>();
const unavailableThreadReplies = new Map<string, {
  status: RCKitQuoteMessageStatus;
  recallMessage?: IRCKitCachedMessage;
}>();
const threadQuoteChanges = new Map<string, QuotePreviewChange>();
const rootMessage = ref<IRCKitCachedMessage>();
const replyTargetMessage = ref<IRCKitCachedMessage>();
const initialLoadSucceeded = ref(false);
const initialLoadFailed = ref(false);
const hoveredMessageUId = ref('');
const viewportElement = ref<HTMLElement>();
const messageMenuElement = ref<HTMLElement>();
const reactionPanelElement = ref<HTMLElement>();
const messageMenu = ref<Array<{
  id: string;
  icon: string;
  label: string;
  message: IRCKitCachedMessage;
}>>([]);
const messageMenuStyle = ref({ left: 0, top: 0, display: 'none' });
const currentMenuMessage = ref<IRCKitCachedMessage>();
const reactionPanelStyle = ref({ left: 0, top: 0, display: 'none' });
const reactionTargetMessage = ref<IRCKitCachedMessage>();
const reactionPanelMode = ref<'reaction' | 'edit'>('reaction');
const editorEmoji = ref<{ value: string; sequence: number }>();
let editorEmojiSequence = 0;
interface IThreadEdit {
  draft: string;
  status?: RCKitMessageEditStatus.UPDATING | RCKitMessageEditStatus.FAILED;
}
const activeEditUId = ref<string>();
const threadEdits = shallowReactive(new Map<string, IThreadEdit>());
let editSwitchGeneration = 0;
const isReactionEnabled = context.isMessageReactionEnabled;
const parentStatus = ref<ThreadParentMessageStatus>(ThreadParentMessageStatus.NORMAL);
const missingParentReplyCount = ref<number>();
const beforeHasMore = ref(false);
const beforeTimestamp = ref(0);
const afterHasMore = ref(false);
const afterTimestamp = ref(0);
const isInitialLoading = ref(false);
const hasPendingLatestUpdate = ref(false);
const listElement = ref<HTMLElement>();
const messageBoxElement = ref<HTMLElement>();
const readReceiptStatusElement = ref<HTMLElement | null>(null);
const readReceiptPosition = ref<IReadReceiptPosition>(
  calculateReadReceiptFallbackLayout(0, 0),
);
const handleCloseReadReceiptModal = (): void => {
  readReceiptStatusElement.value = null;
  closeReadReceiptModal();
};
let parentReplyCountRequestId = 0;
let parentReplyCountTimer: ReturnType<typeof setTimeout> | undefined;
const loadingBeforeRequestId = ref<number>();
const loadingAfterRequestId = ref<number>();
const failedBeforeRequestId = ref<number>();
const failedAfterRequestId = ref<number>();
const bubbleConfig = ref<IRCKitMessageBubbleCfg>(context.bubble.cloneMessageBubbleCfg());
const isMobile = ref(isMobileDevice());
const canShowReactionEntry = (message: IRCKitCachedMessage): boolean => (
  isReactionEnabled && canReactToMessage(message)
);
const threadInputContext = computed(() => ({
  parentId: thread.value.rootMessageUId,
  requestId: thread.value.requestId,
  replyMessage: replyTargetMessage.value,
  clearReply: () => { replyTargetMessage.value = undefined; },
}));
const isParentMessage = (item: string | IRCKitCachedMessage): boolean => (
  typeof item !== 'string' && item.messageUId === thread.value.rootMessageUId
);

const isParentVisible = (): boolean => (
  thread.value.anchorMessageUId === thread.value.rootMessageUId || !beforeHasMore.value
);

const viewItems = computed(() => {
  const list: Array<string | IRCKitCachedMessage> = [];
  if (isParentVisible()) {
    if (parentStatus.value === ThreadParentMessageStatus.DELETED) list.push(THREAD_PARENT_DELETED);
    else if (parentStatus.value === ThreadParentMessageStatus.RECALLED && !isRecallMessage(rootMessage.value)) {
      list.push(THREAD_PARENT_RECALLED);
    } else if (rootMessage.value) list.push(rootMessage.value);
  }
  list.push(...messages.value);
  return list.map((message, index) => ({
    item: message,
    index,
    key: typeof message === 'string'
      ? message
      : message.messageUId || (Number.isFinite(message.transactionId) ? `${message.transactionId}` : `local-${message.messageId || index}`),
  }));
});

const isSameConversationMessage = (message: Pick<IRCKitCachedMessage, 'targetId' | 'conversationType' | 'channelId'>): boolean => {
  const current = thread.value;
  return !!current
    && message.targetId === current.conversation.targetId
    && message.conversationType === current.conversation.conversationType
    && (message.channelId || '') === (current.conversation.channelId || '');
};

const isSameMessage = (left: IRCKitCachedMessage, right: IRCKitCachedMessage): boolean => (
  (!!left.messageUId && left.messageUId === right.messageUId)
  || (Number.isFinite(left.transactionId) && Number.isFinite(right.transactionId)
    && left.transactionId === right.transactionId)
  || (!left.messageUId && !right.messageUId && (left.messageId || 0) > 0 && left.messageId === right.messageId)
);

const getThreadMessageUnavailableState = (
  message: IRCKitCachedMessage,
): { status: RCKitQuoteMessageStatus; recallMessage?: IRCKitCachedMessage } | undefined => {
  if (!message.messageUId) return undefined;
  const local = unavailableThreadReplies.get(message.messageUId);
  if (local) return local;
  const status = context.message.getMessageUnavailableStatus(message);
  if (status === undefined) return undefined;
  const cached = context.message.getCachedMessage(thread.value.conversation, message.messageUId);
  return {
    status,
    recallMessage: cached && isRecallMessage(cached) ? cached : undefined,
  };
};

const createThreadRecallMessage = (
  message: IRCKitCachedMessage,
  recalledMessage?: IRCKitCachedMessage,
): IRCKitCachedMessage => {
  let recall: IRCKitCachedMessage;
  if (recalledMessage && isRecallMessage(recalledMessage)) recall = recalledMessage;
  else if (isRecallMessage(message)) recall = message;
  else {
    recall = {
      ...message,
      messageType: MessageType.RECALL,
      content: {
        messageUid: message.messageUId,
        sentTime: message.sentTime,
        targetId: message.targetId,
        conversationType: message.conversationType,
        channelId: message.channelId,
      },
    };
  }
  return {
    ...message,
    ...recall,
    messageUId: message.messageUId,
    sentTime: message.sentTime,
    transactionId: message.transactionId,
    threadInfo: {
      ...message.threadInfo,
      ...recall.threadInfo,
      parentId: recall.threadInfo?.parentId ?? message.threadInfo?.parentId ?? thread.value.rootMessageUId,
      hideInConversation: recall.threadInfo?.hideInConversation ?? message.threadInfo?.hideInConversation,
    },
    editStatus: undefined,
    editDraft: undefined,
    editTimestamp: undefined,
    modifyInfo: undefined,
    quoteInfo: undefined,
  };
};

const replaceOrRemoveThreadMessage = (target: IRCKitCachedMessage, replacement?: IRCKitCachedMessage): void => {
  const index = messages.value.findIndex((message) => isSameMessage(message, target));
  if (index === -1) return;
  if (replacement) messages.value.splice(index, 1, replacement);
  else messages.value.splice(index, 1);
};

const createThreadQuoteSnapshot = (
  quoteInfo: IRCKitQuoteInfo | undefined,
  previous?: IRCKitQuoteInfo,
): IRCKitQuoteInfo | undefined => {
  if (!quoteInfo) return undefined;
  // 保留详情已加载或正在请求的引用，避免其他状态更新带来的快照将它重置。
  if (quoteInfo.status === RCKitQuoteMessageStatus.LOADING && quoteInfo.messageUId === previous?.messageUId) {
    return previous;
  }
  return { ...quoteInfo };
};

const applyThreadQuoteChange = (message: IRCKitCachedMessage): void => {
  const { quoteInfo } = message;
  if (!quoteInfo?.messageUId) return;
  const change = threadQuoteChanges.get(quoteInfo.messageUId);
  if (change === undefined) return;
  message.quoteInfo = { ...quoteInfo };
  context.message.updateQuotePreview(message, quoteInfo.messageUId, change);
};

const refreshThreadQuotePreviews = (uid: string, change: QuotePreviewChange): void => {
  if (!uid) return;
  const previous = threadQuoteChanges.get(uid);
  if (previous === RCKitQuoteMessageStatus.DELETED) return;
  if (typeof change !== 'number' && previous !== undefined) {
    if (typeof previous === 'number'
      || (getSuccessfulEditTimestamp(previous) ?? 0) > (getSuccessfulEditTimestamp(change) ?? 0)) return;
  }
  // 分页、引用查询和发送回调都可能带回变更前的快照。
  threadQuoteChanges.set(uid, change);
  const rows = [...messages.value, ...pendingThreadReplies.values()];
  if (rootMessage.value) rows.push(rootMessage.value);
  rows.forEach((message) => {
    if (message.quoteInfo?.messageUId === uid) applyThreadQuoteChange(message);
  });
};

/*
 * The parent is kept separate from reply pagination, but is rendered as a
 * normal list item so the parent and replies share one scroll container.
 */
const updateParentMessage = (message: IRCKitCachedMessage): void => {
  const messageUId = getRecallTargetUId(message);
  if (!isSameConversationMessage(message) || messageUId !== thread.value.rootMessageUId) return;
  if (isRecallMessage(message)) updateParentStatus(ThreadParentMessageStatus.RECALLED);
  const previous = rootMessage.value;
  if (parentStatus.value === ThreadParentMessageStatus.NORMAL
    && (previous?.editTimestamp ?? 0) > (message.editTimestamp ?? 0)) return;
  // A reply-count update can still carry the pre-recall message from the main list.
  const displayMessage = previous && isRecallMessage(previous) && !isRecallMessage(message) ? previous : message;
  rootMessage.value = {
    ...previous,
    ...displayMessage,
    messageUId,
    quoteInfo: createThreadQuoteSnapshot(displayMessage.quoteInfo, previous?.quoteInfo),
    threadInfo: {
      ...previous?.threadInfo,
      ...message.threadInfo,
      isParent: previous?.threadInfo?.isParent === true || message.threadInfo?.isParent === true,
      replyCount: message.threadInfo?.replyCount ?? previous?.threadInfo?.replyCount,
    },
  };
  if (parentStatus.value === ThreadParentMessageStatus.NORMAL) {
    applyThreadQuoteChange(rootMessage.value);
    context.message.checkAndFillReactions(thread.value.conversation, [rootMessage.value]);
    context.message.checkAndFillThreadQuoteInfo(thread.value.conversation, [rootMessage.value]);
  }
};

const setParentMessageFromResult = (message: IRCKitCachedMessage, hasThreadReplies: boolean): void => {
  const { conversation, rootMessageUId } = thread.value;
  if (getRecallTargetUId(message) !== rootMessageUId) return;
  const cached = context.message.getCachedMessage(conversation, rootMessageUId);
  const parent = isRecallMessage(message) ? message : cached || message;
  if (hasThreadReplies) parent.threadInfo = { ...parent.threadInfo, isParent: true };
  updateParentMessage(parent);
  if (cached && hasThreadReplies) {
    if (cached !== parent) cached.threadInfo = { ...cached.threadInfo, isParent: true };
    context.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [cached]));
  }
};

const refreshParentReplyCount = async (requestId: number, refresh = false): Promise<void> => {
  const current = thread.value;
  const parent = rootMessage.value;
  if (!current || !isCurrentThread(requestId) || parentReplyCountTimer !== undefined) return;
  if (!parent && parentStatus.value === ThreadParentMessageStatus.NORMAL) return;
  const cachedParent = context.message.getCachedMessage(current.conversation, current.rootMessageUId);
  if (cachedParent?.threadInfo?.isParent === true) {
    setParentReplyCount(cachedParent.threadInfo.replyCount);
    context.message.checkAndFillThreadReplyCounts(current.conversation, [cachedParent]);
    return;
  }
  if (!refresh && (parent?.threadInfo?.replyCount ?? missingParentReplyCount.value) !== undefined) return;
  const countRequestId = ++parentReplyCountRequestId;
  const result = await batchGetThreadMessageCounts(current.conversation, [current.rootMessageUId]);
  if (!isCurrentThread(requestId) || countRequestId !== parentReplyCountRequestId) return;
  if (!result.isOk) return;
  const cached = context.message.getCachedMessage(current.conversation, current.rootMessageUId);
  if (cached?.threadInfo?.isParent === true) {
    setParentReplyCount(cached.threadInfo.replyCount);
    context.message.checkAndFillThreadReplyCounts(current.conversation, [cached]);
    return;
  }
  setParentReplyCount(result.data?.find((item) => item.parentId === current.rootMessageUId)?.replyCount ?? 0);
};

const setParentReplyCount = (replyCount: number | undefined): void => {
  if (replyCount === undefined) return;
  const parent = rootMessage.value;
  if (parent) parent.threadInfo = { ...parent.threadInfo, replyCount };
  missingParentReplyCount.value = parent ? undefined : replyCount;
};

const cancelParentReplyCountRefresh = (): void => {
  clearTimeout(parentReplyCountTimer);
  parentReplyCountTimer = undefined;
  parentReplyCountRequestId += 1;
};

const scheduleUncachedParentReplyCountRefresh = (requestId: number): void => {
  const current = thread.value;
  if (!current
    || context.message.getCachedMessage(current.conversation, current.rootMessageUId)?.threadInfo?.isParent === true) return;
  if (rootMessage.value) {
    rootMessage.value.threadInfo = {
      ...rootMessage.value.threadInfo,
      isParent: true,
    };
  }
  cancelParentReplyCountRefresh();
  parentReplyCountTimer = setTimeout(() => {
    parentReplyCountTimer = undefined;
    refreshParentReplyCount(requestId, true);
  }, THREAD_REPLY_COUNT_REFRESH_DELAY);
};

const updateParentStatus = (status: ThreadParentMessageStatus): void => {
  // Older history results can arrive after a live recall or deletion.
  const previousStatus = parentStatus.value;
  if (status === previousStatus || previousStatus === ThreadParentMessageStatus.DELETED
    || (previousStatus === ThreadParentMessageStatus.RECALLED && status === ThreadParentMessageStatus.NORMAL)) return;
  parentStatus.value = status;
  if (status !== ThreadParentMessageStatus.NORMAL) invalidateThreadEdit(thread.value.rootMessageUId);
};

/*
 * Keep this list sorted by reply time. Parent messages never enter this
 * collection, which keeps pagination timestamps independent of the parent.
 */
const mergeThreadMessages = (incoming: IRCKitCachedMessage[]): boolean => {
  const replies = incoming.filter((message) => message.messageUId !== thread.value.rootMessageUId);
  let changed = false;
  replies.forEach((message) => {
    const unavailable = getThreadMessageUnavailableState(message);
    const existing = messages.value.find((item) => isSameMessage(item, message));
    if (unavailable?.status === RCKitQuoteMessageStatus.DELETED) {
      if (existing) {
        messages.value = messages.value.filter((item) => !isSameMessage(item, message));
        changed = true;
      }
      pendingThreadReplies.forEach((pending, transactionId) => {
        if (isSameMessage(pending, message)) pendingThreadReplies.delete(transactionId);
      });
      return;
    }
    const normalizedMessage = unavailable?.status === RCKitQuoteMessageStatus.RECALLED
      ? createThreadRecallMessage(
        message,
        unavailable.recallMessage || (existing && isRecallMessage(existing) ? existing : undefined),
      )
      : message;
    // Upload progress and some message-state events mutate the same source
    // object. Store a new snapshot so Vue observes the replacement.
    const nextMessage = { ...normalizedMessage };
    const duplicates = messages.value.filter((item) => isSameMessage(item, nextMessage));
    const index = duplicates.length ? messages.value.indexOf(duplicates[0]) : -1;
    if (index === -1) {
      if (message.quoteInfo) nextMessage.quoteInfo = createThreadQuoteSnapshot(message.quoteInfo);
      applyThreadQuoteChange(nextMessage);
      messages.value.push(nextMessage);
      changed = true;
    } else {
      const newest = duplicates.reduce((latest, item) => (
        (item.editTimestamp ?? 0) > (latest.editTimestamp ?? 0) ? item : latest
      ));
      const terminalRecall = unavailable?.status === RCKitQuoteMessageStatus.RECALLED
        || isRecallMessage(nextMessage);
      let replacement = nextMessage;
      if (!terminalRecall && ((newest.editTimestamp ?? 0) > (nextMessage.editTimestamp ?? 0)
        || (newest.sentStatus === SentStatus.SENT && nextMessage.sentStatus === SentStatus.SENDING))) {
        replacement = newest;
      }
      const { transactionId } = duplicates.find((item) => Number.isFinite(item.transactionId)) ?? nextMessage;
      const updated = { ...replacement, transactionId };
      if (updated.quoteInfo) updated.quoteInfo = createThreadQuoteSnapshot(updated.quoteInfo, newest.quoteInfo);
      applyThreadQuoteChange(updated);
      messages.value.splice(index, 1, updated);
      for (let i = messages.value.length - 1; i > index; i -= 1) {
        if (duplicates.includes(messages.value[i])) messages.value.splice(i, 1);
      }
    }
  });
  messages.value.sort((a, b) => (
    Number(a.sentStatus === SentStatus.SENDING) - Number(b.sentStatus === SentStatus.SENDING)
    || a.sentTime - b.sentTime
  ));
  const updatedMessages = messages.value.filter((message) => (
    replies.some((reply) => isSameMessage(message, reply))
  ));
  const { conversation } = thread.value;
  context.message.checkAndFillReactions(conversation, updatedMessages);
  context.message.checkAndFillThreadQuoteInfo(conversation, updatedMessages);
  return changed;
};

const setListRef = (element: Element | ComponentPublicInstance | null) => {
  listElement.value = element instanceof HTMLElement ? element : undefined;
};

const setMessageBoxRef = (element: Element | ComponentPublicInstance | null) => {
  messageBoxElement.value = element instanceof HTMLElement ? element : undefined;
};

const setViewportRef = (element: Element | ComponentPublicInstance | null) => {
  viewportElement.value = element instanceof HTMLElement ? element : undefined;
};

const getSourceMouseEvent = (event: MouseEvent | CustomEvent): MouseEvent => {
  if ('detail' in event && Array.isArray(event.detail) && event.detail[0] instanceof MouseEvent) {
    return event.detail[0];
  }
  return event as MouseEvent;
};

const calculateActionPosition = (
  width: number,
  height: number,
  event: MouseEvent,
): { left: number; top: number } => {
  const viewport = viewportElement.value;
  if (!viewport) return { left: 0, top: 0 };
  const viewportRect = viewport.getBoundingClientRect();
  const target = event.target instanceof Element ? event.target : undefined;
  const targetRect = target?.getBoundingClientRect();
  const root = target?.getRootNode();
  const bubbleRect = root instanceof ShadowRoot
    ? root.querySelector('.message-body-wrapper')?.getBoundingClientRect()
    : undefined;
  const maxLeft = Math.max(0, viewport.clientWidth - width - 8);
  const maxTop = Math.max(0, viewport.clientHeight - height - 8);
  const preferredLeft = targetRect
    ? targetRect.right - viewportRect.left + 4
    : event.clientX - viewportRect.left;
  const preferredTop = (bubbleRect?.top ?? targetRect?.top ?? event.clientY) - viewportRect.top;
  return {
    left: Math.max(0, Math.min(preferredLeft, maxLeft)),
    top: Math.max(0, Math.min(preferredTop, maxTop)),
  };
};

const hideMessageMenu = (): void => {
  messageMenuStyle.value.display = 'none';
  currentMenuMessage.value = undefined;
  messageMenu.value = [];
};

const hideReactionPanel = (): void => {
  reactionPanelStyle.value.display = 'none';
  reactionTargetMessage.value = undefined;
  reactionPanelMode.value = 'reaction';
};

const isVisibleEditor = (message: IRCKitCachedMessage): boolean => (
  !isMobile.value && !!message.messageUId && activeEditUId.value === message.messageUId
);

const getThreadMessage = (uid: string): IRCKitCachedMessage | undefined => {
  if (uid === thread.value.rootMessageUId) {
    return parentStatus.value === ThreadParentMessageStatus.NORMAL ? rootMessage.value : undefined;
  }
  return messages.value.find((message) => message.messageUId === uid);
};

const canEditInThread = (message: IRCKitCachedMessage): boolean => (
  !isMobile.value && context.message.getMessageUnavailableStatus(message) === undefined
  && context.message.canEdit(message)
);

const clearThreadEdit = (uid: string): void => {
  threadEdits.delete(uid);
  if (activeEditUId.value !== uid) return;
  activeEditUId.value = undefined;
  editorEmoji.value = undefined;
  if (reactionPanelMode.value === 'edit') hideReactionPanel();
};

const setEditDraft = (uid: string, draft: string): void => {
  if (activeEditUId.value === uid) threadEdits.set(uid, { draft });
};

const cancelEdit = (uid: string): void => {
  captureEditScroll();
  clearThreadEdit(uid);
  nextTick(restoreEditScroll);
};

const handleStartEdit = async (uid: string): Promise<void> => {
  const generation = ++editSwitchGeneration;
  const previousUId = activeEditUId.value;
  if (previousUId === uid || threadEdits.get(uid)?.status === RCKitMessageEditStatus.UPDATING) return;
  if (previousUId && !await context.confirm('message.edit.switch')) return;
  if (generation !== editSwitchGeneration || previousUId !== activeEditUId.value) return;
  const message = getThreadMessage(uid);
  if (!message || !canEditInThread(message)) {
    context.alert('message.edit.expired');
    return;
  }
  captureEditScroll();
  if (previousUId) clearThreadEdit(previousUId);
  hideReactionPanel();
  const draft = threadEdits.get(uid)?.draft ?? message.content.content ?? '';
  threadEdits.set(uid, { draft });
  activeEditUId.value = uid;
  nextTick(restoreEditScroll);
};

const submitEdit = (uid: string): void => {
  const edit = threadEdits.get(uid);
  if (!edit || edit.status === RCKitMessageEditStatus.UPDATING) return;
  const message = getThreadMessage(uid);
  if (!message || !canEditInThread(message)) {
    context.alert('message.edit.expired');
    cancelEdit(uid);
    return;
  }
  if (!context.message.canSubmitEditDraft(edit.draft)) return;

  captureEditScroll();
  clearThreadEdit(uid);
  const attempt: IThreadEdit = { draft: edit.draft, status: RCKitMessageEditStatus.UPDATING };
  threadEdits.set(uid, attempt);
  nextTick(restoreEditScroll);
  context.message.requestMessageEdit(thread.value.conversation, message, edit.draft, () => {
    if (threadEdits.get(uid) === attempt) {
      threadEdits.set(uid, { draft: edit.draft, status: RCKitMessageEditStatus.FAILED });
    }
  });
};

const resetThreadEdits = (): void => {
  editSwitchGeneration += 1;
  if (activeEditUId.value) clearThreadEdit(activeEditUId.value);
  threadEdits.clear();
  editScroll = undefined;
};

const invalidateThreadEdit = (uid: string): void => {
  if (activeEditUId.value === uid) context.alert('alert.message.edit.recalled');
  clearThreadEdit(uid);
};

const getThreadMenu = (message: IRCKitCachedMessage) => {
  const unavailableActions = new Set([
    RCKitMessageMenuID.FORWARD,
    RCKitMessageMenuID.MULTI_CHOICE,
    RCKitMessageMenuID.CREATE_THREAD,
    RCKitMessageMenuID.OPEN_THREAD,
  ]);
  return context.msgMenu.getMenu(message, false, !!getSpeechToTextStatus(message.messageUId)).filter((item) => {
    if (unavailableActions.has(item.id as RCKitMessageMenuID)) return false;
    if (item.id === RCKitMessageMenuID.REPLY) return !isParentMessage(message);
    if (item.id === RCKitMessageMenuID.EDIT) {
      return !isVisibleEditor(message) && threadEdits.get(message.messageUId)?.status !== RCKitMessageEditStatus.UPDATING
        && canEditInThread(message);
    }
    if (isMobile.value && item.id === RCKitMessageMenuID.REACTIONS) return false;
    return true;
  });
};

const handleMessageMenuClick = async (message: IRCKitCachedMessage, event: MouseEvent | CustomEvent): Promise<void> => {
  event.stopPropagation();
  hideReactionPanel();
  handleCloseReadReceiptModal();
  currentMenuMessage.value = message;
  messageMenu.value = getThreadMenu(message).map((item) => ({
    id: item.id,
    icon: item.icon,
    label: $tt(item.id as keyof IRCKitLanguageEntries),
    message,
  }));
  if (!messageMenu.value.length) return;
  messageMenuStyle.value.display = 'block';
  await nextTick();
  if (currentMenuMessage.value !== message || !messageMenuElement.value) return;
  const position = calculateActionPosition(
    messageMenuElement.value.offsetWidth,
    messageMenuElement.value.offsetHeight,
    getSourceMouseEvent(event),
  );
  messageMenuStyle.value.left = position.left;
  messageMenuStyle.value.top = position.top;
};

const handleMessageTouchStart = (message: IRCKitCachedMessage, event: TouchEvent): void => {
  const { target, currentTarget } = event;
  longPressTouchStart(event, (point) => {
    handleMessageMenuClick(message, createLongPressSyntheticEvent(point, target, currentTarget));
  });
};

const handleReactionClick = async (message: IRCKitCachedMessage, event: MouseEvent | CustomEvent, mode: 'reaction' | 'edit' = 'reaction'): Promise<void> => {
  if (mode === 'edit' ? !isVisibleEditor(message) : !canShowReactionEntry(message)) return;
  event.stopPropagation();
  handleCloseReadReceiptModal();
  if (reactionPanelStyle.value.display === 'block' && reactionPanelMode.value === mode
    && reactionTargetMessage.value?.messageUId === message.messageUId) {
    hideReactionPanel();
    return;
  }
  const viewport = viewportElement.value;
  if (!viewport) return;
  const mouseEvent = getSourceMouseEvent(event);
  const targetRect = mouseEvent.target instanceof Element ? mouseEvent.target.getBoundingClientRect() : undefined;
  hideMessageMenu();
  reactionPanelMode.value = mode;
  reactionTargetMessage.value = message;
  reactionPanelStyle.value.display = 'block';
  await nextTick();
  if (reactionTargetMessage.value !== message || reactionPanelMode.value !== mode || !reactionPanelElement.value) return;
  const panel = reactionPanelElement.value;
  const viewportRect = viewport.getBoundingClientRect();
  const left = isMobile.value
    ? (viewport.clientWidth - panel.offsetWidth) / 2
    : (targetRect?.left ?? viewportRect.left) - viewportRect.left;
  const top = isMobile.value
    ? (viewport.clientHeight - panel.offsetHeight) / 2
    : (targetRect?.bottom ?? viewportRect.top) - viewportRect.top;
  reactionPanelStyle.value.left = Math.max(0, Math.min(left, viewport.clientWidth - panel.offsetWidth));
  reactionPanelStyle.value.top = Math.max(0, Math.min(top, viewport.clientHeight - panel.offsetHeight));
};

const handleReactionEmojiClick = (reactionId: string): void => {
  const message = reactionTargetMessage.value;
  if (!message) return;
  if (reactionPanelMode.value === 'edit') {
    if (isVisibleEditor(message)) editorEmoji.value = { value: reactionId, sequence: ++editorEmojiSequence };
  } else {
    const reaction = message.reactions.find((item) => item.reactionId === reactionId);
    context.message.updateMessageReaction(message, reactionId, !!reaction?.hasCurrentUserReacted);
  }
  hideReactionPanel();
};

const handleMenuItemClick = async (
  menuId: string,
  message: IRCKitCachedMessage,
  event: MouseEvent | CustomEvent,
): Promise<void> => {
  event.stopPropagation();
  hideMessageMenu();
  switch (menuId) {
    case RCKitMessageMenuID.REPLY:
      replyTargetMessage.value = message;
      break;
    case RCKitMessageMenuID.EDIT:
      await handleStartEdit(message.messageUId);
      break;
    case RCKitMessageMenuID.COPY: {
      const text = message.content.content || '';
      if (navigator.clipboard && text) {
        await navigator.clipboard.writeText(text);
        context.emit(new RCKitEvent(RCKitEvents.TOAST_EVENT, {
          message: context.i18n.format('toast.copy.success'),
          showIcon: true,
        }));
      }
      break;
    }
    case RCKitMessageMenuID.DELETE:
      handleDeleteMessage([message]);
      break;
    case RCKitMessageMenuID.RECALL:
      handleRecallMessage([message]);
      break;
    case RCKitMessageMenuID.REACTIONS:
      await handleReactionClick(message, event);
      break;
    case RCKitMessageMenuID.SPEECH_TO_TEXT:
      await showSpeechToText(message);
      break;
    case RCKitMessageMenuID.CANCEL_SPEECH_TO_TEXT:
      hideSpeechToText(message.messageUId);
      break;
    default:
      context.emit(new RCKitEvent(RCKitEvents.MESSAGE_MENU_ITEM_CLICK, { id: menuId, message }));
      break;
  }
};

const isOwnMessage = (message: IRCKitCachedMessage): boolean => message.messageDirection === MessageDirection.SEND;

const profileFor = (message: IRCKitCachedMessage) => {
  if (isOwnMessage(message)) {
    const profile = context.appData.getUserProfile(context.userId);
    return {
      name: profile.name || context.userId,
      userId: context.userId,
      portraitUri: profile.portraitUri || '',
    };
  }
  const conversation = thread.value?.conversation;
  if (conversation?.conversationType === ConversationType.GROUP) {
    const member = getSelectedGroupMember(message.senderUserId);
    const profile = context.appData.getUserProfile(message.senderUserId);
    return {
      name: member?.name || profile.name || message.senderUserId,
      nickname: member?.nickname,
      userId: message.senderUserId,
      portraitUri: member?.portraitUri || profile.portraitUri || '',
    };
  }
  return {
    name: conversation?.name || message.senderUserId,
    userId: message.senderUserId,
    portraitUri: conversation?.portraitUri || '',
  };
};

const showPortrait = (message: IRCKitCachedMessage): boolean => {
  const { conversationType } = message;
  if (message.messageDirection === MessageDirection.SEND) {
    return conversationType === ConversationType.GROUP
      ? !!bubbleConfig.value.showMyProfileInGroupConversation
      : !!bubbleConfig.value.showMyProfileInPrivateConversation;
  }
  return conversationType === ConversationType.GROUP
    ? !!bubbleConfig.value.showOthersProfileInGroupConversation
    : !!bubbleConfig.value.showOthersProfileInPrivateConversation;
};

const showName = (message: IRCKitCachedMessage): boolean => {
  const { conversationType } = message;
  if (message.messageDirection === MessageDirection.SEND) {
    return conversationType === ConversationType.GROUP
      ? !!bubbleConfig.value.showMyNameInGroupConversation
      : !!bubbleConfig.value.showMyNameInPrivateConversation;
  }
  return conversationType === ConversationType.GROUP
    ? !!bubbleConfig.value.showOthersNameInGroupConversation
    : !!bubbleConfig.value.showOthersNameInPrivateConversation;
};

const bubbleColor = (message: IRCKitCachedMessage) => {
  const own = isOwnMessage(message);
  let backgroundColor = normalizeColor(own
    ? bubbleConfig.value.backgroundColorForMyself
    : bubbleConfig.value.backgroundColorForOthers);
  if ([MessageType.IMAGE, MessageType.IMAGE_V2, MessageType.SIGHT, MessageType.GIF].includes(message.messageType as any)
    && !message.quoteInfo && !message.reactions.length) {
    backgroundColor += '00';
  }
  return {
    color: normalizeColor(own ? bubbleConfig.value.textColorForMyself : bubbleConfig.value.textColorForOthers),
    backgroundColor,
    borderRadius: `${bubbleConfig.value.radius}px`,
  };
};

const isCurrentThread = (requestId: number): boolean => (
  thread.value.requestId === requestId && openedThread.value?.requestId === requestId
);

const getThreadScrollBottom = (list: HTMLElement): number => Math.max(0, list.scrollHeight - list.clientHeight);
let lastMeasuredBottom = 0;

const setThreadScrollTop = (list: HTMLElement, scrollTop?: number): void => {
  lastMeasuredBottom = getThreadScrollBottom(list);
  list.scrollTop = scrollTop ?? lastMeasuredBottom;
};

const handleThreadListResize = (list: HTMLElement): void => {
  const previousBottom = lastMeasuredBottom;
  lastMeasuredBottom = getThreadScrollBottom(list);
  if (!initialLoadSucceeded.value || afterHasMore.value || loadingAfterRequestId.value !== undefined) return;

  // overflow-anchor is disabled. On growth, scrollTop still uses the previous layout.
  if (lastMeasuredBottom > previousBottom && Math.abs(list.scrollTop - previousBottom) <= 2) {
    list.scrollTop = lastMeasuredBottom;
  }
};

const isListAtBottom = (): boolean => {
  if (!listElement.value) return true;
  const list = listElement.value;
  return list.scrollHeight - list.clientHeight - list.scrollTop <= 24;
};

interface IThreadScrollAnchor {
  messageUId: string;
  viewportOffset: number;
}

const findThreadMessageElement = (messageUId: string): HTMLElement | undefined => (
  Array.from(listElement.value?.querySelectorAll<HTMLElement>('[data-thread-message-uid]') || [])
    .find((element) => element.dataset.threadMessageUid === messageUId)
);

const captureThreadScrollAnchor = (): IThreadScrollAnchor | undefined => {
  const list = listElement.value;
  if (!list) return undefined;
  const listRect = list.getBoundingClientRect();
  const visibleRow = Array.from(list.querySelectorAll<HTMLElement>('[data-thread-message-uid]'))
    .find((element) => {
      const rowRect = element.getBoundingClientRect();
      return rowRect.bottom > listRect.top && rowRect.top < listRect.bottom;
    });
  if (!visibleRow?.dataset.threadMessageUid) return undefined;
  return {
    messageUId: visibleRow.dataset.threadMessageUid,
    viewportOffset: visibleRow.getBoundingClientRect().top - listRect.top,
  };
};

const restoreThreadScrollAnchor = (anchor: IThreadScrollAnchor | undefined): void => {
  const list = listElement.value;
  const row = anchor && findThreadMessageElement(anchor.messageUId);
  if (!list || !anchor || !row) return;
  const currentOffset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  setThreadScrollTop(list, list.scrollTop + currentOffset - anchor.viewportOffset);
};

let editScroll: { atBottom: boolean; anchor?: IThreadScrollAnchor } | undefined;
const captureEditScroll = (): void => {
  if (editScroll) return;
  const atBottom = isListAtBottom();
  editScroll = { atBottom, anchor: atBottom ? undefined : captureThreadScrollAnchor() };
};

const restoreEditScroll = (): void => {
  const scroll = editScroll;
  editScroll = undefined;
  if (!scroll) return;
  const list = listElement.value;
  if (scroll.atBottom && list) setThreadScrollTop(list);
  else restoreThreadScrollAnchor(scroll.anchor);
};

const scrollToBottom = async (): Promise<void> => {
  await nextTick();
  if (listElement.value) {
    setThreadScrollTop(listElement.value);
  }
};

const applyPendingThreadReplies = (requestId: number, follow = false): void => {
  if (!isCurrentThread(requestId) || !initialLoadSucceeded.value || isInitialLoading.value
    || loadingAfterRequestId.value === requestId || afterHasMore.value || !pendingThreadReplies.size) return;
  const atBottom = isListAtBottom();
  mergeThreadMessages([...pendingThreadReplies.values()]);
  pendingThreadReplies.clear();
  if (follow || atBottom) scrollToBottom();
};

const scrollAnchorIntoView = async (requestId: number, anchorMessageUId: string): Promise<void> => {
  await nextTick();
  if (!isCurrentThread(requestId) || !listElement.value) return;
  const anchor = findThreadMessageElement(anchorMessageUId);
  if (!anchor) return;
  const listRect = listElement.value.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  const anchorTop = anchorRect.top - listRect.top + listElement.value.scrollTop;
  setThreadScrollTop(listElement.value, Math.max(0, anchorTop - listElement.value.clientHeight + anchorRect.height + 24));
};

const loadInitialMessages = async (requestId: number): Promise<void> => {
  const current = thread.value;
  if (!current || current.requestId !== requestId) return;
  messages.value.forEach((message) => {
    if (Number.isFinite(message.transactionId) && message.file) {
      context.message.releaseTemporaryMessageResources(message);
    }
  });
  messages.value = [];
  initialLoadSucceeded.value = false;
  missingParentReplyCount.value = undefined;
  initialLoadFailed.value = false;
  rootMessage.value = current.initialRootMessage && current.anchorMessageUId === current.rootMessageUId
    ? { ...current.initialRootMessage }
    : undefined;
  parentStatus.value = ThreadParentMessageStatus.NORMAL;
  beforeHasMore.value = false;
  afterHasMore.value = false;
  beforeTimestamp.value = 0;
  afterTimestamp.value = 0;
  hasPendingLatestUpdate.value = false;
  loadingBeforeRequestId.value = undefined;
  loadingAfterRequestId.value = undefined;
  failedBeforeRequestId.value = undefined;
  failedAfterRequestId.value = undefined;
  isInitialLoading.value = true;
  context.message.getPendingThreadReplies(current.conversation, current.rootMessageUId)
    .forEach((message) => pendingThreadReplies.set(message.transactionId, { ...message }));

  try {
    const isParentAnchor = current.anchorMessageUId === current.rootMessageUId;
    const isServerReplyAnchor = !!current.anchorMessageUId && !isParentAnchor;
    const result = await getThreadMessages(
      current.conversation,
      current.rootMessageUId,
      {
        timestamp: isParentAnchor ? LATEST_THREAD_MESSAGES_TIMESTAMP : current.anchorSentTime,
        includeMessageAtTimestamp: !isParentAnchor,
        beforeCount: 20,
        afterCount: isParentAnchor ? 0 : 20,
        order: 1,
        includeParentMessage: true,
      },
    );
    if (!isCurrentThread(requestId)) return;
    const { data } = result;
    if (!result.isOk || !data) {
      rootMessage.value = undefined;
      messages.value = [];
      initialLoadFailed.value = true;
      return;
    }
    const returnedParentMessage = data.parentMessage
      ? createRCKitCacheMessage(data.parentMessage)
      : undefined;
    const threadMessages = data.list.map(createRCKitCacheMessage);
    const status = data.parentStatus ?? ThreadParentMessageStatus.NORMAL;
    if (returnedParentMessage && getRecallTargetUId(returnedParentMessage) === current.rootMessageUId) {
      updateParentStatus(status);
      setParentMessageFromResult(
        returnedParentMessage,
        isServerReplyAnchor || data.list.some((reply) => !!reply.messageUId),
      );
    } else {
      const recalled = status === ThreadParentMessageStatus.RECALLED
        || (status === ThreadParentMessageStatus.NORMAL && isRecallMessage(rootMessage.value));
      if (!recalled || !isRecallMessage(rootMessage.value)) rootMessage.value = undefined;
      updateParentStatus(recalled ? ThreadParentMessageStatus.RECALLED : ThreadParentMessageStatus.DELETED);
    }
    const receiptTargets = [
      ...(parentStatus.value === ThreadParentMessageStatus.NORMAL && rootMessage.value ? [rootMessage.value] : []),
      ...threadMessages,
    ];
    await context.message.checkAndFillReadReceiptInfoV5(current.conversation, receiptTargets);
    if (!isCurrentThread(requestId)) return;
    refreshParentReplyCount(requestId);
    mergeThreadMessages(threadMessages);
    beforeHasMore.value = data.beforeHasMore;
    beforeTimestamp.value = data.beforeTimestamp;
    afterHasMore.value = data.afterHasMore;
    afterTimestamp.value = data.afterTimestamp;
    initialLoadSucceeded.value = true;
    if (isParentAnchor || !current.anchorMessageUId) await scrollToBottom();
    else await scrollAnchorIntoView(requestId, current.anchorMessageUId);
    if (isCurrentThread(requestId)) sendThreadReadReceipts(receiptTargets);
  } catch (error) {
    if (isCurrentThread(requestId)) {
      initialLoadSucceeded.value = false;
      rootMessage.value = undefined;
      messages.value = [];
      initialLoadFailed.value = true;
      context.logger.warn(LogTag.A_READY_O, `thread message query failed: ${String(error)}`);
    }
  } finally {
    if (isCurrentThread(requestId)) {
      isInitialLoading.value = false;
      applyPendingThreadReplies(requestId);
      if (!initialLoadFailed.value && hasPendingLatestUpdate.value && isListAtBottom()) loadAfterMessages(requestId);
      else if (initialLoadSucceeded.value && afterHasMore.value
        && listElement.value && listElement.value.scrollHeight <= listElement.value.clientHeight) loadAfterMessages(requestId);
    }
  }
};

const retryInitialMessages = (): void => {
  if (!initialLoadFailed.value || isInitialLoading.value) return;
  loadInitialMessages(thread.value.requestId);
};

const loadBeforeMessages = async (requestId: number, retry = false): Promise<void> => {
  const current = thread.value;
  if (!current || !isCurrentThread(requestId) || !beforeHasMore.value || !beforeTimestamp.value
    || loadingBeforeRequestId.value === requestId
    || (failedBeforeRequestId.value === requestId && !retry)) return;
  loadingBeforeRequestId.value = requestId;
  failedBeforeRequestId.value = undefined;
  const list = listElement.value;
  const scrollAnchor = captureThreadScrollAnchor();
  try {
    const result = await getThreadMessages(current.conversation, current.rootMessageUId, {
      timestamp: beforeTimestamp.value,
      beforeCount: 20,
      afterCount: 0,
      order: 1,
      includeParentMessage: true,
    });
    const { data } = result;
    if (!isCurrentThread(requestId)) return;
    if (!result.isOk || !data) {
      failedBeforeRequestId.value = requestId;
      return;
    }
    const pageMessages = data.list.map(createRCKitCacheMessage);
    await context.message.checkAndFillReadReceiptInfoV5(current.conversation, pageMessages);
    if (!isCurrentThread(requestId)) return;
    if (data.parentStatus !== undefined) updateParentStatus(data.parentStatus);
    if (data.parentMessage) {
      setParentMessageFromResult(
        createRCKitCacheMessage(data.parentMessage),
        (!!current.anchorMessageUId && current.anchorMessageUId !== current.rootMessageUId)
          || data.list.some((reply) => !!reply.messageUId),
      );
    }
    mergeThreadMessages(pageMessages);
    beforeHasMore.value = data.beforeHasMore;
    beforeTimestamp.value = data.beforeTimestamp;
    await nextTick();
    if (list && listElement.value === list) restoreThreadScrollAnchor(scrollAnchor);
    sendThreadReadReceipts(pageMessages);
  } catch (error) {
    if (isCurrentThread(requestId)) failedBeforeRequestId.value = requestId;
    context.logger.warn(LogTag.A_READY_O, `thread message history query failed: ${String(error)}`);
  } finally {
    if (loadingBeforeRequestId.value === requestId) loadingBeforeRequestId.value = undefined;
  }
};

const loadAfterMessages = async (requestId: number, retry = false): Promise<void> => {
  const current = thread.value;
  if (!current || !isCurrentThread(requestId)
    || (failedAfterRequestId.value === requestId && !retry)) return;
  if (loadingAfterRequestId.value === requestId) {
    hasPendingLatestUpdate.value = true;
    return;
  }
  let timestamp = afterTimestamp.value;
  let hasMore = afterHasMore.value || hasPendingLatestUpdate.value;
  let requestCount = 0;
  const readReceiptMessages: IRCKitCachedMessage[] = [];
  hasPendingLatestUpdate.value = false;
  loadingAfterRequestId.value = requestId;
  failedAfterRequestId.value = undefined;
  try {
    while (hasMore && requestCount < 20 && isCurrentThread(requestId)) {
      requestCount += 1;
      const result = await getThreadMessages(current.conversation, current.rootMessageUId, {
        timestamp,
        beforeCount: 0,
        afterCount: 20,
        order: 1,
      });
      const { data } = result;
      if (!isCurrentThread(requestId)) return;
      if (!result.isOk || !data) {
        hasPendingLatestUpdate.value = true;
        failedAfterRequestId.value = requestId;
        return;
      }
      const pageMessages = data.list.map(createRCKitCacheMessage);
      await context.message.checkAndFillReadReceiptInfoV5(current.conversation, pageMessages);
      if (!isCurrentThread(requestId)) return;
      const added = mergeThreadMessages(pageMessages);
      readReceiptMessages.push(...pageMessages);
      afterHasMore.value = data.afterHasMore;
      afterTimestamp.value = data.afterTimestamp;
      timestamp = data.afterTimestamp;
      hasMore = data.afterHasMore;
      if (!added && hasMore) break;
    }
    if (hasMore) hasPendingLatestUpdate.value = true;
  } catch (error) {
    if (!isCurrentThread(requestId)) return;
    hasPendingLatestUpdate.value = true;
    failedAfterRequestId.value = requestId;
    context.logger.warn(LogTag.A_READY_O, `thread message updates query failed: ${String(error)}`);
    return;
  } finally {
    if (loadingAfterRequestId.value === requestId) loadingAfterRequestId.value = undefined;
  }
  if (!isCurrentThread(requestId)) return;
  applyPendingThreadReplies(requestId);
  if (isListAtBottom()) {
    await scrollToBottom();
    if (isCurrentThread(requestId) && isListAtBottom()) sendThreadReadReceipts(readReceiptMessages);
  }
  if (!hasMore && hasPendingLatestUpdate.value && isListAtBottom()) {
    loadAfterMessages(requestId);
  }
};

const retryThreadPagination = (direction: 'top' | 'bottom'): void => {
  const { requestId } = thread.value;
  if (direction === 'top' && failedBeforeRequestId.value === requestId) {
    loadBeforeMessages(requestId, true);
  } else if (direction === 'bottom' && failedAfterRequestId.value === requestId) {
    loadAfterMessages(requestId, true);
  }
};

const handleReceivedMessages = async (event: { data: IRCKitCachedMessage[] }): Promise<void> => {
  const current = thread.value;
  if (!current) return;
  const matchingMessages = event.data.filter((message) => (
    message.threadInfo?.parentId === current.rootMessageUId
    && message.targetId === current.conversation.targetId
    && message.conversationType === current.conversation.conversationType
    && (message.channelId || '') === (current.conversation.channelId || '')
  ));
  if (!matchingMessages.length) return;
  scheduleUncachedParentReplyCountRefresh(current.requestId);
  if (isInitialLoading.value) {
    hasPendingLatestUpdate.value = true;
    return;
  }
  if (!isListAtBottom()) {
    hasPendingLatestUpdate.value = true;
    return;
  }
  if (afterHasMore.value) {
    loadAfterMessages(current.requestId);
    return;
  }
  mergeThreadMessages(matchingMessages);
  afterTimestamp.value = Math.max(afterTimestamp.value, ...matchingMessages.map((message) => message.sentTime));
  await scrollToBottom();
  if (isCurrentThread(current.requestId) && isListAtBottom()) sendThreadReadReceipts(matchingMessages);
};

const isCurrentThreadMessage = (message: IRCKitCachedMessage): boolean => {
  const current = thread.value;
  return !!current
    && message.threadInfo?.parentId === current.rootMessageUId
    && message.targetId === current.conversation.targetId
    && message.conversationType === current.conversation.conversationType
    && (message.channelId || '') === (current.conversation.channelId || '');
};

const isLocalThreadReply = (message: IRCKitCachedMessage): boolean => (
  message.messageDirection === MessageDirection.SEND && Number.isFinite(message.transactionId)
);

const sendThreadReadReceipts = (messagesToRead: IRCKitCachedMessage[]): void => {
  if (messagesToRead.length) {
    context.message.sendReadReceiptMessage(thread.value.conversation, messagesToRead);
  }
};

const findStatusElementInMessageItem = (messageItem: HTMLElement | null): HTMLElement | null => {
  if (!messageItem) return null;
  const statusElement = messageItem.querySelector('.rc-kit-msg-sent-status, .rc-kit-message-sent-status');
  if (statusElement) return statusElement as HTMLElement;
  const messageBubble = messageItem.querySelector('rc-message-bubble') as HTMLElement | null;
  return messageBubble?.shadowRoot?.querySelector(
    '.rc-kit-msg-sent-status, .rc-kit-message-sent-status',
  ) as HTMLElement | null;
};

const updateReadReceiptPosition = (statusElement: HTMLElement | null): void => {
  const viewport = viewportElement.value;
  if (!viewport || !statusElement) return;
  const statusRect = statusElement.getBoundingClientRect();
  const viewportRect = viewport.getBoundingClientRect();
  readReceiptPosition.value = calculateReadReceiptLayout({
    viewportWidth: viewportRect.width,
    viewportHeight: viewportRect.height,
    statusTop: statusRect.top - viewportRect.top,
    statusBottom: statusRect.bottom - viewportRect.top,
    statusLeft: statusRect.left - viewportRect.left,
    statusRight: statusRect.right - viewportRect.left,
  });
};

const showReadReceiptModalForMessage = async (
  message: IRCKitCachedMessage,
  event?: MouseEvent | CustomEvent,
): Promise<void> => {
  hideMessageMenu();
  hideReactionPanel();
  if (!message.messageUId || message.conversationType !== ConversationType.GROUP) return;

  await nextTick();
  let statusElement: HTMLElement | null = null;
  const sourceEvent = event ? getSourceMouseEvent(event) : undefined;
  const target = sourceEvent?.target as HTMLElement | null;
  if (target?.closest) {
    statusElement = target.closest('.rc-kit-msg-sent-status, .rc-kit-message-sent-status') as HTMLElement | null;
  }
  if (!statusElement && target?.matches?.('.rc-kit-msg-sent-status, .rc-kit-message-sent-status')) {
    statusElement = target;
  }
  if (!statusElement && listElement.value) {
    const messageItem = Array.from(listElement.value.querySelectorAll<HTMLElement>('.rc-thread-list-item'))
      .find((item) => item.dataset.threadMessageUid === message.messageUId);
    statusElement = findStatusElementInMessageItem(messageItem || null);
  }

  if (statusElement) {
    readReceiptStatusElement.value = statusElement;
    updateReadReceiptPosition(statusElement);
  } else {
    const viewport = viewportElement.value;
    readReceiptPosition.value = calculateReadReceiptFallbackLayout(
      viewport?.clientWidth || 0,
      viewport?.clientHeight || 0,
    );
  }
  await openReadReceiptModal(message);
};

const handleReadReceiptScroll = (event: CustomEvent): void => {
  const [scrollInfo, type] = event.detail as [
    { scrollTop: number; scrollHeight: number; clientHeight: number },
    'read' | 'unread',
  ];
  handleReadReceiptScrollData(scrollInfo, type);
};

const handleResendMessage = (message: IRCKitCachedMessage, event?: MouseEvent | CustomEvent): void => {
  if (message.sentStatus === SentStatus.FAILED && isCurrentThreadMessage(message)) {
    hideMessageMenu();
    hideReactionPanel();
    handleCloseReadReceiptModal();
    context.message.resendMessage(message, thread.value.requestId);
    return;
  }
  if (
    message.conversationType === ConversationType.GROUP
    && (message.sentStatus === SentStatus.SENT || message.sentStatus === SentStatus.READ)
    && context.readReceiptVersion === GroupReadReceiptVersion.V5
  ) showReadReceiptModalForMessage(message, event);
};

const handleMessageStateChange = (event: MessageStateChangeEvent): void => {
  event.data.forEach((message) => {
    if (!isSameConversationMessage(message)) return;
    if (message.messageUId === thread.value.rootMessageUId) {
      updateParentMessage(message);
    } else if (isCurrentThreadMessage(message)) {
      const isLoadedMessage = messages.value.some((item) => isSameMessage(item, message));
      const canUpdateSendingMessage = !isLocalThreadReply(message)
        || (!pendingThreadReplies.has(message.transactionId) && isLoadedMessage)
        || (!!message.kitReadReceiptInfo && isLoadedMessage);
      if (canUpdateSendingMessage) mergeThreadMessages([message]);
    }
  });
};

const handleMessageReadReceiptInfoV5Change = (event: MessageReadReceiptInfoV5ChangeEvent): void => {
  const current = thread.value;
  const updates = new Map(event.data
    .filter((info) => info.identifier.targetId === current.conversation.targetId
      && info.identifier.conversationType === current.conversation.conversationType
      && (info.identifier.channelId || '') === (current.conversation.channelId || ''))
    .map((info) => [info.messageUId, info] as const));
  if (!updates.size) return;

  const parentInfo = updates.get(current.rootMessageUId);
  if (parentInfo && rootMessage.value) {
    rootMessage.value = { ...rootMessage.value, kitReadReceiptInfo: parentInfo };
  }

  messages.value = messages.value.map((message) => {
    const info = updates.get(message.messageUId);
    return info ? { ...message, kitReadReceiptInfo: info } : message;
  });
};

const handleThreadMessageReactionChange = ({ data }: ThreadMessageReactionChangeEvent): void => {
  const currentConversation = thread.value.conversation;
  const matchingChanges = data.filter((change) => {
    const conversation = change.conversationIdentifier;
    return conversation.targetId === currentConversation.targetId
      && conversation.conversationType === currentConversation.conversationType
      && (conversation.channelId || '') === (currentConversation.channelId || '')
      && !!getThreadMessage(change.messageUId);
  });
  if (!matchingChanges.length) return;

  const targetUIds = new Set(matchingChanges.map((change) => change.messageUId));
  const targetMessages = [
    ...messages.value,
    ...(parentStatus.value === ThreadParentMessageStatus.NORMAL && rootMessage.value ? [rootMessage.value] : []),
  ].filter((message) => targetUIds.has(message.messageUId));
  context.message.applyThreadMessageReactionChanges(matchingChanges, targetMessages);
};

const handleThreadMessageModified = ({ data: incoming }: ThreadMessageModifiedEvent): void => {
  if (!isSameConversationMessage(incoming) || context.message.getMessageUnavailableStatus(incoming) !== undefined) return;
  const uid = incoming.messageUId;
  if (unavailableThreadReplies.has(uid) || typeof threadQuoteChanges.get(uid) === 'number') return;
  refreshThreadQuotePreviews(uid, incoming);
  if (replyTargetMessage.value?.messageUId === uid) {
    const selected = { ...replyTargetMessage.value };
    if (context.message.applyMessageModification(selected, incoming)) replyTargetMessage.value = selected;
  }
  const message = getThreadMessage(uid);
  if (!message) return;
  const updated = { ...message };
  if (!context.message.applyMessageModification(updated, incoming)) return;

  captureEditScroll();
  clearThreadEdit(uid);
  if (uid === thread.value.rootMessageUId) updateParentMessage(updated);
  else mergeThreadMessages([updated]);
  nextTick(restoreEditScroll);
};

const handleMessagesDeleted = (event: MessagesDeletedEvent): void => {
  event.data.forEach(({ target, recallMsg }) => {
    if (!isSameConversationMessage(target)) return;
    refreshThreadQuotePreviews(target.messageUId, recallMsg ? RCKitQuoteMessageStatus.RECALLED : RCKitQuoteMessageStatus.DELETED);
    if (replyTargetMessage.value?.messageUId === target.messageUId) {
      replyTargetMessage.value = undefined;
      if (shouldShowDeletedReplyAlert(event, target)) {
        context.alert(recallMsg ? 'alert.message-recalled' : 'alert.message-deleted');
      }
    }
    if (target.messageUId === thread.value.rootMessageUId) {
      updateParentStatus(recallMsg ? ThreadParentMessageStatus.RECALLED : ThreadParentMessageStatus.DELETED);
      if (recallMsg) updateParentMessage(recallMsg);
      return;
    }
    const targetMessage = [...messages.value, ...pendingThreadReplies.values()]
      .find((message) => isSameMessage(message, target));
    const belongsToCurrentThread = isCurrentThreadMessage(target)
      || !!(recallMsg && isCurrentThreadMessage(recallMsg))
      || !!targetMessage;
    if (belongsToCurrentThread && target.messageUId) {
      const recalledMessage = recallMsg
        ? {
          ...recallMsg,
          messageUId: target.messageUId,
          sentTime: targetMessage?.sentTime ?? target.sentTime,
          transactionId: targetMessage?.transactionId ?? target.transactionId,
          threadInfo: {
            ...target.threadInfo,
            ...targetMessage?.threadInfo,
            ...recallMsg.threadInfo,
            parentId: thread.value.rootMessageUId,
            hideInConversation: recallMsg.threadInfo?.hideInConversation
              ?? targetMessage?.threadInfo?.hideInConversation
              ?? target.threadInfo?.hideInConversation,
          },
        }
        : undefined;
      unavailableThreadReplies.set(target.messageUId, {
        status: recalledMessage ? RCKitQuoteMessageStatus.RECALLED : RCKitQuoteMessageStatus.DELETED,
        recallMessage: recalledMessage,
      });
    }
    if (belongsToCurrentThread) {
      const recalledMessage = target.messageUId
        ? unavailableThreadReplies.get(target.messageUId)?.recallMessage
        : undefined;
      pendingThreadReplies.forEach((message, id) => {
        if (!isSameMessage(message, target)) return;
        if (recalledMessage) pendingThreadReplies.set(id, { ...recalledMessage, transactionId: id });
        else pendingThreadReplies.delete(id);
      });
      invalidateThreadEdit(target.messageUId);
      replaceOrRemoveThreadMessage(target, recalledMessage);
      if (target.messageUId) scheduleUncachedParentReplyCountRefresh(thread.value.requestId);
    }
  });
};

const handleThreadMessageChange = (event: ThreadMessageChangeEvent): void => {
  const { data } = event;
  let incomingMessages: IRCKitCachedMessage[];
  let received = false;
  if (Array.isArray(data)) {
    incomingMessages = data;
  } else if (data.received) {
    incomingMessages = data.messages;
    received = true;
  } else {
    const { requestId } = thread.value;
    const failureRequestId = data.failureRequestId === undefined ? data.requestId : data.failureRequestId;
    const matching = data.messages.filter(isCurrentThreadMessage).filter((message) => (
      message.sentStatus !== SentStatus.FAILED || failureRequestId === requestId
    ));
    if (!matching.length) return;
    if (data.inserted) {
      if (!isCurrentThread(requestId) || !initialLoadSucceeded.value || isInitialLoading.value
        || loadingAfterRequestId.value === requestId) return;
      if (afterHasMore.value) {
        if (isListAtBottom()) loadAfterMessages(requestId);
      } else {
        mergeThreadMessages(matching);
        scrollToBottom();
      }
      return;
    }
    matching.forEach((message) => pendingThreadReplies.set(message.transactionId, message));
    if (matching.some((message) => message.sentStatus === SentStatus.FAILED && message.file)) event.preventDefault();
    const sentReplies = matching.filter((message) => message.sentStatus === SentStatus.SENT);
    if (data.requestId === requestId && replyTargetMessage.value && sentReplies.some((message) => (
      message.quoteInfo?.messageUId === replyTargetMessage.value?.messageUId
    ))) replyTargetMessage.value = undefined;
    if (sentReplies.length) scheduleUncachedParentReplyCountRefresh(requestId);
    applyPendingThreadReplies(requestId, data.requestId === requestId);
    if (initialLoadSucceeded.value && !isInitialLoading.value && afterHasMore.value
      && loadingAfterRequestId.value !== requestId && isListAtBottom()) loadAfterMessages(requestId);
    return;
  }

  let recalledReply = false;
  incomingMessages.filter(isRecallMessage).forEach((recallMessage) => {
    if (!isSameConversationMessage(recallMessage)) return;
    const messageUId = getRecallTargetUId(recallMessage);
    if (!messageUId) return;
    refreshThreadQuotePreviews(messageUId, RCKitQuoteMessageStatus.RECALLED);
    if (replyTargetMessage.value?.messageUId === messageUId) {
      replyTargetMessage.value = undefined;
      context.alert('alert.message-recalled');
    }
    if (messageUId === thread.value.rootMessageUId) {
      updateParentMessage(recallMessage);
      return;
    }
    if (isCurrentThreadMessage(recallMessage)) {
      unavailableThreadReplies.set(messageUId, {
        status: RCKitQuoteMessageStatus.RECALLED,
        recallMessage: { ...recallMessage, messageUId },
      });
    }
    const target = messages.value.find((message) => message.messageUId === messageUId)
      ?? [...pendingThreadReplies.values()].find((message) => message.messageUId === messageUId);
    if (!target) return;
    const wasAtBottom = isListAtBottom();
    invalidateThreadEdit(target.messageUId);
    const replacement = {
      ...recallMessage,
      messageUId,
      threadInfo: {
        ...target.threadInfo,
        ...recallMessage.threadInfo,
        parentId: recallMessage.threadInfo?.parentId ?? target.threadInfo?.parentId ?? thread.value.rootMessageUId,
        hideInConversation: recallMessage.threadInfo?.hideInConversation ?? target.threadInfo?.hideInConversation,
      },
      sentTime: target.sentTime,
      transactionId: target.transactionId,
    };
    if (pendingThreadReplies.has(target.transactionId)) pendingThreadReplies.set(target.transactionId, replacement);
    replaceOrRemoveThreadMessage(target, replacement);
    recalledReply = true;
    const { conversation, rootMessageUId, requestId } = thread.value;
    if (!context.message.scheduleThreadReplyCountRefresh(conversation, rootMessageUId)) {
      scheduleUncachedParentReplyCountRefresh(requestId);
    }
    if (wasAtBottom) scrollToBottom();
  });

  const replies = incomingMessages.filter((message) => !isRecallMessage(message));
  if (received) {
    if (replies.length) handleReceivedMessages({ data: replies });
    return;
  }

  const matching = replies.filter(isCurrentThreadMessage);
  if (!matching.length) return;
  mergeThreadMessages(matching);
  if (matching.some((message) => message.sentStatus === SentStatus.SENT)) {
    scheduleUncachedParentReplyCountRefresh(thread.value.requestId);
  }
  if (!recalledReply || isListAtBottom()) scrollToBottom();
};

const handleInsertNewMessages = (event: InsertNewMessagesEvent): void => {
  const matching = event.data.filter((message) => isCurrentThreadMessage(message) && !isLocalThreadReply(message));
  if (!matching.length) return;
  mergeThreadMessages(matching);
  scrollToBottom();
};

const handleFileUploadProgress = (event: FileUploadProgressEvent): void => {
  const { message } = event.data;
  if (!isCurrentThreadMessage(message) || message.sentStatus !== SentStatus.SENDING || !message.file) return;
  const current = thread.value;
  const pending = context.message.getPendingThreadReply(message.transactionId);
  if (!pending) return;
  pendingThreadReplies.set(pending.transactionId, { ...pending });
  applyPendingThreadReplies(current.requestId);
};

const handleScroll = (): void => {
  const current = thread.value;
  if (!current || !listElement.value) return;
  if (showReadReceiptModal.value) {
    const statusElement = readReceiptStatusElement.value;
    const viewport = viewportElement.value;
    if (!statusElement || !viewport) {
      handleCloseReadReceiptModal();
    } else {
      const statusRect = statusElement.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      const isVisible = statusRect.bottom > viewportRect.top
        && statusRect.top < viewportRect.bottom
        && statusRect.right > viewportRect.left
        && statusRect.left < viewportRect.right;
      if (isVisible) updateReadReceiptPosition(statusElement);
      else handleCloseReadReceiptModal();
    }
  }
  if (listElement.value.scrollTop < 120) loadBeforeMessages(current.requestId);
  if (initialLoadSucceeded.value && !isInitialLoading.value && loadingAfterRequestId.value !== current.requestId
    && (afterHasMore.value || hasPendingLatestUpdate.value) && isListAtBottom()) loadAfterMessages(current.requestId);
};

const handleAdjustMessageListScroll = (): void => {
  if (isListAtBottom()) scrollToBottom();
};

const handleWindowClick = (): void => {
  hideMessageMenu();
  hideReactionPanel();
};

const handleWindowResize = (): void => {
  isMobile.value = isMobileDevice();
  if (isMobile.value) resetThreadEdits();
  handleWindowClick();
  handleCloseReadReceiptModal();
};

watch([listElement, messageBoxElement, isInitialLoading], ([list, box, loading], _, onCleanup) => {
  if (!list || !box || loading || typeof ResizeObserver === 'undefined') return;
  lastMeasuredBottom = getThreadScrollBottom(list);
  const observer = new ResizeObserver(() => handleThreadListResize(list));
  observer.observe(list);
  observer.observe(box);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

watch(getThreadUnavailableScope, (scope) => {
  if (scope === threadUnavailableScope) return;
  threadUnavailableScope = scope;
  unavailableThreadReplies.clear();
  threadQuoteChanges.clear();
}, { flush: 'sync' });

// Register before the initial request can start so a recall or delete during
// the first query is retained even when its message row has not loaded yet.
context.addEventListener(RCKitEvents.MESSAGES_DELETED, handleMessagesDeleted);

watch(() => thread.value?.requestId, (requestId) => {
  cancelParentReplyCountRefresh();
  resetThreadEdits();
  replyTargetMessage.value = undefined;
  if (requestId !== undefined && threadProviderMounted) {
    handleWindowClick();
    loadInitialMessages(requestId);
  }
}, { flush: 'sync' });

onMounted(() => {
  window.addEventListener('click', handleWindowClick);
  context.addEventListener(InnerEvent.RECV_NEW_MESSAGES, handleReceivedMessages);
  context.addEventListener(InnerEvent.THREAD_MESSAGE_CHANGE, handleThreadMessageChange);
  context.addEventListener(InnerEvent.INSERT_NEW_MESSAGES, handleInsertNewMessages);
  context.addEventListener(InnerEvent.MESSAGE_STATE_CHANGE, handleMessageStateChange);
  context.addEventListener(InnerEvent.MESSAGE_READ_RECEIPT_INFO_V5_CHANGE, handleMessageReadReceiptInfoV5Change);
  context.addEventListener(InnerEvent.THREAD_MESSAGE_REACTION_CHANGE, handleThreadMessageReactionChange);
  context.addEventListener(InnerEvent.THREAD_MESSAGE_MODIFIED, handleThreadMessageModified);
  context.addEventListener(InnerEvent.FILE_UPLOAD_PROGRESS, handleFileUploadProgress);
  context.addEventListener(InnerEvent.ADJUST_MESSAGE_LIST_SCROLL, handleAdjustMessageListScroll);
  window.addEventListener('resize', handleWindowResize);
  threadProviderMounted = true;
  const requestId = thread.value?.requestId;
  if (requestId !== undefined) loadInitialMessages(requestId);
});

onUnmounted(() => {
  threadProviderMounted = false;
  longPressTouchCancel();
  unavailableThreadReplies.clear();
  threadQuoteChanges.clear();
  cancelParentReplyCountRefresh();
  resetThreadEdits();
  window.removeEventListener('click', handleWindowClick);
  hideMessageMenu();
  hideReactionPanel();
  [...messages.value, ...pendingThreadReplies.values()].forEach((message) => {
    if (Number.isFinite(message.transactionId) && message.file) {
      context.message.releaseTemporaryMessageResources(message);
    }
  });
  pendingThreadReplies.clear();
  context.removeEventListener(InnerEvent.RECV_NEW_MESSAGES, handleReceivedMessages);
  context.removeEventListener(InnerEvent.THREAD_MESSAGE_CHANGE, handleThreadMessageChange);
  context.removeEventListener(InnerEvent.INSERT_NEW_MESSAGES, handleInsertNewMessages);
  context.removeEventListener(InnerEvent.MESSAGE_STATE_CHANGE, handleMessageStateChange);
  context.removeEventListener(InnerEvent.MESSAGE_READ_RECEIPT_INFO_V5_CHANGE, handleMessageReadReceiptInfoV5Change);
  context.removeEventListener(InnerEvent.THREAD_MESSAGE_REACTION_CHANGE, handleThreadMessageReactionChange);
  context.removeEventListener(InnerEvent.THREAD_MESSAGE_MODIFIED, handleThreadMessageModified);
  context.removeEventListener(RCKitEvents.MESSAGES_DELETED, handleMessagesDeleted);
  context.removeEventListener(InnerEvent.FILE_UPLOAD_PROGRESS, handleFileUploadProgress);
  context.removeEventListener(InnerEvent.ADJUST_MESSAGE_LIST_SCROLL, handleAdjustMessageListScroll);
  window.removeEventListener('resize', handleWindowResize);
});
</script>

<style>
@import '../styles/message-list-load-status.css';
@import '../styles/message-edit-status.css';
@import '../styles/speech-to-text.css';

:host {
  display: block;
  width: 380px;
  min-width: 320px;
  height: 100%;
  flex: 0 0 380px;
  background: #FFFFFF;
  border-left: 1px solid #E4E7ED;
}

.rc-thread-detail {
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rc-thread-detail-header {
  box-sizing: border-box;
  width: 100%;
  height: 70px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 70px;
}

.rc-thread-detail-title {
  color: #020814;
  font-size: 16px;
  font-weight: 500;
}

.rc-thread-detail-close {
  width: 28px;
  height: 28px;
  padding: 5px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.rc-thread-detail-close:hover {
  background: #F3F5FA;
}

.rc-thread-detail-close img {
  width: 18px;
  height: 18px;
}

.rc-thread-list-item {
  width: 100%;
  min-width: 0;
}

.rc-thread-root-message {
  box-sizing: border-box;
  width: 100%;
  padding: 12px 0;
  border-bottom: 1px solid #E4E7ED;
  flex: 0 0 auto;
}

.rc-thread-parent-reply-count {
  display: block;
  width: max-content;
  margin: 4px 0 0;
  color: #0047FF;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
}

.rc-thread-parent-status {
  padding: 8px;
  border-radius: 6px;
  background: #F3F5FA;
  color: #41464F;
  font-size: 12px;
  line-height: 17px;
  text-align: center;
  overflow-wrap: anywhere;
}

.rc-thread-parent-unavailable {
  width: calc(100% - 8px);
  margin: 0 4px;
  padding: 0 0 9px;
}

.rc-thread-root-grey {
  width: 100%;
  min-width: 0;
  text-align: center;
}

.rc-thread-parent-summary {
  display: flex;
  align-items: flex-start;
  min-width: 0;
  text-align: left;
}

.rc-thread-parent-summary-avatar {
  display: flex;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.rc-thread-parent-summary-header {
  display: flex;
  flex-wrap: wrap;
  gap: 0 8px;
  margin-bottom: 5px;
  color: #41464F;
  font-size: 12px;
  line-height: 16px;
  overflow-wrap: anywhere;
}

.rc-thread-parent-summary-time {
  color: #7C838E;
}

.rc-thread-parent-summary-content {
  box-sizing: border-box;
  max-width: 100%;
  padding: 8px;
  border-radius: 6px;
  background: #F3F5FA;
  color: #41464F;
  font-size: 12px;
  line-height: 17px;
  overflow-wrap: anywhere;
}

.rc-thread-replies {
  min-height: 0;
  flex: 1 1 auto;
}

.rc-thread-replies .rc-kit-msg-list-scroll::-webkit-scrollbar {
  display: none;
}

.rc-thread-input {
  display: block;
  flex: 0 0 auto;
  height: auto;
}

.rc-thread-message-menu {
  position: absolute;
  z-index: 3;
  min-width: 95px;
  background: #FFFFFF;
  border-radius: 9px;
  box-shadow: 0 5px 16px #00000014;
}

.rc-thread-message-menu-items {
  padding: 5px;
}

.rc-thread-message-menu-mask {
  position: absolute;
  inset: 0;
  z-index: 2;
}

.rc-thread-reaction-panel {
  position: absolute;
  z-index: 3;
  width: min(376px, calc(100% - 16px));
  height: 196px;
  max-height: 100%;
  box-sizing: border-box;
}

.rc-thread-reaction-panel > rc-character-emoji-panel-provider {
  display: block;
  width: 100%;
  min-width: 0;
  height: 100%;
}

.rc-thread-message-row {
  display: flex;
  align-items: flex-start;
  width: 100%;
  min-width: 0;
  padding-bottom: 10px;
}

.rc-thread-bubble-wrapper {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  max-width: 100%;
}

.rc-thread-edit-status {
  margin-top: 4px;
}

.rc-thread-speech-to-text {
  max-width: 100%;
}

.rc-thread-avatar {
  padding: 0 8px;
  flex: 0 0 auto;
}

.rc-thread-message-bubble {
  max-width: 100%;
  min-width: 0;
  flex: 0 1 auto;
  font-size: 12px;
  line-height: 16px;
  overflow: visible;
}

@media (max-width: 768px) {
  :host {
    width: 100%;
    min-width: 0;
    flex-basis: 100%;
    border-left: 0;
  }
}
</style>
