// Fujairah AWQAF: lets an app admin create sign-ins, set passwords and delete accounts.
// Supabase > Edge Functions, function name: fuj-accounts
// Supabase supplies the keys. Do not type any key into this file.
import { createClient } from 'npm:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) || '';
const firstKey = (json: string) => { try { const o = JSON.parse(json); return o.default || Object.values(o)[0] || ''; } catch { return ''; } };
const URL_ = env('SUPABASE_URL');
const SECRET = firstKey(env('SUPABASE_SECRET_KEYS')) || env('SUPABASE_SERVICE_ROLE_KEY');
const PUBLIC = firstKey(env('SUPABASE_PUBLISHABLE_KEYS')) || env('SUPABASE_ANON_KEY');
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

class Stop extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
const password = (v: unknown) => { if (typeof v !== 'string' || v.length < 8 || v.length > 72) throw new Stop(400, 'Password needs 8 to 72 characters.'); return v; };

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    // "caller" acts as the signed-in person, so the database rules apply to it. "admin" is used only after the check below.
    const authorization = req.headers.get('Authorization') || '';
    const caller = createClient(URL_, PUBLIC, { ...options, global: { headers: { Authorization: authorization } } });
    const { data: who } = await caller.auth.getUser(authorization.replace(/^Bearer /i, ''));
    if (!who?.user) throw new Stop(401, 'Please sign in again.');
    const { data: role, error: roleError } = await caller.rpc('fuj_role');
    if (roleError) throw roleError;
    if (role !== 'admin') throw new Stop(403, 'Only an admin can manage accounts.');
    const admin = createClient(URL_, SECRET, options);
    const b = await req.json().catch(() => ({}));

    if (b.action === 'create') {
      const email = String(b.email || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9._+-]*@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email) || email.length > 120) throw new Stop(400, 'Enter an email address, or a username of letters, numbers, dots, dashes or underscores.');
      if (email.endsWith('@uaq-awqaf.invalid')) throw new Stop(400, 'That address cannot be used here.');
      const { data, error } = await admin.auth.admin.createUser({ email, password: password(b.password), email_confirm: true });
      if (error) throw new Stop(400, error.code === 'email_exists' ? 'That username or email is already in use.' : `Could not create the account: ${error.message}`);
      const saved = await caller.rpc('fuj_save_account', { p_email: email, p_name: b.name, p_role: b.role, p_zones: b.zones || [] });
      if (saved.error) { await admin.auth.admin.deleteUser(data.user.id); throw new Stop(400, saved.error.message); }
      return reply(200, { ok: true });
    }

    // Only accounts of this app can be changed, never another app's users.
    const { data: target, error: targetError } = await caller.from('fuj_profiles').select('id').eq('id', String(b.id || '')).maybeSingle();
    if (targetError || !target) throw new Stop(404, 'That account no longer exists.');
    const other = await admin.from('uaq_profiles').select('id').eq('id', target.id).maybeSingle();
    if (other.error && other.error.code !== 'PGRST205') throw other.error;
    if (other.data) throw new Stop(400, 'That sign-in is also used by the UAQ app, so it is managed there.');

    if (b.action === 'password') {
      const { error } = await admin.auth.admin.updateUserById(target.id, { password: password(b.password) });
      if (error) throw new Stop(400, `Could not change the password: ${error.message}`);
      return reply(200, { ok: true });
    }
    if (b.action === 'delete') {
      if (target.id === who.user.id) throw new Stop(400, 'You cannot delete your own account.');
      const { error } = await admin.auth.admin.deleteUser(target.id);
      if (error) throw new Stop(400, `Could not delete the account: ${error.message}`);
      return reply(200, { ok: true });
    }
    throw new Stop(400, 'Unknown request.');
  } catch (e) {
    if (e instanceof Stop) return reply(e.status, { error: e.message });
    console.error(e);
    return reply(500, { error: 'Something went wrong. Please try again.' });
  }
});
