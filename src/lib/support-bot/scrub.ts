import { maskLabeledActivationKeys } from '@/lib/automations/activation-key'

const KEY_MARK = '[مفتاح]'
const BIDI_CONTROLS = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g
const LINK = /(?:https?:\/\/|www\.)\S+/giu
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/gu
/** The lines the book site's contact page adds, in its three languages. */
const IDENTITY_LINE =
  /^[ \t]*(?:الاسم|المدرسة|البلدة?|שם|בית ספר|יישוב|name|school|town\/city|city)[ \t]*[:：].*$/gimu
/** Nine digits or more, so year ranges such as 1914 – 1918 stay. */
const PHONE = /\+?[\d٠-٩۰-۹](?:[\s().-]{0,2}[\d٠-٩۰-۹]){8,}/gu
const WORD = /(?<![\p{L}\p{N}-])[a-z0-9]{6}(?![\p{L}\p{N}-])/giu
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

/**
 * The customer's text as the outside AI service may see it: no phone
 * numbers, addresses, links, activation keys, or name, school and town lines.
 */
export function scrubForAi(text: string): string {
  return maskLabeledActivationKeys(withoutDetails(text), KEY_MARK)
    .replace(WORD, (word) =>
      !NOT_KEYS.has(word.toUpperCase()) && (hasDigit(word) || word === word.toUpperCase())
        ? KEY_MARK
        : word,
    )
    .trim()
}

/**
 * Activation keys sent without the "activation key" label: a whole message
 * that looks like one, or a word mixing letters and digits in a sentence.
 */
export function unlabeledKeys(text: string): string[] {
  const rest = maskLabeledActivationKeys(withoutDetails(text), '').trim()
  const words = [...rest.matchAll(WORD)].map(([word]) => word)
  const alone = words.length === 1 && words[0] === rest
  const keys = words.filter(
    (word) =>
      !NOT_KEYS.has(word.toUpperCase()) &&
      (alone ? hasDigit(word) || word === word.toUpperCase() : hasDigit(word) && hasLetter(word)),
  )
  return [...new Set(keys.map((word) => word.toUpperCase()))]
}
