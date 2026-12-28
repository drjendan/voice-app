import { createContext, useContext, useEffect, useRef, useState } from "react";
import { invitationCallback, permissionClient, supabase } from "../lib/supabase";
import { experienceForRoles, type PlatformRole } from "./roles";
import { clearInvitationPassword, invitationPasswordRequired, sessionIsCurrent } from "./session";
import { accessCoordinator, locked, resolveAccess } from "./access";

function useAccessState() {
  const [passwordChange, setPasswordChange] = useState<"complete" | "warning" | null>(null);
  const [access, setAccess] = useState(() => locked("checking"));
  const setupToken = useRef<string>();
  const signedOut = useRef(false);
  const [controller] = useState(() => accessCoordinator(snapshot => {
    signedOut.current = snapshot.stage === "signed-out";
    setupToken.current = snapshot.stage === "mfa" || snapshot.stage === "password"
      ? snapshot.session?.access_token : undefined;
    setAccess(snapshot);
  }));
  const pendingInvitation = useRef(invitationCallback);
  const client = supabase;

  const refresh = () => controller.refresh(async current => {
    if (!client) return locked("signed-out");
    // Leave the auth event callback before calling SDK methods that acquire its lock.
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!current()) return locked("checking");
    const { data: { session }, error } = await client.auth.getSession();
    if (!current() || error) return locked("error");
    if (!session || !sessionIsCurrent(session.expires_at)) return locked("signed-out");
    const result = await resolveAccess(client, permissionClient, session, current, id => {
      const required = invitationPasswordRequired(localStorage, id, pendingInvitation.current);
      pendingInvitation.current = false;
      return required;
    });
    if (!current()) return locked("checking");
    const latest = await client.auth.getSession();
    return !latest.error && latest.data.session?.access_token === session.access_token
      ? result : locked("error");
  });

  useEffect(() => {
    const subscription = client?.auth.onAuthStateChange((event, next) => {
      // Refocusing the window after scanning a QR code can repeat SIGNED_IN.
      if (event === "SIGNED_IN" && next && next.access_token === setupToken.current &&
          sessionIsCurrent(next.expires_at)) return;
      if (event === "SIGNED_OUT") pendingInvitation.current = false;
      if (!next) {
        signedOut.current = true;
        setupToken.current = undefined;
        controller.invalidate();
        setAccess(locked("signed-out"));
      } else {
        if (event === "SIGNED_IN") setPasswordChange(null);
        void refresh();
      }
    });
    void refresh();
    const resume = async () => {
      // Do not clear a signed-out user's form when switching to a password manager.
      // Cross-tab sign-ins still arrive through onAuthStateChange.
      if (document.hidden || signedOut.current) return;
      if (!setupToken.current) return refresh();
      const previous = setupToken.current;
      const result = await client?.auth.getSession();
      if (setupToken.current === previous && (result?.data.session?.access_token !== previous ||
          !sessionIsCurrent(result.data.session.expires_at))) void refresh();
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", restore);
    return () => {
      controller.invalidate();
      subscription?.data.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", restore);
    };
  }, [client, controller]);

  const endSession = async (scope: "local" | "global") => {
    setupToken.current = undefined;
    controller.invalidate();
    setAccess(locked("checking"));
    try {
      const result = await client?.auth.signOut({ scope });
      if (result?.error) throw result.error;
      // SIGNED_OUT clears the snapshot.
      if (!client) setAccess(locked("signed-out"));
    } catch {
      setAccess(locked("error"));
    }
  };
  const { session, roles, platformAdmin, stage } = access;
  return {
    ...access, user: session?.user ?? null,
    experience: experienceForRoles(roles, platformAdmin),
    needsPassword: stage === "password",
    passwordSaved: async () => {
      if (session) clearInvitationPassword(localStorage, session.user.id);
      await endSession("local");
    },
    refreshRoles: refresh,
    hasAnyRole: (...allowed: PlatformRole[]) => allowed.some(role => roles.includes(role)),
    passwordChange, setPasswordChange,
    signOutHere: () => endSession("local"),
    signOut: () => endSession("global"),
  };
}

const AuthContext = createContext<ReturnType<typeof useAccessState> | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  return <AuthContext.Provider value={useAccessState()}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
