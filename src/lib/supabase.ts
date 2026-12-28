import { createClient } from "@supabase/supabase-js";

import { developmentProject } from "./environment";

import { recoveryCode, recoveryStorage, resetPath } from "../auth/recovery";
import { isInvitationCallback } from "../auth/session";

// Read before the SDK consumes the redirect fragment.
export const resetPage = window.location.pathname === resetPath;
let callback = resetPage ? recoveryCode(new URL(window.location.href)) : null;
export function takeRecoveryCode() {
  const code = callback;
  callback = null;
  return code;
}
if (resetPage) window.history.replaceState(null, "", resetPath);
export const invitationCallback = !resetPage && isInvitationCallback(window.location.hash, window.location.origin + window.location.pathname + window.location.search);

const url = import.meta.env.VITE_SUPABASE_URL === developmentProject ? developmentProject : undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  console.warn("Supabase is not configured. Real artist data must remain disabled.");
}

export function isolatedClient(recovery = false) {
  if (!url || !anonKey) throw Error();
  const storageKey = "evolve-private-" + crypto.randomUUID();
  return createClient(url, anonKey, { auth: {
    storageKey, autoRefreshToken: false, detectSessionInUrl: false,
    persistSession: recovery, flowType: "pkce",
    storage: recovery ? recoveryStorage(storageKey, localStorage) : undefined,
  }});
}

export function permissionClient(token: string) {
  if (!url || !anonKey) throw new Error("Missing development configuration");
  return createClient(url, anonKey, { accessToken: async () => token });
}

export const supabase = url && anonKey ? createClient(url, anonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: !resetPage && invitationCallback
  }
}) : null;
