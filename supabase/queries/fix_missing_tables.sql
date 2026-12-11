-- ============================================================
-- Krantos — Script de correction des tables manquantes
-- À copier en entier dans Supabase > SQL Editor > Run
-- Idempotent : peut être relancé sans risque.
-- ============================================================

-- ─────────────────────────────────────────────────────────────
-- 1. Table push_subscriptions (notifications push web)
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
    id           UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id      UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    subscription JSONB NOT NULL,
    created_at   TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc', now()) NOT NULL,
    UNIQUE(user_id, subscription)
);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage their own push subscriptions" ON public.push_subscriptions;
CREATE POLICY "Users can manage their own push subscriptions"
    ON public.push_subscriptions
    FOR ALL
    TO authenticated
    USING  (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

-- Service role full access (edge functions)
DROP POLICY IF EXISTS "Service role full access push_subscriptions" ON public.push_subscriptions;
CREATE POLICY "Service role full access push_subscriptions"
    ON public.push_subscriptions
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON public.push_subscriptions(user_id);

-- ─────────────────────────────────────────────────────────────
-- 2. Colonnes manquantes dans admin_users
--    (phone, archived_at, archived_by, previous_profile_role)
-- ─────────────────────────────────────────────────────────────
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS phone               text;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS archived_at         timestamptz;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS archived_by         uuid;
ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS previous_profile_role text;

-- ─────────────────────────────────────────────────────────────
-- 3. Types enum si absents
-- ─────────────────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE public.admin_role_enum AS ENUM ('super_admin', 'admin_principal', 'admin_collaborateur');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─────────────────────────────────────────────────────────────
-- 4. Helpers pour la gestion de l'équipe admin
-- ─────────────────────────────────────────────────────────────

-- is_main_admin
CREATE OR REPLACE FUNCTION public.is_main_admin(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, auth AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id AND role::text = 'super_admin')
      OR EXISTS (SELECT 1 FROM auth.users  WHERE id = p_user_id AND lower(email) = 'contacteccorp@gmail.com');
$$;

-- current_staff_role
CREATE OR REPLACE FUNCTION public.current_staff_role()
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_role text;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  IF public.is_main_admin(auth.uid()) THEN RETURN 'main'; END IF;
  SELECT role::text INTO v_role FROM public.admin_users
   WHERE auth_user_id = auth.uid() AND archived_at IS NULL;
  IF v_role IS NULL
     AND EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text = 'admin')
     AND NOT EXISTS (SELECT 1 FROM public.admin_users WHERE auth_user_id = auth.uid())
  THEN v_role := 'admin_collaborateur'; END IF;
  RETURN v_role;
END;
$$;

