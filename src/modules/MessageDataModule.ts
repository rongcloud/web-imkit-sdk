import {
  Events, IAReceivedMessage, IMessagesEvent, addEventListener, removeEventListener,
  electronExtension, deleteMessages, recallMessage,
  BaseMessage, CombineV2Message,
  ISendMessageOptions,
  FileType, media,
  getHistoryMessages,
  ErrorCode,
  SentStatus,
  getServerTime,
  IInsertOptions,
  MessageType,
  ICombineV2MessageContent,
  ICombinedMessage,
  ConversationType,
  ReadReceiptInfoV5,
  getMessageReadReceiptInfoV5,
  sendReadReceiptResponseV5,
  getMessagesReadReceiptUsersByPageV5,
  RCResult,
  ReadReceiptUsersOption,
  getMessagesByUIds,
  IMessageResult,
  IFileMessageContent,
  batchGetMessageReactionSummaries,
  addMessageReaction,
  removeMessageReaction,
  IUpdateMessageReactionParam,
  GroupReadReceiptVersion, IMessageReaction, IQuoteInfo,
  IReferenceMessageContent, MessageDirection, ReadReceiptResponseV5,
  IMessageReactionEvent,
  MessageReactionOperationType,
  IConversationIdentifier,
  IMessageReactionEventData,
  getAppSettings, getCurrentUserId, modifyMessageWithParams, ReferenceMessageStatus, refreshReferenceMessageWithParams,
  batchGetThreadMessageCounts, IThreadInfo, ThreadParentMessageStatus,
} from '@rongcloud/imlib-next';
import {
  isObject, parseMediaFile,
} from '@rongcloud/engine';
import type {
  MediaSendCallbacks, MediaSendTask, MessageCreatedEvent, SendBuiltinMediaMessageOptions,
} from '@rongcloud/engine';
import { LogTag } from '@lib/enums/LogTag';
import {
  getMessageDesc, getReplyMessageSelectionId, openedThread, replyMessage,
} from '@lib/ui/provider/context';
import {
  IRCKitDeleteMessageData, InnerEvent, RCKitEvents, BeforeSendMessageEventData,
} from '@lib/core/EventDefined';
import { cloneByJSON } from '@lib/helper/clone';
import { RCKitQuoteMessageStatus } from '@lib/enums/RCKitQuoteMessageStatus';
import { IRCKitLanguageEntries } from '@lib/languages';
import { RCKitModule } from './RCKitModule';
import { MessageSendQueue } from './Queue';
import {
  isInvalidConversation, isPrivOrGroupConversation, trans2ConversationKey, createRCKitCacheMessage, findLastIndex,
  trans2RCKitQuoteInfo, isSameConversation,
  createRCKitQuoteInfoByReferenceMessageContent,
} from '../helper';
import { RCKitEvent } from '../core/RCKitEvent';
import { IRCKitUserCacheSession, RCKitContext } from '../core/RCKitContext';
import { InnerErrorCode } from '../enums/RCKitCode';
import { RCKitMessageEditStatus } from '../enums/RCKitMessageEditStatus';
import { RCKitCommand } from '../enums/RCKitCommand';
import { canEditMessage, getSuccessfulEditTimestamp } from './message-editing';
import { createReferenceRefreshRound } from './reference-refresh';
import { getRecalledMessageSentTime, getRecallTargetUId } from '../helper/recall-message';

export interface IRCKitQuoteInfo extends IQuoteInfo {
  /** 引用目标是否已编辑，与回复正文的编辑状态独立。 */
  isEdited?: boolean;
  /**
   * 引用消息状态
   */
  status: RCKitQuoteMessageStatus;
  /**
   * 仅当 status 值为 RCKitQuoteMessageStatus.LOADED 时有值
   */
  quoteMessage?: IAReceivedMessage;
}

export type QuotePreviewChange = IAReceivedMessage | RCKitQuoteMessageStatus;

function createQuoteInfo(message: IAReceivedMessage): IRCKitQuoteInfo {
  return {
    messageUId: message.messageUId,
    objectName: message.messageType,
    senderId: message.senderUserId,
    status: RCKitQuoteMessageStatus.LOADED,
    quoteMessage: message,
    isEdited: !!getSuccessfulEditTimestamp(message),
  };
}

const trans2IRCKitMessageReaction = (
  reaction: IMessageReaction,
  currentUserId: string,
): IRCKitMessageReaction => {
  const { hasCurrentUserReacted, users, ...others } = reaction;
  // 保持当前用户在第一位，且最多保留 10 条回应用户记录
  const newUsers: string[] = hasCurrentUserReacted
    ? [currentUserId, ...users.map((user) => user.userId).filter((id) => id !== currentUserId)]
    : users.map((user) => user.userId);
  const data: IRCKitMessageReaction = {
    hasCurrentUserReacted,
    users: newUsers.slice(0, 10),
    ...others,
  };
  return data;
};

/**
 * @since 5.42.0
 */
export interface IRCKitMessageReaction extends Omit<IMessageReaction, 'users'> {
  /**
   * 回应用户 ID 列表，最多保留 10 个用户 ID，且当前登录用户优先
   */
  users: string[],
}

/** Kit UI state layered onto the SDK's structured thread metadata. */
export interface IRCKitThreadInfo extends IThreadInfo {
  /** Lazily queried reply count for a thread root. */
  replyCount?: number;
  /** The last reply count is still displayed while a refresh is needed. */
  replyCountStale?: boolean;
  /** Queried parent preview used when this message has no quoteInfo. */
  parentMessage?: IAReceivedMessage;
  /** Parent preview state, following quoteInfo state semantics. */
  parentMessageStatus?: RCKitQuoteMessageStatus;
}

export interface IRCKitCachedMessage extends Omit<IAReceivedMessage, 'quoteInfo' | 'threadInfo'> {
  editStatus?: RCKitMessageEditStatus;
  /** 未确认成功的修改草稿，仅存在于内存。 */
  editDraft?: string;
  /** SDK 成功修改时间戳。 */
  editTimestamp?: number;
  /**
   * 对应的发送事务 ID，本地生成的消息会携带此 ID，用于匹配相关事件
   */
  transactionId: number;
  /** 本次 IMLib 媒体发送任务的 ID。 */
  taskId?: string;
  /** 首次 IMLib 媒体发送任务的 ID，用于重试时匹配同一消息行。 */
  initialTaskId?: string;
  /** 发送过程中用于展示的本地图片地址。 */
  localMediaUrl?: string;
  /**
   * 上传进度
   * * 100 为上传完成
   * * -1 为上传失败
   */
  progress?: number;
  /**
   * 待上传文件 Blob
   */
  file?: File;
  /* V5 已读信息（UI 绑定使用） */
  kitReadReceiptInfo?: ReadReceiptInfoV5;
  /**
   * 引用消息信息
   */
  quoteInfo?: IRCKitQuoteInfo;
  /**
   * 消息回应数据
   */
  reactions: IRCKitMessageReaction[];
  /** SDK thread metadata plus Kit-only lazy query state. */
  threadInfo?: IRCKitThreadInfo;
}

/** 发送消息时由 Kit 内部使用的展示提交策略。 */
export interface IRCKitMessageSendContext {
  /** 延迟普通会话缓存提交，等待发送成功。 */
  deferConversationUpdate?: boolean;
  /** 线程内隐藏消息只在当前详情展示。 */
  threadOnly?: boolean;
  /** 是否在发送成功后标记已缓存的根消息。 */
  markThreadRoot?: boolean;
  /** 线程根消息 UID。 */
  parentId?: string;
  /** 打开中的话题详情请求 ID，用于忽略已关闭详情的迟到发送状态。 */
  threadRequestId?: number;
  /** 是否隐藏于普通会话。 */
  hideInConversation?: boolean;
  /** 线程回复使用的引用信息。 */
  quoteInfo?: ISendMessageOptions['quoteInfo'];
  /** 线程回复本地引用预览使用的被引用消息快照。 */
  quoteMessage?: IAReceivedMessage;
  /** 发送目标会话，用于 UI 输入实例脱离当前主会话时的线程发送。 */
  conversation?: IConversationIdentifier;
}

type MediaMessageType = typeof MessageType.FILE | typeof MessageType.IMAGE | typeof MessageType.IMAGE_V2
  | typeof MessageType.GIF | typeof MessageType.SIGHT | typeof MessageType.COMBINE_V2;

type MediaReplyState = {
  quoteSnapshot?: IRCKitQuoteInfo;
  selectionId: number;
  consumed: boolean;
};

type ShowMediaMessage = (previousTime: number) => number;

type MediaTaskRecord = {
  task: MediaSendTask<IAReceivedMessage>;
  conversation: IConversationIdentifier;
  file: File;
  type: MediaMessageType;
  options: SendBuiltinMediaMessageOptions;
  session: IRCKitUserCacheSession;
  sendContext?: IRCKitMessageSendContext;
  message?: IRCKitCachedMessage;
  replyState?: MediaReplyState;
  settleCreation?: (show?: ShowMediaMessage) => void;
  failure?: { source?: IAReceivedMessage };
  created: boolean;
};

/**
 * 内存态缓存消息列表
 */
interface IRCKitCachedMessageData {
  /**
   * 消息记录片段数据
   */
  histories: IRCKitCachedMessage[];
  /**
   * 片段数据的开始时间，片段数据将不包含该时间点的消息
   */
  startTime: number;
  /**
   * 片段数据的结束时间，片段数据将不包含该时间点的消息
   */
  endTime: number;
  /**
   * 起始时间以前是否还有更多历史消息
   */
  hasMoreBeforeStartTime: boolean;
  /**
   * 结束时间以后是否还有更多历史消息
   */
  hasMoreAfterEndTime: boolean;
}

const MESSAGE_PAGE_SIZE = 30;
// 给服务端留出时间更新回复数。
export const THREAD_REPLY_COUNT_REFRESH_DELAY = 200;

/**
 * 消息模块，仅处理消息数据，不与会话列表产生有交互。
 * 会话列表中的 latestMessage 等状态更新，有会话模块自行解析处理。
 * @emits
 * - {@link RCKitEvents.INSERT_MESSAGE} - 向列表插入一条消息
 * - {@link RCKitEvents.MESSAGE_UPDATE} - 消息状态更新
 * @method
 * - 内存态历史消息维护，用于处理发送中的消息和实际消息的交叉展示
 * - 消息发送队列维护
 * - 消息上传队列维护
 * - 消息发送、发送状态维护
 * - 插入消息
 * - 消息接收、分发、暂存
 * - 消息删除、撤回
 */
export class MessageModule extends RCKitModule {
  /**
   * 消息发送队列
   */
  private readonly _sendQueue: MessageSendQueue;

  // 详情页持有消息快照，事务 ID 在 Kit 实例内不能复用。
  private _transactionIdCount = 0;

  private _destroyed = false;

  private readonly _mediaTasks = new Map<string, MediaTaskRecord>();

  private readonly _cancelledMediaMessages = new Set<number>();

  /** 本地插入消息只参与展示，不能作为历史覆盖范围或分页游标的依据。 */
  private _insertedMessageIds = new Set<number>();

  // 话题详情使用消息快照，媒体预览由本地发送事务持有。
  private _localMediaUrls = new Map<number, { url: string, conversationKey: string }>();

  private _pendingThreadReplies = new Map<number, IRCKitCachedMessage>();

  private readonly _preparingThreadMediaReplies = new Map<MediaReplyState, IConversationIdentifier>();

  getPendingThreadReplies(conversation: IConversationIdentifier, parentId: string): IRCKitCachedMessage[] {
    const key = trans2ConversationKey(conversation);
    return [...this._pendingThreadReplies.values()].filter((message) => (
      message.sentStatus === SentStatus.SENDING
      && message.threadInfo?.parentId === parentId
      && trans2ConversationKey(message) === key
    ));
  }

  getPendingThreadReply(transactionId: number): IRCKitCachedMessage | undefined {
    const message = this._pendingThreadReplies.get(transactionId);
    return message?.sentStatus === SentStatus.SENDING ? message : undefined;
  }

  private _releaseLocalMediaUrl(message: IRCKitCachedMessage): void {
    const media = this._localMediaUrls.get(message.transactionId);
    delete message.localMediaUrl;
    if (!media) return;
    this._localMediaUrls.delete(message.transactionId);
    URL.revokeObjectURL(media.url);
  }

  releaseTemporaryMessageResources(message: IRCKitCachedMessage): void {
    if (this._pendingThreadReplies.has(message.transactionId)) return;
    const record = message.taskId ? this._mediaTasks.get(message.taskId) : undefined;
    if (record?.sendContext && record.message?.sentStatus === SentStatus.FAILED) {
      this._mediaTasks.delete(record.task.taskId);
      this._releaseLocalMediaUrl(record.message);
    } else if (!this._getExistCache(message)?.histories.some((item) => item.transactionId === message.transactionId)) {
      this._releaseLocalMediaUrl(message);
    }
  }

  /**
   * 需要暂存部分消息列表缓存，以维护本地发送中的消息和实际消息的展示。
   */
  private _histories: Map<string, IRCKitCachedMessageData> = new Map();

  // Loaded pages outside the contiguous history range must remain addressable,
  // without making pagination treat the intervening gap as already loaded.
  private _detachedMessages = new Map<string, Map<string, IRCKitCachedMessage>>();

  /**
   * 记录已发送过 V5 回执的 messageUId，避免重复发送
   */
  private _v5Responded = new Set<string>();

  /** 正在发送中的 UID，阻止主列表和话题详情并发重复提交同一回执。 */
  private _v5Responding = new Set<string>();

  private _editAttempts = new Map<string, { timestamp: number }>();

  private _unavailableMessages = new Map<string, RCKitQuoteMessageStatus>();

  private _quoteRounds = new Map<string, { token: object, generation: number, pending: boolean }>();

  private _threadReplyCountRequests = new Map<string, Promise<void>>();

  private _messageReactionSummaryRequests = new Map<string, Promise<void>>();

  private _messageReactionSummaryRequestTokens = new Map<string, object>();

  private _messageInfoRequests = new Map<string, Promise<IMessageResult | undefined>>();

  private _threadReplyCountTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private _cancelQuoteRounds = new Set<() => void>();

  private _messageKey(conversation: IConversationIdentifier, uid: string): string {
    return `${trans2ConversationKey(conversation)}:${uid}`;
  }

  private _isRecallMessage(message: Pick<IAReceivedMessage, 'messageType'>): boolean {
    return message.messageType === MessageType.RECALL || message.messageType === MessageType.RECALL_NOTIFICATION_MESSAGE;
  }

  private _isHiddenThreadMessage(message: Pick<IAReceivedMessage, 'threadInfo'>): boolean {
    return !!message.threadInfo?.parentId && message.threadInfo.hideInConversation === true;
  }

  getCachedMessage(conversation: IConversationIdentifier, uid: string): IRCKitCachedMessage | undefined {
    return this._getExistCache(conversation)?.histories.find((message) => message.messageUId === uid)
      || this._detachedMessages.get(trans2ConversationKey(conversation))?.get(uid);
  }

  /** 查询源消息的已知失效状态；仅缓存未命中不代表消息已删除。 */
  getMessageUnavailableStatus(message: IAReceivedMessage): RCKitQuoteMessageStatus | undefined {
    const status = this._unavailableMessages.get(this._messageKey(message, message.messageUId));
    if (status !== undefined) return status;
    const current = this.getCachedMessage(message, message.messageUId) || message;
    return this._isRecallMessage(current) ? RCKitQuoteMessageStatus.RECALLED : undefined;
  }

  private _getCachedMessages(conversation: IConversationIdentifier): IRCKitCachedMessage[] {
    const histories = this._getExistCache(conversation)?.histories || [];
    return [...histories, ...(this._detachedMessages.get(trans2ConversationKey(conversation))?.values() || [])];
  }

  private _retainMessage(existing: IRCKitCachedMessage, incoming: IRCKitCachedMessage): IRCKitCachedMessage {
    // Recall is terminal: neither a local draft nor an older history page may restore its body.
    if (this._isRecallMessage(incoming)) {
      this._releaseLocalMediaUrl(existing);
      return incoming;
    }
    if (this._isRecallMessage(existing)) return existing;
    if (existing.taskId && this._mediaTasks.has(existing.taskId)) return existing;
    if (existing.taskId) {
      incoming.taskId = existing.taskId;
      incoming.initialTaskId = existing.initialTaskId;
    }
    if (existing.editDraft !== undefined || existing.editStatus === RCKitMessageEditStatus.UPDATING
      || (existing.editTimestamp || 0) > (incoming.editTimestamp || 0)
      || this._quoteRounds.has(this._messageKey(existing, existing.messageUId))) return existing;
    if (existing.quoteInfo && existing.quoteInfo.messageUId === incoming.quoteInfo?.messageUId) {
      incoming.quoteInfo = existing.quoteInfo;
      if (incoming.messageType === MessageType.REFERENCE) {
        incoming.content = { ...incoming.content, referMsg: existing.content.referMsg, referMsgStatus: existing.content.referMsgStatus };
      }
    }
    incoming.threadInfo = this._retainThreadInfo(existing.threadInfo, incoming.threadInfo);
    if (existing.localMediaUrl) {
      incoming.transactionId = existing.transactionId;
      incoming.localMediaUrl = existing.localMediaUrl;
    }
    return incoming;
  }

  private _rememberDetachedMessage(conversation: IConversationIdentifier, message: IRCKitCachedMessage): IRCKitCachedMessage {
    const key = trans2ConversationKey(conversation);
    let detached = this._detachedMessages.get(key);
    if (!detached) {
      detached = new Map();
      this._detachedMessages.set(key, detached);
    }
    const previous = detached.get(message.messageUId);
    const current = previous ? this._retainMessage(previous, message) : message;
    detached.set(message.messageUId, current);
    return current;
  }

  canEdit(message: IRCKitCachedMessage, forMenu = false): boolean {
    if (this._editAttempts.has(this._messageKey(message, message.messageUId))) return false;
    const conversation = this.ctx.conversation.getCachedConversationByKey(trans2ConversationKey(message));
    return canEditMessage(
      message,
      this.ctx.userId,
      this.ctx.isMessageEditEnabled,
      getAppSettings()?.messageModifiableMinutes,
      getServerTime(),
      forMenu ? conversation?.updatingMessageUId : undefined,
    );
  }

  startEdit(conversation: IConversationIdentifier, uid: string): boolean {
    const message = this.getCachedMessage(conversation, uid);
    const cached = this.ctx.conversation.getCachedConversationByKey(trans2ConversationKey(conversation));
    if (!message || !cached || !this.canEdit(message)) return false;
    message.editDraft = message.editDraft ?? message.content.content;
    cached.updatingMessageUId = uid;
    this._emitMessageState([message]);
    return true;
  }

