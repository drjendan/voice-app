import { verifySelected } from "./verifySelected";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { passwordProblem } from "./recovery";
import type { Offer } from "./access";
import { permissionClient, supabase } from "../lib/supabase";
import { useAuth } from "./AuthProvider";
import { Action, AuthLayout, Feedback, Loading, PasswordField, useSubmission } from "./AuthLayout";
import { sessionIsCurrent } from "./session";

type Exit = { onExit: () => void };
type Factor = { id: string; friendly_name?: string };
export type Method = { kind: "enroll" } | { kind: "scan"; id: string; qr: string } |
  { kind: "verify"; factors: Factor[] };

export async function sameSession(token: string) {
  const result = await supabase?.auth.getSession();
  const session = result?.data.session;
  return !!session && !result?.error && session.access_token === token && sessionIsCurrent(session.expires_at);
}

export function InvitationReview({ offers }: { offers: Offer[] }) {
  const { session, refreshRoles, signOutHere } = useAuth();
  const { run, busy, message } = useSubmission();
  const decide = (id: string, decision: "accept" | "decline") => run(async () => {
    const token = session?.access_token;
    if (!token || !await sameSession(token)) return "Session changed. Refresh your invitations.";
    const { error } = await permissionClient(token).rpc("decide_invitation", { invitation_id: id, decision });
    if (!await sameSession(token)) return;
    if (error) return "This invitation may have expired or conflict with your access. Refresh or contact the organization owner.";
    await refreshRoles();
  });
  return <AuthLayout title="Review invitations" description="Choose separately for each organization. Declining closes that invitation." onExit={signOutHere} busy={busy}>
    <Feedback message={message}/>
    {offers.map(offer => <section className="entry-offer" key={offer.invitation_id} aria-label={offer.organization_name}>
      <h2>{offer.organization_name}</h2>
      <p>Role · {offer.role.replaceAll("_", " ")}</p>
      <p>{offer.artist_name === null ? "Organization membership only · No artist grant" : "Organization membership + artist access · " + offer.artist_name}</p>
      <p>Expires <time dateTime={offer.expires_at}>{new Date(offer.expires_at).toLocaleString(undefined, {dateStyle:"medium", timeStyle:"long"})}</time></p>
      <Action busy={busy} onClick={() => decide(offer.invitation_id, "accept")}>Accept</Action>
      <button className="entry-link" disabled={busy} onClick={() => decide(offer.invitation_id, "decline")}>Decline</button>
    </section>)}
    <button className="entry-link" disabled={busy} onClick={() => refreshRoles()}>Refresh invitations</button>
  </AuthLayout>;
}

export function Invitation({ onExit, onAccept }: Exit & { onAccept: () => void }) {
  return <AuthLayout title="You’re invited" description="Set up your Evolve AI Vocal account with a password and an authenticator app. After verification, choose which invitations to accept." onExit={onExit}>
    <Action onClick={onAccept}>Set up account</Action>
  </AuthLayout>;
}

export function InitialPassword({ onExit, save }: Exit & { save: (password: string) => Promise<string | void> }) {
  const { busy, message, run } = useSubmission();
  return <AuthLayout title="Create your password" description="Use at least 12 characters. After saving, sign in with your new password to continue." onExit={onExit} busy={busy}>
    <form onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      void run(async () => {
        const problem = passwordProblem(String(values.get("password")), String(values.get("confirm")));
        if (problem) return problem;
        return save(String(values.get("password")));
      });
    }}>
      <PasswordField initial label="New password"/>
      <PasswordField initial name="confirm" label="Confirm password"/>
      <Feedback message={message}/>
      <Action busy={busy}>Save password</Action>
    </form>
  </AuthLayout>;
}

export function Onboarding() {
  const [accepted, setAccepted] = useState(false);
  const { session, passwordSaved, signOut } = useAuth();
  if (!accepted) return <Invitation onExit={signOut} onAccept={() => setAccepted(true)}/>;
  return <InitialPassword onExit={signOut} save={async password => {
    if (!supabase || !session || !await sameSession(session.access_token)) return "Your session changed. Please sign in again.";
    const result = await supabase.auth.updateUser({ password });
    if (result.error) return "Unable to save this password. Try a different password or request a new invitation.";
    if (result.data.user.id !== session.user.id || !await sameSession(session.access_token)) {
      return "Your session changed. Sign in again with your new password.";
    }
    await passwordSaved();
  }}/>;
}

