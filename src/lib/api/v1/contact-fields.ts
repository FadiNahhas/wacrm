import type { SupabaseClient } from '@supabase/supabase-js';
import { planCustomValueWrites } from '@/lib/contacts/custom-value-writes';
import { ContactError } from './contacts';

// Resolve the entire request before creating a contact or changing any data.
// field_name is the workspace's key. Never accept foreign IDs from callers.
export async function resolveContactFields(
  db: SupabaseClient,
  accountId: string,
  raw: unknown
) {
  const values: Record<string, string> = {};
  if (raw === undefined) return values;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ContactError("'custom_fields' must be an object", 400);
  }
  const entries = Object.entries(raw);
  if (!entries.length) return values;
  const { data, error } = await db
    .from('custom_fields')
    .select('id,field_name')
    .eq('account_id', accountId);
  if (error || !data)
    throw new ContactError('Failed to read custom fields', 500);
  for (const [key, value] of entries) {
    const matches = data.filter(
      (f) => f.field_name.toLowerCase() === key.toLowerCase()
    );
    if (!matches.length)
      throw new ContactError(`Unknown custom field: ${key}`, 400);
    const id = matches[0].id;
    if (matches.length !== 1 || Object.hasOwn(values, id))
      throw new ContactError(`Ambiguous custom field: ${key}`, 400);
    if (value !== null && typeof value !== 'string')
      throw new ContactError(
        `Custom field '${key}' must be a string or null`,
        400
      );
    values[id] = value ?? '';
  }
  return values;
}

export async function writeContactFields(
  db: SupabaseClient,
  contactId: string,
  values: Record<string, string>
) {
  const { upserts, clearedFieldIds } = planCustomValueWrites(contactId, values);
  if (upserts.length) {
    const { error } = await db
      .from('contact_custom_values')
      .upsert(upserts, { onConflict: 'contact_id,custom_field_id' });
    if (error) throw new ContactError('Failed to write custom fields', 500);
  }
  if (clearedFieldIds.length) {
    const { error } = await db
      .from('contact_custom_values')
      .delete()
      .eq('contact_id', contactId)
      .in('custom_field_id', clearedFieldIds);
    if (error) throw new ContactError('Failed to clear custom fields', 500);
  }
}

export function contactUpdates(body: Record<string, unknown>) {
  const updates: Record<string, string | null> = {};
  for (const field of ['name', 'email', 'company'] as const) {
    if (!(field in body)) continue;
    const value = body[field];
    if (value !== null && typeof value !== 'string')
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
