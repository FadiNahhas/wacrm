import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllPages } from '@/lib/supabase/paged-query';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';
import { ContactError } from './contacts';

export async function readContactBody(
  request: Request
): Promise<Record<string, unknown>> {
  const text = await readCappedBody(request, 64 * 1024);
  if (text === null) throw new ContactError('Contact body exceeds 64 KiB', 400);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ContactError('Invalid JSON', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new ContactError('Request body must be a JSON object', 400);

  // A malformed replacement must never become an empty list and wipe tags.
  // Keep legacy POST's tolerance of non-string entries.
  if (
    'tags' in body &&
    (!Array.isArray(body.tags) ||
      body.tags.length > 100 ||
      body.tags.some((tag: unknown) =>
        typeof tag === 'string'
          ? !tag.trim() || tag.length > 256 || tag.includes('\0')
          : request.method === 'PATCH' || body.upsert === true
      ))
  )
    throw new ContactError(
      'Expected up to 100 non-empty tag names of at most 256 characters',
      400
    );
  return body;
}

// Resolve the entire request before creating a contact or changing any data.
// field_name is the workspace's key. Never accept foreign IDs from callers.
export async function resolveContactFields(
  db: SupabaseClient,
  accountId: string,
  raw: unknown
) {
  const values: Record<string, string | null> = {};
  if (raw === undefined) return values;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ContactError("'custom_fields' must be an object", 400);
  }
  const entries = Object.entries(raw);
  if (!entries.length) return values;
  const data = await fetchAllPages<{ id: string; field_name: string }>(
    (from, to) =>
      db
        .from('custom_fields')
        .select('id,field_name')
        .eq('account_id', accountId)
        .order('id')
        .range(from, to)
  ).catch(() => {
    throw new ContactError('Failed to read custom fields', 500);
  });
  for (const [key, value] of entries) {
    const matches = data.filter(
      (f) => f.field_name.toLowerCase() === key.toLowerCase()
    );
    if (!matches.length)
      throw new ContactError(`Unknown custom field: ${key}`, 400);
    const id = matches[0].id;
    if (matches.length !== 1 || Object.hasOwn(values, id))
      throw new ContactError(`Ambiguous custom field: ${key}`, 400);
    if (value !== null && (typeof value !== 'string' || value.includes('\0')))
      throw new ContactError(
        `Custom field '${key}' must be a string or null`,
        400
      );
    values[id] = value?.trim() || null;
  }
  return values;
}

export async function writeContactFields(
  db: SupabaseClient,
  contactId: string,
  values: Record<string, string | null>
) {
  // service_role has INSERT and UPDATE but no DELETE on this table.
  // Store SQL NULL for clears so sets and clears commit together.
  const rows = Object.entries(values).map(([custom_field_id, value]) => ({
    contact_id: contactId,
    custom_field_id,
    value,
  }));
  if (!rows.length) return;
  const { error } = await db
    .from('contact_custom_values')
    .upsert(rows, { onConflict: 'contact_id,custom_field_id' });
  if (error) throw new ContactError('Failed to write custom fields', 500);
}

export function contactUpdates(body: Record<string, unknown>) {
  const updates: Record<string, string | null> = {};
  for (const field of ['name', 'email', 'company'] as const) {
    if (!(field in body)) continue;
    const value = body[field];
    if (value !== null && (typeof value !== 'string' || value.includes('\0')))
      throw new ContactError(`'${field}' must be a string or null`, 400);
    updates[field] = value;
  }
  return updates;
}

export async function updateContact(
  db: SupabaseClient,
  accountId: string,
  id: string,
  updates: Record<string, string | null>
) {
  if (!Object.keys(updates).length) return;
  const { error } = await db
    .from('contacts')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('account_id', accountId);
  if (error) throw new ContactError('Failed to update contact', 500);
}
