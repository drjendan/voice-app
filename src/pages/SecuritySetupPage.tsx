import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { KeyRound, ShieldCheck } from "lucide-react";
import { supabase } from "../lib/supabase";
import { useAuth } from "../auth/AuthProvider";

export function SecuritySetupPage() {
  const { aal, refreshAal, refreshRoles, experience, needsPassword, passwordSaved } = useAuth();
  const [password, setPassword] = useState("");
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [factors, setFactors] = useState(0);

  async function loadFactors() {
    if (!supabase) return;
    const { data } = await supabase.auth.mfa.listFactors();
    const verified = data?.totp?.filter(f => f.status === "verified") ?? [];
    setFactors(verified.length);
    if (verified.length) setFactorId(verified[0].id);
  }

  useEffect(()=>{ void loadFactors(); },[]);

  async function enroll() {
    if (!supabase) return;
    setMessage("");
    const { data, error } = await supabase.auth.mfa.enroll({ factorType:"totp", friendlyName:"Evolve AI Vocal" });
    if (error) return setMessage(error.message);
    setFactorId(data.id);
    setQr(data.totp.qr_code);
  }

  async function verify() {
    if (!supabase || !factorId) return;
    const challenge = await supabase.auth.mfa.challenge({ factorId });
    if (challenge.error) return setMessage(challenge.error.message);
    const result = await supabase.auth.mfa.verify({ factorId, challengeId:challenge.data.id, code });
    if (result.error) return setMessage(result.error.message);
    setMessage("MFA verified successfully.");
    setQr(null); setFactorId(null); setCode("");
    await Promise.all([loadFactors(), refreshAal(), refreshRoles()]);
  }

  return (
    <div className="stack">
      <div className="page-heading"><div><span className="eyebrow">Account protection</span><h2>Security Setup</h2><p>Privileged users should use TOTP multi-factor authentication before handling artist assets.</p></div></div>
      {experience === "pending" && !needsPassword && <section className="panel">
        <h3>Pending authorization</h3>
        <p>Your account has no assigned role yet. You can complete MFA while you wait.</p>
        <button className="secondary-button" onClick={() => void refreshRoles()}>Check access</button>
      </section>}
      {experience === "platform_admin" && aal === "aal2" &&
        <Link className="primary-button" to="/">Open administrator dashboard</Link>}
      {needsPassword && <form className="panel stack" onSubmit={async event => {
        event.preventDefault();
        if (!supabase) return;
        const { error } = await supabase.auth.updateUser({ password });
        if (!error) passwordSaved();
        setPassword("");
        setMessage(error ? error.message : "Password saved.");
      }}>
        <label>Set a password for your invitation<input type="password" required minLength={12} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
        <button className="primary-button" type="submit">Save password</button>
      </form>}
      <section className="panel">
        <div className="panel-heading"><h3>Multi-factor authentication</h3><span className={"status-pill " + (aal==="aal2" ? "status-secure":"status-progress")}>{aal==="aal2" ? "AAL2 active":"AAL1 session"}</span></div>
        <p className="muted">Verified authenticator factors: {factors}</p>
        {!qr && !factors && aal !== "aal2" && <button className="primary-button" onClick={enroll}><KeyRound size={17}/> Enroll authenticator</button>}
        {factorId && aal !== "aal2" && <div className="mfa-enroll">{qr && <img src={qr} alt="Authenticator QR code"/>}<label>Verification code<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,"").slice(0,6))}/></label><button className="primary-button" onClick={verify}><ShieldCheck size={17}/> Verify MFA</button></div>}
        {message && <div className="form-message">{message}</div>}
      </section>
    </div>
  );
}
