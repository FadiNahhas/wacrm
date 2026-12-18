-- ============================================================
-- 20261218120000_upstream_merge_reconcile.sql
--
-- Reconciles fork schema customisations with upstream migrations 060–070:
--
--   1. `filter_contacts_by_tags`: upstream 062 drops the 4-arg overload and
--      adds `p_phone_pattern`, without the fork's `wa_profile_name` predicate;
--      in fresh replay, the fork's `20260817200828_contact_wa_profile_name`
--      runs after 062 and resurrects the 4-arg overload. Drop any 4-arg
--      overload and install the 5-arg function with BOTH `wa_profile_name`
--      and `p_phone_pattern`.
--
--   2. Explicit least-privilege Data API table grants: upstream 064 grants
--      broad SIUD/ALL + default privileges, while 066/067 restrict `messages`
--      and `whatsapp_config`; in fresh replay, `20261028135815` runs after
--      067 and re-grants `INSERT, UPDATE` on `whatsapp_config` to
--      `authenticated`. Reconcile all 37 application tables to the exact
--      least-privilege matrix (including 066, 067, `service_role` INSERT on
--      `whatsapp_config` for POST /api/whatsapp/config, and `service_role`
--      UPDATE on `ai_configs` for key rotation), keep `anon` at zero table
--      grants, and disable default table grants for future tables.
--
-- Idempotent — safe to re-run.
-- ============================================================

-- ---- 1. filter_contacts_by_tags (062 + fork wa_profile_name) ----

DROP FUNCTION IF EXISTS public.filter_contacts_by_tags(UUID[], TEXT, INT, INT);

