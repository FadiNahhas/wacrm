import type { AskReason } from './rule'

const GUIDE =
  'للمرة القادمة إتبعوا تعليمات فيديو إرشاد التفعيل: https://elainebooks.com/watch/activation\n\n' +
  'وإنتبهوا ان الكتاب يربط مع المتصفح (Safari, Chrome, Edge)'

/**
 * The reply staff already send by hand after releasing a key. Pass the keys
 * as `named` when others from the same message are still waiting, so the
 * customer knows which ones are free.
 */
export function releasedReply(keyCount: number, named: string[] = []): string {
  const first =
    named.length > 1
      ? `تم تحرير المفاتيح ${named.join(' ، ')}، يمكنك التفعيل على جهازك.`
      : named.length === 1
        ? `تم تحرير المفتاح ${named[0]}، يمكنك تفعيله على جهازك.`
        : keyCount > 1
          ? 'تم تحرير مفاتيحك، يمكنك التفعيل على جهازك.'
          : 'تم تحرير مفتاحك، يمكنك تفعيله على جهازك.'
  return `${first}\n${GUIDE}`
}

/** Staff alert wording (Discord, English like the existing alerts). */
export const ASK_REASON_TEXT: Record<AskReason, string> = {
  used_recently: 'the key was used on the day of the request',
  released_recently: 'the bot already released this key in the last 30 days',
  no_activity_dates: 'the key is active but has no activity dates',
  device_blocked: 'a device is blocked for this key',
  not_active: 'the key is not active on any device, so there is nothing to release',
  not_found: 'the key does not exist',
  error: 'the key system could not be checked',
}