export function AuthenticatorForm({ method, onExit, enroll, verify }: Exit & {
  method: Method;
  enroll: () => Promise<void>;
  verify: (factor: string, code: string) => Promise<boolean>;
}) {
  const { busy, message, run } = useSubmission();
  const returning = method.kind === "verify";
  const description = method.kind === "enroll" ? "Use a time-based authenticator app on your phone. Have it ready before you create your QR code."
    : returning ? "Enter the six-digit code from your authenticator app." : "Scan this QR code with your authenticator app, then enter the six-digit code.";
  return <AuthLayout title={returning ? "Verify your identity" : "Set up your authenticator"} description={description} onExit={onExit} busy={busy}>
    {method.kind === "enroll" ? <>
      <Feedback message={message}/>
      <Action onClick={() => void run(enroll)} busy={busy}>Create QR code</Action>
    </> : <form onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const id = method.kind === "scan" ? method.id : String(values.get("factor") ?? method.factors[0].id);
      void run(async () => {
        if (!await verify(id, String(values.get("code")))) return "Code not accepted. Enter the latest code and try again.";
      });
    }}>
      {method.kind === "scan" && <img className="entry-qr" src={method.qr} alt="Scan with your authenticator app"/>}
      {returning && method.factors.length > 1 && <div>
        <label htmlFor="factor">Authenticator</label>
        <select id="factor" name="factor">{method.factors.map((factor, index) =>
          <option key={factor.id} value={factor.id}>{factor.friendly_name || "Authenticator " + (index+1)}</option>)}</select>
      </div>}
      <div><label htmlFor="code">Verification code</label>
        <input className="entry-code" id="code" name="code" inputMode="numeric" autoComplete="one-time-code"
          required pattern="[0-9]{6}" maxLength={6} title="Enter six digits" placeholder="000000"/>
      </div>
      <Feedback message={message}/>
      <Action busy={busy}>Verify and continue</Action>
    </form>}
    {returning && !busy && <a className="entry-link" href="/auth/lost-authenticator">Can’t use your authenticator?</a>}
  </AuthLayout>;
}

export function Authenticator() {
  const { session, signOut, refreshRoles } = useAuth();
  const token = session!.access_token;
  const [method, setMethod] = useState<Method | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    async function discover() {
      if (!supabase || !await sameSession(token)) throw Error();
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error || !Array.isArray(data?.all) || !Array.isArray(data.totp)) throw Error();
      const factors = data.totp.filter(factor => factor.status === "verified");
      if (!factors.length && data.all.some(factor => factor.status === "verified")) throw Error();
      if (active) setMethod(factors.length ? { kind: "verify", factors } : { kind: "enroll" });
    }
    void discover().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [token]);
  if (failed) return <AccessNotice kind="error" retry={refreshRoles} onExit={signOut}/>;
  if (!method) return <Loading message="Checking your authentication methods…"/>;
  return <AuthenticatorForm method={method} onExit={signOut} enroll={async () => {
    if (!supabase || !await sameSession(token)) throw Error();
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "Evolve AI Vocal" });
    if (error || !await sameSession(token)) throw Error();
    setMethod({ kind: "scan", qr: data.totp.qr_code, id: data.id });
  }} verify={async (factorId, code) => {
    if (!supabase || !await verifySelected(supabase, () => sameSession(token), factorId, code)) return false;
    await refreshRoles();
    return true;
  }}/>;
}

const notices = {
  pending: ["Access pending", "Your identity is verified. Ask your organization owner to assign a role, then check again."],
  denied: ["Access denied", "Your account doesn’t have permission to open this page. Contact your organization owner if you need access."],
  error: ["Unable to verify access", "We couldn’t confirm your account or permissions. Please try again."],
  reauthenticate: ["Sign in again", "Sign out and use your email and password to continue."],
};

export function AccessNotice({ kind, onExit, retry, dashboard }: Exit & {
  kind: keyof typeof notices; retry?: () => void; dashboard?: boolean;
}) {
  const [title, description] = notices[kind];
  return <AuthLayout title={title} description={description} onExit={onExit}>
    {dashboard && <Link className="entry-action" replace to="/">Go to dashboard</Link>}
    {retry && <Action onClick={retry}>{kind === "pending" ? "Check access" : "Try again"}</Action>}
  </AuthLayout>;
}
