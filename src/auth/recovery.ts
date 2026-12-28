import type { Session, SupabaseClient, User } from "@supabase/supabase-js";
import { developmentProject } from "../lib/environment";
import { sessionIsCurrent } from "./session";

export const resetPath = "/auth/reset-password";
export const forgotPath = "/auth/forgot-password";
export const lostPath = "/auth/lost-authenticator";
const origins = new Set(["https://voice-app-dev.netlify.app", "http://localhost:5173", "http://127.0.0.1:5173"]);

export function resetDestination(origin: string) {
  return origins.has(origin) ? origin + resetPath : null;
}

export function recoveryCode(url: URL) {
  const values = url.searchParams.getAll("code");
  return resetDestination(url.origin) === url.origin + url.pathname && !url.hash &&
    values.length === 1 && Array.from(url.searchParams.keys()).length === 1 &&
    /^[a-zA-Z0-9_-]{8,512}$/.test(values[0]) ? values[0] : null;
}

// Persist only SDK PKCE verifiers across the email round trip. Sessions stay
// in this page's memory and use an independent broadcast channel.
export function recoveryStorage(key: string, storage: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  const memory = new Map<string, string>();
  const slot = (name: string) => name.startsWith(key + "-") && name.endsWith("-code-verifier")
    ? "evolve-dev-reset" + name.slice(key.length) : null;
  return {
    getItem(name: string) {
      const id = slot(name);
      return id ? storage.getItem(id) : memory.get(name) ?? null;
    },
    setItem(name: string, value: string) {
      const id = slot(name);
      if (id) storage.setItem(id, value);
      else memory.set(name, value);
    },
    removeItem(name: string) {
      const id = slot(name);
      if (id) storage.removeItem(id);
      else memory.delete(name);
    },
  };
}

export async function exchangeRecovery(client: SupabaseClient, code: string) {
  let recoveryToken: string | undefined;
  const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") recoveryToken = session?.access_token;
  });
  try {
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (error || !recoveryToken || !data.session || data.session.access_token !== recoveryToken) throw Error();
    return await validateIdentity(client, data.session);
  } finally {
    subscription.unsubscribe();
  }
}

async function validateIdentity(client: SupabaseClient, session: Session, requireMfa = false) {
  const token = session.access_token;
  const [identity, jwt] = await Promise.all([client.auth.getUser(token), client.auth.getClaims(token)]);
  const user = identity.data.user;
  const claims = jwt.data?.claims;
  if (identity.error || jwt.error || !user || !claims || claims.sub !== user.id || user.id !== session.user.id ||
      claims.iss !== developmentProject + "/auth/v1" || claims.aud !== "authenticated" ||
      claims.role !== "authenticated" || !sessionIsCurrent(claims.exp) || claims.exp !== session.expires_at ||
      (claims.aal !== "aal1" && claims.aal !== "aal2") || (requireMfa && claims.aal !== "aal2")) throw Error();
  return { user, session };
}

export function verifiedMethods(user: User) {
  return (user.factors ?? []).filter(f => f.status === "verified");
}

export async function proveFactor(client: SupabaseClient, user: User, factorId: string, code: string) {
  if (!verifiedMethods(user).some(f => f.factor_type === "totp" && f.id === factorId) ||
      !/^[0-9]{6}$/.test(code)) throw Error();
  const result = await client.auth.mfa.challengeAndVerify({ factorId, code });
  if (result.error) throw Error();
  const { data, error } = await client.auth.getSession();
  if (error || !data.session || data.session.user.id !== user.id) throw Error();
  return validateIdentity(client, data.session, true);
}

export function passwordProblem(password: string, confirm: string, current?: string) {
  if (Array.from(password).length < 12) return "Use at least 12 characters.";
  if (password !== confirm) return "The passwords don’t match.";
  if (current === password) return "Choose a different password.";
  return "";
}

export async function savePassword(client: SupabaseClient, identity: { user: User; session: Session },
  password: string, current?: string) {
  const { user, session } = identity;
  const live = await client.auth.getSession();
  if (live.error || live.data.session?.access_token !== session.access_token) throw Error();
  const fresh = await validateIdentity(client, session, !!current || verifiedMethods(user).length > 0);
  if (fresh.user.id !== user.id || (!verifiedMethods(user).length && verifiedMethods(fresh.user).length)) throw Error();
  const result = await client.auth.updateUser(current ? { password, current_password: current } : { password });
  if (result.error || result.data.user.id !== user.id) throw Error();
}

export async function revokeSessions(client: SupabaseClient, main: SupabaseClient | null, id: string) {
  let complete = true;
  try { if ((await client.auth.signOut({scope:"global"})).error) complete = false; }
  catch { complete = false; }
  try {
    const existing = await main?.auth.getSession();
    if (existing?.error) complete = false;
    if (main && existing?.data.session?.user.id === id &&
        (await main.auth.signOut({scope:"local"})).error) complete = false;
  } catch { complete = false; }
  return complete;
}