  setEditDraft(conversation: IConversationIdentifier, uid: string, draft: string): void {
    const message = this.getCachedMessage(conversation, uid);
    if (!message || message.editStatus === RCKitMessageEditStatus.UPDATING) return;
    message.editDraft = draft;
    this._emitMessageState([message]);
  }

  clearEdit(conversation: IConversationIdentifier, uid: string): void {
    const message = this.getCachedMessage(conversation, uid);
    if (!message || message.editStatus === RCKitMessageEditStatus.UPDATING) return;
    delete message.editDraft;
    message.editStatus = getSuccessfulEditTimestamp(message) ? RCKitMessageEditStatus.SUCCESS : undefined;
    this._clearActiveEdit(conversation, uid);
    this._emitMessageState([message]);
  }

  private _clearActiveEdit(conversation: IConversationIdentifier, uid: string): void {
    const cached = this.ctx.conversation.getCachedConversationByKey(trans2ConversationKey(conversation));
    if (cached?.updatingMessageUId === uid) delete cached.updatingMessageUId;
  }

  private _emitMessageState(messages: IRCKitCachedMessage[]): void {
    if (messages.length) this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, messages));
  }

  canSubmitEditDraft(draft: string): boolean {
    if (!draft.trim()) return false;
    const maxLength = getAppSettings()?.messageSizeLimit ? 1500 : 5000;
    if (draft.length <= maxLength) return true;
    this.ctx.alert('alert.send.message.maxcount', maxLength);
    return false;
  }

  async submitEdit(conversation: IConversationIdentifier, uid: string): Promise<void> {
    const message = this.getCachedMessage(conversation, uid);
    if (!message || this._editAttempts.has(this._messageKey(conversation, uid))) return;
    if (!this.canEdit(message)) {
      this.ctx.alert('message.edit.expired');
      this.clearEdit(conversation, uid);
      return;
    }
    const draft = message.editDraft ?? '';
    if (!this.canSubmitEditDraft(draft)) return;
    message.editStatus = RCKitMessageEditStatus.UPDATING;
    this._clearActiveEdit(conversation, uid);
    this._emitMessageState([message]);
    await this.requestMessageEdit(conversation, message, draft, () => {
      if (this.getCachedMessage(conversation, uid) !== message) return;
      message.editStatus = RCKitMessageEditStatus.FAILED;
      this._emitMessageState([message]);
    });
  }

  /** 主列表和话题共用提交请求，成功状态以 SDK 修改通知为准。 */
  async requestMessageEdit(conversation: IConversationIdentifier, message: IRCKitCachedMessage, draft: string, onFailure: () => void): Promise<void> {
    const { messageUId } = message;
    const session = this._getUserCacheSession();
    const key = this._messageKey(conversation, messageUId);
    const token = { timestamp: message.editTimestamp ?? 0 };
    this._editAttempts.set(key, token);
    const isCurrent = () => this._isCurrentUserCache(session)
      && this._editAttempts.get(key) === token;
    try {
      const result = await modifyMessageWithParams({
        conversation, messageUId, messageContent: { ...message.content, content: draft },
      });
      if (result.code === ErrorCode.SUCCESS) return;
    } catch (error) {
      // 调用异常与 SDK 返回失败共用回显。
    }
    if (!isCurrent()) return;
    this._editAttempts.delete(key);
    onFailure();
  }

  applyMessageModification(message: IRCKitCachedMessage, incoming: IAReceivedMessage): boolean {
    const timestamp = getSuccessfulEditTimestamp(incoming);
    if (!timestamp || timestamp <= (message.editTimestamp || 0) || this._isRecallMessage(message)) return false;
    const converted = createRCKitCacheMessage(incoming);
    const previousQuote = message.quoteInfo;
    if (previousQuote?.messageUId === converted.quoteInfo?.messageUId) {
      if (message.messageType === MessageType.REFERENCE) {
        converted.content = {
          ...converted.content, referMsg: message.content.referMsg, referMsgStatus: message.content.referMsgStatus,
        };
      }
      converted.quoteInfo = previousQuote;
    }
    Object.assign(message, converted, {
      transactionId: message.transactionId,
      sentTime: message.sentTime,
      progress: message.progress,
      file: message.file,
      reactions: message.reactions,
      kitReadReceiptInfo: message.kitReadReceiptInfo,
      readReceiptInfo: message.readReceiptInfo,
      threadInfo: this._retainThreadInfo(message.threadInfo, converted.threadInfo),
    });
    delete message.editDraft;
    return true;
  }

  private _onMessagesModified(messages: IAReceivedMessage[]): void {
    messages.forEach((incoming) => {
      const timestamp = getSuccessfulEditTimestamp(incoming);
      const key = this._messageKey(incoming, incoming.messageUId);
      if (!timestamp || this._unavailableMessages.has(key)) return;
      const message = this.getCachedMessage(incoming, incoming.messageUId);
      // Stop before refreshing references as well as before replacing the recalled row.
      if (message && this._isRecallMessage(message)) return;
      if (timestamp > (this._editAttempts.get(key)?.timestamp ?? 0)) this._editAttempts.delete(key);
      if (this.ctx.store.getCommandSwitch(RCKitCommand.THREAD_MESSAGE_ENABLED)) {
        this._refreshPendingThreadQuotes(incoming, incoming.messageUId, incoming);
        this.ctx.dispatch(new RCKitEvent(InnerEvent.THREAD_MESSAGE_MODIFIED, incoming));
      }
      if (message && this.applyMessageModification(message, incoming)) {
        this._clearActiveEdit(message, message.messageUId);
        this._emitMessageState([message]);
        this._checkAndFillQuoteInfo(message, [message], true);
      }
      this._refreshReferencingMessages(incoming, incoming.messageUId, incoming);
    });
  }

  private _retainThreadInfo(
    existing?: IRCKitThreadInfo,
    incoming?: IRCKitThreadInfo,
  ): IRCKitThreadInfo | undefined {
    if (!existing) return incoming;
    if (!incoming) return { ...existing };
    const sameParent = existing.parentId === incoming.parentId;
    return {
      ...existing,
      ...incoming,
      isParent: existing.isParent === true || incoming.isParent === true,
      replyCount: incoming.replyCount ?? existing.replyCount,
      parentMessage: sameParent ? incoming.parentMessage ?? existing.parentMessage : incoming.parentMessage,
      parentMessageStatus: sameParent
        ? incoming.parentMessageStatus ?? existing.parentMessageStatus
        : incoming.parentMessageStatus,
    };
  }

  private _refreshReferencingMessages(conversation: IConversationIdentifier, uid: string, updated?: IAReceivedMessage): void {
    const messages = this._getCachedMessages(conversation).filter((message) => (
      message.quoteInfo?.messageUId === uid || message.threadInfo?.parentId === uid
    ));
    if (updated) {
      messages.forEach((message) => {
        if (message.quoteInfo?.messageUId === uid && message.messageType !== MessageType.REFERENCE
          && !this._unavailableMessages.has(this._messageKey(conversation, uid))) {
          this._updateQuoteSnapshot(message.quoteInfo, updated);
        }
        if (message.threadInfo?.parentId === uid
          && !this._unavailableMessages.has(this._messageKey(conversation, uid))) {
          const previous = message.threadInfo.parentMessage;
          if ((getSuccessfulEditTimestamp(previous || {}) || 0) <= (getSuccessfulEditTimestamp(updated) || 0)) {
            message.threadInfo = {
              ...message.threadInfo,
              parentMessage: updated,
              parentMessageStatus: RCKitQuoteMessageStatus.LOADED,
              parentStatus: ThreadParentMessageStatus.NORMAL,
            };
          }
        }
      });
      this._emitMessageState(messages);
    }
    this._checkAndFillQuoteInfo(conversation, messages, true);
  }

  private _refreshPendingThreadQuotes(conversation: IConversationIdentifier, uid: string, change: QuotePreviewChange): void {
    this._pendingThreadReplies.forEach((message) => {
      if (isSameConversation(conversation, message)) this.updateQuotePreview(message, uid, change);
    });
    const updateMediaQuote = (state?: MediaReplyState): void => {
      if (state?.quoteSnapshot?.messageUId === uid) this._updateQuoteSnapshot(state.quoteSnapshot, change);
    };
    this._preparingThreadMediaReplies.forEach((destination, state) => {
      if (isSameConversation(conversation, destination)) updateMediaQuote(state);
    });
    this._mediaTasks.forEach(({
      sendContext, conversation: destination, message, replyState,
    }) => {
      if (!sendContext?.parentId || !isSameConversation(conversation, destination)) return;
      if (message) this.updateQuotePreview(message, uid, change);
      updateMediaQuote(replyState);
    });
  }

  private _markUnavailable(
    conversation: IConversationIdentifier,
    uid: string,
    status: RCKitQuoteMessageStatus,
    source?: IAReceivedMessage,
  ): void {
    const message = this.getCachedMessage(conversation, uid);
    const threadInfo = source?.threadInfo?.parentId !== undefined ? source.threadInfo : message?.threadInfo;
    if (!threadInfo?.parentId || threadInfo.hideInConversation !== true) {
      this._unavailableMessages.set(this._messageKey(conversation, uid), status);
    }
    this._editAttempts.delete(this._messageKey(conversation, uid));
    this._quoteRounds.delete(this._messageKey(conversation, uid));
    const cachedConversation = this.ctx.conversation.getCachedConversationByKey(trans2ConversationKey(conversation));
    const wasActiveEdit = !!message && cachedConversation?.updatingMessageUId === uid;
    if (message) {
      this._releaseLocalMediaUrl(message);
      delete message.editDraft;
      delete message.editStatus;
      delete message.editTimestamp;
      delete message.modifyInfo;
    }
    this._clearActiveEdit(conversation, uid);
    if (wasActiveEdit) {
      this.ctx.alert('alert.message.edit.recalled');
    }
    const cachedMessages = this._getCachedMessages(conversation);
    const references = cachedMessages.filter((item) => item.quoteInfo?.messageUId === uid);
    const threadPreviews = cachedMessages.filter((item) => item.threadInfo?.parentId === uid);
    this._refreshPendingThreadQuotes(conversation, uid, status);
    references.forEach((item) => this._setQuoteUnavailable(item, status));
    threadPreviews.forEach((item) => {
      item.threadInfo = {
        ...item.threadInfo,
        parentMessage: undefined,
        parentMessageStatus: status,
        parentStatus: status === RCKitQuoteMessageStatus.RECALLED
          ? ThreadParentMessageStatus.RECALLED
          : ThreadParentMessageStatus.DELETED,
      };
    });
    this._emitMessageState([...new Set([...references, ...threadPreviews])]);
    this._checkAndFillQuoteInfo(conversation, references, true);
  }

  private _fillRecallThreadInfo(message: IRCKitCachedMessage, original?: IRCKitCachedMessage): void {
    const originalThreadInfo = original?.threadInfo;
    if (message.threadInfo?.parentId || !originalThreadInfo) return;
    message.threadInfo = this._retainThreadInfo(originalThreadInfo, {
      ...message.threadInfo,
      parentId: originalThreadInfo.parentId,
      hideInConversation: originalThreadInfo.hideInConversation,
    });
  }

  private _applyRecallMessage(message: IRCKitCachedMessage, pageTarget?: IRCKitCachedMessage): boolean {
    const uid = getRecallTargetUId(message);
    if (!uid) return false;
    const target = this.getCachedMessage(message, uid);
    const original = target ?? pageTarget;
    this._fillRecallThreadInfo(message, original);
    this._markUnavailable(message, uid, RCKitQuoteMessageStatus.RECALLED, message);
    message.messageUId = uid;
    message.sentTime = original?.sentTime ?? getRecalledMessageSentTime(message);
    delete message.editDraft;
    delete message.editStatus;
    delete message.editTimestamp;
    delete message.modifyInfo;
    delete message.quoteInfo;
    const parentId = message.threadInfo?.parentId;
    if (parentId) this.scheduleThreadReplyCountRefresh(message, parentId);
    if (!target && !parentId) return false;

    if (target) {
      message.transactionId = target.transactionId;
      const cached = this._getExistCache(message);
      const index = cached?.histories.indexOf(target) ?? -1;
      if (index !== -1) cached!.histories.splice(index, 1, message);
      else this._detachedMessages.get(trans2ConversationKey(message))?.set(uid, message);
    }
    this.ctx.emit(new RCKitEvent(RCKitEvents.MESSAGES_DELETED, [{ target: target ?? message, recallMsg: message }]), 1);
    return true;
  }

  private _updateQuoteSnapshot(quoteInfo: IRCKitQuoteInfo, change: QuotePreviewChange): boolean {
    if (typeof change === 'number') {
      if (quoteInfo.status === RCKitQuoteMessageStatus.DELETED && change === RCKitQuoteMessageStatus.RECALLED) return false;
      quoteInfo.status = change;
      delete quoteInfo.quoteMessage;
      delete quoteInfo.isEdited;
      return true;
    }
    if (quoteInfo.status === RCKitQuoteMessageStatus.DELETED || quoteInfo.status === RCKitQuoteMessageStatus.RECALLED) return false;
    const timestamp = getSuccessfulEditTimestamp(change) ?? 0;
    if (timestamp < (getSuccessfulEditTimestamp(quoteInfo.quoteMessage || {}) ?? 0)) return false;
    quoteInfo.quoteMessage = change;
    quoteInfo.status = RCKitQuoteMessageStatus.LOADED;
    quoteInfo.isEdited = timestamp > 0;
    return true;
  }

  updateQuotePreview(message: IRCKitCachedMessage, targetUId: string, change: QuotePreviewChange): void {
    if (message.quoteInfo?.messageUId !== targetUId) return;
    if (typeof change === 'number') this._setQuoteUnavailable(message, change);
    else this._updateQuoteSnapshot(message.quoteInfo, change);
  }

  private _setQuoteUnavailable(message: IRCKitCachedMessage, status: RCKitQuoteMessageStatus): void {
    if ((status !== RCKitQuoteMessageStatus.RECALLED && status !== RCKitQuoteMessageStatus.DELETED)
      || !this._updateQuoteSnapshot(message.quoteInfo!, status)) return;
    if (message.messageType === MessageType.REFERENCE) {
      message.content = {
        ...message.content,
        referMsg: {},
        referMsgStatus: status === RCKitQuoteMessageStatus.RECALLED
          ? ReferenceMessageStatus.RECALLED
          : ReferenceMessageStatus.DELETE,
      };
    }
  }

  constructor(ctx: RCKitContext) {
    super(ctx);

    this._sendQueue = new MessageSendQueue(ctx);
  }

  protected _onInit(): void {
    if (electronExtension.enable()) {
      addEventListener(Events.MESSAGES, this._onRecvElectronMessage, this);
      this._handleElectronMessages();
    } else {
      addEventListener(Events.MESSAGES, this._onRecvMessages, this);
    }
    // 监听 V5 已读回执响应
    addEventListener(Events.MESSAGE_RECEIPT_RESPONSE_V5, this._onV5ReceiptResponse, this);
    // 监听消息回应事件
    addEventListener(Events.MESSAGE_REACTION_CHANGED, this._onMessageReactionChanged, this);
    addEventListener(Events.MESSAGE_MODIFIED, this._onMessagesModified, this);
  }

  protected _onInitUserCache(): void {
    // 无需实现
  }

  protected _onDestroyUserCache(): void {
    this._localMediaUrls.forEach(({ url }) => URL.revokeObjectURL(url));
    this._localMediaUrls.clear();
    this._pendingThreadReplies.clear();
    this._preparingThreadMediaReplies.clear();
    this._mediaTasks.forEach(({ task }) => task.cancel());
    this._mediaTasks.clear();
    this._cancelledMediaMessages.clear();
    const keys = new Set([...this._histories.keys(), ...this._detachedMessages.keys()]);
    keys.forEach((key) => {
      const messages = [...this._histories.get(key)?.histories || [], ...(this._detachedMessages.get(key)?.values() || [])];
      messages.forEach((message) => { delete message.editDraft; delete message.editStatus; });
      const conversation = this.ctx.conversation.getCachedConversationByKey(key);
      if (conversation) delete conversation.updatingMessageUId;
    });
    this._quoteRounds.clear();
    this._messageInfoRequests.clear();
    this._threadReplyCountTimers.forEach((timer) => clearTimeout(timer));
    this._threadReplyCountTimers.clear();
    this._threadReplyCountRequests.clear();
    this._messageReactionSummaryRequests.clear();
    this._messageReactionSummaryRequestTokens.clear();
    this._cancelQuoteRounds.forEach((cancel) => cancel());
    this._cancelQuoteRounds.clear();
    this._editAttempts.clear();
    this._unavailableMessages.clear();
    this._v5Responded.clear();
    this._v5Responding.clear();
    this._histories.clear();
    this._detachedMessages.clear();
    this._insertedMessageIds.clear();
    this._messageQueue.length = 0;
    if (this._messageHandleTimer) {
      clearTimeout(this._messageHandleTimer);
      this._messageHandleTimer = null;
    }
  }

  private _getUserCacheSession(): IRCKitUserCacheSession {
    return {
      userId: this.ctx.userId,
      generation: this.ctx.userCacheGeneration,
    };
  }

  private _isCurrentUserCache(session: IRCKitUserCacheSession): boolean {
    return !this._destroyed
      && session.userId === this.ctx.userId
      && session.generation === this.ctx.userCacheGeneration;
  }

  public destroy(): void {
    this._destroyed = true;
    this._onDestroyUserCache();
    this._sendQueue.destroy();
    removeEventListener(Events.MESSAGE_RECEIPT_RESPONSE_V5, this._onV5ReceiptResponse, this);
    removeEventListener(Events.MESSAGE_REACTION_CHANGED, this._onMessageReactionChanged, this);
    removeEventListener(Events.MESSAGE_MODIFIED, this._onMessagesModified, this);
    removeEventListener(Events.MESSAGES, this._onRecvElectronMessage, this);
    removeEventListener(Events.MESSAGES, this._onRecvMessages, this);
  }

  /**
   * 生成本地消息标识 ID，用以匹配消息发送过程中的不同阶段处理任务
   */
  private _createTransactionId(): number {
    return ++this._transactionIdCount;
  }

  private _getExistCache(conversation: IConversationIdentifier): IRCKitCachedMessageData | undefined {
    return this._histories.get(trans2ConversationKey(conversation));
  }

  /**
   * 获取或创建指定会话的缓存数据
   * 注意：本地没有缓存时，startTime 应该为 0
   * 否则获取a会话历史消息前接收到a消息，远端历史消息无法与缓存数据合并
   * @param conversation
   * @param forword
   * @returns
   */
  private _getOrCreateCache(
    conversation: IConversationIdentifier,
    timestamp: number,
    hasMoreAfterEndTime: boolean,
    hasMoreBeforeStartTime: boolean,
  ): IRCKitCachedMessageData {
    const key = trans2ConversationKey(conversation);
    let cached = this._histories.get(key);
    if (!cached) {
      cached = {
        histories: [],
        startTime: 0,
        endTime: timestamp === 0 ? getServerTime() : timestamp,
        hasMoreAfterEndTime,
        hasMoreBeforeStartTime,
      };
      this._histories.set(key, cached);
    }
    return cached;
  }

  private _emitBeforeSendMessage<T extends BaseMessage<any>>(
    conversation: IConversationIdentifier,
    message: T,
    options?: ISendMessageOptions,
  ): BeforeSendMessageEventData<T> {
    const data: BeforeSendMessageEventData<T> = { conversation, message, options };
    this.ctx.emitMutable(new RCKitEvent(RCKitEvents.BEFORE_SEND_MESSAGE, data));
    return data;
  }

  private _isSameMessage(source: IRCKitCachedMessage, target: IRCKitCachedMessage): boolean {
    if (source.messageUId && target.messageUId) {
      return source.messageUId === target.messageUId;
    }
    if (source.messageId && source.messageId > 0 && target.messageId && target.messageId > 0) {
      return source.messageId === target.messageId;
    }
    return false;
  }

  private _isInsertedMessage(message: IRCKitCachedMessage): boolean {
    return this._insertedMessageIds.has(message.transactionId);
  }

  /** 分页使用可信历史消息的时间，避免本地插入消息跨过尚未加载的历史区间。 */
  getHistoryPageTimestamp(conversation: IConversationIdentifier, messages: IRCKitCachedMessage[], forward: boolean): number {
    const message = forward
      ? messages.find((item) => !this._isInsertedMessage(item))
      : messages[findLastIndex(messages, (item) => !this._isInsertedMessage(item))];
    if (message) return message.sentTime;
    const cached = this._getExistCache(conversation);
    if (!cached) return 0;
    // 展示窗口被本地消息占满时，仍需先取回缓存中的历史消息。
    return forward ? cached.endTime : cached.startTime;
  }

  private _mergeInsertedMessages(
    conversation: IConversationIdentifier,
    list: IRCKitCachedMessage[],
    timestamp: number,
    forward: boolean,
    hasMore: boolean,
  ): IRCKitCachedMessage[] {
    // 只合并当前已加载窗口中的插入消息；到达历史首尾时才包含该方向窗口外的插入消息。
    let startTime = timestamp;
    let endTime = timestamp === 0 ? Infinity : timestamp;
    if (forward) {
      startTime = hasMore ? (list[0]?.sentTime ?? timestamp) : -Infinity;
    } else {
      endTime = hasMore ? (list[list.length - 1]?.sentTime ?? timestamp) : Infinity;
    }
    const inserted = this._getExistCache(conversation)?.histories.filter((message) => (
      this._isInsertedMessage(message)
      && (forward ? message.sentTime >= startTime : message.sentTime > startTime)
      && (forward ? message.sentTime < endTime : message.sentTime <= endTime)
      && !list.some((item) => this._isSameMessage(item, message))
    )) || [];
    return [...list, ...inserted].sort((a, b) => a.sentTime - b.sentTime);
  }

  /**
   * 向缓存队列尾部插入消息，插入时会自动去重
   * @param histories
   * @param message
   */
  private _push2Cache(cache: IRCKitCachedMessageData, ...messages: IRCKitCachedMessage[]): void {
    const { histories, startTime } = cache;
    messages.forEach((message) => {
      // 历史拉取与实时收消息可能交错到达，相同消息命中时直接替换，避免缓存中出现双份记录
      const unavailable = message.quoteInfo && this._unavailableMessages.get(this._messageKey(message, message.quoteInfo.messageUId));
      if (unavailable) this._setQuoteUnavailable(message, unavailable);
      const duplicateIndex = histories.findIndex((item) => this._isSameMessage(item, message));
      if (duplicateIndex !== -1) {
        histories.splice(duplicateIndex, 1, this._retainMessage(histories[duplicateIndex], message));
      } else {
        const detached = this._detachedMessages.get(trans2ConversationKey(message));
        const previous = detached?.get(message.messageUId);
        if (previous) message = this._retainMessage(previous, message);
        detached?.delete(message.messageUId);
        // 查找比当前消息时间更早的消息
        const index = findLastIndex(histories, (item) => item.sentTime < message.sentTime);
        if (index === -1) {
          histories.unshift(message);
        } else {
          histories.splice(index + 1, 0, message);
        }
      }
      // 更新结束时间
      const newTime = message.sentTime + 1;
      cache.endTime = cache.endTime === 0 ? newTime : Math.max(cache.endTime, newTime);
    });
    if (!startTime) {
      cache.startTime = Math.min(...messages.map((item) => item.sentTime)) - 1;
    }
  }

  /**
   * 向缓存队列头部插入消息，插入时会自动去重
   * @param cache
   * @param messages
   */
  private _unshift2Cache(cache: IRCKitCachedMessageData, ...messages: IRCKitCachedMessage[]): void {
    const { histories } = cache;
    messages.forEach((message) => {
      const unavailable = message.quoteInfo && this._unavailableMessages.get(this._messageKey(message, message.quoteInfo.messageUId));
      if (unavailable) this._setQuoteUnavailable(message, unavailable);
      const duplicateIndex = histories.findIndex((item) => this._isSameMessage(item, message));
      if (duplicateIndex !== -1) {
        histories.splice(duplicateIndex, 1, this._retainMessage(histories[duplicateIndex], message));
      } else {
        const detached = this._detachedMessages.get(trans2ConversationKey(message));
        const previous = detached?.get(message.messageUId);
        if (previous) message = this._retainMessage(previous, message);
        detached?.delete(message.messageUId);
        // 查找比当前消息时间更晚的消息
        const index = histories.findIndex((item) => item.sentTime > message.sentTime);
        if (index === -1) {
          histories.push(message);
        } else {
          histories.splice(index, 0, message);
        }
      }
      // 更新起始时间
      const newTime = message.sentTime - 1;
      cache.startTime = cache.startTime === 0 ? newTime : Math.min(cache.startTime, newTime);
    });
  }

  private _messageQueue: IAReceivedMessage[] = [];

  /**
   * 处理 Electron 平台接收消息
   * @description - Electron 平台下消息为逐条抛出，离线场景下会大量派发事件，事件会产生大量 timer 计时器，同时会频繁刷新 UI 导致性能下降；因此需要聚合消息批量处理
   * @param message
   */
  private _onRecvElectronMessage(evt: IMessagesEvent): void {
    this._messageQueue.push(...evt.messages);
  }

  private _messageHandleTimer: any = null;

  private _handleElectronMessages(): void {
    this._messageHandleTimer = setTimeout(() => {
      if (this._messageQueue.length > 0) {
        const messages = this._messageQueue.splice(0);
        this._handleMessages(messages);
      }

      this._messageHandleTimer = null;
      this._handleElectronMessages();
    }, 60);
  }

  private _onRecvMessages(evt: IMessagesEvent): void {
    this._handleMessages(evt.messages);
  }

  private _onMessageReactionChanged(
    evt: Pick<IMessageReactionEvent, 'reactions'>,
    fallbackMessages: IRCKitCachedMessage[] = [],
  ): void {
    if (!this.ctx.isMessageReactionEnabled) {
      // 功能未启用，不处理
      return;
    }

    const showUsers = this.ctx.isShowMessageReactUsersEnabled;
    const { reactions } = evt;

    /** 记录变更的消息 */
    const messages: Set<IRCKitCachedMessage> = new Set();

    /**
     * 记录需要重新查询 reaction summaries 信息的消息
     * @description 删除后 reaction.users 和 reaction.totalCount 可能出现数据不匹配，在需要显示人名的场景下，
     * 剩余人员列表可能不能满足显示需求，因此需要重新查一遍 summary 信息
    */
    const refetchMessages: Map<
    string,
    { identifier: IConversationIdentifier, msgSet: Set<IRCKitCachedMessage> }
  > = new Map();
    const uncachedReactions: IMessageReactionEventData[] = [];

    reactions.forEach((data) => {
      const {
        messageUId, conversationIdentifier, reactionId, operationType, totalCount, users,
      } = data;
      const key = trans2ConversationKey(conversationIdentifier);
      const messageKey = this._messageKey(conversationIdentifier, messageUId);
      // 已有回应变更时，丢弃更早发起的摘要查询结果，避免旧名单覆盖刚更新的用户列表。
      this._messageReactionSummaryRequestTokens.delete(messageKey);
      const message = this.getCachedMessage(conversationIdentifier, messageUId)
        || fallbackMessages.find((item) => item.messageUId === messageUId
          && trans2ConversationKey(item) === key);
      if (!message) {
        // 线程详情消息列表独立于会话缓存，转发变更供当前详情更新本地消息。
        uncachedReactions.push(data);
        return;
      }

      // 记录变更的消息，后续统一派发事件通知 UI 层更新
      messages.add(message);

      if (operationType === MessageReactionOperationType.CLEARED) {
        // 清空消息上的所有回应数据
        message.reactions.length = 0;
        return;
      }

      const crtUserId = this.ctx.userId;
      const { reactions } = message;
      const reactionIndex = reactions.findIndex((item) => item.reactionId === reactionId);
      /** 当前回应数据 */
      const reaction: IRCKitMessageReaction | undefined = message.reactions[reactionIndex];

      // 修改对应消息的 reactions 数据

      // 处理增加逻辑
      if (operationType === MessageReactionOperationType.ADDED) {
        const hasCurrentUserReacted = reaction?.hasCurrentUserReacted || users.some((u) => u.userId === crtUserId);
        // 修改 reaction.users 列表，最多保留 10 条记录，当前登录用户优先
        const newUsers = hasCurrentUserReacted ? [crtUserId] : [];
        (reaction?.users || []).concat(users.map(({ userId }) => userId)).forEach((userId) => {
          if (newUsers.length >= 10) {
            return;
          }
          if (!newUsers.includes(userId)) {
            newUsers.push(userId);
          }
        });

        if (reaction) {
          reaction.totalCount = totalCount;
          reaction.hasCurrentUserReacted = hasCurrentUserReacted;
          reaction.users = newUsers;
        } else {
          reactions.push({
            reactionId,
            totalCount,
            hasCurrentUserReacted,
            messageUId,
            users: newUsers,
            reactionTime: users[0].reactionTime,
          });
        }
      } else if (operationType === MessageReactionOperationType.REMOVED) {
        // 处理删除逻辑
        if (!reaction) {
          // 本身不存在的回应数据，无需处理
          return;
        }

        if (totalCount === 0) {
          // 回应人数清空，移除该表情回应
          reactions.splice(reactionIndex, 1);
          return;
        }

        reaction.totalCount = totalCount;
        users.forEach(({ userId }) => {
          const index = reaction!.users.findIndex((id) => id === userId);
          if (index !== -1) {
            reaction.users.splice(index, 1);
          }
        });
        reaction.hasCurrentUserReacted = reaction.users.includes(crtUserId);
        if (showUsers && reaction.users.length < Math.min(reaction.totalCount, 10)) {
          // 名单样本不足时补查摘要，本地人数和选中状态仍立即通知 UI。
          const data = refetchMessages.get(key) || { identifier: conversationIdentifier, msgSet: new Set() };
          data.msgSet.add(message);
          refetchMessages.set(key, data);
        }
      }
    });

    if (messages.size > 0) {
      this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, Array.from(messages)));
    }

    if (uncachedReactions.length > 0) {
      this.ctx.dispatch(new RCKitEvent(InnerEvent.THREAD_MESSAGE_REACTION_CHANGE, uncachedReactions));
    }

    if (refetchMessages.size > 0) {
      [...refetchMessages.values()].forEach(({ identifier, msgSet }) => {
        // 显式刷新已有回应，不能使用只填充空 reactions 的首次加载入口。
        this._batchGetMessageReactionsSummay(identifier, Array.from(msgSet));
      });
    }
  }

  /**
   * 回执响应：收到后刷新相关消息的 V5 信息
   */
  private _onV5ReceiptResponse(responses: ReadReceiptResponseV5[]): void {
    try {
      if (!responses || !Array.isArray(responses)) return;
      const changed: IRCKitCachedMessage[] = [];
      const uncachedInfos: ReadReceiptInfoV5[] = [];
      responses.forEach((r: ReadReceiptResponseV5) => {
        const readReceiptInfo: ReadReceiptInfoV5 = {
          identifier: r.identifier,
          messageUId: r.messageUId,
          unreadCount: r.unreadCount,
          readCount: r.readCount,
          totalCount: r.totalCount,
        };
        const message = this.getCachedMessage(r.identifier, r.messageUId);
        if (!message) {
          uncachedInfos.push(readReceiptInfo);
          return;
        }
        message.kitReadReceiptInfo = readReceiptInfo;
        changed.push(message);
      });
      if (changed.length) this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, changed));
      if (uncachedInfos.length) {
        this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_READ_RECEIPT_INFO_V5_CHANGE, uncachedInfos));
      }
    } catch (e) {
      this.logger.warn(LogTag.L_V5_RECEIPT_RESPONSE_E, `onV5ReceiptResponse error: ${e}`);
    }
  }

  /**
   * 发送 V5 回执（对当前会话内指定消息）
   * messageUIds 需要根据内存态消息存储做校验去重、过滤缓存中非接收向、已有回执或不存在的消息
   */
  private async _sendReadReceiptMessageV5(conversation: IConversationIdentifier, messages: IRCKitCachedMessage[]) {
    if (this.ctx.readReceiptVersion !== GroupReadReceiptVersion.V5) return;
    const messageUIds = messages.map((item) => item.messageUId);
    // 去重、过滤缓存中非接收向、已有回执或不存在的消息
    const ids = Array.from(new Set((messageUIds || []).filter(Boolean)));

    if (ids.length === 0) {
      this.logger.info(LogTag.L_SEND_V5_RECEIPT_T, `sendV5Receipts ids size is 0, messageUIds: ${JSON.stringify(messageUIds)}`);
      return;
    }
    const messagesById = new Map(messages
      .filter((message) => !!message.messageUId)
      .map((message) => [message.messageUId, message]));
    const sendReceiptMessages = new Map<string, IRCKitCachedMessage>();
    ids.forEach((id) => {
      const requestKey = this._messageKey(conversation, id);
      if (this._v5Responded.has(id) || this._v5Responding.has(requestKey)) return;
      const message = this.getCachedMessage(conversation, id) || messagesById.get(id);
      if (!message
        || message.messageDirection !== MessageDirection.RECEIVE
        || message.sendReceipt === true
        || message.needReceipt !== true) return;
      sendReceiptMessages.set(id, message);
    });

    if (sendReceiptMessages.size === 0) {
      this.logger.info(LogTag.L_SEND_V5_RECEIPT_T, 'sendV5Receipts messageUIds size is 0');
      return;
    }
    const sendReceiptMessagesList = Array.from(sendReceiptMessages.keys());
    const requestKeys = sendReceiptMessagesList.map((id) => this._messageKey(conversation, id));
    requestKeys.forEach((key) => this._v5Responding.add(key));
    try {
      this.logger.info(LogTag.L_SEND_V5_RECEIPT_T, `sendV5Receipts: ${JSON.stringify(sendReceiptMessagesList)}`);
      const res = await sendReadReceiptResponseV5(conversation, sendReceiptMessagesList);
      this.logger.info(LogTag.L_SEND_V5_RECEIPT_R, `sendV5Receipts res: ${JSON.stringify(res)}`);
      sendReceiptMessagesList.forEach((id) => this._v5Responded.add(id));
      this._markSendReceiptTrue(conversation, sendReceiptMessagesList);
      sendReceiptMessages.forEach((message) => { message.sendReceipt = true; });
    } catch (e) {
      this.logger.warn(LogTag.L_SEND_V5_RECEIPT_E, `sendV5Receipts error: ${e}`);
    } finally {
      requestKeys.forEach((key) => this._v5Responding.delete(key));
    }
  }

  /**
   * 标记内存消息为已发送回执
   */
  private _markSendReceiptTrue(conversation: IConversationIdentifier, ids: string[]) {
    try {
      if (!ids || !ids.length) return;
      const set = new Set(ids);
      this._getCachedMessages(conversation).forEach((it) => {
        if (it.messageUId && set.has(it.messageUId)) {
          it.sendReceipt = true;
        }
      });
    } catch (e) { this.logger.warn(LogTag.L_SEND_V5_RECEIPT_E, `markSendReceiptTrue error: ${e}`); }
  }

  private _handleMessages(messages: IAReceivedMessage[]): void {
    // 非存储的消息，由业务层处理
    const unPresitedMsgs: IRCKitCachedMessage[] = [];
    // 需要通知 UI 层的消息
    const newMsgs: IRCKitCachedMessage[] = [];

    messages.forEach(async (message) => {
      const msg = createRCKitCacheMessage(message);

      // Electron 接收的是撤回信令信息，不存储。和 web 报错一致改为存储继续走下面逻辑
      if (electronExtension.enable() && msg.messageType === MessageType.RECALL) {
        message.isPersited = true;
      }
      const invalidConversation = isInvalidConversation(message);
      if (!message.isPersited || invalidConversation) {
        // 非持久化隐藏线程回复只通知当前话题，其余非持久化或非法会话消息交给业务层。
        if (!invalidConversation && this._isHiddenThreadMessage(msg)) {
          this._handleNotifiedUIMessaages([msg]);
        } else {
          unPresitedMsgs.push(msg);
        }
        return;
      }

      // 处理撤回消息
      if (msg.messageType === MessageType.RECALL) {
        const messageUId = getRecallTargetUId(msg);
        // 从当前批次待处理消息中查找删除消息，替换为撤回消息，无需再通知新接收消息
        // 一般发生在拉取大量离线消息时，消息中包含撤回消息的场景
        const index = newMsgs.findIndex((item) => item.messageUId === messageUId && isSameConversation(item, msg));
        if (index !== -1) {
          const target = newMsgs[index];
          // 同批原消息尚未入缓存，替换前用它补齐撤回命令的线程关系。
          this._fillRecallThreadInfo(msg, target);
          if (target.threadInfo?.parentId) this._recordThreadReply(target, target);
          newMsgs[index] = msg;
          return;
        }
      }

      newMsgs.push(msg);
    });

    // 通知 UI 层接收到新消息
    const messageList = this._handleNotifiedUIMessaages(newMsgs);
    if (messageList.some((item) => item.messageType !== MessageType.RECALL)) {
      this.ctx.dispatch(new RCKitEvent(InnerEvent.RECV_NEW_MESSAGES, messageList));
    }

    // 通知 App 层接收到非存储的消息
    if (unPresitedMsgs.length) {
      this.ctx.emit(new RCKitEvent(RCKitEvents.UNSCHEDULED_MESSAGES, unPresitedMsgs));
    }
  }

  // 需要通知 UI 层的消息
  private _handleNotifiedUIMessaages(messages: IRCKitCachedMessage[]): IRCKitCachedMessage[] {
    /** 记录接收到的含有 quoteInfo 的消息数据，消息被推入缓存后检查并拉取 quoteMessage */
    const conversationCacheMap: Map<string, { messages: IRCKitCachedMessage[], conversation: IConversationIdentifier }> = new Map();
    const visibleMessages: IRCKitCachedMessage[] = [];
    const threadOnlyMessages: IRCKitCachedMessage[] = [];

    messages.forEach((msg) => {
      if (this._isRecallMessage(msg)) {
        if (!this._applyRecallMessage(msg)) threadOnlyMessages.push(msg);
        return;
      }
      if (this._isHiddenThreadMessage(msg)) {
        this._recordThreadReply(msg, msg);
        threadOnlyMessages.push(msg);
        return;
      }

      const key = trans2ConversationKey(msg);
      const cached = this._getOrCreateCache(msg, msg.sentTime + 1, false, true);
      let list: IRCKitCachedMessage[];
      if (conversationCacheMap.has(key)) {
        list = conversationCacheMap.get(key)!.messages;
      } else {
        list = [];
        const conversation: IConversationIdentifier = {
          targetId: msg.targetId,
          conversationType: msg.conversationType,
          channelId: msg.channelId,
        };
        conversationCacheMap.set(key, { conversation, messages: list });
      }

      if (msg.threadInfo?.parentId) {
        this._recordThreadReply(msg, {
          targetId: msg.targetId,
          conversationType: msg.conversationType,
          channelId: msg.channelId,
        });
      }

      // 非撤回消息，尝试向缓存中插入
      if (!cached.hasMoreAfterEndTime && msg.messageType !== MessageType.RECALL) {
        // 缓存数据已与现实最新时间有连续性，直接向后插入消息，并更新 endTime
        this._push2Cache(cached, msg);
        list.push(msg);
      }
      visibleMessages.push(msg);
    });

    Array.from(conversationCacheMap.entries()).forEach(([key, data]) => {
      this._checkAndFillQuoteInfo(data.conversation, data.messages);
      this.checkAndFillReactions(data.conversation, data.messages);
      this.checkAndFillThreadReplyCounts(data.conversation, data.messages);
    });

    if (threadOnlyMessages.length) {
      this.ctx.dispatch(new RCKitEvent(InnerEvent.THREAD_MESSAGE_CHANGE, {
        messages: threadOnlyMessages,
        received: true,
      }));
    }

    return visibleMessages.map((message) => this.getCachedMessage(message, message.messageUId) || message);
  }

  /**
   * 判断时间点是否与指定消息列表数据有时间重合
   * @param cache
   * @param timestamp
   * @returns
   */
  private _ifTimeCoincides(cache: IRCKitCachedMessageData, timestamp: number): boolean {
    return cache.endTime >= timestamp && cache.startTime <= timestamp;
  }

  /**
   * 从 IMLib 请求历史消息，当返回数据与缓存数据有重合时，将会合并到缓存数据中
   * @param conversation
   * @param timestamp
   * @param forward
   */
  private async _requestHistoriesFromLib(
    conversation: IConversationIdentifier,
    timestamp: number,
    forward: boolean,
    recordedThreadRoots = new Set<string>(),
  ): Promise<{ hasMore: boolean, list: IRCKitCachedMessage[], code: number }> {
    const session = this._getUserCacheSession();
    const res = await getHistoryMessages(conversation, { timestamp, count: MESSAGE_PAGE_SIZE, order: forward ? 0 : 1 });
    if (!res.isOk) {
      return { code: res.code, hasMore: true, list: [] };
    }

    const { list, hasMore } = res.data!;
    let tmpList = await this._handleTransIAReceivedMessages(list, conversation);
    if (!this._isCurrentUserCache(session)) return { code: ErrorCode.SUCCESS, hasMore: false, list: [] };
    tmpList = tmpList.filter((message) => !message.messageId || !this._cancelledMediaMessages.has(message.messageId));
    // Register terminal states before retaining local rows or merging either history range.
    const pageMessages = new Map<string, IRCKitCachedMessage>();
    tmpList.forEach((message) => {
      if (!this._isRecallMessage(message) && message.messageUId) pageMessages.set(message.messageUId, message);
    });
    const recalledMessages = new Map<string, IRCKitCachedMessage>();
    tmpList.forEach((message) => {
      if (!this._isRecallMessage(message)) return;
      const messageUId = getRecallTargetUId(message);
      if (!messageUId) return;
      this._applyRecallMessage(message, pageMessages.get(messageUId));
      recalledMessages.set(messageUId, message);
    });

    tmpList.forEach((message) => {
      const parentId = message.threadInfo?.parentId;
      if (!this._isHiddenThreadMessage(message) || !parentId || recordedThreadRoots.has(parentId)) return;
      recordedThreadRoots.add(parentId);
      this._recordThreadReply(message, conversation);
    });
    tmpList = tmpList.filter((message) => {
      if (this._isHiddenThreadMessage(message)) return false;
      if (this._isRecallMessage(message)) {
        const messageUId = getRecallTargetUId(message);
        return !!messageUId && recalledMessages.get(messageUId) === message;
      }
      return !recalledMessages.has(message.messageUId);
    });

    if (tmpList.length === 0 && list.length > 0 && hasMore) {
      const sentTimes = list.map((message) => message.sentTime);
      const nextTimestamp = forward ? Math.min(...sentTimes) : Math.max(...sentTimes);
      const cached = this._getOrCreateCache(conversation, timestamp, timestamp !== 0, true);
      const overlapsCache = this._ifTimeCoincides(cached, timestamp)
        || this._ifTimeCoincides(cached, list[0].sentTime)
        || this._ifTimeCoincides(cached, list[list.length - 1].sentTime);
      if (overlapsCache) {
        if (forward) {
          cached.startTime = cached.startTime === 0
            ? nextTimestamp - 1
            : Math.min(cached.startTime, nextTimestamp - 1);
          cached.hasMoreBeforeStartTime = hasMore;
        } else {
          cached.endTime = Math.max(cached.endTime, nextTimestamp + 1);
          cached.hasMoreAfterEndTime = hasMore;
        }
      }
      return this._requestHistoriesFromLib(conversation, nextTimestamp, forward, recordedThreadRoots);
    }

    // 取缓存数据，此时必定存在缓存数据，所以从第二个参数开始并无实际意义
    const cached = this._getOrCreateCache(conversation, timestamp, timestamp !== 0, true);

    // 缓存的开始时间始终小于第一条未读时间(Electron场景会出现第一条未读大于本地缓存记录缓存的问题)
    if (!forward && timestamp !== 0 && cached.startTime > timestamp) {
      cached.startTime = timestamp - 1;
    }

    if (
      // 检查请求时间是否与缓存数据时间重合
      this._ifTimeCoincides(cached, timestamp)
      // 消息队列数据与缓存时间重合
      || (list.length && (this._ifTimeCoincides(cached, list[0].sentTime) || this._ifTimeCoincides(cached, list[list.length - 1].sentTime)))
    ) {
      // 数据重合，合并数据
      if (forward) {
        // 服务给的数据为降序，需反转
        tmpList = tmpList.reverse();
        this._unshift2Cache(cached, ...tmpList);
        cached.hasMoreBeforeStartTime = hasMore;
        if (list.length) {
          const firstSentTime = Math.min(...list.map((message) => message.sentTime));
          cached.startTime = cached.startTime === 0
            ? firstSentTime - 1
            : Math.min(cached.startTime, firstSentTime - 1);
        }
      } else {
        this._push2Cache(cached, ...tmpList);
        cached.hasMoreAfterEndTime = hasMore;
        if (list.length) {
          const lastSentTime = Math.max(...list.map((message) => message.sentTime));
          cached.endTime = Math.max(cached.endTime, lastSentTime + 1);
        }
      }
    } else {
      if (forward) tmpList.reverse();
      tmpList = tmpList.map((message) => cached.histories.find((item) => this._isSameMessage(item, message))
        || (message.messageUId ? this._rememberDetachedMessage(conversation, message) : message));
    }

    tmpList = tmpList.map((message) => (
      (message.messageUId ? this.getCachedMessage(conversation, message.messageUId) : cached.histories.find((item) => this._isSameMessage(item, message))) || message
    ));
    this._checkAndFillQuoteInfo(conversation, tmpList);
    this.checkAndFillThreadReplyCounts(conversation, tmpList);
    return { hasMore, list: tmpList, code: ErrorCode.SUCCESS };
  }

  private async _handleTransIAReceivedMessages(messages: IAReceivedMessage[], conversation: IConversationIdentifier): Promise<IRCKitCachedMessage[]> {
    const kitMessages: IRCKitCachedMessage[] = messages.map((item) => createRCKitCacheMessage(item));
    // V5 逻辑
    if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5) {
      const res = await this._handleReadReceiptV5(conversation, kitMessages);
      return res;
    }
    return kitMessages;
  }

  private async _handleReadReceiptV5(conversation: IConversationIdentifier, kitMessages: IRCKitCachedMessage[]): Promise<IRCKitCachedMessage[]> {
    if (kitMessages.length === 0) return [];
    try {
      // 只获取己方发送的消息的阅读状态
      const selfSentMessages = kitMessages.filter((item) => item.senderUserId === this.ctx.userId);
      if (selfSentMessages.length === 0) return kitMessages;

      const messageUIds = selfSentMessages.map((item) => item.messageUId);
      const { data } = await getMessageReadReceiptInfoV5(conversation, messageUIds);
      if (data && data.length > 0) {
        data.forEach((item) => {
          const index = kitMessages.findIndex((cacheItem) => cacheItem.messageUId === item.messageUId);
          if (index > -1) { kitMessages[index].kitReadReceiptInfo = item; }
        });
      }
    } catch (e) {
      this.logger.warn(LogTag.L_HANDLE_READ_RECEIPT_V5_E, `_handleReadReceiptV5 error: ${e}`);
    }
    return kitMessages;
  }

  private async _reqHistoriesHandler(conversation: IConversationIdentifier, timestamp: number = 0, forward: boolean = true): Promise<{ hasMore: boolean, list: IRCKitCachedMessage[], code: number }> {
    // 获取缓存数据
    const cached = this._getOrCreateCache(conversation, timestamp, timestamp !== 0, true);
    const {
      hasMoreAfterEndTime, hasMoreBeforeStartTime, startTime, endTime,
    } = cached;
    const histories = cached.histories.filter((message) => !this._isInsertedMessage(message));
    if (!hasMoreAfterEndTime && timestamp === 0 && forward) {
      // 解决 endTime 小于缓存中最后一条消息的 sentTime 时，切会话无法获取最新历史消息
      const messageTime = histories[histories.length - 1]?.sentTime || 0;
      if (messageTime > endTime) {
        cached.endTime = messageTime + 1;
      }
      timestamp = cached.endTime;
    }

    if (!this._ifTimeCoincides(cached, timestamp)) {
      // 请求时间点与缓存数据时间不重合，请求远程数据)
      return this._requestHistoriesFromLib(conversation, timestamp, forward);
    }

    // 从缓存中获取所有符合时间要求的消息列表
    let list: IRCKitCachedMessage[];
    if (forward) {
      const index = findLastIndex(histories, (item) => item.sentTime < timestamp);
      list = histories.slice(0, index + 1);
    } else {
      const index = histories.findIndex((item) => item.sentTime > timestamp);
      list = index === -1 ? [] : histories.slice(index);
    }

    const hasMore = forward ? hasMoreBeforeStartTime : hasMoreAfterEndTime;

    if (list.length < MESSAGE_PAGE_SIZE) {
      const res = await this._reqHasMoreHistories(hasMore, startTime, endTime, forward, conversation, timestamp, list);
      return res;
    }

    let msgList = forward ? list.slice(list.length - MESSAGE_PAGE_SIZE) : list.slice(0, MESSAGE_PAGE_SIZE);
    this.checkAndFillThreadReplyCounts(conversation, msgList);

    // V5 逻辑：从缓存获取消息时，需要重新获取己方发送消息的阅读状态
    if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5 && conversation.conversationType === ConversationType.GROUP) {
      // 重新获取阅读状态并更新缓存
      await this._handleReadReceiptV5(conversation, msgList);
      // 同步更新缓存中的消息
      msgList.forEach((msg) => {
        const index = cached.histories.findIndex((item) => item.messageUId === msg.messageUId);
        if (index > -1 && msg.kitReadReceiptInfo) {
          cached.histories[index].kitReadReceiptInfo = msg.kitReadReceiptInfo;
        }
      });
    }

    // 缓存数据充足，直接指定条目
    return {
      // 远端 hasMore 或缓存数据有更多数据，均返回 true
      hasMore: hasMore || list.length > MESSAGE_PAGE_SIZE,
      list: msgList,
      code: ErrorCode.SUCCESS,
    };
  }

  private async _reqHasMoreHistories(hasMore: boolean, startTime: number, endTime: number, forward: boolean, conversation: IConversationIdentifier, timestamp: number = 0, list: IRCKitCachedMessage[] = []) {
    if (hasMore) {
      // 缓存数据不足，且存在更多历史消息可拉取，从 IMLib 同步数据
      const forwardTime = startTime === 0 ? 0 : startTime + 1;
      const backwardTime = endTime === 0 ? 0 : endTime - 1;
      const tmpTimestamp = forward ? forwardTime : backwardTime;
      const { code } = await this._requestHistoriesFromLib(conversation, tmpTimestamp, forward);
      if (code === ErrorCode.SUCCESS) {
        // 递归
        return this._reqHistoriesHandler(conversation, timestamp, forward);
      }
      // 当次请求失败，直接返回缓存数据
      return { hasMore, list, code };
    }
    // 无更多数据可拉取
    this.checkAndFillThreadReplyCounts(conversation, list);
    return { hasMore, list, code: ErrorCode.SUCCESS };
  }

  /**
   * 获取指定会话历史消息，默认一次获取 30 条
   * 本地插入消息按该次历史窗口合并展示，不占用历史消息的分页数量。
   * @param conversation - 会话
   * @param timestamp - 时间戳，默认从最新当前时间开始获取，返回数据不包含该时间点的消息
   * @param forward - 是否取时间点以前的消息，默认为 true
   */
  async reqHistories(conversation: IConversationIdentifier, timestamp: number = 0, forward: boolean = true): Promise<{ hasMore: boolean, list: IRCKitCachedMessage[], code: number }> {
    // this.logger.info(LogTag.D, `reqHistories -> timestamp: ${timestamp}, forward: ${forward}`)
    const session = this._getUserCacheSession();
    const res = await this._reqHistoriesHandler(conversation, timestamp, forward);
    if (!this._isCurrentUserCache(session)) return { code: ErrorCode.SUCCESS, hasMore: false, list: [] };
    if (res.code === ErrorCode.SUCCESS) {
      res.list = this._mergeInsertedMessages(conversation, res.list, timestamp, forward, res.hasMore);
    }
    // 检查填充引用数据
    this._checkAndFillQuoteInfo(conversation, res.list);
    this.checkAndFillReactions(conversation, res.list);
    return res;
  }

  /**
   * 发送消息，该接口仅限于发送单、群聊消息，向其他类型会话发送消息会返回 -3 参数错误
   * @param conversation - 会话
   * @param message - 消息
   * @param options - 发送选项
   * @param replyMessage - 用于本地构建 msg 缓存对象时直接构建 quoteInfo
   */
  async sendMessage(
    conversation: IConversationIdentifier,
    message: BaseMessage<any>,
    options?: ISendMessageOptions,
    replyMessage?: IAReceivedMessage | null,
    sendContext?: IRCKitMessageSendContext,
  ): Promise<{ code: number, message?: IAReceivedMessage }> {
    if (isInvalidConversation(conversation) || !isPrivOrGroupConversation(conversation)) {
      return { code: InnerErrorCode.INVALID_CONVERSATION };
    }

    const session = this._getUserCacheSession();

    const transactionId = this._createTransactionId();
    // V5 发消息需要携带 needReceipt 参数
    // SDK 侧 needReceipt 使用限制（否则返回 35056）：
    // 1. 仅支持单聊、群聊
    // 2. 状态消息 / 不存储的消息不可配置
    // 3. 群内定向消息（即 directionalUserIdList 非空）不可配置
    // 注意：isMentioned 只表示"是否为 @ 消息"，不等于定向消息，@ALL 和 @ 指定用户都不是定向消息
    if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5) {
      const isSupport = [ConversationType.PRIVATE, ConversationType.GROUP].includes(conversation.conversationType);
      const directionalUserIdList = options?.directionalUserIdList;
      const isDirected = Array.isArray(directionalUserIdList) && directionalUserIdList.length > 0;
      const isStatusMessage = options?.isStatusMessage === true;
      const isPersited = message.isPersited !== false;
      if (isSupport && !isDirected && !isStatusMessage && isPersited) {
        (options as any) = { needReceipt: true, ...(options || {}) };
      }
    }

    const sendData = this._emitBeforeSendMessage(conversation, message, options);
    message = sendData.message;
    options = sendData.options;

    // 公开 API 通过 parentId 表达线程回复，复用线程事件但不改根消息标记。
    const activeSendContext = sendContext || (options?.parentId
      ? {
        deferConversationUpdate: true,
        threadOnly: options.hideInConversation === true,
        markThreadRoot: false,
        parentId: options.parentId,
        hideInConversation: options.hideInConversation,
      }
      : undefined);

    const msg = this._transBaseMessage2CachedMessage(conversation, message, transactionId, options);
    if (activeSendContext?.parentId) {
      msg.threadInfo = {
        ...msg.threadInfo,
        parentId: activeSendContext.parentId,
        hideInConversation: activeSendContext.hideInConversation,
      };
    }
    // 根据 quoteInfo 确定是否是要做回复消息，避免重复检查开关和白名单等
    if (replyMessage && options?.quoteInfo) {
      msg.quoteInfo = createQuoteInfo(replyMessage);
    } else if (replyMessage && msg.messageType === MessageType.REFERENCE
      && msg.quoteInfo?.messageUId === replyMessage.messageUId) {
      // V1 从原消息的成功编辑记录补齐本地标记，不向发送内容添加 referMsgStatus。
      msg.quoteInfo.isEdited = !!getSuccessfulEditTimestamp(replyMessage);
    }

    if (isObject(msg.content)) {
      // 消息 content 进行拷贝，防止 Proxy 数据导致 Electron 发送消息报错导致消息状态一直是发送中
      try {
        msg.content = cloneByJSON(msg.content);
      } catch (error: any) {
        this.logger.warn(LogTag.A_SEND_MESSAGE_E, error.message);
      }
    }
    this._dispatchThreadMessageChange(msg, activeSendContext);
    if (msg.isPersited && !activeSendContext?.deferConversationUpdate) {
      this._commitSentMessages(conversation, [msg]);
    }

    // 推送到消息发送队列
    const { code, data } = await this._sendQueue.push({
      conversation, message: msg, options, transactionId: msg.transactionId, session,
    });
    if (!this._isCurrentUserCache(session)) {
      return { code, message: sendContext ? msg : data };
    }
    if (activeSendContext?.parentId && !this._pendingThreadReplies.has(msg.transactionId)) {
      return { code, message: msg };
    }
    if (code !== ErrorCode.SUCCESS) {
      msg.sentStatus = SentStatus.FAILED;
      this._dispatchThreadMessageChange(msg, activeSendContext);
    } else {
      this._updateCachedMessage(msg, data!);
      if (activeSendContext?.parentId) msg.sentStatus = SentStatus.SENT;
      if (activeSendContext?.markThreadRoot !== false) this._markCachedThreadRoot(conversation, activeSendContext);
      this._dispatchThreadMessageChange(msg, activeSendContext);

      if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5 && msg.conversationType === ConversationType.GROUP) {
        await this._handleReadReceiptV5(conversation, [msg]);
        if (!this._isCurrentUserCache(session)) {
          return { code, message: msg };
        }
        if (activeSendContext?.threadOnly && msg.kitReadReceiptInfo) {
          this._dispatchThreadMessageChange(msg, activeSendContext);
        }
      }
      if (msg.isPersited && activeSendContext?.deferConversationUpdate && !activeSendContext.threadOnly) {
        this._commitSentMessages(conversation, [msg]);
      }
    }

    if (msg.isPersited && (!activeSendContext?.deferConversationUpdate
      || (code === ErrorCode.SUCCESS && !activeSendContext.threadOnly))) {
      //  通知 UI 层更新消息列表
      this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [msg]));
    }
    return { code, message: sendContext ? msg : data };
  }

  private _commitSentMessages(conversation: IConversationIdentifier, messages: IRCKitCachedMessage[]): void {
    const persistedMessages = messages.filter((message) => (
      message.isPersited && !this._isHiddenThreadMessage(message)
    ));
    if (persistedMessages.length === 0) return;
    const cached = this._getOrCreateCache(conversation, persistedMessages[0].sentTime + 1, false, true);
    if (cached.hasMoreAfterEndTime) {
      cached.histories.forEach((message) => this._releaseLocalMediaUrl(message));
      cached.histories.length = 0;
      cached.startTime = persistedMessages[0].sentTime;
      cached.hasMoreBeforeStartTime = true;
      cached.hasMoreAfterEndTime = false;
    }
    this._push2Cache(cached, ...persistedMessages);
    this.ctx.dispatch(new RCKitEvent(InnerEvent.INSERT_NEW_MESSAGES, persistedMessages));
    const visibleThreadReplies = persistedMessages.filter((message) => (
      message.messageUId && message.threadInfo?.parentId && message.threadInfo.hideInConversation !== true
    ));
    if (visibleThreadReplies.length) this._checkAndFillQuoteInfo(conversation, visibleThreadReplies);
  }

  private _dispatchThreadMessageChange(message: IRCKitCachedMessage, sendContext?: IRCKitMessageSendContext): void {
    if (!sendContext?.deferConversationUpdate || !sendContext.parentId) return;
    const { transactionId, sentStatus } = message;
    if (sentStatus === SentStatus.SENDING) this._pendingThreadReplies.set(transactionId, message);
    else this._pendingThreadReplies.delete(transactionId);

    const session = this._getUserCacheSession();
    const event = new RCKitEvent(InnerEvent.THREAD_MESSAGE_CHANGE, {
      messages: [{ ...message }],
      requestId: sendContext.threadRequestId,
      ...(sentStatus === SentStatus.FAILED ? { failureRequestId: openedThread.value?.requestId ?? null } : {}),
    });
    setTimeout(() => {
      if (!this._isCurrentUserCache(session)) return;
      if (sentStatus === SentStatus.SENDING
        && (this._pendingThreadReplies.get(transactionId) !== message || message.sentStatus !== SentStatus.SENDING)) return;
      if (sentStatus === SentStatus.SENDING) event.data.messages[0] = { ...message };
      this.ctx.dispatch(event, false);
      // 接手失败消息的详情负责释放预览，否则发送事务结束时直接释放。
      if (sentStatus === SentStatus.FAILED && message.file && !event.isDefaultPrevented()) {
        this.releaseTemporaryMessageResources(message);
      }
    }, 0);
  }

  private _markCachedThreadRoot(
    conversation: IConversationIdentifier,
    sendContext?: IRCKitMessageSendContext,
  ): void {
    if (!sendContext?.parentId) return;
    const message = {
      threadInfo: { parentId: sendContext.parentId },
      targetId: conversation.targetId,
      conversationType: conversation.conversationType,
      channelId: conversation.channelId || '',
    } as IRCKitCachedMessage;
    this._recordThreadReply(message, conversation);
  }

  private _updateCachedMessage(msg: IRCKitCachedMessage, source: IAReceivedMessage): void {
    const {
      sentStatus, sentTime, messageUId, messageId,
    } = source;
    msg.sentStatus = sentStatus || SentStatus.SENT;
    msg.sentTime = sentTime;
    msg.messageUId = messageUId;
    msg.messageId = messageId;
    msg.threadInfo = this._retainThreadInfo(msg.threadInfo, source.threadInfo);
  }

  private async _classifyMediaFile(
    file: File,
    imageV2: boolean,
    imageSizeLimit?: number,
  ): Promise<MediaMessageType> {
    if (file.type === 'video/mp4') {
      const result = await parseMediaFile(file, FileType.SIGHT, undefined, undefined, { thumbnail: false });
      if (result.isOk && result.data?.duration !== undefined && result.data.duration <= 120) return MessageType.SIGHT;
    } else if (file.type === 'image/gif') {
      if (file.size < 2 * 1024 * 1024) {
        const result = await parseMediaFile(file, FileType.IMAGE, undefined, undefined, { thumbnail: false });
        if (result.isOk) return MessageType.GIF;
      }
    } else if (['image/jpeg', 'image/jpg', 'image/png'].includes(file.type) || (imageV2 && file.type === 'image/webp')) {
      if (imageSizeLimit !== undefined && file.size <= imageSizeLimit) {
        const result = await parseMediaFile(file, FileType.IMAGE, undefined, undefined, { thumbnail: false });
        if (result.isOk) return imageV2 ? MessageType.IMAGE_V2 : MessageType.IMAGE;
      }
    }
    return MessageType.FILE;
  }

  private _startMediaTask(
    params: Omit<MediaTaskRecord, 'task' | 'created'>,
  ): void {
    const {
      conversation, file, type, options, message,
    } = params;
    const callbacks: MediaSendCallbacks<IAReceivedMessage> = {
      onCreated: (event) => this._onMediaCreated(event),
      onUploadProgress: ({ taskId, percent }) => this._onMediaProgress(taskId, percent),
      onSending: ({ taskId, message: source }) => this._onMediaSending(taskId, source),
      onSucceed: ({ taskId, message: source }) => this._onMediaSucceeded(taskId, source),
      onFailed: ({
        taskId, message: source, code, phase,
      }) => {
        this.logger.warn(LogTag.L_SEND_MSG_R, `media task ${taskId} failed in ${phase}: ${code}`);
        this._onMediaFailed(taskId, source);
      },
      onCancel: ({ taskId }) => this._onMediaCancelled(taskId),
    };

    let task: ReturnType<typeof media.sendMediaMessage>;
    const completeContent: NonNullable<SendBuiltinMediaMessageOptions['completeContent']> = ({
      content, sendOptions,
    }) => {
      if (!('taskId' in task)) return content;
      const record = this._getMediaRecord(task.taskId);
      if (record?.message) {
        const snapshot = { ...record.message, content: cloneByJSON(content) };
        sendOptions.pushConfig = this.ctx.store.getPushConfig(snapshot) ?? sendOptions.pushConfig;
      }
      return content;
    };
    const mediaOptions = { ...options, completeContent };
    switch (type) {
      case MessageType.IMAGE:
        task = media.sendImageMessage(conversation, file, mediaOptions, callbacks);
        break;
      case MessageType.IMAGE_V2:
        task = media.sendImageV2Message(conversation, file, mediaOptions, callbacks);
        break;
      case MessageType.GIF:
        task = media.sendGIFMessage(conversation, file, mediaOptions, callbacks);
        break;
      case MessageType.SIGHT:
        task = media.sendSightMessage(conversation, file, mediaOptions, callbacks);
        break;
      case MessageType.COMBINE_V2: {
        const { content: initialContent, ...sendOptions } = options;
        task = media.sendMediaMessage(conversation, file, {
          ...sendOptions,
          content: initialContent,
          fileType: FileType.FILE,
          messageType: MessageType.COMBINE_V2,
          createContent: () => ({ ...initialContent }),
          completeContent: (params) => completeContent({
            ...params,
            content: { ...params.content, remoteUrl: params.upload.downloadUrl },
          }),
        }, callbacks);
        break;
      }
      default:
        task = media.sendFileMessage(conversation, file, mediaOptions, callbacks);
        break;
    }

    if (!('taskId' in task)) {
      this.logger.warn(LogTag.L_SEND_MSG_R, `media send rejected: ${task.code}`);
      params.settleCreation?.();
      this.ctx.emit(new RCKitEvent(RCKitEvents.FILE_SEND_FAILED_EVENT, [file]));
      return;
    }
    this._mediaTasks.set(task.taskId, {
      ...params, task, created: false, failure: undefined,
    });
    if (message) {
      if (message.taskId) this._mediaTasks.delete(message.taskId);
      message.taskId = task.taskId;
      message.sentStatus = SentStatus.SENDING;
      message.progress = undefined;
      if (params.sendContext) this._dispatchThreadMessageChange(message, params.sendContext);
      else this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [message]));
    }
  }

  private _getMediaRecord(taskId: string): MediaTaskRecord | undefined {
    const record = this._mediaTasks.get(taskId);
    return record && this._isCurrentUserCache(record.session) ? record : undefined;
  }

  private _onMediaCreated({ taskId, message: source, update }: MessageCreatedEvent<IAReceivedMessage>): void {
    const record = this._getMediaRecord(taskId);
    if (!record || record.created) return;
    const { sendContext } = record;
    const draft = new BaseMessage<any>(source.messageType, source.content, source.isPersited, source.isCounted);
    const changed = this._emitBeforeSendMessage({ ...record.conversation }, draft, {
      ...record.options,
      quoteInfo: record.options.quoteInfo && { ...record.options.quoteInfo },
      pushConfig: source.pushConfig,
    });
    if (this._getMediaRecord(taskId) !== record) return;
    const content = cloneByJSON(changed.message.content);
    const pushConfig = changed.options?.pushConfig;
    update((editable, sendOptions) => {
      Object.keys(editable).forEach((key) => { delete editable[key]; });
      Object.assign(editable, content);
      sendOptions.pushConfig = pushConfig;
    });
    record.created = true;
    const show = (previousTime = 0): number => {
      if (this._getMediaRecord(taskId) !== record) return previousTime;
      const incoming = createRCKitCacheMessage({ ...source, content, pushConfig });
      incoming.sentTime = Math.max(incoming.sentTime, previousTime + 1);
      const { quoteSnapshot } = record.replyState || {};
      if (quoteSnapshot && incoming.quoteInfo?.messageUId === quoteSnapshot.messageUId
        && incoming.quoteInfo.senderId === quoteSnapshot.senderId && incoming.quoteInfo.objectName === quoteSnapshot.objectName
        && incoming.quoteInfo.status === RCKitQuoteMessageStatus.LOADING) {
        incoming.quoteInfo = { ...incoming.quoteInfo, ...quoteSnapshot };
      }
      if (sendContext?.parentId) {
        incoming.threadInfo = {
          ...incoming.threadInfo,
          parentId: sendContext.parentId,
          hideInConversation: sendContext.hideInConversation,
        };
      }
      const cached = sendContext ? undefined : this._getOrCreateCache(record.conversation, incoming.sentTime + 1, false, true);
      const existing = record.message || cached?.histories.find((message) => this._isSameMessage(message, incoming));
      const message = existing || incoming;
      record.message = message;
      if (existing) {
        const {
          sentTime, reactions, quoteInfo, threadInfo, messageId: existingId, transactionId,
        } = existing;
        Object.assign(existing, incoming, {
          sentTime,
          reactions,
          messageId: existingId,
          transactionId,
          quoteInfo: quoteInfo || incoming.quoteInfo,
          threadInfo: this._retainThreadInfo(threadInfo, incoming.threadInfo),
        });
      } else {
        message.transactionId = this._createTransactionId();
      }
      message.taskId = taskId;
      message.initialTaskId ??= taskId;
      message.file = record.file;
      const { failure } = record;
      const { source: failedMessage } = failure || {};
      if (failedMessage) {
        message.content = failedMessage.content;
        if (failedMessage.messageId !== undefined) message.messageId = failedMessage.messageId;
      }
      message.progress = failure ? -1 : 0;
      message.sentStatus = failure ? SentStatus.FAILED : SentStatus.SENDING;
      delete record.failure;
      if ((record.type === MessageType.IMAGE_V2 || record.type === MessageType.GIF) && !message.localMediaUrl) {
        message.localMediaUrl = URL.createObjectURL(record.file);
        this._localMediaUrls.set(message.transactionId, {
          url: message.localMediaUrl, conversationKey: trans2ConversationKey(record.conversation),
        });
      }
      if (sendContext) {
        this._dispatchThreadMessageChange(message, sendContext);
      } else if (existing) {
        this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [message]));
      } else if (cached) {
        if (cached.hasMoreAfterEndTime) {
          cached.startTime = incoming.sentTime;
          cached.histories.forEach((item) => this._releaseLocalMediaUrl(item));
          cached.histories.length = 0;
          cached.hasMoreBeforeStartTime = true;
          cached.hasMoreAfterEndTime = false;
        }
        this._push2Cache(cached, message);
        this.ctx.dispatch(new RCKitEvent(InnerEvent.INSERT_NEW_MESSAGES, [message]));
      }
      delete record.settleCreation;
      delete record.replyState;
      return message.sentTime;
    };

    const { replyState } = record;
    if (!sendContext && replyState?.quoteSnapshot && !replyState.consumed
      && getReplyMessageSelectionId() === replyState.selectionId
      && replyMessage.value && isSameConversation(record.conversation, replyMessage.value)
      && replyMessage.value.messageUId === replyState.quoteSnapshot.messageUId) {
      replyState.consumed = true;
      replyMessage.value = null;
    }
    if (record.settleCreation) record.settleCreation(show);
    else show();
  }

  private _onMediaProgress(taskId: string, percent: number): void {
    const message = this._getMediaRecord(taskId)?.message;
    if (!message) return;
    // 上传完成后到实际提交前，任务仍可取消。
    message.progress = Math.min(percent, 99);
    this.ctx.dispatch(new RCKitEvent(InnerEvent.FILE_UPLOAD_PROGRESS, { progress: message.progress, message }));
  }

  private _onMediaSending(taskId: string, source: IAReceivedMessage): void {
    const record = this._getMediaRecord(taskId);
    const message = record?.message;
    if (!message) return;
    message.content = source.content;
    message.messageId = source.messageId;
    message.pushConfig = source.pushConfig;
    message.needReceipt = source.needReceipt;
    message.progress = 100;
    if (record.sendContext) this._dispatchThreadMessageChange(message, record.sendContext);
    else this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [message]));
  }

  private _onMediaSucceeded(taskId: string, source: IAReceivedMessage): void {
    const record = this._getMediaRecord(taskId);
    if (!record) return;
    this._mediaTasks.delete(taskId);
    const {
      message, conversation, sendContext, session,
    } = record;
    if (!message) return;
    const previousTime = message.sentTime;
    this._updateCachedMessage(message, source);
    if (sendContext) message.sentStatus = SentStatus.SENT;
    message.content = source.content;
    message.progress = 100;
    delete message.file;
    // 本地图片 V2 继续使用 Blob，随消息缓存一同清理。
    if (record.type !== MessageType.IMAGE_V2 || sendContext?.threadOnly) this._releaseLocalMediaUrl(message);
    if (sendContext) {
      this._markCachedThreadRoot(conversation, sendContext);
      if (!sendContext.threadOnly) this._commitSentMessages(conversation, [message]);
      this._dispatchThreadMessageChange(message, sendContext);
      if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5
        && message.conversationType === ConversationType.GROUP) {
        this._handleReadReceiptV5(conversation, [message]).then(() => {
          if (!this._isCurrentUserCache(session)) return;
          this._dispatchThreadMessageChange(message, sendContext);
          if (!sendContext.threadOnly) this._emitMessageState([message]);
        });
      }
      return;
    }
    const cached = this._getExistCache(conversation);
    if (cached && previousTime !== message.sentTime && cached.histories.includes(message)) {
      cached.histories.splice(cached.histories.indexOf(message), 1);
      this._push2Cache(cached, message);
    }
    this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [message]));
  }

  private _onMediaFailed(taskId: string, source?: IAReceivedMessage): void {
    const record = this._getMediaRecord(taskId);
    if (!record) return;
    if (!record.created) {
      record.settleCreation?.();
      this.ctx.emit(new RCKitEvent(RCKitEvents.FILE_SEND_FAILED_EVENT, [record.file]));
    }
    const { message } = record;
    if (!message) {
      if (record.created) {
        record.failure = { source };
        return;
      }
      this._mediaTasks.delete(taskId);
      return;
    }
    if (source) {
      if (record.created) message.content = source.content;
      if (source.messageId !== undefined) message.messageId = source.messageId;
    }
    message.sentStatus = SentStatus.FAILED;
    message.progress = -1;
    if (record.sendContext) this._dispatchThreadMessageChange(message, record.sendContext);
    else this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [message]));
  }

  private _onMediaCancelled(taskId: string): void {
    const record = this._getMediaRecord(taskId);
    if (!record) return;
    record.settleCreation?.();
    const { message, conversation } = record;
    if (message?.messageId && message.messageId > 0 && electronExtension.enable()) {
      // 重发取消时保留原有的本地失败记录。
      message.sentStatus = SentStatus.FAILED;
      message.progress = -1;
      if (record.sendContext) this._dispatchThreadMessageChange(message, record.sendContext);
      else this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [message]));
      return;
    }
    this._mediaTasks.delete(taskId);
    if (!message) return;

    this._pendingThreadReplies.delete(message.transactionId);
    const cached = this._getExistCache(conversation);
    const index = cached?.histories.indexOf(message) ?? -1;
    if (index !== -1) cached!.histories.splice(index, 1);
    this._releaseLocalMediaUrl(message);
    this.ctx.dispatch(new RCKitEvent(RCKitEvents.MESSAGES_DELETED, [{ target: message }]));
  }

  private async _deleteLocalMediaMessage(messageId: number, session: IRCKitUserCacheSession): Promise<boolean> {
    if (!this._isCurrentUserCache(session) || getCurrentUserId() !== session.userId) return false;
    try {
      const { code } = await electronExtension.deleteMessages([messageId]);
      if (code === ErrorCode.SUCCESS) return true;
      this.logger.warn(LogTag.L_SEND_MSG_R, `could not delete cancelled or failed media, code: ${code}`);
    } catch (error: any) {
      this.logger.warn(LogTag.L_SEND_MSG_R, error?.message || String(error));
    }
    return false;
  }

  public async sendFiles(
    destination: IConversationIdentifier,
    files: File[],
    sendContext?: IRCKitMessageSendContext,
  ): Promise<void> {
    if (files.length > 99) {
      this.ctx.alert('alert.pickfiles.maxcount', '99');
      return;
    }
    const session = this._getUserCacheSession();
    const conversation = { ...destination };
    const reply = sendContext?.parentId ? sendContext.quoteMessage : replyMessage.value;
    const replyState: MediaReplyState | undefined = reply
      && (sendContext?.parentId || (this.ctx.isQuoteMessageV2Enabled && isSameConversation(conversation, reply)))
      ? { quoteSnapshot: createQuoteInfo({ ...reply }), selectionId: getReplyMessageSelectionId(), consumed: false }
      : undefined;
    const invalid = files.filter((file) => file.size === 0 || file.size > 100 * 1024 * 1024);
    if (invalid.length) this.ctx.emit(new RCKitEvent(RCKitEvents.FILE_SEND_FAILED_EVENT, invalid));
    const valid = files.filter((file) => file.size > 0 && file.size <= 100 * 1024 * 1024);
    if (!valid.length) return;

    const appSettings = getAppSettings();
    const imageV2 = !!appSettings?.isImageV2Enable;
    const imageSizeLimit = appSettings?.imageV2SizeLimit;
    if (sendContext?.parentId && replyState) this._preparingThreadMediaReplies.set(replyState, conversation);
    const types = await Promise.all(valid.map((file) => (
      this._classifyMediaFile(file, imageV2, imageSizeLimit).catch(() => MessageType.FILE)
    )));
    if (replyState) this._preparingThreadMediaReplies.delete(replyState);
    if (!this._isCurrentUserCache(session)) return;

    // IMLib 保证提交顺序。并行生成的媒体预览也按选中文件的顺序显示。
    const ready = new Map<number, ShowMediaMessage>();
    let next = 0;
    let lastShownTime = 0;
    valid.forEach((file, index) => {
      const type = types[index];
      const options: SendBuiltinMediaMessageOptions = { needReceipt: this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5 };
      const snapshot = replyState?.quoteSnapshot;
      if (valid.length === 1 && snapshot && this.ctx.input.isQuoteInfoEnabledForMessageType(type)) {
        const { messageUId, senderId, objectName } = snapshot;
        options.quoteInfo = { messageUId, senderId, objectName };
      }
      if (sendContext?.parentId) {
        options.parentId = sendContext.parentId;
        options.hideInConversation = sendContext.hideInConversation;
        options.quoteInfo = sendContext.quoteInfo;
      }
      this._startMediaTask({
        conversation,
        file,
        type,
        options,
        session,
        sendContext,
        replyState,
        settleCreation: (show = (previousTime) => previousTime) => {
          if (index < next) return;
          ready.set(index, show);
          while (ready.has(next)) {
            const current = next++;
            const render = ready.get(current)!;
            ready.delete(current);
            lastShownTime = render(lastShownTime);
          }
        },
      });
    });
  }

  /**
   * 向本地插入一条消息，不发送到服务器
   * @param conversation - 会话
   * @param message - 消息
   * @param options
   * @description - 不允许用户直接插入从服务器接收到的消息，否则可能会导致消息缓存列表断档
   */
  async insertMessage(conversation: IConversationIdentifier, message: BaseMessage<any>, options?: IInsertOptions): Promise<{ code: number, message?: IAReceivedMessage }> {
    if (isInvalidConversation(conversation) || !isPrivOrGroupConversation(conversation)) {
      // 非单群聊消息禁止插入
      return { code: InnerErrorCode.INVALID_CONVERSATION };
    }

    // 用户可能从任意时间点插入消息，因此插入不能影响缓存数据的 endTime 和 startTime 时间，以免造成缓存数据不连续
    const transactionId = this._createTransactionId();
    const msg = this._transBaseMessage2CachedMessage(conversation, message, transactionId);
    if (options?.threadInfo) msg.threadInfo = { ...options.threadInfo };
    const isThreadMessage = !!msg.threadInfo?.parentId || msg.threadInfo?.isParent === true;
    const session = this._getUserCacheSession();
    if (isThreadMessage) msg.sentStatus = SentStatus.SENT;
    else this._cacheInsertedMessage(conversation, msg);

    if (electronExtension.enable()) {
      // imlib 的 IAReceivedMessage 插入路径从消息本身读取 threadInfo。
      const { code, data } = await electronExtension.insertMessage(conversation, msg, options);
      if (code !== ErrorCode.SUCCESS) return { code, message: msg };
      msg.messageId = data!.messageId;
    }
    if (isThreadMessage && this._isCurrentUserCache(session)) this._cacheInsertedMessage(conversation, msg);
    return { code: ErrorCode.SUCCESS, message: msg };
  }

  private _cacheInsertedMessage(conversation: IConversationIdentifier, msg: IRCKitCachedMessage): void {
    if (!msg.isPersited) return;

    if (!this._isHiddenThreadMessage(msg)) {
      const cached = this._getOrCreateCache(conversation, 0, true, true);
      this._insertedMessageIds.add(msg.transactionId);
      let index = findLastIndex(cached.histories, (item) => this._isSameMessage(item, msg));
      if (index !== -1) {
        cached.histories.splice(index, 1, msg);
      } else {
        index = findLastIndex(cached.histories, (item) => item.sentTime <= msg.sentTime);
        if (index === -1) {
          cached.histories.unshift(msg);
        } else {
          cached.histories.splice(index + 1, 0, msg);
        }
      }

      //  通知 UI 层更新消息列表
      this.ctx.dispatch(new RCKitEvent(InnerEvent.INSERT_NEW_MESSAGES, [msg]));
    }

    if (msg.threadInfo?.parentId) {
      this.ctx.dispatch(new RCKitEvent(InnerEvent.THREAD_MESSAGE_CHANGE, { messages: [msg], inserted: true }));
    }
  }

  private _transBaseMessage2CachedMessage(
    conversation: IConversationIdentifier,
    message: BaseMessage<any>,
    transactionId: number,
    options?: ISendMessageOptions,
  ): IRCKitCachedMessage {
    const { conversationType, targetId, channelId } = conversation;
    const {
      isCounted, isPersited, content, messageType,
    } = message;
    const senderUserId: string = this.ctx.userId;
    let quoteInfo: IRCKitQuoteInfo | undefined;
    if (messageType === MessageType.REFERENCE) {
      const { referMsgUserId } = content as IReferenceMessageContent;
      const direction: MessageDirection = referMsgUserId !== senderUserId
        ? MessageDirection.RECEIVE
        : MessageDirection.SEND;
      quoteInfo = createRCKitQuoteInfoByReferenceMessageContent(content, conversation, direction);
    } else if (options?.quoteInfo) {
      quoteInfo = trans2RCKitQuoteInfo(options.quoteInfo);
    }
    const msg: IRCKitCachedMessage = {
      transactionId,
      targetId,
      conversationType,
      messageDirection: 1,
      messageType,
      sentTime: getServerTime(),
      isStatusMessage: options?.isStatusMessage,
      isCounted,
      isPersited,
      content,
      channelId: channelId || '',
      senderUserId,
      receivedTime: 0,
      messageUId: '',
      sentStatus: SentStatus.SENDING,
      isOffLineMessage: false,
      canIncludeExpansion: options?.canIncludeExpansion || false,
      receivedStatus: 0,
      isMentioned: options?.isMentioned,
      expansion: options?.expansion,
      quoteInfo,
      threadInfo: options?.parentId
        ? {
          parentId: options.parentId,
          hideInConversation: options.hideInConversation,
        }
        : undefined,
      reactions: [],
    };

    if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5) {
      msg.kitReadReceiptInfo = undefined;
    }
    return msg;
  }

  /**
   * 消息批量删除或撤回
   * @param conversation
   * @param messages
   * @param recall
   */
  async deleteMessages(conversation: IConversationIdentifier, messages: IRCKitCachedMessage[], recall: boolean): Promise<void> {
    if (messages.length === 0) {
      return;
    }

    // 筛选发送成功或失败的消息，发送中的消息不可撤回或删除，不予处理
    const sentList: IRCKitCachedMessage[] = [];
    const failedList: IRCKitCachedMessage[] = [];
    const session = this._getUserCacheSession();
    const cachedConversation = this.ctx.conversation.getCachedConversationByKey(trans2ConversationKey(conversation));
    const activeUid = cachedConversation?.updatingMessageUId;
    if (activeUid && messages.some((message) => message.messageUId === activeUid)) {
      this.clearEdit(conversation, activeUid);
    }
    messages.forEach((message) => {
      if (message.messageUId) {
        sentList.push(message);
      } else if (message.sentStatus === SentStatus.FAILED) {
        failedList.push(message);
      }
    });

    const history = this._getExistCache(conversation);

    // 分别记录被撤回或删除的消息
    const recallList: IRCKitDeleteMessageData[] = [];

    // 已发送的消息，根据 recall 确定是否需要撤回，或仅调用删除接口
    if (sentList.length) {
      const { recallList: sendRecallList } = await this._handleSentList(recall, sentList, conversation);
      if (!this._isCurrentUserCache(session)) return;
      recallList.push(...sendRecallList);
      // Successful operations already invalidate edits and reference snapshots.
    }

    // 对于本身状态为发送失败的消息，直接删除本地缓存和数据库
    for (const message of failedList) {
      const { taskId, messageId } = message;
      if (taskId && messageId && messageId > 0 && electronExtension.enable()) {
        const record = this._mediaTasks.get(taskId);
        this._mediaTasks.delete(taskId);
        const deleted = await this._deleteLocalMediaMessage(messageId, session);
        if (!this._isCurrentUserCache(session)) return;
        if (!deleted) {
          if (record) this._mediaTasks.set(taskId, record);
          continue;
        }
        this._cancelledMediaMessages.add(messageId);
      }
      if (taskId) this._mediaTasks.delete(taskId);
      const index = history?.histories.findIndex((item) => (
        (message.taskId && (item.taskId === message.taskId || this._isSameMessage(item, message)))
        || (Number.isFinite(message.transactionId) && item.transactionId === message.transactionId)
      )) ?? -1;
      const target = index > -1 ? history!.histories.splice(index, 1)[0] : message;
      if (target.taskId) this._mediaTasks.delete(target.taskId);
      this._releaseLocalMediaUrl(target);
      recallList.push({ target });
    }

    // 通知 UI 层消息被撤回
    if (recallList.length) {
      this.ctx.dispatch(new RCKitEvent(RCKitEvents.MESSAGES_DELETED, recallList));
    }
  }

  getAllowedToRecallTime(): number {
    return this.ctx.allowedToRecallTime;
  }

  private async _handleSentList(recall: boolean, sentList: IRCKitCachedMessage[], conversation: IConversationIdentifier) {
    const session = this._getUserCacheSession();
    const reqSuccess: IRCKitCachedMessage[] = [];
    const reqFailed: IRCKitCachedMessage[] = [];
    const recallList: IRCKitDeleteMessageData[] = [];

    if (recall) {
      const list = await Promise.all(sentList.map((message) => recallMessage(conversation, {
        messageUId: message.messageUId!,
        sentTime: message.sentTime,
        isDelete: false,
        parentId: message.threadInfo?.parentId,
        hideInConversation: message.threadInfo?.hideInConversation,
      }).catch(() => ({ code: -1 }))));
      list.forEach((res, index) => {
        if (res.code === ErrorCode.SUCCESS) {
          reqSuccess.push(sentList[index]);
          return;
        }

        reqFailed.push(sentList[index]);
      });
    } else {
      const res = await deleteMessages(conversation, sentList.map((message) => ({
        messageUId: message.messageUId!,
        sentTime: message.sentTime,
        messageDirection: message.messageDirection,
      }))).catch(() => ({ code: -1 }));
      if (res.code === ErrorCode.SUCCESS) {
        reqSuccess.push(...sentList);
      } else {
        reqFailed.push(...sentList);
      }
    }
    if (!this._isCurrentUserCache(session)) return { recallList, successfulUIds: [] as string[] };
    // 处理撤回或删除成功的消息
    reqSuccess.forEach((message) => {
      const currentHistory = this._getExistCache(conversation);
      const detached = this._detachedMessages.get(trans2ConversationKey(conversation));
      const cachedTarget = this.getCachedMessage(conversation, message.messageUId);
      const target = cachedTarget || message;
      const index = currentHistory?.histories.indexOf(target) ?? -1;
      const isDetachedTarget = detached?.get(message.messageUId) === target;
      const recallMsg = recall ? this._trans2RecallMessage(target) : undefined;
      this._markUnavailable(
        conversation,
        message.messageUId,
        recall ? RCKitQuoteMessageStatus.RECALLED : RCKitQuoteMessageStatus.DELETED,
        target,
      );
      if (index !== -1) {
        if (recallMsg) currentHistory!.histories.splice(index, 1, recallMsg);
        else currentHistory!.histories.splice(index, 1);
      } else if (isDetachedTarget && recallMsg) detached?.set(message.messageUId, recallMsg);
      else if (isDetachedTarget) detached?.delete(message.messageUId);
      recallList.push({ target, recallMsg });
    });

    const threadParentIds = new Set(reqSuccess
      .map((message) => message.threadInfo?.parentId)
      .filter((parentId): parentId is string => !!parentId));
    threadParentIds.forEach((parentId) => this.scheduleThreadReplyCountRefresh(conversation, parentId));

    // 删除失败的消息不予处理（产品逻辑：删除远端成功后才删本地）
    if (reqFailed.length) {
      // 提示部分消息删除失败
      this.ctx.alert('alert.delete.messages.partial.failure', reqFailed.length);
    }
    return { recallList, successfulUIds: reqSuccess.map((message) => message.messageUId) };
  }

  private _trans2RecallMessage(message: IRCKitCachedMessage): IRCKitCachedMessage {
    const msg: IRCKitCachedMessage = {
      ...message,
      messageType: MessageType.RECALL,
      content: {
        messageUid: message.messageUId,
        sentTime: message.sentTime,
        targetId: message.targetId,
        conversationType: message.conversationType,
        channelId: message.channelId,
      },
      isMentioned: false,
      editStatus: undefined,
      editDraft: undefined,
      editTimestamp: undefined,
      quoteInfo: undefined,
    };
    return msg;
  }

  /**
   * 将消息逐条转发到指定会话
   * @param conversation
   * @param messages
   * @description - 仅用于 UI 层面调用，无需校验参数合法性
   */
  async forward(conversation: IConversationIdentifier, messages: IRCKitCachedMessage[]) {
    if (messages.length === 0) {
      return;
    }

    const { conversationType, targetId, channelId } = conversation;
    const sentTime = getServerTime();
    const messageOptionsMap = new Map<number, ISendMessageOptions | undefined>();

    // 修改消息内容与状态
    const msgs: IRCKitCachedMessage[] = messages.map((item) => {
      const msg: IRCKitCachedMessage = { ...item };
      // 转发产生独立消息，不继承原消息的编辑草稿、状态和 SDK 修改记录。
      delete msg.editStatus;
      delete msg.editDraft;
      delete msg.editTimestamp;
      delete msg.modifyInfo;
      // 转发会生成独立普通消息，不能继承源消息的话题关系或预览状态。
      delete msg.threadInfo;
      // 拷贝消息内容，防止修改原消息内容导致 UI 层面显示异常
      const content = cloneByJSON(item.content);
      if (content.mentionedInfo) {
        // 转发消息去掉 mentionedInfo 信息，防止接收端会话识别为@信息
        delete content.mentionedInfo;
      }
      delete msg.quoteInfo; // 转发消息去掉引用信息，防止接收端会话识别为引用消息
      msg.hasReactions = false; // 修改回应消息数据
      msg.reactions = [];
      msg.content = content;
      msg.messageUId = '';
      // 转发消息的本地 ID 由 SDK 重新分配，避免在同会话缓存中覆盖源消息。
      delete msg.messageId;
      delete msg.taskId;
      delete msg.initialTaskId;
      delete msg.localMediaUrl;
      msg.transactionId = this._createTransactionId();
      msg.conversationType = conversationType;
      msg.targetId = targetId;
      msg.channelId = channelId || '';
      msg.sentStatus = SentStatus.SENDING;
      msg.messageDirection = 1;
      msg.sentTime = sentTime;
      msg.senderUserId = this.ctx.userId;
      // 清除已读状态信息，防止原消息的已读状态被带到转发消息
      if (msg.readReceiptInfo) {
        delete msg.readReceiptInfo;
      }
      if (msg.kitReadReceiptInfo) {
        msg.kitReadReceiptInfo = undefined;
      }
      const sendData = this._emitBeforeSendMessage(conversation, new BaseMessage<any>(msg.messageType, msg.content, msg.isPersited, msg.isCounted));
      msg.content = sendData.message.content;
      msg.isPersited = sendData.message.isPersited;
      msg.isCounted = sendData.message.isCounted;
      messageOptionsMap.set(msg.transactionId, sendData.options);
      return msg;
    });

    const cache = this._getOrCreateCache(conversation, sentTime + 1, false, true);
    // 向后插入缓存队列
    this._push2Cache(cache, ...msgs);

    // 通知 UI 层更新消息列表
    this.ctx.dispatch(new RCKitEvent(InnerEvent.INSERT_NEW_MESSAGES, msgs));

    // 推送到消息发送队列
    const session = this._getUserCacheSession();
    msgs.forEach((msg) => this._push2SendQueue(conversation, msg, messageOptionsMap.get(msg.transactionId), session));
  }

  /**
   * 发送合并转发消息
   * @param conversation
   * @param messages
   */
  public async sendCombineMessage(conversation: IConversationIdentifier, messages: IRCKitCachedMessage[]): Promise<void> {
    if (messages.length === 0 || isInvalidConversation(conversation)) {
      return;
    }

    // 消息来源会话
    const { conversationType: fromConversationType, targetId: fromTargetId } = messages[0];

    const summaryList: string[] = [];
    const currentUserId = this.ctx.userId;
    const currentUsername = this.ctx.appData.getUserProfile(currentUserId)!.name;

    // 单聊合并转发，nameList 为己方与对方昵称，群聊为群组名称
    const nameList: string[] = [];

    if (fromConversationType === ConversationType.PRIVATE) {
      // 单聊场景 nameList 需要根据消息不同的 senderUserId 添加
      const selfIndex = messages.findIndex((item) => item.senderUserId === currentUserId);
      const otherIndex = messages.findIndex((item) => item.senderUserId !== currentUserId);
      if (selfIndex > -1) {
        nameList.push(currentUsername);
      }
      if (otherIndex > -1) {
        nameList.push(this.ctx.appData.getUserProfile(fromTargetId)!.name);
      }
    } else {
      nameList.push(this.ctx.appData.getGroupProfile(fromTargetId)!.name);
    }

    const msgList: ICombinedMessage[] = messages.map((message, index) => {
      // 复制消息内容，去掉 user、extra、mentionedInfo 等信息，避免修改原消息内容
      const content = cloneByJSON(message.content);
      delete content.user;
      delete content.extra;
      delete content.mentionedInfo;

      const {
        targetId, sentTime, messageType, senderUserId,
      } = message;

      // summary 信息记录
      if (index < 4) {
        const username = this.ctx.appData.getUserProfile(senderUserId)!.name;
        let desc: string = getMessageDesc(message);
        // 产品要求文件消息要带文件名
        if (messageType === MessageType.FILE) {
          const fileName = (message.content as IFileMessageContent).name;
          desc = `${desc}${fileName}`;
        }
        summaryList.push(`${username}: ${desc}`.substring(0, 1000));
      }

      return {
        targetId, timestamp: sentTime, objectName: messageType, content, fromUserId: senderUserId,
      };
    });

    const combineMsgContent: ICombineV2MessageContent = {
      summaryList,
      nameList,
      conversationType: fromConversationType,
      msgNum: msgList.length,
    };

    const jsonStr = JSON.stringify(msgList);
    if (jsonStr.length >= 120 * 1024) {
      // 发文件
      const jsonMsgKey = `${Date.now()}-${Math.floor(Math.random() * Date.now())}.json`;
      combineMsgContent.jsonMsgKey = jsonMsgKey;
      const file = new File([jsonStr], jsonMsgKey, { type: 'application/json' });
      this._startMediaTask({
        conversation: { ...conversation },
        file,
        type: MessageType.COMBINE_V2,
        options: { content: combineMsgContent, needReceipt: this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5 },
        session: this._getUserCacheSession(),
      });
    } else {
      combineMsgContent.msgList = msgList;
      this.sendMessage(conversation, new CombineV2Message(combineMsgContent));
    }
  }

  private async _push2SendQueue(
    conversation: IConversationIdentifier,
    message: IRCKitCachedMessage,
    options?: ISendMessageOptions,
    session: IRCKitUserCacheSession = this._getUserCacheSession(),
    sendContext?: IRCKitMessageSendContext,
  ) {
    if (!this._isCurrentUserCache(session)) {
      return;
    }

    const { code, data } = await this._sendQueue.push({
      conversation, message, options, transactionId: message.transactionId!, session,
    });

    if (!this._isCurrentUserCache(session)) {
      return;
    }

    if (sendContext?.parentId && !this._pendingThreadReplies.has(message.transactionId)) return;
    if (code !== ErrorCode.SUCCESS) {
      message.sentStatus = SentStatus.FAILED;
    } else {
      const oldTime = message.sentTime;
      this._updateCachedMessage(message, data!);
      if (sendContext?.parentId) message.sentStatus = SentStatus.SENT;
      if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5
        && message.conversationType === ConversationType.GROUP) {
        await this._handleReadReceiptV5(conversation, [message]);
        if (!this._isCurrentUserCache(session)) return;
      }
      if (sendContext?.deferConversationUpdate && !sendContext.threadOnly) {
        this._commitSentMessages(conversation, [message]);
      }
      this._markCachedThreadRoot(conversation, sendContext);
      if (message.sentTime !== oldTime) {
        const cached = this._getExistCache(conversation);
        if (cached) {
          // 不使用全量排序，而是将消息从原位置移除并插入到正确的位置
          const index = cached.histories.findIndex((item) => item.transactionId === message.transactionId);
          if (index !== -1) {
            cached.histories.splice(index, 1);
            const insertIndex = findLastIndex(cached.histories, (item) => item.sentTime <= message.sentTime);
            cached.histories.splice(insertIndex + 1, 0, message);
          }
        }
      }
    }

    if (!sendContext?.deferConversationUpdate || (code === ErrorCode.SUCCESS && !sendContext.threadOnly)) {
      this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [message]));
    }
    this._dispatchThreadMessageChange(message, sendContext);
  }

  removeCachedMessages(conversation: IConversationIdentifier): void {
    const conversationKey = trans2ConversationKey(conversation);
    this._mediaTasks.forEach((record, taskId) => {
      if (!isSameConversation(record.conversation, conversation)) return;
      if (record.message) this._pendingThreadReplies.delete(record.message.transactionId);
      if (!record.task.cancel()) this._mediaTasks.delete(taskId);
    });
    const messages = this._getCachedMessages(conversation);
    messages.forEach((message) => this._releaseLocalMediaUrl(message));
    this._localMediaUrls.forEach((media, transactionId) => {
      if (media.conversationKey !== conversationKey) return;
      this._localMediaUrls.delete(transactionId);
      URL.revokeObjectURL(media.url);
    });
    messages.forEach((message) => {
      this._insertedMessageIds.delete(message.transactionId);
      const key = this._messageKey(conversation, message.messageUId);
      this._editAttempts.delete(key);
      this._quoteRounds.delete(key);
      delete message.editDraft;
      delete message.editStatus;
    });
    const cached = this.ctx.conversation.getCachedConversationByKey(trans2ConversationKey(conversation));
    if (cached) delete cached.updatingMessageUId;
    this._histories.delete(trans2ConversationKey(conversation));
    this._detachedMessages.delete(trans2ConversationKey(conversation));
  }

  /**
   * 取消消息上传与发送，同时删除本地消息缓存
   * @param message
   */
  cancelMessageSent(message: IRCKitCachedMessage): void {
    if (message.taskId) {
      this._getMediaRecord(message.taskId)?.task.cancel();
      return;
    }
    const {
      transactionId, conversationType, targetId, channelId,
    } = message;
    const conversation = { conversationType, targetId, channelId };
    const reply = this._pendingThreadReplies.get(transactionId);
    if (reply?.sentStatus === SentStatus.SENDING && trans2ConversationKey(reply) === trans2ConversationKey(conversation)) {
      this._pendingThreadReplies.delete(transactionId);
      this._releaseLocalMediaUrl(reply);
      this._sendQueue.remove(transactionId);
      this.ctx.dispatch(new RCKitEvent(RCKitEvents.MESSAGES_DELETED, [{ target: reply }]));
      return;
    }
    const cached = this._getExistCache(conversation);
    if (!cached) {
      return;
    }

    const index = cached.histories.findIndex((item) => item.transactionId === transactionId);
    const cachedMessage = cached.histories[index];
    if (
      !cachedMessage // 缓存消息不存在
      || cachedMessage.sentStatus !== SentStatus.SENDING // 消息已发送成功或发送失败，不做处理
      || typeof cachedMessage.transactionId !== 'number' // 无 transactionId，不做处理
    ) {
      return;
    }

    // 删除本地缓存
    cached.histories.splice(index, 1);
    this._releaseLocalMediaUrl(cachedMessage);
    // 通知 UI 删除消息
    this.ctx.dispatch(new RCKitEvent(RCKitEvents.MESSAGES_DELETED, [{ target: message }]));

    this._sendQueue.remove(transactionId);
  }

  /**
   * 重发发送失败的消息
   * @param message
   * @param threadRequestId 发起重试的话题详情请求 ID
   */
  async resendMessage(message: IRCKitCachedMessage, threadRequestId?: number): Promise<void> {
    const session = this._getUserCacheSession();
    const {
      transactionId, conversationType, targetId, channelId,
    } = message;
    if (!Number.isFinite(transactionId) || this._pendingThreadReplies.has(transactionId)) return;
    const conversation = { conversationType, targetId, channelId };
    const cached = this._getExistCache(conversation)?.histories.find((item) => item.transactionId === transactionId);
    const activeThread = openedThread.value;
    if (threadRequestId === undefined && activeThread && activeThread.rootMessageUId === message.threadInfo?.parentId
      && trans2ConversationKey(activeThread.conversation) === trans2ConversationKey(conversation)) {
      threadRequestId = activeThread.requestId;
    }
    if (message.taskId) {
      const record = this._getMediaRecord(message.taskId);
      if (record?.message?.sentStatus === SentStatus.FAILED) {
        const { messageId } = record.message;
        this._startMediaTask({
          ...record,
          options: { ...record.options, messageId: messageId && messageId > 0 ? messageId : undefined },
          sendContext: record.sendContext && { ...record.sendContext, threadRequestId },
        });
      }
      return;
    }
    const canRetryFromThread = threadRequestId !== undefined && !!message.threadInfo?.parentId;
    const cachedMessage = cached ?? (canRetryFromThread ? message : undefined);
    if (cachedMessage?.sentStatus !== SentStatus.FAILED) return;

    const { parentId, hideInConversation } = cachedMessage.threadInfo ?? {};
    const sendContext: IRCKitMessageSendContext | undefined = parentId
      ? {
        parentId,
        hideInConversation,
        threadRequestId,
        deferConversationUpdate: true,
        threadOnly: hideInConversation === true,
      }
      : undefined;
    const threadOptions: ISendMessageOptions | undefined = parentId
      ? {
        parentId,
        hideInConversation,
        messageId: cachedMessage.messageId || undefined,
      }
      : undefined;

    // 更新消息状态
    cachedMessage.sentStatus = SentStatus.SENDING;
    if (sendContext) this._dispatchThreadMessageChange(cachedMessage, sendContext);

    const sendData = this._emitBeforeSendMessage(
      conversation,
      new BaseMessage<any>(cachedMessage.messageType, cachedMessage.content, cachedMessage.isPersited, cachedMessage.isCounted),
      threadOptions && { ...threadOptions },
    );
    cachedMessage.content = sendData.message.content;
    cachedMessage.isPersited = sendData.message.isPersited;
    cachedMessage.isCounted = sendData.message.isCounted;

    // 推入发送队列
    const { messageId } = cachedMessage;
    const options = { ...sendData.options, ...threadOptions, messageId: messageId && messageId > 0 ? messageId : undefined };
    await this._push2SendQueue(conversation, cachedMessage, options, session, sendContext);
  }

  /**
   * 发送回执
   * @param conversation
   * @param list
   * @param isStart 是否要传 startMsgId（web平台在线收消息适用）
   * @returns
   */
  async sendReadReceiptMessage(conversation: IConversationIdentifier, list: IRCKitCachedMessage[]): Promise<void> {
    if (this.ctx.readReceiptVersion === GroupReadReceiptVersion.V5) {
      this._sendReadReceiptMessageV5(conversation, list);
    }
  }

  /** 为 UI 自己持有的消息列表补充 V5 回执汇总，不将消息插入会话历史缓存。 */
  async checkAndFillReadReceiptInfoV5(
    conversation: IConversationIdentifier,
    messages: IRCKitCachedMessage[],
  ): Promise<IRCKitCachedMessage[]> {
    if (this.ctx.readReceiptVersion !== GroupReadReceiptVersion.V5
      || conversation.conversationType !== ConversationType.GROUP) return messages;
    return this._handleReadReceiptV5(conversation, messages);
  }

  /**
   * 获取会话最后一条消息
   * @param conversation
   */
  getConversationLatestMessage(conversation: IConversationIdentifier): IRCKitCachedMessage | null {
    const cached = this._getExistCache(conversation);
    if (!cached) {
      return null;
    }
    const { length } = cached.histories;
    return cached.histories[length - 1];
  }

  /**
   * 获取消息已读未读用户列表（V5分页）
   * @param conversation 会话信息
   * @param messageUId 消息UId
   * @param option 分页选项
   */
  async getMessagesReadReceiptUsersByPageV5(
    conversation: IConversationIdentifier,
    messageUId: string,
    option: { pageToken?: string; count?: number; type?: 'read' | 'unread' },
  ): Promise<RCResult<any>> {
    // 该接口仅针对 v5，非 v5 版本直接返回，不请求接口
    if (this.ctx.readReceiptVersion !== GroupReadReceiptVersion.V5) {
      return { code: ErrorCode.SUCCESS, data: null } as RCResult<any>;
    }
    try {
      // readStatus: 0 表示获取已读列表，1 表示获取未读列表
      // type: 'read' -> readStatus: 0 (获取已读列表)
      // type: 'unread' -> readStatus: 1 (获取未读列表)
      const readStatus: 0 | 1 = option.type === 'read' ? 0 : 1;
      const receiptOption: ReadReceiptUsersOption = {
        pageToken: option.pageToken,
        pageCount: option.count || 20,
        readStatus,
        order: 0, // 按读取时间降序查询
      };
      const result = await getMessagesReadReceiptUsersByPageV5(conversation, messageUId, receiptOption);
      return result;
    } catch (e) {
      this.logger.warn(LogTag.L_GET_READ_RECEIPT_INFO_V5_E, `getMessagesReadReceiptUsersByPageV5 error: ${e}`);
      return { code: ErrorCode.SUCCESS, data: null } as RCResult<any>;
    }
  }

  /**
   * 检查并填充消息的 quoteInfo 数据，并在更新后派发事件通知 UI 层更新
   * @param conversation
   * @param messages
   */
  private _requestMessageInfoResults(
    conversation: IConversationIdentifier,
    messageUIds: string[],
  ): Promise<Array<IMessageResult | undefined>> {
    const session = this._getUserCacheSession();
    const uniqueUIds = [...new Set(messageUIds)];
    const missingUIds = uniqueUIds.filter((messageUId) => (
      !this._messageInfoRequests.has(this._messageKey(conversation, messageUId))
    ));

    for (let index = 0; index < missingUIds.length; index += 20) {
      const batch = missingUIds.slice(index, index + 20);
      const request = Promise.resolve()
        .then(() => (this._isCurrentUserCache(session)
          ? getMessagesByUIds({ conversationIdentifier: conversation, messageUIds: batch })
          : undefined))
        .then((result) => (result?.isOk ? result.data || [] : []), () => []);
      batch.forEach((messageUId) => {
        const key = this._messageKey(conversation, messageUId);
        let targetRequest: Promise<IMessageResult | undefined>;
        targetRequest = request.then((results) => results.find((item) => item.messageUId === messageUId))
          .finally(() => {
            if (this._messageInfoRequests.get(key) === targetRequest) this._messageInfoRequests.delete(key);
          });
        this._messageInfoRequests.set(key, targetRequest);
      });
    }

    return Promise.all(uniqueUIds.map((messageUId) => (
      this._messageInfoRequests.get(this._messageKey(conversation, messageUId))!
    )));
  }

  private _applyV2QuoteResult(
    message: IRCKitCachedMessage,
    result: IMessageResult | undefined,
  ): boolean {
    const { quoteInfo } = message;
    if (!quoteInfo) return false;
    if (result?.code === ErrorCode.RC_DB_DATA_NOT_FOUND) {
      this._setQuoteUnavailable(message, RCKitQuoteMessageStatus.DELETED);
      return true;
    }
    const snapshot = result?.code === ErrorCode.SUCCESS ? result.message : undefined;
    if (snapshot && this._isRecallMessage(snapshot)) {
      this._setQuoteUnavailable(message, RCKitQuoteMessageStatus.RECALLED);
      return true;
    }
    if (!snapshot || snapshot.messageUId !== quoteInfo.messageUId || typeof snapshot.messageType !== 'string'
      || !snapshot.content || typeof snapshot.content !== 'object' || Array.isArray(snapshot.content)
      || ((snapshot.messageType === MessageType.TEXT || snapshot.messageType === MessageType.REFERENCE)
        && typeof snapshot.content.content !== 'string')) {
      if (quoteInfo.quoteMessage || ![RCKitQuoteMessageStatus.LOADING, RCKitQuoteMessageStatus.LOAD_ERROR].includes(quoteInfo.status)) {
        return false;
      }
      quoteInfo.status = RCKitQuoteMessageStatus.LOAD_ERROR;
      return true;
    }
    return this._updateQuoteSnapshot(quoteInfo, snapshot);
  }

  /** 回填话题详情持有的引用快照，查询目标为实际被引用的消息。 */
  async checkAndFillThreadQuoteInfo(
    conversation: IConversationIdentifier,
    messages: IRCKitCachedMessage[],
  ): Promise<void> {
    const session = this._getUserCacheSession();
    const pending = messages.flatMap((message) => {
      const { quoteInfo } = message;
      if (message.messageType === MessageType.REFERENCE || !quoteInfo?.messageUId
        || quoteInfo.status !== RCKitQuoteMessageStatus.LOADING) return [];
      const unavailable = this._unavailableMessages.get(this._messageKey(conversation, quoteInfo.messageUId));
      if (unavailable !== undefined) {
        this._setQuoteUnavailable(message, unavailable);
        return [];
      }
      return [{ message, quoteInfo }];
    });
    if (!pending.length) return;
    const results = await this._requestMessageInfoResults(conversation, pending.map(({ quoteInfo }) => quoteInfo.messageUId));
    if (!this._isCurrentUserCache(session)) return;
    const byUId = new Map(results.flatMap((result) => (result ? [[result.messageUId, result] as const] : [])));
    pending.forEach(({ message, quoteInfo }) => {
      if (message.quoteInfo !== quoteInfo || quoteInfo.status !== RCKitQuoteMessageStatus.LOADING) return;
      const unavailable = this._unavailableMessages.get(this._messageKey(conversation, quoteInfo.messageUId));
      if (unavailable !== undefined) this._setQuoteUnavailable(message, unavailable);
      else this._applyV2QuoteResult(message, byUId.get(quoteInfo.messageUId));
    });
  }

  private _checkAndFillQuoteInfo(
    conversation: IConversationIdentifier,
    messages: IRCKitCachedMessage[],
    invalidate = false,
  ): void {
    const session = this._getUserCacheSession();
    const threadPending: Array<{ message: IRCKitCachedMessage; target: string }> = [];
    const immediateThreadUpdates: IRCKitCachedMessage[] = [];
    const pending: { message: IRCKitCachedMessage, key: string, target: string,
      state: { token: object, generation: number, pending: boolean }, generation: number }[] = [];
    const updateKnownParentStatus = (
      message: IRCKitCachedMessage,
      status: RCKitQuoteMessageStatus | undefined,
    ): void => {
      const { parentMessageStatus, parentMessage } = message.threadInfo || {};
      if (parentMessageStatus === status && !parentMessage) return;
      message.threadInfo = {
        ...message.threadInfo,
        parentMessage: undefined,
        parentMessageStatus: status,
      };
      immediateThreadUpdates.push(message);
    };
    messages.forEach((item) => {
      const message = this.getCachedMessage(conversation, item.messageUId);
      if (!message) return;
      if (message.quoteInfo) {
        const unavailable = this._unavailableMessages.get(this._messageKey(conversation, message.quoteInfo.messageUId));
        if (unavailable) this._setQuoteUnavailable(message, unavailable);
        const key = this._messageKey(conversation, message.messageUId);
        const running = this._quoteRounds.get(key);
        if (running) {
          if (invalidate) { running.generation += 1; running.pending = true; }
        } else {
          const state = { token: {}, generation: 0, pending: false };
          this._quoteRounds.set(key, state);
          pending.push({
            message, key, state, generation: 0, target: message.quoteInfo.messageUId,
          });
        }
      }
      const parentId = message.threadInfo?.parentId;
      const unavailableParent = parentId
        ? this._unavailableMessages.get(this._messageKey(conversation, parentId))
        : undefined;
      const sdkParentStatus = message.threadInfo?.parentStatus;
      if (parentId && unavailableParent !== undefined) {
        updateKnownParentStatus(message, unavailableParent);
      } else if (parentId && sdkParentStatus === ThreadParentMessageStatus.NORMAL
        && [RCKitQuoteMessageStatus.DELETED, RCKitQuoteMessageStatus.RECALLED]
          .includes(message.threadInfo?.parentMessageStatus as RCKitQuoteMessageStatus)) {
        updateKnownParentStatus(message, undefined);
      } else if (parentId && sdkParentStatus === ThreadParentMessageStatus.RECALLED) {
        updateKnownParentStatus(message, RCKitQuoteMessageStatus.RECALLED);
      } else if (parentId && sdkParentStatus === ThreadParentMessageStatus.DELETED) {
        updateKnownParentStatus(message, RCKitQuoteMessageStatus.DELETED);
      }
      if (parentId && ![
        RCKitQuoteMessageStatus.LOADED,
        RCKitQuoteMessageStatus.DELETED,
        RCKitQuoteMessageStatus.RECALLED,
      ].includes(message.threadInfo?.parentMessageStatus as RCKitQuoteMessageStatus)) {
        message.threadInfo = { ...message.threadInfo, parentMessageStatus: RCKitQuoteMessageStatus.LOADING };
        threadPending.push({ message, target: parentId });
      }
    });
    if (immediateThreadUpdates.length) this._emitMessageState([...new Set(immediateThreadUpdates)]);
    if (pending.length === 0 && threadPending.length === 0) return;
    const isCurrent = (entry: typeof pending[number]) => this._isCurrentUserCache(session)
      && this._quoteRounds.get(entry.key) === entry.state
      && entry.state.generation === entry.generation
      && this.getCachedMessage(conversation, entry.message.messageUId) === entry.message
      && entry.message.quoteInfo?.messageUId === entry.target;
    const finish = (batch: typeof pending) => {
      const again: IRCKitCachedMessage[] = [];
      batch.forEach((entry) => {
        if (this._quoteRounds.get(entry.key) !== entry.state) return;
        this._quoteRounds.delete(entry.key);
        if (entry.state.pending && this._isCurrentUserCache(session)) again.push(entry.message);
      });
      if (again.length) this._checkAndFillQuoteInfo(conversation, again);
    };
    const apply = (batch: typeof pending, results: Array<IMessageResult | undefined>, v1: boolean) => {
      const changed: IRCKitCachedMessage[] = [];
      batch.forEach((entry) => {
        if (!isCurrent(entry)) return;
        const { message, target } = entry;
        const unavailable = this._unavailableMessages.get(this._messageKey(conversation, target));
        if (unavailable) {
          this._setQuoteUnavailable(message, unavailable);
          changed.push(message);
          return;
        }
        const result = Array.isArray(results) ? results.find((item) => item?.messageUId === (v1 ? message.messageUId : target)) : undefined;
        if (!v1) {
          if (this._applyV2QuoteResult(message, result)) changed.push(message);
          return;
        }
        if (result?.code === ErrorCode.SUCCESS && result.message) {
          const content = result.message.content as IReferenceMessageContent;
          if (!content || content.referMsgUid !== target || typeof content.referMsgStatus !== 'number'
            || ![ReferenceMessageStatus.DEFAULT, ReferenceMessageStatus.MODIFIED,
              ReferenceMessageStatus.DELETE, ReferenceMessageStatus.RECALLED].includes(content.referMsgStatus)) return;
          if ([ReferenceMessageStatus.DEFAULT, ReferenceMessageStatus.MODIFIED].includes(content.referMsgStatus)
            && (!content.referMsg || typeof content.referMsg !== 'object' || Array.isArray(content.referMsg)
              || ((message.content.objName === MessageType.TEXT || message.content.objName === MessageType.REFERENCE)
                && typeof content.referMsg.content !== 'string'))) return;
          message.content = { ...message.content, referMsg: content.referMsg, referMsgStatus: content.referMsgStatus };
          message.quoteInfo = createRCKitQuoteInfoByReferenceMessageContent(
            message.content,
            message,
            message.quoteInfo!.quoteMessage?.messageDirection || MessageDirection.RECEIVE,
          );
          changed.push(message);
        } else if (result?.code === ErrorCode.RC_DB_DATA_NOT_FOUND) {
          this._setQuoteUnavailable(message, RCKitQuoteMessageStatus.DELETED);
          changed.push(message);
        }
      });
      return changed;
    };
    const v1 = pending.filter((entry) => entry.message.messageType === MessageType.REFERENCE);
    for (let i = 0; i < v1.length; i += 20) {
      const batch = v1.slice(i, i + 20);
      const round = createReferenceRefreshRound<IMessageResult>((results) => this._emitMessageState(apply(batch, results, true)), () => {
        this._cancelQuoteRounds.delete(round.cancel);
        finish(batch);
      });
      this._cancelQuoteRounds.add(round.cancel);
      const messageInfoMap: Record<string, string> = {};
      batch.forEach((entry) => { messageInfoMap[entry.message.messageUId] = entry.target; });
      try {
        refreshReferenceMessageWithParams({
          conversationIdentifier: conversation,
          messageUIds: batch.map((entry) => entry.message.messageUId),
          messageInfoMap,
          localMessageBlock: round.local,
          remoteMessageBlock: round.remote,
        }).then((result) => round.acknowledge(result.code === ErrorCode.SUCCESS), round.fail);
      } catch (error) { round.fail(); }
    }
    const v2 = pending.filter((entry) => entry.message.messageType !== MessageType.REFERENCE);
    const targets = [...new Set([
      ...v2.map((entry) => entry.target),
      ...threadPending.map((entry) => entry.target),
    ])];
    for (let i = 0; i < targets.length; i += 20) {
      const ids = targets.slice(i, i + 20);
      const quoteBatch = v2.filter((entry) => ids.includes(entry.target));
      const threadBatch = threadPending.filter((entry) => ids.includes(entry.target));
      const activeQuoteBatch = quoteBatch.filter(isCurrent);
      if (activeQuoteBatch.length === 0 && threadBatch.length === 0) {
        finish(quoteBatch);
        continue;
      }
      this._requestMessageInfoResults(conversation, ids)
        .then((results) => {
          const changed = apply(activeQuoteBatch, results, false);
          threadBatch.forEach(({ message, target }) => {
            if (!this._isCurrentUserCache(session)
              || this.getCachedMessage(conversation, message.messageUId) !== message
              || message.threadInfo?.parentId !== target) return;
            const result = results.find((item) => item?.messageUId === target);
            if (result?.code === ErrorCode.SUCCESS && result.message
              && result.message.messageUId === target && typeof result.message.messageType === 'string'
              && result.message.content && typeof result.message.content === 'object'
              && !Array.isArray(result.message.content)) {
              if (this._isRecallMessage(result.message)) {
                message.threadInfo = {
                  ...message.threadInfo,
                  parentMessage: undefined,
                  parentMessageStatus: RCKitQuoteMessageStatus.RECALLED,
                };
              } else {
                message.threadInfo = {
                  ...message.threadInfo,
                  parentMessage: result.message,
                  parentMessageStatus: RCKitQuoteMessageStatus.LOADED,
                };
              }
            } else if (result?.code === ErrorCode.RC_DB_DATA_NOT_FOUND) {
              message.threadInfo = {
                ...message.threadInfo,
                parentMessage: undefined,
                parentMessageStatus: RCKitQuoteMessageStatus.DELETED,
              };
            } else {
              message.threadInfo = {
                ...message.threadInfo,
                parentMessage: undefined,
                parentMessageStatus: RCKitQuoteMessageStatus.LOAD_ERROR,
              };
            }
            changed.push(message);
          });
          this._emitMessageState([...new Set(changed)]);
        })
        .finally(() => finish(quoteBatch));
    }
  }

  checkAndFillReactions(
    conversation: IConversationIdentifier,
    messages: IRCKitCachedMessage[],
  ): void {
    if (!this.ctx.isMessageReactionEnabled) {
      // 功能未开，不处理
      return;
    }
    const validMessages = new Map<string, IRCKitCachedMessage>();
    messages.forEach((msg) => {
      const { hasReactions, reactions } = msg;
      if (!msg.messageUId || !hasReactions || reactions.length > 0) {
        // 消息无回应信息，无需请求
        // 消息已经填充过回应信息，基于后续事件更新即可，无需再次请求
        return;
      }
      validMessages.set(this._messageKey(conversation, msg.messageUId), msg);
    });
    const entries = [...validMessages.entries()].filter(([key]) => (
      !this._messageReactionSummaryRequests.has(key)
      && !this._messageReactionSummaryRequestTokens.has(key)
    ));
    if (entries.length === 0) return;

    const keys = entries.map(([key]) => key);
    const requestTokens = new Map(keys.map((key) => [key, {}] as const));
    requestTokens.forEach((token, key) => this._messageReactionSummaryRequestTokens.set(key, token));
    const request = this._batchGetMessageReactionsSummay(
      conversation,
      entries.map(([, message]) => message),
      requestTokens,
    );
    keys.forEach((key) => this._messageReactionSummaryRequests.set(key, request));
    request.finally(() => {
      keys.forEach((key) => {
        if (this._messageReactionSummaryRequests.get(key) === request) {
          this._messageReactionSummaryRequests.delete(key);
        }
        if (this._messageReactionSummaryRequestTokens.get(key) === requestTokens.get(key)) {
          this._messageReactionSummaryRequestTokens.delete(key);
        }
      });
    });
  }

  applyThreadMessageReactionChanges(
    reactions: IMessageReactionEventData[],
    messages: IRCKitCachedMessage[],
  ): void {
    this._onMessageReactionChanged({ reactions }, messages);
  }

  private _threadReplyCountKey(conversation: IConversationIdentifier, messageUId: string): string {
    return `${trans2ConversationKey(conversation)}:${messageUId}`;
  }

  checkAndFillThreadReplyCounts(
    conversation: IConversationIdentifier,
    messages: IRCKitCachedMessage[],
  ): void {
    if (!this.ctx.store.getCommandSwitch(RCKitCommand.THREAD_MESSAGE_ENABLED)) return;
    const roots = messages.filter((message) => (
      message.threadInfo?.isParent === true
      && !!message.messageUId
      && (message.threadInfo.replyCount === undefined || message.threadInfo.replyCountStale === true)
    ));
    const groups = new Map<string, IRCKitCachedMessage>();
    roots.forEach((message) => {
      groups.set(this._threadReplyCountKey(conversation, message.messageUId), message);
    });
    const entries = [...groups.entries()].filter(([key]) => (
      !this._threadReplyCountTimers.has(key) && !this._threadReplyCountRequests.has(key)
    ));
    const session = this._getUserCacheSession();
    for (let index = 0; index < entries.length; index += 20) {
      const batch = entries.slice(index, index + 20);
      const keys = batch.map(([key]) => key);
      let request: Promise<void>;
      request = (async () => {
        const result = await batchGetThreadMessageCounts(
          conversation,
          batch.map(([, message]) => message.messageUId),
        );
        if (!this._isCurrentUserCache(session)) return;
        if (!result.isOk) return;
        const counts = new Map((result.data || []).map((item) => [item.parentId, item.replyCount] as const));
        const changed = batch.filter(([key]) => this._threadReplyCountRequests.get(key) === request)
          .map(([, message]) => {
            const current = this.getCachedMessage(conversation, message.messageUId) || message;
            current.threadInfo = {
              ...current.threadInfo,
              replyCount: counts.get(message.messageUId) ?? 0,
            };
            delete current.threadInfo.replyCountStale;
            return current;
          });
        if (changed.length) this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, changed));
      })();
      keys.forEach((key) => this._threadReplyCountRequests.set(key, request));
      request.finally(() => {
        keys.forEach((key) => {
          if (this._threadReplyCountRequests.get(key) === request) this._threadReplyCountRequests.delete(key);
        });
      });
    }
  }

  private _recordThreadReply(message: IRCKitCachedMessage, conversation: IConversationIdentifier): void {
    const parentId = message.threadInfo?.parentId;
    if (!parentId) return;
    const root = this.scheduleThreadReplyCountRefresh(conversation, parentId);
    if (root) this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, [root]));
  }

  scheduleThreadReplyCountRefresh(conversation: IConversationIdentifier, parentId: string): IRCKitCachedMessage | undefined {
    const root = this.getCachedMessage(conversation, parentId);
    if (!root) return undefined;
    root.threadInfo = {
      ...root.threadInfo,
      isParent: true,
      replyCountStale: true,
    };
    if (!this.ctx.store.getCommandSwitch(RCKitCommand.THREAD_MESSAGE_ENABLED)) return root;

    const key = this._threadReplyCountKey(conversation, parentId);
    // 新变更到达后，进行中的旧请求不能再回填计数。
    this._threadReplyCountRequests.delete(key);
    clearTimeout(this._threadReplyCountTimers.get(key));
    const timer = setTimeout(() => {
      this._threadReplyCountTimers.delete(key);
      const current = this.getCachedMessage(conversation, parentId);
      if (current) this.checkAndFillThreadReplyCounts(conversation, [current]);
    }, THREAD_REPLY_COUNT_REFRESH_DELAY);
    this._threadReplyCountTimers.set(key, timer);
    return root;
  }

  /**
   * 批量获取消息的回应信息，单次最多获取 100 条
   * @param conversation
   * @param messages
   * @returns
   */
  private async _batchGetMessageReactionsSummay(
    conversation: IConversationIdentifier,
    messages: IRCKitCachedMessage[],
    requestTokens = new Map<string, object>(),
  ): Promise<void> {
    if (messages.length === 0) {
      return;
    }

    const list = messages.slice(0, 100);
    list.forEach((message) => {
      const key = this._messageKey(conversation, message.messageUId);
      if (!requestTokens.has(key)) {
        const token = {};
        requestTokens.set(key, token);
        this._messageReactionSummaryRequestTokens.set(key, token);
      }
    });

    const res = await batchGetMessageReactionSummaries({
      conversationIdentifier: conversation,
      messageUIds: list.map((item) => item.messageUId),
    });

    if (res.isOk) {
      const crtUserId = this.ctx.userId;
      const changed: IRCKitCachedMessage[] = [];
      list.forEach((item) => {
        const key = this._messageKey(conversation, item.messageUId);
        if (this._messageReactionSummaryRequestTokens.get(key) !== requestTokens.get(key)) return;
        const reactions = res.data![item.messageUId] || [];
        // 话题详情传入的可能是独立快照。更新缓存中的消息，保留已查询的父消息预览。
        const message = this.getCachedMessage(conversation, item.messageUId) || item;
        message.reactions = reactions.map((reaction) => trans2IRCKitMessageReaction(reaction, crtUserId));
        changed.push(message);
      });

      if (changed.length) this.ctx.dispatch(new RCKitEvent(InnerEvent.MESSAGE_STATE_CHANGE, changed));
    }
    list.forEach((message) => {
      const key = this._messageKey(conversation, message.messageUId);
      if (this._messageReactionSummaryRequestTokens.get(key) === requestTokens.get(key)) {
        this._messageReactionSummaryRequestTokens.delete(key);
      }
    });
    return this._batchGetMessageReactionsSummay(conversation, messages.slice(100), requestTokens);
  }

  public async updateMessageReaction(
    message: IRCKitCachedMessage,
    reactionId: string,
    isDelete: boolean,
  ): Promise<void> {
    if (message.sentStatus !== SentStatus.SENT) {
      // 未发送成功的消息不允许添加或删除回应
      return;
    }

    const conversationIdentifier: IConversationIdentifier = {
      conversationType: message.conversationType,
      targetId: message.targetId,
      channelId: message.channelId,
    };
    const { messageUId } = message;
    const param: IUpdateMessageReactionParam = {
      conversationIdentifier,
      messageUId,
      reactionId,
    };
    const { code, isOk } = await (isDelete ? removeMessageReaction(param) : addMessageReaction(param));
    if (!isOk) {
      // 产品定义：只有添加回应时超出上限做单独提示，其他统一提示回应失败
      const key: keyof IRCKitLanguageEntries = !isDelete && (code === 26323 || code === 26324)
        ? 'alert.reaction.limit.reached'
        : 'alert.reaction.failed';
      this.ctx.alert(key);
      return;
    }

    // 根据本地数据创造一个 evt 数据，更新消息列表
    const reaction: IRCKitMessageReaction | undefined = message.reactions.find((item) => item.reactionId === reactionId);
    const totalCount = Math.max((reaction?.totalCount || 0) + (isDelete ? -1 : 1), 0);
    const data: IMessageReactionEventData = {
      messageUId,
      reactionId,
      operationType: isDelete ? MessageReactionOperationType.REMOVED : MessageReactionOperationType.ADDED,
      conversationIdentifier,
      totalCount,
      users: [{ userId: this.ctx.userId, reactionTime: Date.now() }],
    };
    this._onMessageReactionChanged({ reactions: [data] }, [message]);
  }
}
