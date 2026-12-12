import { beforeEach, expect, it, vi } from 'vitest';
import { POST, GET } from './route';
import { PATCH } from './[id]/route';
import { requireApiKey } from '@/lib/auth/api-context';

const db = vi.hoisted(() => ({
  from: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  delete: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  in: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(),
  limit: vi.fn().mockReturnThis(),
  range: vi.fn(),
  upsert: vi.fn(),
  data: [
    { id: 'f1', field_name: 'School' },
    { id: 'f2', field_name: 'town' },
  ],
}));
const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  get: vi.fn(),
  tags: vi.fn(),
  importTags: vi.fn(),
}));
vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: vi.fn(async () => ({ supabase: db, accountId: 'workspace' })),
}));
vi.mock('@/lib/api/v1/contacts', async (original) => ({
  ...(await original<typeof import('@/lib/api/v1/contacts')>()),
  resolveAuditUserId: async () => 'owner',
  findOrCreateContact: mocks.find,
  getContactById: mocks.get,
  addContactTags: mocks.tags,
  importContactTags: mocks.importTags,
  setContactTags: mocks.tags,
}));
const url = 'https://example.test/api/v1/contacts';
function send(custom_fields: unknown, patch = false) {
  const req = new Request(url, {
    method: patch ? 'PATCH' : 'POST',
    body: JSON.stringify({
      phone: '+14155550123',
      upsert: true,
      name: 'Test',
      tags: ['staff'],
      custom_fields,
    }),
  });
  return patch
    ? PATCH(req, { params: Promise.resolve({ id: 'c' }) })
    : POST(req);
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.find.mockResolvedValue({ id: 'c', created: false });
  mocks.get.mockResolvedValue({ id: 'c' });
  db.upsert.mockResolvedValue({ error: null });
  db.range.mockImplementation((from: number) => ({
    data: from ? [] : db.data,
    error: null,
  }));
});
it('uses normalized phone variants and rejects an invalid international number', async () => {
  expect((await GET(new Request(url + '?phone=123'))).status).toBe(400);
  const res = await GET(new Request(url + '?phone=%2B14155550123'));
  expect(res.status).toBe(200);
  expect(requireApiKey).toHaveBeenCalledWith(
    expect.any(Request),
    'contacts:read'
  );
  expect(res.headers.get('X-WACRM-Contact-Fields')).toBe('1');
  expect(db.eq).toHaveBeenCalledWith('account_id', 'workspace');
  expect(db.in).toHaveBeenCalledWith(
    'phone_normalized',
    expect.arrayContaining(['14155550123'])
  );
  await GET(new Request(url + '?phone=%2B3700063949836'));
  expect(db.in).toHaveBeenLastCalledWith(
    'phone_normalized',
    expect.not.arrayContaining(['370063949836'])
  );
});
it.each([false, true])(
  'validates the entire field map before writes, PATCH=%s',
  async (patch) => {
    for (const fields of [
      { school: 'X', missing: 'Y' },
      { school: 1 },
      [],
      { School: 'X', school: 'Y' },
      { school: 'X'.repeat(65536) },
      { school: 'invalid\0text' },
    ]) {
      const res = await send(fields, patch);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('bad_request');
    }
    expect(mocks.find).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
    expect(mocks.tags).not.toHaveBeenCalled();
    expect(mocks.importTags).not.toHaveBeenCalled();
  }
);
it.each([false, true])(
  'scopes, trims, clears and syncs tags, PATCH=%s',
  async (patch) => {
    const res = await send({ school: '  Test ', town: null }, patch);
    expect(res.status).toBe(200);
    expect(requireApiKey).toHaveBeenCalledWith(
      expect.any(Request),
      'contacts:write'
    );
    expect(db.eq).toHaveBeenCalledWith('account_id', 'workspace');
    expect(db.update).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Test' })
    );
    expect(db.upsert).toHaveBeenCalledWith(
      [
        { contact_id: 'c', custom_field_id: 'f1', value: 'Test' },
        { contact_id: 'c', custom_field_id: 'f2', value: null },
      ],
      { onConflict: 'contact_id,custom_field_id' }
    );
    expect(db.delete).not.toHaveBeenCalled();
    expect(patch ? mocks.tags : mocks.importTags).toHaveBeenCalledWith(
      db,
      'workspace',
      'owner',
      'c',
      ['staff']
    );
    expect(patch ? mocks.importTags : mocks.tags).not.toHaveBeenCalled();
  }
);
it('writes on creation, surfaces storage errors and refuses foreign contacts', async () => {
  mocks.find.mockResolvedValueOnce({ id: 'c', created: true });
  expect((await send({ school: 'A' })).status).toBe(201);
  expect(mocks.importTags).toHaveBeenCalledOnce();
  expect(mocks.tags).not.toHaveBeenCalled();
  expect(db.upsert).toHaveBeenCalledOnce();
  db.upsert.mockResolvedValueOnce({ error: {} });
  expect((await send({ school: 'A' })).status).toBe(500);
  mocks.get.mockResolvedValueOnce(null);
  expect((await send({ school: 'A' }, true)).status).toBe(404);
  expect(db.upsert).toHaveBeenCalledTimes(2);
});

