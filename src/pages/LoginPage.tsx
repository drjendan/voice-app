import { sessionIsCurrent } from "../auth/session";
import { FormEvent, useState } from "react";
import { Navigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useAuth } from "../auth/AuthProvider";

export function LoginPage() {
  const { session } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  if (session?.user && sessionIsCurrent(session.expires_at)) return <Navigate to="/" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    if (!supabase) return setMessage("Supabase is not configured.");
    setBusy(true);
    const result = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (result.error) setMessage(result.error.message);
  }

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <img className="auth-brand-logo" src="/evolve-ai-vocal-logo.png" alt="Evolve AI Vocal" />
        <span className="eyebrow">Preserve • Enhance • Empower</span>
        <h2>Secure sign in</h2>
        <p>Authorized access only. Accounts are created by invitation from your organization owner. Sensitive artist activity is audited.</p>
        <label>Email<input type="email" required value={email} onChange={e=>setEmail(e.target.value)} /></label>
        <label>Password<input type="password" minLength={10} required value={password} onChange={e=>setPassword(e.target.value)} /></label>
        {message && <div className="form-message">{message}</div>}
        <button className="primary-button" disabled={busy}>{busy ? "Please wait…" : "Sign in"}</button>
        </form>
    </div>
  );
}
