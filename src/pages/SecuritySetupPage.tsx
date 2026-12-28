import { verifySelected } from "../auth/verifySelected";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { useSubmission } from "../auth/AuthLayout";
import { sameSession } from "../auth/Authentication";
import { lostPath, passwordProblem, proveFactor, revokeSessions, savePassword, verifiedMethods } from "../auth/recovery";
import { isolatedClient, supabase } from "../lib/supabase";
import "./security.css";

export function BackupAuthenticator({ token }: { token: string }) {
  const [pending, setPending] = useState<{ id: string; qr: string }>();
  const { busy, message, run } = useSubmission();
  return <div>
    <p>Use a separate device. Scan this unique code only on your backup device.</p>
    {!pending ? <button disabled={busy} onClick={() => void run(async () => {
      if (!supabase || !await sameSession(token)) throw Error();
      const result = await supabase.auth.mfa.enroll({
        factorType: "totp", friendlyName: "Backup " + crypto.randomUUID().slice(0, 8)
      });
      if (result.error || !await sameSession(token)) throw Error();
      setPending({ id: result.data.id, qr: result.data.totp.qr_code });
    })}>Add backup authenticator</button> :
    <form onSubmit={event => {
      event.preventDefault();
      const code = String(new FormData(event.currentTarget).get("backup"));
      event.currentTarget.reset();
      void run(async () => {
        if (!supabase || !await verifySelected(supabase, () => sameSession(token), pending.id, code)) return "Verification failed. Try a fresh backup code.";
        setPending(undefined);
        window.location.reload();
      });
    }}>
      <img width="200" src={pending.qr} alt="Private backup authenticator QR code"/>
      <label>Backup code<input required name="backup" inputMode="numeric" pattern="[0-9]{6}" autoComplete="off"/></label>
      <button disabled={busy}>Verify backup</button>
      <button type="button" disabled={busy} onClick={() => setPending(undefined)}>Hide and discard QR</button>
    </form>}
    {message && <p role="alert">{message}</p>}
  </div>;
}

export function SecuritySetupPage() {
  const { session, signOut, signOutHere, setPasswordChange } = useAuth();
  const { busy, message, run } = useSubmission();
  if (!session) return null;
  const methods = verifiedMethods(session.user);
  const factors = methods.filter(f => f.factor_type === "totp");

  return <div className="stack security-settings">
    <header className="page-heading"><div><span className="eyebrow">Account Settings</span><h2>Security</h2></div></header>
    <section className="panel">
      <h3>Authentication methods</h3>
      <div className="inline-security"><ShieldCheck size={18}/>Password and multi-factor authentication verified</div>
      <ul>{methods.map(f => <li key={f.id}>{f.friendly_name || f.factor_type} · Verified {f.factor_type === "totp" ? "authenticator app" : "factor"}</li>)}</ul>
      {factors.length > 0 && <BackupAuthenticator key={session.access_token} token={session.access_token}/>}
      <p>Authenticator removal is unavailable. <Link to={lostPath}>Lost your authenticator?</Link></p>
    </section>
    <section className="panel">
      <h3>Change password</h3>
      <p>Get a fresh authenticator code before filling in this form. Switching apps or refreshing the session can clear it. After the change, sign in again on each device.</p>
      {!factors.length ? <p role="alert">No verified authenticator app is available for this change.</p> :
        <form onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          void run(async () => {
            const current = String(data.get("current"));
            const password = String(data.get("password"));
            const error = passwordProblem(password, String(data.get("confirm")), current);
            if (error) return error;
            if (!session.user.email || !await sameSession(session.access_token)) return "Session changed. Sign in again.";
            const client = isolatedClient();
            let saved = false;
            try {
              const login = await client.auth.signInWithPassword({ email: session.user.email, password: current });
              if (login.error || login.data.user.id !== session.user.id) throw Error();
              const proof = await proveFactor(client, login.data.user, String(data.get("factor")), String(data.get("code")));
              if (!await sameSession(session.access_token) || !form.isConnected) return "Session changed. Sign in again.";
              await savePassword(client, proof, password, current);
              saved = true;
              form.reset();
              const revoked = await revokeSessions(client, supabase, session.user.id);
              setPasswordChange(revoked ? "complete" : "warning");
            } catch {
              return "Unable to confirm the change. Check your password and use a fresh authenticator code.";
            } finally {
              if (!saved) await client.auth.signOut({scope:"local"}).catch(() => undefined);
            }
          });
        }}>
          <label>Current password<input name="current" type="password" autoComplete="current-password" required/></label>
          <label>New password (12 characters minimum)<input name="password" type="password" autoComplete="new-password" required minLength={12}/></label>
          <label>Confirm new password<input name="confirm" type="password" autoComplete="new-password" required minLength={12}/></label>
          <label>Authenticator<select name="factor">{factors.map((f, i) => <option key={f.id} value={f.id}>{f.friendly_name || "Authenticator " + (i+1)}</option>)}</select></label>
          <label>Six-digit code<input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code"/></label>
          {message && <p role="alert">{message}</p>}
          <button className="primary-button" disabled={busy}>{busy ? "Verifying…" : "Update password"}</button>
        </form>}
    </section>
    <section className="panel">
      <h3>Sessions</h3>
      <p>Signed in as {session.user.email}. Signing out stops session renewal. Existing access tokens may remain valid until they expire.</p>
      <div className="button-row">
        <button disabled={busy} className="secondary-button" onClick={signOutHere}>Sign out here</button>
        <button disabled={busy} className="primary-button" onClick={signOut}>Sign out everywhere</button>
      </div>
    </section>
  </div>;
}
