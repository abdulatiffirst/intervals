/** What a topic's Google event should look like. Used to write it and to tell whether it is up to date. */
import { createHash } from 'node:crypto'
import type { Settings } from '../../shared/types.ts'

const TEXT = {
  en: {
    category: 'Category', importance: 'Importance', review: 'Review', topic: 'Topic',
    help: 'Move this event to reschedule the review. Deleting it moves the review to another day.',
    calendar: 'Review schedule from Intervals. Move an event to reschedule its review.',
  },
  ru: {
    category: 'Категория', importance: 'Важность', review: 'Повторить', topic: 'Тема',
    help: 'Перенесите событие, чтобы перенести повторение. Если удалить событие, повторение встанет на другой день.',
    calendar: 'Расписание повторений из Intervals. Перенесите событие, чтобы перенести повторение.',
  },
} satisfies Record<Settings['language'], Record<string, string>>
export const calendarDescription = (language: Settings['language']) => TEXT[language].calendar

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

export function desiredEvent(t: EventSource, appUrl: string, language: Settings['language']): DesiredEvent {
  const text = TEXT[language]
  const lines = [
    t.categoryName ? `${text.category}: ${t.categoryName}` : null,
    `${text.importance}: ${t.importance}/5`,
    `${text.review}: ${appUrl}/review/${t.id}`,
    `${text.topic}: ${appUrl}/topics/${t.id}`,
    '',
    text.help,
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
