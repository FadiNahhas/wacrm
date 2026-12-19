-- One row per activation key a customer asked to free: what the key-release
-- bot decided and, when it asked staff, who decided. Server-side only: the
-- inbox reads and acts on it through /api/key-releases.
CREATE TABLE public.key_release_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  activation_key text NOT NULL CHECK (activation_key ~ '^[A-Z0-9]{6}$'),
  status text NOT NULL DEFAULT 'checking' CHECK (status IN (
    'checking', 'preview', 'released', 'duplicate', 'pending', 'releasing', 'dismissed'
  )),
  -- In preview: what the bot would have done ('release', 'duplicate' or a
  -- reason to ask). When pending: why staff are asked.
  reason text,
  last_activity_at timestamptz,
  requested_at timestamptz NOT NULL,
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, activation_key)
);

CREATE INDEX idx_key_release_requests_open
  ON public.key_release_requests (conversation_id, created_at)
  WHERE status IN ('checking', 'pending', 'releasing');

ALTER TABLE public.key_release_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.key_release_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.key_release_requests TO service_role;
