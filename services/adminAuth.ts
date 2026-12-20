// The Claude-backed agent functions (/api/supervisor, /api/catalog-agent,
// /api/message-agent, /api/tax-advisor) only answer a signed-in admin, so the
// API credit can't be spent by anyone who finds the URL. This gets the header
// they check, the same way services/push.ts does for /api/notify-rider.
import { supabase } from '../lib/supabase';

export const SESSION_EXPIRED = 'Your session expired — sign in again.';

/** `{ Authorization: 'Bearer <token>' }`, or null when nobody is signed in. */
export async function adminAuthHeader(): Promise<Record<string, string> | null> {
  const { data } = await supabase.auth.getSession();
  const jwt = data?.session?.access_token;
  return jwt ? { Authorization: `Bearer ${jwt}` } : null;
}
