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
    ['a key with a hyphen', 'TES-T01', 'T01'],
    ['a key with a hyphen in a sentence', 'هذا tes-t01 مش زابط', 't01'],
    ['a key written in two halves', 'TES T01', 'T01'],
    ['a key written letter by letter', 'T E S T 0 1', '0 1'],
    ['a key touching Arabic letters', 'المفتاحTEST01مش زابط', 'TEST01'],
    ['a phone number with a slash', 'رقمي 052/1234567', '052'],
    ['a phone number with an en dash', 'رقمي 052–1234567', '052'],
    ['a name line in a list', 'سؤال\n- الاسم: عمر مثال', 'عمر'],
    ['a bold name line', '*الاسم:* عمر مثال', 'عمر'],
    ['a full-name line', 'الاسم الكامل: عمر مثال', 'عمر'],
    ['a pupil-name line', 'اسم الطالب: عمر مثال', 'عمر'],
    ['a school-name line', 'اسم المدرسة: مدرسة مثال', 'مثال'],
    ['a name later in a line', 'مرحبا الاسم: عمر مثال', 'عمر'],
    ['a Hebrew full-name line', 'שם מלא: עומר', 'עומר'],
    ['an English full-name line', 'Full name: Omar', 'Omar'],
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

  it.each([
    'اسم الكتاب: تاريخ الاسلام واوروبا',
    'اسم النشاط: خارطة',
    '1914-18',
    '12-12-26',
    'page 20',
    'الحرب 1914–1918',
    '12/12/2026',
  ])('keeps %s', (text) => {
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
    ['TES-T01', ['TEST01']],
    ['TE-ST-01', ['TEST01']],
    ['هذا tes-t01 مش زابط', ['TEST01']],
    ['TES T01', ['TEST01']],
    ['المفتاحTEST01', ['TEST01']],
    ['1914-18', []],
    ['page 20', []],
    ['my check-in', []],
    ['TEST01TEST02', []],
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
