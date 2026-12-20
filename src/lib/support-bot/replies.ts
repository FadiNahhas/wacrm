import { CHAPTERS, type ChapterId } from './chapters'

/**
 * Wording approved by the owner. Change a text only together with them: the
 * bot sends these character for character.
 */
const TEXTS = {
  summaries:
    'أهلًا بكم 🌷 من «مكتبتي»، اختاروا الكتاب المفعّل، ثم اضغطوا «أنشطة، أفلام، مواد تلخيصية» عند الفصل المطلوب. للملخّص، افتحوا «مواد تلخيصية» أو «فيديو تلخيصي»، وللأسئلة افتحوا «تمارين مراجعة الفصل». يغطّي الملخّص أهمّ الأفكار، فراجعوا نصّ الكتاب أيضًا للتفاصيل.\nhttps://elainebooks.com/guides/accessing-activities',
  teacher_test:
    'أهلًا بكم 🌷 تجدون أسئلة المراجعة ضمن «تمارين مراجعة الفصل». أمّا إذا كنتم تبحثون عن أسئلة امتحان إضافية، فيمكننا إحالة طلبكم إلى الفريق للتحقّق من المتاح.',
  grade6_biography:
    'أهلًا بكم 🌷 لا يتوفّر بعد ملخّص لفصل السيرة النبوية. من المقرّر أن يصدر كتاب الصف السادس في العام الدراسي المقبل.',
  teacher_guide:
    'أهلًا بكم 🌷 من «مكتبتي»، اختاروا الكتاب المفعّل. في بطاقة «النسخة الرقمية»، اضغطوا «تصفّح الكتاب»، ثم اختاروا «دليل المعلم» من شريط القارئ عند رمز قبعة التخرّج. يظهر الرمز إذا كان الدليل متاحًا للكتاب.\nhttps://elainebooks.com/guides/teachers-guide-access',
  printed_copy:
    'أهلًا بكم 🌷 يعتمد توفير النسخ المطبوعة على المخزون. ما اسم المدرسة والصفّ المطلوب، وهل تحتاجون إلى الكتاب أم إلى دليل المعلم؟ سنراجع الطلب مع الفريق.',
  digital_school_copy:
    'أهلًا بكم 🌷 إذا كان الكتاب مفعّلًا لديكم، يمكنكم فتحه من «مكتبتي» بالضغط على «تصفّح الكتاب». لطلب نسخة للمدرسة، نرجو تزويدنا باسم المدرسة والصفّ لنعرض الطلب على الفريق.\nhttps://elainebooks.com/guides/flipbook-access',
  pdf_refusal:
    'أهلًا بكم 🌷 حفاظًا على حقوق النشر وحمايةً للمحتوى، لا يمكننا إرسال الكتاب أو أيّ جزء منه بصيغة PDF. يسعدنا أن تتصفّحوا النسخة الرقمية على منصّة إيلين للكتب عبر https://elainebooks.com',
  worksheet_ask:
    'ما اسم النشاط ولأيّ صفّ هو؟',
  worksheet_handover:
    'أهلًا بكم 🌷 أحلنا طلبكم بشأن طباعة النشاط أو الحصول عليه كورقة عمل إلى الفريق، وسيردّ عليكم هنا.',
  offline:
    'أهلًا بكم 🌷 قد لا تتوفّر بعض المواد من دون اتصال بالإنترنت. ننصحكم بفتح الكتاب على المنصّة مع الاتصال بالإنترنت. ما الذي تحتاجون إلى استخدامه دون اتصال، صفحات الكتاب أم نشاطًا معيّنًا؟',
  install_ask:
    'ما نوع الجهاز وأيّ متصفّح تستخدمون؟',
  install_ios:
    'أهلًا بكم 🌷 لا تحتاجون إلى البحث في App Store. افتحوا https://elainebooks.com في Safari واختاروا «مشاركة» من الشريط أو قائمة الصفحة، ثم «إضافة إلى الشاشة الرئيسية». فعّلوا «فتح كتطبيق ويب» إن ظهر، ثم اضغطوا «إضافة».',
  install_android:
    'أهلًا بكم 🌷 افتحوا https://elainebooks.com في Chrome. إذا ظهرت نافذة التثبيت، اضغطوا «ثبت التطبيق» وأكّدوا التثبيت. إذا لم تظهر، افتحوا قائمة «المزيد» في Chrome، ثم «التثبيت وإنشاء اختصار» واختاروا «تثبيت» إن كان متاحًا.',
  install_computer:
    'أهلًا بكم 🌷 يمكنكم استخدام المنصّة مباشرةً عبر https://elainebooks.com في Chrome. لتثبيتها، اضغطوا رمز التثبيت في شريط العنوان إن ظهر، ثم اتّبعوا التعليمات على الشاشة.',
  book_pages:
    'أهلًا بكم 🌷 لقراءة صفحات الكتاب كاملةً، عودوا إلى «مكتبتي» واختاروا الكتاب المفعّل. أعلى قائمة الفصول تجدون بطاقة «النسخة الرقمية». اضغطوا «تصفّح الكتاب»، ثم تنقّلوا بين الصفحات بالأسهم أو بالسحب على شاشة اللمس.\nhttps://elainebooks.com/guides/flipbook-access',
  no_book:
    'لا تُفتح النسخة الرقمية إلّا بعد تفعيل الكتاب على جهازكم. إذا ظهرت كلمة «قريبًا» في بطاقة «النسخة الرقمية»، فالنسخة غير متاحة لهذا الكتاب بعد.',
  activation_ask:
    'أهلًا بكم 🌷 لنتمكّن من مساعدتكم في تفعيل الكتاب، أرسلوا لنا مفتاح التفعيل الموجود على الغلاف الخلفي، وأخبرونا بما يظهر على الشاشة.',
  greeting:
    'أهلًا بكم في إيلين للكتب 🌷 كيف يمكننا مساعدتكم؟ اختاروا موضوعًا أو اكتبوا سؤالكم.',
  ask_question:
    'تفضّلوا، اكتبوا سؤالكم وسنساعدكم.',
  handover:
    'شكرًا لكم 🌷 وصلت رسالتكم إلى فريق الدعم، وسيردّ عليكم هنا.',
} as const

