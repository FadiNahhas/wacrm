export type Grade = 'السابع' | 'الثامن' | 'التاسع'

/**
 * History chapters that have summaries and review exercises on the book site.
 * Grade 9 is in two parts that both number from one, so replies name a
 * chapter by title and never by number.
 */
export const CHAPTERS = {
  'g7-caliphates': { grade: 'السابع', title: 'الخلافة الامويَة، العبَّاسيَّة، والأندلسيَّة' },
  'g7-middle-ages': { grade: 'السابع', title: 'العصور الوسطى في أوروبا' },
  'g7-crusades': { grade: 'السابع', title: 'الحروب الصليبيَة' },
  'g7-islamic-states': { grade: 'السابع', title: 'الدول الإسلامية في العصور الوسطى' },
  'g7-druze-fatimid': { grade: 'السابع', title: 'الدروز في عصر الدولة الفاطميَة' },
  'g7-jews-islamic-states': { grade: 'السابع', title: 'اليهود في الدول الإسلامية' },
  'g8-intellectual-movements': { grade: 'الثامن', title: 'الحركاتُ الفكريّة الحديثة' },
  'g8-discoveries': {
    grade: 'الثامن',
    title: 'التوسُّع الجغرافيّ في عصر النّهضة - الاكتشافات الجغرافيّة',
  },
  'g8-french-revolution': { grade: 'الثامن', title: 'الثّورة الفرنسيّة وإمبراطوريّة نابليون' },
  'g8-ottoman-rise': {
    grade: 'الثامن',
    title: 'الإمبراطوريّة العثمانيّة من طورِ النّشوء الى مرحلةِ العظمة',
  },
  'g9-industrial-revolution': { grade: 'التاسع', title: 'الثورة الصناعية' },
  'g9-spring-of-nations': { grade: 'التاسع', title: 'ربيع الشعوب' },
  'g9-colonialism': { grade: 'التاسع', title: 'الاستعمار في العصر الحديث' },
  'g9-american-revolution': { grade: 'التاسع', title: 'الثورة الأمريكيّة' },
  'g9-first-world-war': { grade: 'التاسع', title: 'الحرب العالمية الاولى 1914 – 1918' },
  'g9-ottoman-egypt': { grade: 'التاسع', title: 'مصر في العهد العثماني' },
  'g9-ottoman-reforms': { grade: 'التاسع', title: 'محاولات الإصلاح في الدولة العثمانيّة' },
  'g9-abdulhamid': { grade: 'التاسع', title: 'السلطان عبد الحميد الثاني' },
  'g9-druze-syria-lebanon': {
    grade: 'التاسع',
    title: 'الدروز في سوريا ولبنان - بين الجبل والحرية',
  },
  'g9-arab-nationalism': { grade: 'التاسع', title: 'القومية العربية' },
  'g9-postwar-middle-east': {
    grade: 'التاسع',
    title: 'الشرق الأوسط في أعقاب الحرب العالمية الأولى',
  },
} as const satisfies Record<string, { grade: Grade; title: string }>

export type ChapterId = keyof typeof CHAPTERS
