// ============================================================
// GET  /api/v1/contacts  — list contacts (scope: contacts:read)
// POST /api/v1/contacts  — create a contact  (scope: contacts:write)
//
// List is keyset-paginated (see src/lib/api/v1/pagination.ts) and
// supports search, phone and tag filters. POST returns 200 for a match
// and 201 on creation. Set upsert to also refresh existing scalar fields.
// ============================================================

import {
  resolveContactFields,
  writeContactFields,
  contactUpdates,
  updateContact,
} from '@/lib/api/v1/contact-fields';
import {
  parseInternationalPhone,
  phoneVariants,
} from '@/lib/whatsapp/phone-utils';
import { requireApiKey } from '@/lib/auth/api-context';
import { ok, okList, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  parseListParams,
  keysetFilter,
  buildPage,
  isUuid,
} from '@/lib/api/v1/pagination';
import {
  CONTACT_SELECT,
  serializeContact,
  findOrCreateContact,
  setContactTags,
  addContactTags,
  importContactTags,
  getContactById,
  resolveAuditUserId,
  ContactError,
  contactSearchFilter,
} from '@/lib/api/v1/contacts';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'contacts:read');
    const { limit, cursor } = parseListParams(request);
    const url = new URL(request.url);
    const searchFilter = contactSearchFilter(
      url.searchParams.get('search') ?? ''
    );
    const phone = url.searchParams.get('phone');
    const digits = parseInternationalPhone(phone);
    if (phone !== null && !digits)
      return fail('bad_request', "'phone' must be E.164 with a leading +", 400);
    const tag = url.searchParams.get('tag');
    if (tag && !isUuid(tag)) {
      return fail('bad_request', "'tag' must be a tag id (UUID)", 400);
    }

    // When filtering by tag, add an aliased INNER join on contact_tags
    // used purely for the WHERE — the parent is kept only if it has the
    // tag. The main `contact_tags(tags(*))` embed still returns the
    // contact's FULL tag set for serialization. This filters in one
    // bounded query (paged by limit+1) instead of pre-fetching an
    // unbounded id list into an `.in(...)`.
    const selectClause = tag
      ? `${CONTACT_SELECT}, tag_filter:contact_tags!inner(tag_id)`
      : CONTACT_SELECT;

    let query = ctx.supabase
      .from('contacts')
      .select(selectClause)
      .eq('account_id', ctx.accountId);

    if (digits) query = query.in('phone_normalized', phoneVariants(digits));

    if (searchFilter) {
      query = query.or(searchFilter);
    }

    if (tag) {
      query = query.eq('tag_filter.tag_id', tag);
    }

    query = query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);

    const kf = keysetFilter(cursor);
    if (kf) query = query.or(kf);

    const { data, error } = await query;
    if (error) {
      console.error('[api/v1/contacts] list error:', error);
      return fail('internal', 'Failed to list contacts', 500);
    }

    // Cast via unknown: the conditional `selectClause` (with the
    // tag_filter alias) is a runtime string, so supabase-js can't infer
    // a row type from it.
    const { items, nextCursor } = buildPage(
      (data ?? []) as unknown as Array<{ created_at: string; id: string }>,
      limit
    );
    const response = okList(
      items.map((r) => serializeContact(r as Record<string, unknown>)),
      nextCursor
    );
    // Older servers ignore unknown filters and payload properties. Let
    // callers verify support before sending any writes.
    if (digits) response.headers.set('X-WACRM-Contact-Fields', '1');
    return response;
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'contacts:write');

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    if (!phone) {
      return fail('bad_request', "'phone' is required", 400);
    }

    if ('upsert' in body && typeof body.upsert !== 'boolean')
      return fail('bad_request', "'upsert' must be a boolean", 400);
    const updates = body.upsert ? contactUpdates(body) : {};
    const fields = await resolveContactFields(
      ctx.supabase,
      ctx.accountId,
      body.custom_fields
    );
    const auditUserId = await resolveAuditUserId(ctx.supabase, ctx.accountId);

    const { id, created } = await findOrCreateContact(
      ctx.supabase,
      ctx.accountId,
      auditUserId,
      {
        phone,
        name: typeof body.name === 'string' ? body.name : undefined,
        email: typeof body.email === 'string' ? body.email : undefined,
        company: typeof body.company === 'string' ? body.company : undefined,
      }
    );

    if (!created) await updateContact(ctx.supabase, ctx.accountId, id, updates);
    await writeContactFields(ctx.supabase, id, fields);

    if (Array.isArray(body.tags)) {
      const applyTags = body.upsert
        ? importContactTags
        : created
          ? setContactTags
          : addContactTags;
      await applyTags(
        ctx.supabase,
        ctx.accountId,
        auditUserId,
        id,
        body.tags.filter((t): t is string => typeof t === 'string')
      );
    }

    const contact = await getContactById(ctx.supabase, ctx.accountId, id);
    if (!contact) return fail('internal', 'Failed to read saved contact', 500);
    return ok(contact, created ? 201 : 200);
  } catch (err) {
    if (err instanceof ContactError) {
      return fail(
        err.status === 400 ? 'bad_request' : 'internal',
        err.message,
        err.status
      );
    }
    return toApiErrorResponse(err);
  }
}
