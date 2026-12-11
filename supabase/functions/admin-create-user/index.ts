// ============================================================
// Edge Function: admin-create-user
// POST  → Crée ou réinvite un collaborateur/admin
// DELETE → Révoque l'accès (archive la ligne admin_users)
// ============================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (!['POST', 'DELETE'].includes(req.method)) return json({ error: 'Method not allowed' }, 405);

  // ── Auth : vérifier l'appelant ──────────────────────────────────────────
  const authHeader = req.headers.get('Authorization') ?? '';
  const callerToken = authHeader.replace('Bearer ', '').trim();
  if (!callerToken) return json({ error: 'Non autorisé : token manquant.' }, 401);

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
  const ANON_KEY    = Deno.env.get('SUPABASE_ANON_KEY')!;
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  // Client pour vérifier le token de l'appelant
  const clientForCaller = createClient(SUPABASE_URL, ANON_KEY);
  const { data: callerAuth, error: callerErr } = await clientForCaller.auth.getUser(callerToken);
  if (callerErr || !callerAuth?.user) return json({ error: 'Token invalide ou expiré.' }, 401);

  const callerEmail = callerAuth.user.email ?? '';
  const callerId    = callerAuth.user.id;

  // Client admin (service role) — contourne RLS
  const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Vérifier que l'appelant est autorisé
  const MASTER_EMAIL = 'contacteccorp@gmail.com';
  const isMaster = callerEmail.toLowerCase() === MASTER_EMAIL;

  if (!isMaster) {
    // Vérifier via admin_users
    const { data: callerRow } = await admin
      .from('admin_users')
      .select('role')
      .eq('auth_user_id', callerId)
      .maybeSingle();

    const callerRole = callerRow?.role ?? '';
    if (!['super_admin', 'admin_principal'].includes(callerRole)) {
      // Vérifier via profiles
      const { data: callerProfile } = await admin
        .from('profiles')
        .select('role')
        .eq('id', callerId)
        .maybeSingle();

      const profileRole = callerProfile?.role ?? '';
      if (!['super_admin', 'admin'].includes(profileRole)) {
        return json({ error: 'Accès refusé. Réservé au super administrateur.' }, 403);
      }
    }
  }

  // ── Lecture du body ─────────────────────────────────────────────────────
  let body: Record<string, string | undefined> = {};
  try { body = await req.json(); } catch { /* body vide ou invalide */ }

  // ── DELETE : révoquer un accès ──────────────────────────────────────────
  if (req.method === 'DELETE') {
    const { admin_user_id } = body;
    if (!admin_user_id) return json({ error: 'admin_user_id requis.' }, 400);

    const { error } = await admin
      .from('admin_users')
      .delete()
      .eq('id', admin_user_id);

    if (error) return json({ error: error.message }, 500);
    return json({ success: true });
  }

  // ── POST : créer ou réinviter ───────────────────────────────────────────
  const { first_name, last_name, email, role, phone } = body;

  if (!email?.trim() || !first_name?.trim()) {
    return json({ error: 'Les champs email et first_name sont requis.' }, 400);
  }

  const emailClean = email.trim().toLowerCase();
  const firstName  = first_name.trim();
  const lastName   = (last_name ?? '').trim();
  const fullName   = [firstName, lastName].filter(Boolean).join(' ');
  const phone_     = phone?.trim() || null;

  // Normaliser le rôle
  const ROLE_MAP: Record<string, string> = {
    admin_collaborateur: 'admin_collaborateur',
    admin_principal: 'admin_principal',
    collaborator: 'admin_collaborateur',
    admin: 'admin_principal',
    super_admin: 'admin_principal', // On ne crée jamais de super_admin via UI
  };
  const normalizedRole = ROLE_MAP[role ?? ''] ?? 'admin_collaborateur';

  console.log(`[admin-create-user] Creating: ${emailClean} (${normalizedRole})`);

  // ── 1. Trouver ou créer l'utilisateur Auth ──────────────────────────────
  // On cherche d'abord dans admin_users pour éviter listUsers()
  let authUserId: string | null = null;

  const { data: existingAdminRow } = await admin
    .from('admin_users')
    .select('id, auth_user_id')
    .eq('email', emailClean)
    .maybeSingle();

  if (existingAdminRow?.auth_user_id) {
    authUserId = existingAdminRow.auth_user_id;
    console.log(`[admin-create-user] Found existing admin_users row: ${authUserId}`);
  }

  if (!authUserId) {
    // Chercher dans profiles
    const { data: existingProfile } = await admin
      .from('profiles')
      .select('id')
      .eq('id', (await admin.from('profiles').select('id').limit(1)).data?.[0]?.id ?? '')
      .maybeSingle();
    // Approche plus directe : chercher l'email via auth.admin
    // On utilise getUserByEmail — disponible dans Supabase admin
    try {
      const { data: authListData } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const existing = authListData?.users?.find(u => u.email?.toLowerCase() === emailClean);
      if (existing) {
        authUserId = existing.id;
        console.log(`[admin-create-user] Found existing auth user: ${authUserId}`);
      }
    } catch (listErr) {
      console.warn('[admin-create-user] listUsers failed:', listErr);
      // On continue — on essaiera de créer, et si doublon on récupère l'erreur
    }
  }

  if (!authUserId) {
    // Créer l'utilisateur Auth
    const { data: newUser, error: createErr } = await admin.auth.admin.createUser({
      email: emailClean,
      email_confirm: true,
      user_metadata: { first_name: firstName, last_name: lastName, role: normalizedRole },
    });

    if (createErr) {
      // Peut arriver si l'email existe mais listUsers a échoué
      if (createErr.message?.toLowerCase().includes('already') || createErr.message?.toLowerCase().includes('exists')) {
        // On ne peut pas récupérer l'ID sans listUsers — retourner une erreur claire
        return json({
          error: `Un compte existe déjà avec l'email ${emailClean}. Si vous souhaitez lui redonner accès, utilisez "Renvoyer l'accès" depuis la liste.`,
        }, 409);
      }
      console.error('[admin-create-user] createUser error:', createErr);
      return json({ error: `Erreur création Auth : ${createErr.message}` }, 500);
    }

    authUserId = newUser.user!.id;
    console.log(`[admin-create-user] Created new auth user: ${authUserId}`);
  }

  // ── 2. Upsert dans admin_users ──────────────────────────────────────────
  if (existingAdminRow) {
    // Mettre à jour le rôle et le nom
    const { error: updateErr } = await admin
      .from('admin_users')
      .update({ role: normalizedRole, name: fullName, phone: phone_ ?? undefined })
      .eq('id', existingAdminRow.id);

    if (updateErr) {
      console.error('[admin-create-user] update admin_users error:', updateErr);
      return json({ error: `Erreur mise à jour admin_users : ${updateErr.message}` }, 500);
    }
    console.log(`[admin-create-user] Updated admin_users row: ${existingAdminRow.id}`);
  } else {
    // Insérer une nouvelle ligne
    const { error: insertErr } = await admin
      .from('admin_users')
      .insert({
        auth_user_id: authUserId,
        role: normalizedRole,
        name: fullName,
        email: emailClean,
        phone: phone_ ?? undefined,
      });

    if (insertErr) {
      // Doublon possible si la ligne a été créée entre-temps
      if (!insertErr.message?.includes('duplicate') && !insertErr.message?.includes('unique')) {
        console.error('[admin-create-user] insert admin_users error:', insertErr);
        return json({ error: `Erreur enregistrement : ${insertErr.message}` }, 500);
      }
      console.warn('[admin-create-user] Duplicate row (ignored):', insertErr.message);
    }
  }

  // ── 3. Upsert du profil ─────────────────────────────────────────────────
  const profileRole = normalizedRole === 'admin_principal' ? 'admin' : 'admin';
  await admin
    .from('profiles')
    .upsert({
      id: authUserId,
      first_name: firstName,
      last_name: lastName,
      phone: phone_,
      role: profileRole,
    }, { onConflict: 'id' });

  // ── 4. Générer un magic link de connexion ───────────────────────────────
  let loginLink: string | null = null;
  try {
    const appUrl = Deno.env.get('APP_URL') ?? 'https://krantos.vercel.app';
    const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email: emailClean,
      options: { redirectTo: `${appUrl}/admin-login` },
    });

    if (linkErr) {
      console.warn('[admin-create-user] generateLink error:', linkErr.message);
    } else if (linkData?.properties?.action_link) {
      loginLink = linkData.properties.action_link;
      console.log('[admin-create-user] Magic link generated successfully.');
    }
  } catch (linkEx) {
    console.warn('[admin-create-user] generateLink exception:', linkEx);
  }

  // ── Réponse ─────────────────────────────────────────────────────────────
  return json({
    success: true,
    user_id: authUserId,
    email: emailClean,
    name: fullName,
    role: normalizedRole,
    login_link: loginLink,
    password_reset_link: loginLink, // alias pour compatibilité
  });
});
