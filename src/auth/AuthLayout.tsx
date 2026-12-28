import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Eye, EyeOff, LockKeyhole, ShieldCheck } from "lucide-react";
import "./auth.css";

function Signal() {
  return <svg className="entry-wave" viewBox="0 0 1440 420" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="wave">
      <stop stopColor="#2e7ff5"/><stop offset=".28" stopColor="#52e1eb"/>
      <stop offset=".68" stopColor="#3589ff"/><stop offset="1" stopColor="#31e0c1"/>
    </linearGradient></defs>
    {Array.from({length: 36}, (_, i) => {
      const t = i / 35;
      return <path key={i} fill="none" stroke="url(#wave)" strokeOpacity={0.16 + 0.32*t}
        d={`M-10 ${230-130*t} C140 ${40+260*t} 225 ${480-660*t} 460 ${178+130*t}
        S805 405 980 216 S1190 ${-160+560*t} 1310 ${230+48*t} S1430 ${180-140*t} 1480 180`}/>;
    })}
  </svg>;
}

export function AuthLayout({ title, description, children, onExit, busy = false }: {
  title: string; description: string; children?: ReactNode; onExit?: () => void; busy?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const previous = document.title;
    document.title = title + " | Evolve AI Vocal";
    heading.current?.focus({ preventScroll: true });
    return () => { document.title = previous; };
  }, [title]);
  return <main className="entry">
    <Signal/>
    <div className="entry-wrap">
      <img className="entry-logo" src="/evolve-ai-vocal-logo.png" alt="Evolve AI Vocal"/>
      <section className="entry-card" aria-labelledby="entry-title">
        <h1 id="entry-title" ref={heading} tabIndex={-1}>{title}</h1>
        <p className="entry-description">{description}</p>
        {children}
        {onExit && <button className="entry-link" disabled={busy} onClick={onExit}>Sign out</button>}
      </section>
      <footer><ShieldCheck size={16} aria-hidden="true"/> Invitation-only access</footer>
    </div>
  </main>;
}

export function Loading({ message = "Checking your session…" }: { message?: string }) {
  return <AuthLayout title="Please wait" description=""><div role="status">{message}</div></AuthLayout>;
}

export function Action({ children, busy, onClick }: { children: ReactNode; busy?: boolean; onClick?: () => void }) {
  return <button type={onClick ? "button" : "submit"} className="entry-action" disabled={busy} onClick={onClick}>
    {busy ? <span role="status">Please wait…</span> : <>{children}<ArrowRight aria-hidden="true" size={18}/></>}
  </button>;
}

export function PasswordField({ name = "password", label = "Password", initial = false }) {
  const [visible, setVisible] = useState(false);
  return <div>
    <label htmlFor={name}>{label}</label>
    <div className="entry-field"><LockKeyhole aria-hidden="true" size={18}/>
      <input required id={name} name={name} type={visible ? "text" : "password"} minLength={initial ? 12 : undefined}
        autoComplete={initial ? "new-password" : "current-password"}/>
      <button type="button" aria-label={(visible ? "Hide " : "Show ") + label.toLowerCase()}
        onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={18}/> : <Eye size={18}/>}</button>
    </div>
  </div>;
}

export function Feedback({ message }: { message: string }) {
  return message ? <p className="entry-error" role="alert">{message}</p> : null;
}

export function useSubmission() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const running = useRef(false);
  async function run(task: () => Promise<string | void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage("");
    try { setMessage(await task() || ""); }
    catch { setMessage("We couldn’t complete that request. Check your connection and try again."); }
    finally { running.current = false; setBusy(false); }
  }
  return { busy, message, run };
}
