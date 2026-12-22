import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { invitationCallback, supabase } from "../lib/supabase";
import { experienceForRoles, type Experience, type PlatformRole } from "./roles";
import { clearInvitationPassword, invitationPasswordRequired } from "./session";

type Aal = "aal1" | "aal2" | null;

type AuthContextValue = {
  session: Session | null;
  user: User | null;
  loading: boolean;
  aal: Aal;
  roles: PlatformRole[];
  platformAdmin: boolean;
  needsPassword: boolean;
  passwordSaved: () => void;
  experience: Experience;
  refreshAal: () => Promise<void>;
  refreshRoles: () => Promise<void>;
  hasAnyRole: (...allowed: PlatformRole[]) => boolean;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function normalizeAal(value: string | null | undefined): Aal {
  return value === "aal2" ? "aal2" : value === "aal1" ? "aal1" : null;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [aal, setAal] = useState<Aal>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const pendingInvitation = useRef(invitationCallback);
  const [platformAdmin, setPlatformAdmin] = useState(false);
  const [roles, setRoles] = useState<PlatformRole[]>([]);

  const syncPasswordRequirement = (current: Session) => {
    setNeedsPassword(invitationPasswordRequired(localStorage, current.user.id, pendingInvitation.current));
    pendingInvitation.current = false;
  };

  const refreshAal = async () => {
    if (!supabase) return setAal(null);
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    setAal(normalizeAal(data?.currentLevel));
  };

  const refreshRoles = async () => {
    if (!supabase) return;
    const { data: { session: current } } = await supabase.auth.getSession();
    if (!current) return;
    // Claims pending invitations for the confirmed email; absent before migration 0006.
    await supabase.rpc("accept_invitations").then(() => undefined, () => undefined);
    const [{ data: orgRoles }, { data: artistRoles }, admin] = await Promise.all([
      supabase.from("organization_memberships").select("role").eq("user_id", current.user.id),
      supabase.from("artist_memberships").select("role").eq("user_id", current.user.id),
      supabase.rpc("is_platform_admin"),
    ]);
    if ((await supabase.auth.getSession()).data.session?.user.id !== current.user.id) return;
    setPlatformAdmin(admin.data === true);
    const combined = [...(orgRoles ?? []), ...(artistRoles ?? [])]
      .map(row => row.role as PlatformRole);
    setRoles(Array.from(new Set(combined)));
  };

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session);
      if (data.session) {
        syncPasswordRequirement(data.session);
        await Promise.all([refreshAal(), refreshRoles()]);
      }
      setLoading(false);
    });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) {
        syncPasswordRequirement(nextSession);
        void refreshAal();
        void refreshRoles();
      } else {
        setAal(null);
        setRoles([]);
        setPlatformAdmin(false);
        setNeedsPassword(false);
      }
    });

    return () => subscription.subscription.unsubscribe();
  }, []);

  const experience = experienceForRoles(roles, platformAdmin);

  const value = useMemo<AuthContextValue>(() => ({
    session,
    user: session?.user ?? null,
    loading,
    aal,
    roles,
    platformAdmin,
    needsPassword,
    passwordSaved: () => {
      if (session?.user.id) clearInvitationPassword(localStorage, session.user.id);
      setNeedsPassword(false);
    },
    experience,
    refreshAal,
    refreshRoles,
    hasAnyRole: (...allowed) => allowed.some(role => roles.includes(role)),
    signOut: async () => { if (supabase) await supabase.auth.signOut(); },
  }), [session, loading, aal, roles, platformAdmin, needsPassword, experience]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