it('clears only supplied fields and preserves omitted tags and scalars', async () => {
  const req = new Request(url, {
    method: 'PATCH',
    body: JSON.stringify({ name: null, custom_fields: { town: '  ' } }),
  });
  const res = await PATCH(req, { params: Promise.resolve({ id: 'c' }) });
  expect(res.status).toBe(200);
  expect(db.update).toHaveBeenCalledWith({
    name: null,
    updated_at: expect.any(String),
  });
  expect(db.upsert).toHaveBeenCalledWith(
    [{ contact_id: 'c', custom_field_id: 'f2', value: null }],
    { onConflict: 'contact_id,custom_field_id' }
  );
  expect(mocks.tags).not.toHaveBeenCalled();
});

it('rejects ambiguous names even across catalogue pages', async () => {
  db.range
    .mockReturnValueOnce({ data: db.data })
    .mockReturnValueOnce({ data: [{ id: 'f3', field_name: 'SCHOOL' }] });
  expect((await send({ school: 'Name' })).status).toBe(400);
  expect(mocks.find).not.toHaveBeenCalled();
});

it('rejects malformed replacement tags before editing a contact', async () => {
  const req = new Request(url, {
    method: 'PATCH',
    body: JSON.stringify({ name: 'Test', tags: [null] }),
  });
  const res = await PATCH(req, { params: Promise.resolve({ id: 'c' }) });
  expect(res.status).toBe(400);
  expect(db.update).not.toHaveBeenCalled();
  expect(mocks.tags).not.toHaveBeenCalled();
});

it('retries a partial registry create on the same contact without dispatch', async () => {
  mocks.find.mockResolvedValueOnce({ id: 'c', created: true });
  db.upsert.mockResolvedValueOnce({ error: { message: 'private' } });
  const fields = { school: 'Example', town: '' };
  const failed = await send(fields);
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain('private');
  expect(mocks.importTags).not.toHaveBeenCalled();
  const retry = await send(fields);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual({ data: { id: 'c' } });
  expect(db.upsert.mock.calls[1]).toEqual(db.upsert.mock.calls[0]);
  expect(mocks.importTags).toHaveBeenCalledOnce();
  expect(mocks.tags).not.toHaveBeenCalled();
});

it('accepts the six registry fields including text codes, joined subjects and a blank sector', async () => {
  const fields = {
    school: 'Example School',
    school_code: '00123',
    town: 'Example Town',
    role: 'مدير',
    subjects: 'رياضيات، علوم',
    sector: '',
  };
  db.range.mockReturnValueOnce({
    data: Object.keys(fields).map((field_name, i) => ({
      id: 'id' + i,
      field_name,
    })),
  });
  const res = await send(fields);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ data: { id: 'c' } });
  expect(db.upsert).toHaveBeenCalledExactlyOnceWith(
    Object.values(fields).map((value, i) => ({
      contact_id: 'c',
      custom_field_id: 'id' + i,
      value: value || null,
    })),
    { onConflict: 'contact_id,custom_field_id' }
  );
  expect(mocks.importTags).toHaveBeenCalledExactlyOnceWith(
    db,
    'workspace',
    'owner',
    'c',
    ['staff']
  );
});
