-- saved_reports_table.sql — Optional cloud persistence for Custom Reports built
-- in CAPOTBOOKS Report Center ("Advanced Reporting").
-- Safe to run multiple times (idempotent). The frontend automatically falls back
-- to localStorage if this table has not been created yet.

CREATE TABLE IF NOT EXISTS public.saved_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  definition JSONB NOT NULL,
  is_favorite BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_saved_reports_user_client
  ON public.saved_reports (user_id, client_id, updated_at DESC);

ALTER TABLE public.saved_reports ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_reports' AND policyname = 'saved_reports_select_own'
  ) THEN
    CREATE POLICY saved_reports_select_own
      ON public.saved_reports FOR SELECT
      USING (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_reports' AND policyname = 'saved_reports_insert_own'
  ) THEN
    CREATE POLICY saved_reports_insert_own
      ON public.saved_reports FOR INSERT
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_reports' AND policyname = 'saved_reports_update_own'
  ) THEN
    CREATE POLICY saved_reports_update_own
      ON public.saved_reports FOR UPDATE
      USING (auth.uid() = user_id)
      WITH CHECK (auth.uid() = user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_reports' AND policyname = 'saved_reports_delete_own'
  ) THEN
    CREATE POLICY saved_reports_delete_own
      ON public.saved_reports FOR DELETE
      USING (auth.uid() = user_id);
  END IF;
END
$$;
