import type { SupabaseClient } from "@supabase/supabase-js";

export async function verifySelected(client: SupabaseClient, current: () => Promise<boolean>, factorId: string, code: string) {
  if (!factorId || !/^\d{6}$/.test(code) || !await current()) return false;
  const challenge = await client.auth.mfa.challenge({ factorId });
  if (challenge.error || !await current()) return false;
  const result = await client.auth.mfa.verify({ factorId, challengeId: challenge.data.id, code });
  return !result.error;
}
