/** What a topic's Google event should look like. Used to write it and to tell whether it is up to date. */
import { createHash } from 'node:crypto'

export interface EventSource {
  id: string
  title: string
  importance: number
  reviewDurationMinutes: number
  categoryName: string | null
  nextReviewAt: Date
}

export interface DesiredEvent {
  summary: string
  description: string
  start: Date
  end: Date
  hash: string
}

export function desiredEvent(t: EventSource, appUrl: string): DesiredEvent {
  const lines = [
    t.categoryName ? `Category: ${t.categoryName}` : null,
    `Importance: ${t.importance}/5`,
    `Review: ${appUrl}/review/${t.id}`,
    `Topic: ${appUrl}/topics/${t.id}`,
    '',
    'Move this event to reschedule the review. Deleting it moves the review to another day.',
  ].filter((l) => l !== null)
  const event = {
    summary: t.title,
    description: lines.join('\n'),
    start: t.nextReviewAt,
    end: new Date(t.nextReviewAt.getTime() + t.reviewDurationMinutes * 60_000),
  }
  const hash = createHash('sha256').update(JSON.stringify(event)).digest('hex')
  return { ...event, hash }
}
