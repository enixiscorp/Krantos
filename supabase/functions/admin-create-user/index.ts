// ============================================================
// Edge Function: admin-create-user
// Crée un utilisateur Supabase Auth + une ligne admin_users
// Génère un lien de connexion unique (magic link / reset link)
// Réservé aux super_admin authentifiés.
// ============================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req: Request) => {
  // ── CORS pre-flight ──────────────────────────────────────────────────────
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    // ── Vérification du token du super admin ────────────────────────────────
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return new Response(JSON.stringify({ error: 'Non autorisé' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const callerToken = authHeader.replace('Bearer ', '');

    // Client public pour vérifier l'appelant
    const supabasePublic = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
    );

    const { data: callerData, error: callerError } = await supabasePublic.auth.getUser(callerToken);
    if (callerError || !callerData.user) {
      return new Response(JSON.stringify({ error: 'Token invalide' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const callerId = callerData.user.id;
    const callerEmail = callerData.user.email ?? '';

    // Client admin (service role) pour les opérations privilégiées
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    // Vérifier que l'appelant est super_admin ou admin_principal
    const isMasterAdmin = callerEmail === Deno.env.get('MASTER_ADMIN_EMAIL') ||
                          callerEmail === 'contacteccorp@gmail.com';

    if (!isMasterAdmin) {
      // Vérifier via la table admin_users
      const { data: callerAdminRow } = await supabaseAdmin
        .from('admin_users')
        .select('role')
        .eq('auth_user_id', callerId)
        .maybeSingle();

      if (!callerAdminRow || !['super_admin', 'admin_principal'].includes(callerAdminRow.role)) {
        // Vérifier via profiles
        const { data: callerProfile } = await supabaseAdmin
          .from('profiles')
          .select('role')
          .eq('id', callerId)
          .maybeSingle();

        if (!callerProfile || !['super_admin', 'admin'].includes(callerProfile.role)) {
          return new Response(JSON.stringify({ error: 'Droits insuffisants. Réservé au super administrateur.' }), {
            status: 403,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }
    }

    // ── Lecture du body ──────────────────────────────────────────────────────
    const body = await req.json() as {
      first_name?: string;
      last_name?: string;
      email?: string;
      role?: string;
      phone?: string;
      admin_user_id?: string; // Pour la suppression
    };

    // ── Gestion DELETE (révocation d'accès) ──────────────────────────────────
    if (req.method === 'DELETE') {
      const { admin_user_id } = body;
      if (!admin_user_id) {
        return new Response(JSON.stringify({ error: 'admin_user_id requis' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Récupérer l'auth_user_id avant suppression
      const { data: adminRow } = await supabaseAdmin
        .from('admin_users')
        .select('auth_user_id')
        .eq('id', admin_user_id)
        .maybeSingle();

      const { error: deleteError } = await supabaseAdmin
        .from('admin_users')
        .delete()
        .eq('id', admin_user_id);

      if (deleteError) {
        return new Response(JSON.stringify({ error: deleteError.message }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Optionnel : désactiver l'utilisateur Auth (sans le supprimer)
      if (adminRow?.auth_user_id) {
        await supabaseAdmin.auth.admin.updateUserById(adminRow.auth_user_id, {
          ban_duration: 'none', // On ne banne pas, juste révocation de la ligne admin_users
        });
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { first_name, last_name, email, role, phone } = body;

    if (!email || !first_name) {
      return new Response(JSON.stringify({ error: 'email et first_name sont requis' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Normaliser le rôle — accepter les deux nomenclatures
    const normalizeRole = (r: string): string => {
      const map: Record<string, string> = {
        collaborator: 'admin_collaborateur',
        admin: 'admin_principal',
        super_admin: 'admin_principal', // On ne crée jamais de super_admin via UI
        admin_collaborateur: 'admin_collaborateur',
        admin_principal: 'admin_principal',
      };
      return map[r] ?? 'admin_collaborateur';
    };

    const normalizedRole = normalizeRole(role ?? 'admin_collaborateur');
    const fullName = `${first_name} ${last_name ?? ''}`.trim();

    // ── Vérifier si l'email existe déjà ─────────────────────────────────────
    const { data: existingUsers } = await supabaseAdmin.auth.admin.listUsers();
    const existingUser = existingUsers?.users?.find(u => u.email === email);

    let authUserId: string;
    let loginLink: string | null = null;

    if (existingUser) {
      // L'utilisateur Auth existe déjà — on réutilise son ID
      authUserId = existingUser.id;
    } else {
      // ── Créer l'utilisateur dans Supabase Auth ───────────────────────────
      const { data: newAuthUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
        email,
        email_confirm: true,
        user_metadata: { first_name, last_name: last_name ?? '', role: normalizedRole },
      });

      if (createError || !newAuthUser.user) {
        return new Response(JSON.stringify({ error: createError?.message ?? 'Erreur création Auth' }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      authUserId = newAuthUser.user.id;
    }

    // ── Générer un magic link de connexion unique ────────────────────────────
    try {
      const redirectTo = `${Deno.env.get('APP_URL') ?? 'https://krantos.vercel.app'}/admin-login`;
      const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
        type: 'magiclink',
        email,
        options: { redirectTo },
      });

      if (!linkError && linkData?.properties?.action_link) {
        loginLink = linkData.properties.action_link;
      }
    } catch {
      // Non bloquant : on continue sans le lien
    }

    // ── Insérer dans admin_users (via service role, contourne RLS) ───────────
    // Vérifier si une ligne existe déjà pour cet auth_user_id
    const { data: existingAdminRow } = await supabaseAdmin
      .from('admin_users')
      .select('id')
      .eq('auth_user_id', authUserId)
      .maybeSingle();

    if (!existingAdminRow) {
      const { error: insertError } = await supabaseAdmin
        .from('admin_users')
        .insert({
          auth_user_id: authUserId,
          role: normalizedRole,
          name: fullName,
          email,
          created_by: null, // On ne trace pas le créateur pour simplifier
        });

      if (insertError) {
        // Si l'erreur est un doublon d'email, on l'ignore (cas de re-invitation)
        if (!insertError.message.includes('duplicate')) {
          return new Response(JSON.stringify({ error: `Erreur insertion admin_users : ${insertError.message}` }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }
    } else {
      // Mettre à jour le rôle si la ligne existe
      await supabaseAdmin
        .from('admin_users')
        .update({ role: normalizedRole, name: fullName })
        .eq('auth_user_id', authUserId);
    }

    // ── Mettre à jour le profil (si la table profiles existe) ───────────────
    await supabaseAdmin
      .from('profiles')
      .upsert({
        id: authUserId,
        first_name,
        last_name: last_name ?? '',
        phone: phone ?? null,
        role: normalizedRole === 'admin_principal' ? 'admin' : 'admin',
      }, { onConflict: 'id' })
      .maybeSingle();

    // ── Réponse ──────────────────────────────────────────────────────────────
    return new Response(
      JSON.stringify({
        success: true,
        user_id: authUserId,
        email,
        name: fullName,
        role: normalizedRole,
        login_link: loginLink,
        // Alias pour compatibilité avec le code front existant
        password_reset_link: loginLink,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur interne';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
