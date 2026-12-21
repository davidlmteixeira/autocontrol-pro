const SESSION_KEY = 'autocontrol_cloud_session_v1';

export function getCloudSession() {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

export function saveCloudSession(session) {
  try {
    if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(SESSION_KEY);
  } catch (err) {
    // ignora erro de armazenamento
  }
}

function cleanUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export async function cloudSignIn(url, anonKey, email, password) {
  const base = cleanUrl(url);
  const key = String(anonKey || '').trim();
  const res = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: key },
    body: JSON.stringify({ email: String(email || '').trim(), password: String(password || '') })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.msg || 'Falha no login do Supabase.');
  const session = {
    url: base,
    anonKey: key,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    userId: data.user && data.user.id,
    email: data.user && data.user.email
  };
  saveCloudSession(session);
  return session;
}

export function cloudSignOut() {
  saveCloudSession(null);
}

async function refreshIfNeeded(session) {
  const res = await fetch(`${session.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: session.anonKey },
    body: JSON.stringify({ refresh_token: session.refreshToken })
  });
  if (!res.ok) return null;
  const data = await res.json();
  const updated = {
    ...session,
    accessToken: data.access_token,
    refreshToken: data.refresh_token
  };
  saveCloudSession(updated);
  return updated;
}

export async function cloudPushState(state) {
  let session = getCloudSession();
  if (!session || !session.accessToken) return { ok: false, reason: 'no_session' };

  const send = (s) => fetch(`${s.url}/rest/v1/autocontrol_sync?on_conflict=user_id`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: s.anonKey,
      Authorization: `Bearer ${s.accessToken}`,
      Prefer: 'resolution=merge-duplicates,return=minimal'
    },
    body: JSON.stringify({
      user_id: s.userId,
      payload: state,
      updated_at: new Date().toISOString()
    })
  });

  let res = await send(session);
  if (res.status === 401) {
    const refreshed = await refreshIfNeeded(session);
    if (!refreshed) return { ok: false, reason: 'auth_expired' };
    res = await send(refreshed);
  }
  if (!res.ok) return { ok: false, reason: `http_${res.status}` };
  return { ok: true };
}

export async function cloudPullState() {
  let session = getCloudSession();
  if (!session || !session.accessToken) return { ok: false, reason: 'no_session' };

  const load = (s) => fetch(`${s.url}/rest/v1/autocontrol_sync?select=payload,updated_at&limit=1`, {
    headers: { apikey: s.anonKey, Authorization: `Bearer ${s.accessToken}` }
  });

  let res = await load(session);
  if (res.status === 401) {
    const refreshed = await refreshIfNeeded(session);
    if (!refreshed) return { ok: false, reason: 'auth_expired' };
    res = await load(refreshed);
  }
  if (!res.ok) return { ok: false, reason: `http_${res.status}` };
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) return { ok: true, data: null };
  return { ok: true, data: rows[0].payload, updatedAt: rows[0].updated_at };
}
