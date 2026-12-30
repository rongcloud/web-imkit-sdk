import {
  computed, onBeforeUnmount, ref, watch,
} from 'vue';
import type { Ref } from 'vue';
import {
  ConversationType,
  ErrorCode,
  GroupReadReceiptVersion,
} from '@rongcloud/imlib-next';
import type { RCKitContext } from '@lib/core/RCKitContext';
import type { IRCKitCachedMessage } from '@lib/modules/MessageDataModule';

type ReadReceiptListType = 'read' | 'unread';

interface IReadReceiptUsersScrollInfo {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

const activeReadReceiptOwners = new WeakMap<object, Ref<symbol | null>>();

const getActiveReadReceiptOwner = (context: RCKitContext) => {
  let activeOwner = activeReadReceiptOwners.get(context);
  if (!activeOwner) {
    activeOwner = ref<symbol | null>(null);
    activeReadReceiptOwners.set(context, activeOwner);
  }
  return activeOwner;
};

/** Shares V5 receipt data handling while letting each message list position its own popover. */
export const useReadReceipt = (context: RCKitContext) => {
  const owner = Symbol('read-receipt-owner');
  const activeOwner = getActiveReadReceiptOwner(context);
  const isVisible = ref(false);
  const message = ref<IRCKitCachedMessage | null>(null);
  const readUsers = ref<any[]>([]);
  const unreadUsers = ref<any[]>([]);
  const readCount = ref(0);
  const unreadCount = ref(0);
  const readPageToken = ref<string>();
  const unreadPageToken = ref<string>();
  const readHasMore = ref(false);
  const unreadHasMore = ref(false);
  const readLoading = ref(false);
  const unreadLoading = ref(false);
  let requestGeneration = 0;

  const visible = computed(() => activeOwner.value === owner && isVisible.value);

  const clearData = (): void => {
    requestGeneration += 1;
    isVisible.value = false;
    message.value = null;
    readUsers.value = [];
    unreadUsers.value = [];
    readCount.value = 0;
    unreadCount.value = 0;
    readPageToken.value = undefined;
    unreadPageToken.value = undefined;
    readHasMore.value = false;
    unreadHasMore.value = false;
    readLoading.value = false;
    unreadLoading.value = false;
  };

  const close = (): void => {
    if (activeOwner.value === owner) activeOwner.value = null;
    clearData();
  };

  watch(activeOwner, (nextOwner) => {
    if (nextOwner !== owner) clearData();
  });

  const isCurrentRequest = (generation: number, target: IRCKitCachedMessage): boolean => (
    generation === requestGeneration
    && activeOwner.value === owner
    && message.value?.messageUId === target.messageUId
  );

  const loadUsers = async (
    type: ReadReceiptListType,
    target: IRCKitCachedMessage,
    generation: number,
  ): Promise<void> => {
    const loading = type === 'read' ? readLoading : unreadLoading;
    if (loading.value) return;
    loading.value = true;

    try {
      const pageToken = type === 'read' ? readPageToken.value : unreadPageToken.value;
      const { code, data } = await context.message.getMessagesReadReceiptUsersByPageV5(
        {
          conversationType: target.conversationType,
          targetId: target.targetId,
          channelId: target.channelId,
        },
        target.messageUId!,
        {
          pageToken,
          count: 15,
          type,
        },
      );
      if (!isCurrentRequest(generation, target)) return;
      if (code !== ErrorCode.SUCCESS || !data) {
        console.warn(`[ReadReceipt] load${type === 'read' ? 'Read' : 'Unread'}Users: failed`, { code, data });
        return;
      }

      const users = type === 'read' ? readUsers : unreadUsers;
      const count = type === 'read' ? readCount : unreadCount;
      const nextPageToken = type === 'read' ? readPageToken : unreadPageToken;
      const hasMore = type === 'read' ? readHasMore : unreadHasMore;
      users.value.push(...(data.users || []));
      nextPageToken.value = data.pageToken;
      count.value = data.totalCount || 0;
      hasMore.value = (data.totalCount || 0) > users.value.length;
    } catch (error) {
      if (isCurrentRequest(generation, target)) {
        console.warn(`[ReadReceipt] load${type === 'read' ? 'Read' : 'Unread'}Users error:`, error);
      }
    } finally {
      if (isCurrentRequest(generation, target)) loading.value = false;
    }
  };

  const open = async (target: IRCKitCachedMessage): Promise<void> => {
    if (!target.messageUId
      || target.conversationType !== ConversationType.GROUP
      || context.readReceiptVersion !== GroupReadReceiptVersion.V5) return;

    activeOwner.value = owner;
    clearData();
    const generation = requestGeneration;
    message.value = target;
    await Promise.all([
      loadUsers('read', target, generation),
      loadUsers('unread', target, generation),
    ]);
    if (isCurrentRequest(generation, target)) isVisible.value = true;
  };

  const handleScroll = async (
    scrollInfo: IReadReceiptUsersScrollInfo,
    type: ReadReceiptListType,
  ): Promise<void> => {
    const target = message.value;
    if (!target || !visible.value) return;
    if (scrollInfo.scrollHeight - scrollInfo.scrollTop - scrollInfo.clientHeight >= 50) return;

    if (type === 'read' && readHasMore.value && !readLoading.value) {
      await loadUsers('read', target, requestGeneration);
    } else if (type === 'unread' && unreadHasMore.value && !unreadLoading.value) {
      await loadUsers('unread', target, requestGeneration);
    }
  };

  onBeforeUnmount(() => {
    close();
  });

  return {
    visible,
    message,
    readUsers,
    unreadUsers,
    readCount,
    unreadCount,
    readHasMore,
    unreadHasMore,
    readLoading,
    unreadLoading,
    open,
    close,
    handleScroll,
  };
};
