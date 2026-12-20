-- One row per customer message the support bot looked at: what it understood
-- and what it did. Also the bot's memory for "already answered", "waiting for
-- staff" and "asked a question". The customer's words are not copied here.
-- Server-side only.
CREATE TABLE public.support_bot_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  -- Unique, so a message is never answered twice.
  message_id uuid NOT NULL UNIQUE REFERENCES public.messages(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('preview', 'live')),
  --   working     being decided
  --   superseded  a newer message of the same burst answers for this one
  --   fallback    left to the automations
  --   silent      nothing sent on purpose
  --   sent        replied (in preview: would have replied)
  --   failed      the reply could not be sent
  --   settled     the key-release bot dealt with it
  status text NOT NULL DEFAULT 'working' CHECK (status IN (
    'working', 'superseded', 'fallback', 'silent', 'sent', 'failed', 'settled'
  )),
  choice text,
  chapter text,
  reply_id text,
  -- Why staff were asked, or null when they were not.
  alert_reason text,
  -- The question the reply asked, while an answer is expected.
  awaiting text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_support_bot_replies_conversation
  ON public.support_bot_replies (conversation_id, created_at DESC);

ALTER TABLE public.support_bot_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_bot_replies FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.support_bot_replies TO service_role;
