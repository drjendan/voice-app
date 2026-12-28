import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { developmentProject } from "../lib/environment";
import { isPlatformRole, type PlatformRole } from "./roles";
import { sessionIsCurrent } from "./session";

export type Stage = "checking" | "signed-out" | "password" | "reauthenticate" | "review" | "mfa" | "reserve" | "pending" | "denied" | "ready" | "error";
export type Offer = {
  invitation_id: string;
  organization_name: string;
  artist_name: string | null;
  role: PlatformRole;
  expires_at: string;
};

function validOffer(row: Offer) {
  return row && typeof row.invitation_id === "string" && row.invitation_id &&
    typeof row.organization_name === "string" && (row.artist_name === null || typeof row.artist_name === "string") &&
    isPlatformRole(row.role) && row.role !== "platform_owner" && Number.isFinite(Date.parse(row.expires_at));
}

export type Access = {
  offers?: Offer[];
  stage: Stage;
  session: Session | null;
  aal: "aal1" | "aal2" | null;
  roles: PlatformRole[];
  platformAdmin: boolean;
};

export function locked(stage: "checking" | "signed-out" | "error"): Access {
  return { stage, session: null, aal: null, roles: [], platformAdmin: false };
}

export function canEnter(access: Access) {
  return access.stage === "ready" && access.aal === "aal2" &&
    !!access.session?.user.id && sessionIsCurrent(access.session.expires_at) &&
    access.roles.every(isPlatformRole) && (access.platformAdmin || access.roles.length > 0);
}

export async function resolveAccess(
  client: SupabaseClient,
  permissions: (token: string) => SupabaseClient,
  session: Session,
  current: () => boolean,
  invitationPending: (id: string) => boolean,
): Promise<Access> {
  const token = session.access_token;
  const [jwt, identity] = await Promise.all([client.auth.getClaims(token), client.auth.getUser(token)]);
  const claims = jwt.data?.claims;
  const user = identity.data.user;
  if (!current() || jwt.error || identity.error || !user || !claims ||
      user.id !== claims.sub || user.id !== session.user.id ||
      claims.iss !== developmentProject + "/auth/v1" || claims.role !== "authenticated" ||
      claims.aud !== "authenticated" || claims.exp !== session.expires_at ||
      !sessionIsCurrent(claims.exp) || (claims.aal !== "aal1" && claims.aal !== "aal2")) {
    return locked("error");
  }

  const base: Access = { ...locked("checking"), session: { ...session, user }, aal: claims.aal === "aal2" ? "aal2" : "aal1" };
  // A callback or browser flag can request setup, never certify its completion.
  const password = claims.amr?.some(entry => (typeof entry === "string" ? entry : entry.method) === "password");
  const setup = invitationPending(user.id);
  if (!password) {
    // An Auth invitation timestamp is server-provided. It does not prove a pending
    // tenant invitation. The database still validates grants after password + MFA.
    return { ...base, stage: setup && user.invited_at ? "password" : "reauthenticate" };
  }
  if (claims.aal !== "aal2") return { ...base, stage: "mfa" };

  // Bind the invitation preview to the verified token, independent of SDK account changes.
  const db = permissions(token);
  const phase = import.meta.env.VITE_SECURITY_PHASE;
  if(phase==="reserve" || phase==="pilot"){
    const decision=await db.rpc("reserve_action",{reason:"access"});
    if(!current()||decision.error)return locked("error");
    if(decision.data==="reserve")return {...base,stage:"reserve"};
    if(decision.data!=="ordinary")return {...base,stage:"denied"};
    if(phase==="reserve"){
      // Before 0008 only the pre-existing platform administrator may enter.
      const admin=await db.rpc("is_platform_admin");
      if(!current()||admin.error)return locked("error");
      return admin.data===true?{...base,stage:"ready",platformAdmin:true}:{...base,stage:"pending"};
    }
  }
  const invites = await db.rpc("list_pending_invitations");
  if (!current() || invites.error || !Array.isArray(invites.data) || !invites.data.every(validOffer)) return locked("error");
  if (invites.data.length) return { ...base, stage: "review", offers: invites.data };
  const [org, artist, admin] = await Promise.all([
    db.from("organization_memberships").select("role").eq("user_id", user.id),
    db.from("artist_memberships").select("role").eq("user_id", user.id),
    db.rpc("is_platform_admin"),
  ]);
  if (!current() || org.error || artist.error || admin.error || typeof admin.data !== "boolean" ||
      !Array.isArray(org.data) || !Array.isArray(artist.data)) return locked("error");
  // Organization ownership cannot originate in an artist-scoped grant.
  if (artist.data.some(row => row.role === "platform_owner")) return { ...base, stage: "denied" };
  const roles: unknown[] = [...org.data, ...artist.data].map(row => row.role);
  if (!roles.every(isPlatformRole)) return { ...base, stage: "denied" };
  return { ...base, roles: [...new Set(roles)], platformAdmin: admin.data,
    stage: admin.data || roles.length ? "ready" : "pending" };
}

// Invalidate the whole snapshot on each event, even a same-user token rotation.
export function accessCoordinator(publish: (access: Access) => void) {
  let generation = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function invalidate() {
    generation++;
    clearTimeout(expiry);
  }
  async function refresh(read: (current: () => boolean) => Promise<Access>) {
    invalidate();
    const revision = generation;
    const current = () => generation === revision;
    publish(locked("checking"));
    try {
      const result = await read(current);
      if (!current()) return;
      if (result.session) {
        const deadline = (result.session.expires_at ?? 0) * 1000;
        if (!Number.isFinite(deadline) || deadline <= Date.now()) return publish(locked("signed-out"));
        // Browser timers overflow beyond a signed 32-bit delay.
        const schedule = () => {
          if (!current()) return;
          const remaining = deadline - Date.now();
          if (remaining <= 0) publish(locked("signed-out"));
          else expiry = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
        };
        schedule();
      }
      publish(result);
    } catch {
      if (current()) publish(locked("error"));
    }
  }
  return { refresh, invalidate };
}