-- ─────────────────────────────────────────────────────────────
-- 5. Politique RLS admin_users (remplace l'ancienne récursive)
-- ─────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "admin_users_authenticated_read" ON public.admin_users;
CREATE POLICY "admin_users_authenticated_read"
    ON public.admin_users FOR SELECT TO authenticated
    USING (public.current_staff_role() IS NOT NULL OR auth_user_id = auth.uid());

-- ─────────────────────────────────────────────────────────────
-- 6. Fonctions de gestion d'équipe (modifier, archiver, restaurer)
-- ─────────────────────────────────────────────────────────────

-- Vieille signature à supprimer avant recréation
DROP FUNCTION IF EXISTS public.update_admin_user(uuid, text, text, public.admin_role_enum);

CREATE OR REPLACE FUNCTION public.update_admin_user(
  p_admin_id uuid, p_name text, p_phone text DEFAULT NULL, p_role text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_caller text := public.current_staff_role();
  v_target public.admin_users%ROWTYPE;
  v_is_self boolean;
  v_name  text := trim(coalesce(p_name, ''));
  v_phone text := nullif(trim(coalesce(p_phone, '')), '');
  v_first text; v_last text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Accès refusé.';
  END IF;
  SELECT * INTO v_target FROM public.admin_users WHERE id = p_admin_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Utilisateur introuvable.'; END IF;
  v_is_self := (v_target.auth_user_id = auth.uid());

  -- Seul le super admin peut modifier un autre super admin
  IF (v_target.role = 'super_admin' OR lower(v_target.email) = 'contacteccorp@gmail.com') AND NOT v_is_self THEN
    RAISE EXCEPTION 'Impossible de modifier le compte principal.';
  END IF;
  -- Collaborateur peut seulement se modifier lui-même
  IF NOT v_is_self AND v_caller NOT IN ('main', 'super_admin', 'admin_principal') THEN
    RAISE EXCEPTION 'Droits insuffisants.';
  END IF;

  UPDATE public.admin_users
     SET name  = v_name,
         phone = v_phone,
         role  = CASE
                   WHEN p_role IS NULL OR v_is_self OR v_target.role::text = 'super_admin'
                        OR lower(v_target.email) = 'contacteccorp@gmail.com'
                   THEN v_target.role
                   WHEN p_role IN ('super_admin','admin_principal','admin_collaborateur')
                   THEN p_role::public.admin_role_enum
                   ELSE v_target.role
                 END
   WHERE id = p_admin_id;

  -- Mettre à jour le profil si c'est soi-même
  IF v_is_self THEN
    v_first := split_part(v_name, ' ', 1);
    v_last  := trim(substring(v_name FROM length(v_first) + 2));
    UPDATE public.profiles
       SET first_name = v_first, last_name = v_last, phone = v_phone
     WHERE id = auth.uid();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_my_staff_profile(
  p_first_name text, p_last_name text DEFAULT '', p_phone text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name  text := trim(concat_ws(' ', nullif(trim(p_first_name),''), nullif(trim(p_last_name),'')));
  v_phone text := nullif(trim(coalesce(p_phone,'')), '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Non authentifié.'; END IF;
  UPDATE public.profiles
     SET first_name = trim(p_first_name), last_name = trim(p_last_name), phone = v_phone
   WHERE id = auth.uid();
  UPDATE public.admin_users SET name = v_name, phone = v_phone WHERE auth_user_id = auth.uid();
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_admin_user(p_admin_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_target public.admin_users%ROWTYPE;
BEGIN
  IF NOT public.is_main_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Seul l''administrateur principal peut archiver un membre.';
  END IF;
  SELECT * INTO v_target FROM public.admin_users WHERE id = p_admin_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Utilisateur introuvable.'; END IF;
  IF v_target.role::text = 'super_admin' OR lower(v_target.email) = 'contacteccorp@gmail.com' THEN
    RAISE EXCEPTION 'Impossible d''archiver le compte principal.';
  END IF;
  UPDATE public.admin_users
     SET archived_at = now(), archived_by = auth.uid()
   WHERE id = p_admin_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_admin_user(p_admin_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_main_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Seul l''administrateur principal peut restaurer un membre.';
  END IF;
  UPDATE public.admin_users SET archived_at = NULL, archived_by = NULL WHERE id = p_admin_id;
END;
$$;

-- Révoquer l'accès public, donner aux utilisateurs authentifiés
REVOKE ALL ON FUNCTION public.update_admin_user(uuid,text,text,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_my_staff_profile(text,text,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_admin_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_admin_user(uuid)  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_admin_user(uuid,text,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_my_staff_profile(text,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_admin_user(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_admin_user(uuid)  TO authenticated;

-- ─────────────────────────────────────────────────────────────
-- 7. Colonnes produits manquantes (image_url, unit)
-- ─────────────────────────────────────────────────────────────
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS unit      text DEFAULT 'W';

-- ─────────────────────────────────────────────────────────────
-- 8. Recharger le cache PostgREST
-- ─────────────────────────────────────────────────────────────
NOTIFY pgrst, 'reload schema';
