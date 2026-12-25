import type { Topic } from './types.ts'
import { localDay } from './time.ts'

export type TopicStatus = 'overdue' | 'today' | 'upcoming' | 'archived'

export function topicStatus(topic: Pick<Topic, 'archivedAt' | 'schedule'>, now: Date, timezone: string): TopicStatus {
  if (topic.archivedAt) return 'archived'
  const day = localDay(new Date(topic.schedule.nextReviewAt), timezone)
  const today = localDay(now, timezone)
  return day < today ? 'overdue' : day === today ? 'today' : 'upcoming'
}
