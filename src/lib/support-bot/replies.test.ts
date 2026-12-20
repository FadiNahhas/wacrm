import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CHAPTERS, type ChapterId } from './chapters'
import { buildReply, REPLY_IDS } from './replies'

const now = new Date('2026-12-20T10:00:00Z')
const chapter = Object.keys(CHAPTERS)[0] as ChapterId

describe('CHAPTERS', () => {
  it('lists every history chapter of grades 7 to 9 and nothing else', () => {
    const grades = Object.values(CHAPTERS).map((entry) => entry.grade)
    const count = (grade: string) => grades.filter((value) => value === grade).length
    expect([count('السابع'), count('الثامن'), count('التاسع')]).toEqual([6, 4, 11])
  })

  it('names chapters without a number, because grade 9 repeats numbers', () => {
    for (const { title } of Object.values(CHAPTERS)) {
      expect(title).toBe(title.trim())
      expect(title).not.toMatch(/الفصل|الفصلُ|^[:\-–]/)
    }
  })
})

describe('buildReply', () => {
  it.each(REPLY_IDS)('%s is complete and fits WhatsApp limits', (id) => {
    const reply = buildReply(id, { chapter, now })
    expect(reply.text.length).toBeGreaterThan(10)
    expect(reply.text).not.toMatch(/[{}]|undefined/)
    if (reply.image) {
      expect(reply.text.length).toBeLessThanOrEqual(1024)
      expect(existsSync(`public/support/${reply.image}.png`)).toBe(true)
    }
    for (const button of reply.buttons ?? []) expect(button.title.length).toBeLessThanOrEqual(20)
  })

  it.each(REPLY_IDS)('%s is easy to read on a phone', (id) => {
    for (const line of buildReply(id, { chapter, now }).text.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(150)
      expect(line).toBe(line.trim())
      // A link inside an Arabic sentence jumbles the line.
      if (line.includes('http')) expect(line).toMatch(/^https:\/\/\S+$/)
      // WhatsApp shows a lone * as a star.
      expect(line.split('*').length % 2).toBe(1)
    }
  })

  it('names the chapter and grade for an exam topic, and needs one', () => {
    const { text, image } = buildReply('exam_topic', { chapter: 'g8-french-revolution', now })
    expect(text).toContain('*«الثّورة الفرنسيّة وإمبراطوريّة نابليون»* من كتاب الصف الثامن')
    expect(image).toBe('review')
    expect(() => buildReply('exam_topic', { now })).toThrow()
  })

  it('refuses a PDF with the owner’s reason and no picture', () => {
    const reply = buildReply('pdf_refusal', { now })
    expect(reply.text).toContain('حفاظًا على حقوق النشر وحمايةً للمحتوى')
    expect(reply.image).toBeUndefined()
  })

  it('offers three choices with the greeting', () => {
    expect(buildReply('greeting', { now }).buttons).toEqual([
      { id: 'sup_activate', title: 'تفعيل الكتاب' },
      { id: 'sup_summaries', title: 'ملخّصات ومراجعة' },
      { id: 'sup_question', title: 'سؤال آخر' },
    ])
  })

  it.each([
    ['winter 08:29', '2026-12-20T06:29:00Z', true],
    ['winter 08:30', '2026-12-20T06:30:00Z', false],
    ['winter 17:59', '2026-12-20T15:59:00Z', false],
    ['winter 18:00', '2026-12-20T16:00:00Z', true],
    ['summer 08:29', '2026-07-20T05:29:00Z', true],
    ['summer 08:30', '2026-07-20T05:30:00Z', false],
    ['summer 17:59', '2026-07-20T14:59:00Z', false],
    ['summer 18:00', '2026-07-20T15:00:00Z', true],
    ['midnight', '2026-12-20T22:00:00Z', true],
  ])('tells the hours in a hand-over at %s only when closed', (_name, at, told) => {
    expect(buildReply('handover', { now: new Date(at) }).text.includes('8:30')).toBe(told)
  })
})
