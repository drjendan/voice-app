import type { ReactNode } from "react";
import { Activity, AudioLines, Beaker, Building2, FileUp, KeyRound, LayoutDashboard, LogOut, Mic2, ShieldCheck, Sparkles, UserCheck, UserPlus, Users } from "lucide-react";
import { NavLink } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { accessFor, experienceLabel, type Experience } from "../auth/roles";

const navItems = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/organizations", label: "Organizations", icon: Building2 },
  { to: "/artists", label: "Artist Management", icon: Users },
  { to: "/artist-enrollment", label: "Enroll Artist", icon: UserPlus },
  { to: "/authorizations", label: "Authorizations", icon: UserCheck },
  { to: "/secure-upload", label: "Secure Upload", icon: FileUp },
  { to: "/voice-library", label: "Voice Library", icon: AudioLines },
  { to: "/voice-profiles", label: "Voice Model Management", icon: Sparkles },
  { to: "/restoration-experiments", label: "Experiments", icon: Beaker },
  ...((import.meta.env.DEV || import.meta.env.VITE_SECURITY_PHASE==="pilot") ? [{ to: "/pilot-review", label: "Pilot Review", icon: UserCheck }] : []),
  { to: "/restoration-studio", label: "Restoration Studio", icon: Activity },
  { to: "/live-performance", label: "Live Performance", icon: Mic2 },
  { to: "/account/security", label: "Account Settings", icon: KeyRound },
  { to: "/security-audit", label: "Security & Audit", icon: ShieldCheck },
] as const;
export function AppShell({ children }: { children: ReactNode }) {
  const { user, aal, roles, signOut, experience, platformAdmin } = useAuth();
  const visibleNav = navItems.filter(item => accessFor(item.to, roles, aal, platformAdmin) !== "needs_role");
  const isDevelopment = (import.meta.env.DEV || import.meta.env.VITE_SECURITY_PHASE==="pilot");

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-logo" src="/evolve-ai-vocal-logo.png" alt="Evolve AI Vocal" />
          <div className="brand-subtitle">Preserve • Enhance • Empower</div>
        </div>
        <div className="experience-badge">{experienceLabel(experience as Experience)}</div>
        <nav className="nav-list">
          {visibleNav.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => isActive ? "nav-item active" : "nav-item"}>
              <Icon size={18} />
              <span>{to === "/" && platformAdmin ? "Admin Dashboard" : label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="security-badge">
            <ShieldCheck size={16} />
            <span>{aal === "aal2" ? "MFA session active" : "Artist Vault Protected"}</span>
          </div>
          <div className="account-block">
            <span title={user?.email}>{user?.email}</span>
            <button className="sidebar-action" onClick={()=>void signOut()}><LogOut size={15}/> Sign out</button>
          </div>
        </div>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <div>
            <h1>Evolve AI Vocal</h1>
            <p>{experienceLabel(experience)}</p>
          </div>
          <div className="header-actions">
            {isDevelopment && <div className="environment-pill environment-pill-dev">Development environment</div>}
          </div>
        </header>
        <section className="page-content">{children}</section>
      </main>
    </div>
  );
}
