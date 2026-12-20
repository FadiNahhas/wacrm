import { afterEach, describe, expect, it, vi } from 'vitest'
import { supportBotMode } from './config'

afterEach(() => vi.unstubAllEnvs())

describe('supportBotMode', () => {
  it.each([
    ['preview', 'acc-1', 'acc-1', 'preview'],
    ['live', 'acc-1', 'acc-1', 'live'],
    ['off', 'acc-1', 'acc-1', null],
    ['Live!', 'acc-1', 'acc-1', null],
    ['', 'acc-1', 'acc-1', null],
    ['live', 'acc-1', 'acc-2', null],
    ['live', '', '', null],
  ])('mode %s, owner %s, asked for %s -> %s', (mode, owner, account, expected) => {
    vi.stubEnv('SUPPORT_BOT_MODE', mode)
    vi.stubEnv('SUPPORT_BOT_ACCOUNT_ID', owner)
    expect(supportBotMode(account, 'contact-1')).toBe(expected)
  })

  it.each([
    ['preview', 'contact-1', 'contact-1', 'live'],
    ['preview', ' contact-2 , contact-1 ', 'contact-1', 'live'],
    ['preview', 'contact-2', 'contact-1', 'preview'],
    ['preview', '', '', 'preview'],
    ['off', 'contact-1', 'contact-1', null],
    ['live', 'contact-2', 'contact-1', 'live'],
  ])('mode %s with live contacts "%s": %s gets %s', (mode, contacts, contact, expected) => {
    vi.stubEnv('SUPPORT_BOT_MODE', mode)
    vi.stubEnv('SUPPORT_BOT_ACCOUNT_ID', 'acc-1')
    vi.stubEnv('SUPPORT_BOT_LIVE_CONTACT_IDS', contacts)
    expect(supportBotMode('acc-1', contact)).toBe(expected)
  })

  it('a live contact means nothing for another account', () => {
    vi.stubEnv('SUPPORT_BOT_MODE', 'preview')
    vi.stubEnv('SUPPORT_BOT_ACCOUNT_ID', 'acc-1')
    vi.stubEnv('SUPPORT_BOT_LIVE_CONTACT_IDS', 'contact-1')
    expect(supportBotMode('acc-2', 'contact-1')).toBeNull()
  })
})