export type ReplyId = keyof typeof TEXTS | 'exam_topic'
export const REPLY_IDS = [...(Object.keys(TEXTS) as (keyof typeof TEXTS)[]), 'exam_topic'] as const

export type ReplyImage = 'review' | 'book' | 'ios' | 'android'

export interface Reply {
  text: string
  /** File name in public/support, without the extension. */
  image?: ReplyImage
  buttons?: { id: string; title: string }[]
}

const IMAGES: Partial<Record<ReplyId, ReplyImage>> = {
  summaries: 'review',
  exam_topic: 'review',
  book_pages: 'book',
  install_ios: 'ios',
  install_android: 'android',
}

/** Reply ids of the greeting's buttons, handled by the bot itself. */
export const GREETING_BUTTONS = [
  { id: 'sup_activate', title: 'تفعيل الكتاب' },
  { id: 'sup_summaries', title: 'ملخّصات ومراجعة' },
  { id: 'sup_question', title: 'سؤال آخر' },
]

const HOURS = 'الفريق متاح يوميًا من 8:30 صباحًا حتى 6:00 مساءً.'
const OPENS = 8 * 60 + 30
const CLOSES = 18 * 60
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function staffAvailable(now: Date): boolean {
  const [hour, minute] = clock.format(now).split(':').map(Number)
  const time = hour * 60 + minute
  return time >= OPENS && time < CLOSES
}

function examTopic(chapter: ChapterId | undefined): string {
  if (!chapter) throw new Error('exam_topic needs a chapter')
  const { title, grade } = CHAPTERS[chapter]
  return `بالتوفيق في الدراسة 🌷 ستجدون هذا الموضوع في «${title}» من كتاب الصف ${grade}. افتحوا الكتاب من «مكتبتي»، ثم اضغطوا «أنشطة، أفلام، مواد تلخيصية» عند هذا الفصل. راجعوا الملخّص والتمارين، ثم عودوا إلى نصّ الكتاب للتفاصيل.`
}

export function buildReply(id: ReplyId, opts: { chapter?: ChapterId; now: Date }): Reply {
  const image = IMAGES[id]
  const text = id === 'exam_topic' ? examTopic(opts.chapter) : TEXTS[id]
  return {
    text: id === 'handover' && !staffAvailable(opts.now) ? `${text} ${HOURS}` : text,
    ...(image ? { image } : {}),
    ...(id === 'greeting' ? { buttons: GREETING_BUTTONS } : {}),
  }
}
