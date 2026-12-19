-- Weekly cleanup of chat images older than 7 days. The files themselves are
-- deleted by POST /api/storage/image-cleanup through the Storage API, because
-- deleting storage.objects rows in SQL would leave the bytes behind.

-- Images no one still needs: older than the cutoff, and not used by a
-- template, automation, flow or a message newer than the cutoff.
CREATE OR REPLACE FUNCTION public.list_expired_chat_images(
  p_before timestamptz,
  p_limit integer
)
RETURNS TABLE (name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT o.name
  FROM storage.objects o
  WHERE o.bucket_id = 'chat-media'
    AND o.name LIKE 'account-%'
    AND o.metadata->>'mimetype' LIKE 'image/%'
    AND o.created_at < p_before
    AND NOT EXISTS (
      SELECT 1 FROM public.message_templates t
      WHERE pg_catalog.strpos(t.header_media_url, o.name) > 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.automation_steps s
      WHERE pg_catalog.strpos(s.step_config::text, o.name) > 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.flow_nodes n
      WHERE pg_catalog.strpos(n.config::text, o.name) > 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.created_at >= p_before
        AND m.media_url = '/api/media/chat-media/' || o.name
    )
  ORDER BY o.created_at, o.name
  LIMIT LEAST(GREATEST(p_limit, 0), 1000);
$$;

-- Old image messages whose file is gone show "Photo unavailable" instead of
-- a broken picture.
CREATE OR REPLACE FUNCTION public.clear_missing_chat_image_links(p_before timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  cleared integer;
BEGIN
  UPDATE public.messages m
  SET media_url = NULL
  WHERE m.content_type = 'image'
    AND m.created_at < p_before
    AND m.media_url LIKE '/api/media/chat-media/%'
    -- Percent-encoded names cannot be compared with storage names here.
    AND pg_catalog.strpos(m.media_url, '%') = 0
    AND NOT EXISTS (
      SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'chat-media'
        AND m.media_url = '/api/media/chat-media/' || o.name
    );
  GET DIAGNOSTICS cleared = ROW_COUNT;
  RETURN cleared;
END;
$$;

REVOKE ALL ON FUNCTION public.list_expired_chat_images(timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clear_missing_chat_image_links(timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_expired_chat_images(timestamptz, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.clear_missing_chat_image_links(timestamptz) TO service_role;

-- Fridays 01:00 UTC. Uses the same Vault secret as the automation scheduler.
select cron.schedule(
  'wacrm-weekly-image-cleanup',
  '0 1 * * 5',
  $job$
    do $body$
    declare
      scheduler_secret text;
    begin
      select decrypted_secret into scheduler_secret
      from vault.decrypted_secrets
      where name = 'wacrm_automation_cron_secret';

      if scheduler_secret is null or scheduler_secret = '' then
        raise exception 'wacrm_automation_cron_secret is missing from Vault';
      end if;

      perform net.http_post(
        url := 'https://wacrm-sage-beta.vercel.app/api/storage/image-cleanup',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', scheduler_secret
        ),
        timeout_milliseconds := 60000
      );
    end
    $body$;
  $job$
);
