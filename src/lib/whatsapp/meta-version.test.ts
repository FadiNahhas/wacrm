import { describe, expect, it } from 'vitest';
import {
  DEFAULT_META_API_VERSION,
  metaApiBase,
  metaApiVersion,
} from './meta-version';

describe('metaApiVersion', () => {
  it('pins the default Graph API version to v26.0', () => {
    expect(DEFAULT_META_API_VERSION).toBe('v26.0');
    expect(metaApiBase(DEFAULT_META_API_VERSION)).toBe(
      'https://graph.facebook.com/v26.0'
    );
  });

  it('uses the default when the variable is unset or empty', () => {
    expect(metaApiVersion(undefined)).toBe(DEFAULT_META_API_VERSION);
    expect(metaApiVersion('')).toBe(DEFAULT_META_API_VERSION);
  });

  it('accepts a vNN.N override including rollback to v21.0', () => {
    expect(metaApiVersion(' v25.0 ')).toBe('v25.0');
    expect(metaApiBase('v25.0')).toBe('https://graph.facebook.com/v25.0');
    expect(metaApiVersion('v21.0')).toBe('v21.0');
    expect(metaApiBase('v21.0')).toBe('https://graph.facebook.com/v21.0');
  });

  it('falls back to the default on a malformed value', () => {
    expect(metaApiVersion('25')).toBe(DEFAULT_META_API_VERSION);
    expect(metaApiVersion('v25.0/../x')).toBe(DEFAULT_META_API_VERSION);
  });
});
