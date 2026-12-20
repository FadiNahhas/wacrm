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
    expect(supportBotMode(account)).toBe(expected)
  })
})
