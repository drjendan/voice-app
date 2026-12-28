import { Link } from "react-router-dom";
import { forgotPath } from "../auth/recovery";
import { Mail } from "lucide-react";
import { Action, AuthLayout, Feedback, PasswordField, useSubmission } from "../auth/AuthLayout";
import { supabase } from "../lib/supabase";

export function LoginPage({ changed = false }: { changed?: boolean }) {
  const { busy, message, run } = useSubmission();
  return <AuthLayout title="Welcome back" description="Sign in to your Evolve AI Vocal account.">
    {changed && <p role="status">Password updated. Sign in with your new password.</p>}
    <form onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      void run(async () => {
        if (!supabase) return "Sign-in is unavailable. Contact your organization owner.";
        const result = await supabase.auth.signInWithPassword({
          email: String(values.get("email")).trim(), password: String(values.get("password")),
        });
        if (result.error) return result.error.status === 429 ? "Too many attempts. Please wait before trying again."
          : "Unable to sign in. Check your email and password and try again.";
      });
    }}>
      <div>
        <label htmlFor="email">Email address</label>
        <div className="entry-field"><Mail aria-hidden="true" size={18}/>
          <input id="email" name="email" type="email" autoComplete="username" required placeholder="you@example.com"/>
        </div>
      </div>
      <PasswordField/>
      <Feedback message={message}/>
      <Action busy={busy}>Sign in</Action>
    </form>
    <Link className="entry-link" to={forgotPath}>Forgot password?</Link>
  </AuthLayout>;
}
