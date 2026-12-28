import { useEffect, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { isolatedClient, supabase, takeRecoveryCode } from "../lib/supabase";
import { Action, AuthLayout, Feedback, Loading, PasswordField, useSubmission } from "./AuthLayout";
import { AuthenticatorForm } from "./Authentication";
import { exchangeRecovery, forgotPath, passwordProblem, proveFactor, resetDestination, revokeSessions, savePassword, verifiedMethods } from "./recovery";

export function LostAuthenticator() {
  return <AuthLayout title="Lost your authenticator?" description="If you have another verified authenticator, return to sign-in and select it. Otherwise, contact your organization owner through a known channel for help.">
    <p>A password reset won’t remove MFA. Never share a password, QR code, recovery link or verification code with support.</p>
    <a className="entry-link" href="/login">Return to sign-in</a>
  </AuthLayout>;
}

export function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const { busy, run, message } = useSubmission();
  return <AuthLayout title={sent ? "Check your email" : "Forgot password?"}
    description={sent ? "If this account is eligible, you’ll receive a reset link. Open the latest link in this browser on this device."
      : "Enter the email address you use to sign in. Open the link in this same browser."}>
    {!sent && <form onSubmit={event => {
      event.preventDefault();
      const email = String(new FormData(event.currentTarget).get("email")).trim();
      void run(async () => {
        const redirectTo = resetDestination(window.location.origin);
        if (!redirectTo || !supabase || !window.isSecureContext) return "Recovery is unavailable on this site.";
        try { await isolatedClient(true).auth.resetPasswordForEmail(email, { redirectTo }); }
        catch { /* Do not distinguish provider responses by account. */ }
        setSent(true);
      });
    }}>
      <div><label htmlFor="email">Email address</label>
        <div className="entry-field"><Mail size={18} aria-hidden="true"/>
          <input id="email" name="email" type="email" autoComplete="email" required/>
        </div>
      </div>
      <Feedback message={message}/>
      <Action busy={busy}>Send reset link</Action>
    </form>}
    <a className="entry-link" href="/login">Return to sign-in</a>
  </AuthLayout>;
}

async function startReset() {
  const code = takeRecoveryCode();
  if (!code) throw Error();
  const client = isolatedClient(true);
  const identity = await exchangeRecovery(client, code).catch(async () => {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw Error();
  });
  const deadline = Math.min(Date.now() + 10 * 60_000, identity.session.expires_at! * 1000);
  return { client, identity, deadline };
}

type Reset = Awaited<ReturnType<typeof startReset>>;

export function ResetPassword() {
  const request = useRef<Promise<Reset>>();
  const [reset, setReset] = useState<Reset>();
  const [state, setState] = useState<"loading" | "invalid" | "factor" | "password" | "done" | "warning">("loading");
  const { busy, message, run } = useSubmission();
  useEffect(() => {
    let active = true;
    // StrictMode can replay the effect. Exchange the single-use code only once.
    request.current ??= startReset();
    request.current.then(result => {
      if (!active) return;
      request.current = undefined;
      setReset(result);
      setState(verifiedMethods(result.identity.user).length ? "factor" : "password");
    }).catch(() => { if (active) setState("invalid"); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!reset || (state !== "factor" && state !== "password")) return;
    const expire = () => {
      setState("invalid");
      setReset(undefined);
      void reset.client.auth.signOut({scope:"local"}).catch(() => undefined);
    };
    const timer = setTimeout(expire, Math.max(0, reset.deadline - Date.now()));
    window.addEventListener("pagehide", expire);
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", expire); };
  }, [reset, state]);

  if (state === "loading") return <Loading message="Validating your recovery link…"/>;
  if (state === "done" || state === "warning") return <AuthLayout title="Password updated"
    description={state === "done" ? "Sign in with your new password and verify your authenticator to continue."
      : "We couldn’t confirm sign-out on every device. Sign in again and use Sign out everywhere in Account Settings."}>
    <a href="/login" className="entry-action">Return to sign-in</a>
  </AuthLayout>;
  if (!reset || state === "invalid") return <AuthLayout title="Reset link unavailable"
    description="This link may have expired, already been used or been opened in another browser. Request a new link and use it in the same browser.">
    <a href={forgotPath} className="entry-action">Request a new link</a>
    <a href="/login" className="entry-link">Return to sign-in</a>
  </AuthLayout>;
  const { client, identity, deadline } = reset;
  if (state === "factor") {
    const factors = verifiedMethods(identity.user).filter(f => f.factor_type === "totp");
    if (!factors.length) return <LostAuthenticator/>;
    return <AuthenticatorForm method={{ kind:"verify", factors }}
      onExit={() => window.location.replace("/login")} enroll={async () => { throw Error(); }}
      verify={async (id, code) => {
        if (Date.now() >= deadline) return false;
        try {
          const verified = await proveFactor(client, identity.user, id, code);
          if (Date.now() >= deadline) return false;
          setReset({ ...reset, identity: verified });
          setState("password");
          return true;
        } catch { return false; }
      }}/>;
  }
  return <AuthLayout title="Reset your password" description="Use a new password with at least 12 characters. You’ll need to sign in again.">
    <form onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void run(async () => {
        const password = String(fields.get("password"));
        const error = passwordProblem(password, String(fields.get("confirm")));
        if (error) return error;
        if (Date.now() >= deadline) return setState("invalid");
        try { await savePassword(client, identity, password); }
        catch { return "Unable to reset your password. Try a different password or request a new link."; }
        const complete = await revokeSessions(client, supabase, identity.user.id);
        setReset(undefined);
        setState(complete ? "done" : "warning");
      });
    }}>
      <PasswordField initial label="New password"/>
      <PasswordField initial name="confirm" label="Confirm password"/>
      <Feedback message={message}/>
      <Action busy={busy}>Reset password</Action>
    </form>
    <a href={forgotPath} className="entry-link">Request a new link</a>
  </AuthLayout>;
}
