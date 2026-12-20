import { describe, expect, it } from 'vitest'
import { scrubForAi, unlabeledKeys } from './scrub'

describe('scrubForAi', () => {
  it.each([
    ['a local phone number', 'رقمي 052-123-4567 شكرا', '052'],
    ['an international phone number', 'اتصلوا +972 52 123 4567', '972'],
    ['Arabic-Indic digits', 'رقمي ٠٥٢١٢٣٤٥٦٧', '٠٥٢'],
    ['a link', 'شوفوا https://example.com/u/omar?x=1 هون', 'example'],
    ['a bare link', 'www.example.com/omar', 'omar'],
    ['an e-mail address', 'omar@example.com بدي رد', 'omar'],
    ['a labelled key', 'مفتاح التفعيل: TEST01', 'TEST01'],
    ['a labelled key with hyphens', 'مفتاح التفعيل: TE-ST-01', 'ST-01'],
    ['a labelled key without digits', 'Activation key: testab', 'testab'],
    ['a key on its own', 'TEST01', 'TEST01'],
    ['a key in a sentence', 'هذا ab12cd مش زابط', 'ab12cd'],
    ['the Arabic name line', 'عندي سؤال\nالاسم: عمر مثال\nالصف: 8', 'عمر'],
    ['the Arabic school line', 'المدرسة: مدرسة مثال\nسؤال', 'مثال'],
    ['the Arabic town line', 'سؤال\nالبلد: بلدة مثال', 'مثال'],
    ['the Hebrew lines', 'שם: עומר\nבית ספר: דוגמה\nיישוב: דוגמה', 'דוגמה'],
    ['the English lines', 'Name: Omar\nSchool: Omar High\nTown/city: Omar', 'Omar'],
  ])('removes %s', (_name, text, secret) => {
    expect(scrubForAi(text)).not.toContain(secret)
  })

  it('keeps what the choice depends on', () => {
    const text = 'بدي ملخص الحرب العالمية الاولى 1914 – 1918 للصف التاسع\nالصف: 9\nالصفة: معلّم/ة'
    expect(scrubForAi(text)).toBe(text)
  })

  it('leaves a mark where a key was, so the message still makes sense', () => {
    expect(scrubForAi('TEST01')).toBe('[مفتاح]')
    expect(scrubForAi('مفتاح التفعيل: TEST01')).toBe('مفتاح التفعيل: [مفتاح]')
  })

  it('keeps device and browser names that look like keys', () => {
    expect(scrubForAi('عندي IPHONE و SAFARI')).toBe('عندي IPHONE و SAFARI')
  })
})

describe('unlabeledKeys', () => {
  it.each([
    ['TEST01', ['TEST01']],
    [' test01 ', ['TEST01']],
    ['\u200eTEST01', ['TEST01']],
    ['TESTAB', ['TESTAB']],
    ['123456', ['123456']],
    ['هذا المفتاح test01 مش زابط', ['TEST01']],
    ['TEST01 و TEST02', ['TEST01', 'TEST02']],
    ['thanks', []],
    ['IPHONE', []],
    ['عندي 123456 سؤال', []],
    ['my iphone crashed', []],
    ['https://example.com/TEST01', []],
    ['مفتاح التفعيل: TEST01', []],
    ['بدي ملخص', []],
  ])('%s -> %j', (text, expected) => {
    expect(unlabeledKeys(text)).toEqual(expected)
  })
})
