import { maskLabeledActivationKeys } from '@/lib/automations/activation-key'

const KEY_MARK = '[مفتاح]'
const BIDI_CONTROLS = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g
const LINK = /(?:https?:\/\/|www\.)\S+/giu
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/gu
/**
 * Name, school and town lines, as the book site's contact page writes them in
 * its three languages and as people type them. Titles of books, activities
 * and apps are not personal, so they stay.
 */
const IDENTITY_LINE = new RegExp(
  String.raw`(?<!\p{L})(?:${[
    String.raw`(?:ال)?[اإ]سم(?!\s+ال(?:كتاب|نشاط|فعالية|تطبيق|موقع))(?:ي|\s+\p{L}+){0,2}`,
    'ال(?:مدرسة|بلدة?|مدينة|قرية|عنوان)',
    String.raw`שם(?!\s+ה(?:ספר|פעילות|אפליקציה))(?:\s+\p{L}+){0,2}`,
    'בית (?:ה)?ספר|יישוב|עיר|כתובת',
    String.raw`(?:(?:full|first|last|student|school)\s+)?name`,
    String.raw`school|town\/city|town|city|address`,
  ].join('|')})[ \t*_~]*[:：].*$`,
  'gimu',
)
/** Nine digits or more, so dates and year ranges such as 1914 – 1918 stay. */
const PHONE = /\+?[\d٠-٩۰-۹](?:[\s().\-–/]{0,2}[\d٠-٩۰-۹]){8,}/gu
/** Six letters or digits, perhaps with hyphens. Arabic may touch it. */
const WORD = /(?<![\p{Script=Latin}\p{N}-])[a-z0-9](?:-?[a-z0-9]){5}(?![\p{Script=Latin}\p{N}-])/giu
/** A line that is only a key in two halves ("TES T01") or spelled out ("T E S T 0 1"). */
const SPACED_LINE = /^[ \t]*(?:[A-Za-z0-9]{3} [A-Za-z0-9]{3}|[A-Z0-9](?: ?[A-Z0-9]){5})[ \t]*$/gmu
const NOT_KEYS = new Set(['IPHONE', 'SAFARI', 'CHROME', 'GOOGLE', 'LAPTOP', 'TABLET'])

const hasDigit = (word: string) => /\d/.test(word)
const hasLetter = (word: string) => /[a-z]/i.test(word)

/** Everything but keys and personal details the choice never depends on. */
function withoutDetails(text: string): string {
  return text
    .replace(BIDI_CONTROLS, '')
    .replace(LINK, '[رابط]')
    .replace(EMAIL, '[بريد]')
    .replace(IDENTITY_LINE, '')
    .replace(PHONE, '[رقم]')
}

const closeUp = (text: string) =>
  text.replace(SPACED_LINE, (line) =>
    hasDigit(line) && hasLetter(line) ? line.replace(/[ \t]/g, '') : line,
  )

/** Could be a key: not a device name, a year range or an ordinary word. */
const likeKey = (word: string) =>
  !NOT_KEYS.has(word.toUpperCase()) &&
  (hasDigit(word) || word === word.toUpperCase()) &&
  (hasLetter(word) || !word.includes('-'))

/**
 * The customer's text as the outside AI service may see it: no phone
 * numbers, addresses, links, activation keys, or name, school and town lines.
 */
export function scrubForAi(text: string): string {
  return maskLabeledActivationKeys(closeUp(withoutDetails(text)), KEY_MARK)
    .replace(WORD, (word) => (likeKey(word) ? KEY_MARK : word))
    .trim()
}

/**
 * Activation keys sent without the "activation key" label, in the form the
 * key system uses: a whole message that looks like one, or a word mixing
 * letters and digits in a sentence.
 */
export function unlabeledKeys(text: string): string[] {
  const rest = closeUp(maskLabeledActivationKeys(withoutDetails(text), '')).trim()
  const words = [...rest.matchAll(WORD)].map(([word]) => word)
  const alone = words.length === 1 && words[0] === rest
  const keys = words.filter((word) => likeKey(word) && (alone || (hasDigit(word) && hasLetter(word))))
  return [...new Set(keys.map((word) => word.replace(/-/g, '').toUpperCase()))]
}
