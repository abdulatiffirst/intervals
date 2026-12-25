import { useSyncExternalStore } from 'react'
import { en } from './en.ts'
import { ru } from './ru.ts'

type Plural = { one: string; few?: string; other: string }
export type Key = keyof typeof en
/** Every language must translate every key; a missing one is a type error. */
export type Dictionary = { [K in Key]: (typeof en)[K] extends string ? string : Plural }
export type Language = 'en' | 'ru'

const dictionaries: Record<Language, Dictionary> = { en, ru }
const listeners = new Set<() => void>()
let language: Language = localStorage.getItem('intervals.language') === 'ru' ? 'ru' : 'en'
document.documentElement.lang = language

export const getLanguage = () => language
export function setLanguage(next: Language): void {
  if (next === language) return
  language = next
  localStorage.setItem('intervals.language', next)
  document.documentElement.lang = next
  listeners.forEach((l) => l())
}

export function t(key: Key, values: Record<string, string | number> = {}): string {
  const entry = dictionaries[language][key]
  const text = typeof entry === 'string' ? entry
    : (entry as Plural)[new Intl.PluralRules(language).select(Number(values.n)) as keyof Plural] ?? entry.other
  return text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = values[name]
    return typeof v === 'number' ? v.toLocaleString(language) : (v ?? '')
  })
}

/** Re-renders the component when the language changes. */
export function useT(): typeof t {
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, getLanguage)
  return t
}
