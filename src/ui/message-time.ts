import { formatTime } from '../helper';
import { $tt } from './i18n-vue';

const weekDays = [
  'time.format.sunday',
  'time.format.monday',
  'time.format.tueday',
  'time.format.wedday',
  'time.format.thurday',
  'time.format.friday',
  'time.format.satday',
] as const;

export const formatMessageTime = (time: number): string => {
  const {
    year, month, day, hour, minute, weekDay,
  } = formatTime(time);
  const now = new Date();
  const msgDate = new Date(time);

  const isToday = now.toDateString() === msgDate.toDateString();

  if (isToday) {
    return `${hour}:${minute}`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = yesterday.toDateString() === msgDate.toDateString();

  if (isYesterday) {
    return `${$tt('time.format.yesterday')} ${hour}:${minute}`;
  }

  const isThisYear = now.getFullYear() === msgDate.getFullYear();

  if (isThisYear) {
    const oneWeekAgo = new Date(now);
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
    if (msgDate > oneWeekAgo) {
      return `${$tt(weekDays[weekDay])} ${hour}:${minute}`;
    }
    return `${month}/${day} ${hour}:${minute}`;
  }

  return `${year}/${month}/${day}`;
};