CREATE OR REPLACE FUNCTION public.filter_contacts_by_tags(
  p_tag_ids UUID[],
  p_search TEXT DEFAULT NULL,
  p_limit INT DEFAULT 25,
  p_offset INT DEFAULT 0,
  p_phone_pattern TEXT DEFAULT NULL
)
RETURNS TABLE (contact contacts, total_count BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH matched AS (
    SELECT DISTINCT c.id, c.created_at
    FROM contacts c
    JOIN contact_tags ct ON ct.contact_id = c.id
    WHERE ct.tag_id = ANY(p_tag_ids)
      AND (
        p_search IS NULL
        OR c.name ILIKE '%' || p_search || '%'
        OR c.wa_profile_name ILIKE '%' || p_search || '%'
        OR c.phone ILIKE '%' || p_search || '%'
        OR c.email ILIKE '%' || p_search || '%'
      )
      AND (
        p_phone_pattern IS NULL
        OR c.phone_normalized LIKE p_phone_pattern
      )
  ),
  page AS (
    SELECT id, count(*) OVER() AS total_count
    FROM matched
    ORDER BY created_at DESC, id
    LIMIT p_limit OFFSET p_offset
  )
  SELECT c AS contact, page.total_count
  FROM page
  JOIN contacts c ON c.id = page.id
  ORDER BY c.created_at DESC, c.id;
$$;

ALTER FUNCTION public.filter_contacts_by_tags(UUID[], TEXT, INT, INT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.filter_contacts_by_tags(UUID[], TEXT, INT, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.filter_contacts_by_tags(UUID[], TEXT, INT, INT, TEXT) TO authenticated;

-- ---- 2. Explicit Data API table privileges (reconciling 064/066/067 + fork) ----

-- Keep automatic table grants disabled for future migrations (including anon).
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated, service_role;

-- anon holds no direct table privileges on any public table.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

-- Reset the 37 application tables before applying the exact matrix so neither
-- upstream 064's broad grants nor 20261028135815's pre-067 whatsapp_config
-- grant remain active.
REVOKE ALL ON TABLE
  public.account_invitations,
  public.accounts,
  public.ai_configs,
  public.ai_knowledge_chunks,
  public.ai_knowledge_documents,
  public.ai_usage_log,
  public.api_keys,
  public.automation_logs,
  public.automation_pending_executions,
  public.automation_steps,
  public.automations,
  public.broadcast_recipients,
  public.broadcasts,
  public.contact_custom_values,
  public.contact_notes,
  public.contact_tags,
  public.contacts,
  public.conversations,
  public.custom_fields,
  public.deals,
  public.flow_nodes,
  public.flow_run_events,
  public.flow_runs,
  public.flows,
  public.member_presence,
  public.message_reactions,
  public.message_templates,
  public.messages,
  public.notifications,
  public.pending_message_statuses,
  public.pipeline_stages,
  public.pipelines,
  public.profiles,
  public.quick_replies,
  public.tags,
  public.webhook_endpoints,
  public.whatsapp_config
FROM authenticated, service_role;

-- authenticated: session clients, including cookie-authenticated server routes.
GRANT SELECT, INSERT, DELETE ON TABLE public.account_invitations TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.accounts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_configs TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.ai_knowledge_chunks TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_knowledge_documents TO authenticated;
GRANT SELECT ON TABLE public.ai_usage_log TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.api_keys TO authenticated;
GRANT SELECT ON TABLE public.automation_logs TO authenticated;
GRANT SELECT ON TABLE public.automations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.broadcast_recipients TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.broadcasts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.contact_custom_values TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.contact_notes TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.contact_tags TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.contacts TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.conversations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.custom_fields TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.deals TO authenticated;
GRANT SELECT ON TABLE public.flow_nodes TO authenticated;
GRANT SELECT ON TABLE public.flow_run_events TO authenticated;
GRANT SELECT ON TABLE public.flow_runs TO authenticated;
GRANT SELECT ON TABLE public.flows TO authenticated;
GRANT SELECT ON TABLE public.member_presence TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.message_reactions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.message_templates TO authenticated;
-- 066: authenticated may only SELECT and INSERT own agent messages.
GRANT SELECT, INSERT ON TABLE public.messages TO authenticated;
-- 027: authenticated may only update notifications.read_at.
GRANT SELECT ON TABLE public.notifications TO authenticated;
GRANT UPDATE (read_at) ON TABLE public.notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pipeline_stages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pipelines TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT ON TABLE public.quick_replies TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.tags TO authenticated;
-- 067: authenticated may only SELECT, DELETE, and UPDATE(mirror_inbound_media).
GRANT SELECT, DELETE ON TABLE public.whatsapp_config TO authenticated;
GRANT UPDATE (mirror_inbound_media) ON TABLE public.whatsapp_config TO authenticated;

-- service_role: checked server routes, webhooks, engines, and key rotation.
GRANT SELECT ON TABLE public.accounts TO service_role;
-- secret-rotation.ts updates encrypted API keys in ai_configs.
GRANT SELECT, UPDATE ON TABLE public.ai_configs TO service_role;
GRANT SELECT ON TABLE public.ai_knowledge_chunks TO service_role;
GRANT INSERT ON TABLE public.ai_usage_log TO service_role;
GRANT SELECT, UPDATE ON TABLE public.api_keys TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.automation_logs TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.automation_pending_executions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.automation_steps TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.automations TO service_role;
GRANT SELECT, UPDATE ON TABLE public.broadcast_recipients TO service_role;
GRANT SELECT, UPDATE ON TABLE public.broadcasts TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.contact_custom_values TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.contact_tags TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.contacts TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.conversations TO service_role;
GRANT SELECT ON TABLE public.custom_fields TO service_role;
GRANT INSERT ON TABLE public.deals TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.flow_nodes TO service_role;
GRANT SELECT, INSERT ON TABLE public.flow_run_events TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.flow_runs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.flows TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.message_reactions TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.message_templates TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.messages TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.pending_message_statuses TO service_role;
GRANT SELECT ON TABLE public.profiles TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.quick_replies TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.tags TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.webhook_endpoints TO service_role;
-- POST /api/whatsapp/config now inserts and updates via service_role (post-067).
GRANT SELECT, INSERT, UPDATE ON TABLE public.whatsapp_config TO service_role;
