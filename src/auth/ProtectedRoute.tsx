import { ReserveAccess } from "./ReserveAccess";
import { Fragment } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import { canEnter } from "./access";
import { sessionIsCurrent } from "./session";
import { AccessNotice, Authenticator, Onboarding, InvitationReview } from "./Authentication";
import { AuthLayout, Loading } from "./AuthLayout";
import { ForgotPassword, LostAuthenticator } from "./RecoveryPages";
import { forgotPath, lostPath } from "./recovery";
import { LoginPage } from "../pages/LoginPage";

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const auth = useAuth();
  const { stage, session, signOut, refreshRoles } = auth;
  const { pathname } = useLocation();
  if (auth.passwordChange === "warning") return <AuthLayout title="Password updated"
    description="We couldn’t confirm sign-out on all devices. Try signing out again and contact your organization owner if the problem continues.">
    <button className="entry-action" onClick={async () => {
      await signOut();
      auth.setPasswordChange(null);
    }}>Sign out</button>
  </AuthLayout>;
  if (pathname === lostPath) return <LostAuthenticator/>;
  if (stage === "checking") return <Loading/>;
  if (stage === "signed-out" || (session && !sessionIsCurrent(session.expires_at))) {
    if (pathname === forgotPath) return <ForgotPassword/>;
    return pathname === "/login" ? <LoginPage changed={auth.passwordChange === "complete"}/> : <Navigate to="/login" replace/>;
  }
  if(stage==="reserve" && session && auth.aal==="aal2")return <ReserveAccess key={session.user.id} token={session.access_token} exit={signOut}/>;
  if (canEnter(auth)) {
    if (pathname === "/login" || pathname.startsWith("/auth/")) return <Navigate to="/" replace/>;
    return <Fragment key={session!.user.id}>{children}</Fragment>;
  }
  if (session && stage === "review" && auth.offers?.length) return <InvitationReview key={session.user.id} offers={auth.offers}/>;
  if (session && stage === "password") return <Onboarding key={session.user.id}/>;
  if (session && stage === "mfa") return <Authenticator key={session.user.id}/>;
  if (stage === "reauthenticate" || stage === "denied") return <AccessNotice kind={stage} onExit={signOut}/>;
  return <AccessNotice kind={stage === "pending" ? stage : "error"} retry={refreshRoles} onExit={signOut}/>;
}
