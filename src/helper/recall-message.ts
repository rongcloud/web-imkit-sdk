import { MessageType } from '@rongcloud/imlib-next';
import type {
  IAReceivedMessage, IRecallCommandMessageContent, IRecallNotificationMessageContent,
} from '@rongcloud/imlib-next';

export const isRecallMessage = (message?: Pick<IAReceivedMessage, 'messageType'>): boolean => (
  message?.messageType === MessageType.RECALL || message?.messageType === MessageType.RECALL_NOTIFICATION_MESSAGE
);

export const getRecallTargetUId = (message: IAReceivedMessage): string => (
  message.messageType === MessageType.RECALL
    ? (message.content as IRecallCommandMessageContent).messageUId || message.content.messageUid || message.messageUId
    : message.messageUId
);

export const getRecalledMessageSentTime = (message: IAReceivedMessage): number => {
  const originalSentTime = message.messageType === MessageType.RECALL
    ? (message.content as IRecallCommandMessageContent).sentTime
    : (message.content as IRecallNotificationMessageContent).recallTime;
  return typeof originalSentTime === 'number' && Number.isFinite(originalSentTime) && originalSentTime > 0
    ? originalSentTime
    : message.sentTime;
};
