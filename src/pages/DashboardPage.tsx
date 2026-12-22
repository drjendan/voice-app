import { useEffect, useState } from "react";
import { Activity, AudioLines, FileMusic, Mic2, ShieldCheck, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useAuth } from "../auth/AuthProvider";
import { experienceLabel } from "../auth/roles";

type DashboardMetrics = {
  artists: number;
  recordings: number;
  models: number;
  sessions: number;
  authorizationStatus: "approved" | "pending" | "restricted" | "none";
};

type RecentActivity = {
  id: string;
  label: string;
  detail: string;
  status: string;
};

export function DashboardPage() {
  const { platformAdmin, aal, roles } = useAuth();
  if (!platformAdmin) return <WorkspaceDashboard />;
  if (aal !== "aal2") return <Link to="/security-setup">Verify MFA</Link>;
  return (
    <div className="stack">
      <div className="hero-card">
        <div>
          <span className="eyebrow">Platform administration</span>
          <h2>Platform Administrator Dashboard</h2>
          <p>Manage organizations and review your account security. Artist access requires a separate membership.</p>
        </div>
        <div className="hero-icon"><ShieldCheck size={46} /></div>
      </div>
      <section className="panel">
        <h3>Administration</h3>
        <div className="quick-actions">
          <Link className="primary-button link-button" to="/organizations">Manage organizations</Link>
          <Link className="secondary-button link-button" to="/security-setup">Security Setup</Link>
          {roles.includes("platform_owner") && <Link className="secondary-button link-button" to="/artist-enrollment">Enroll artist</Link>}
        </div>
      </section>
    </div>
  );
}

function WorkspaceDashboard() {
  const { experience } = useAuth();
  const [metrics, setMetrics] = useState<DashboardMetrics>({
    artists: 0,
    recordings: 0,
    models: 0,
    sessions: 0,
    authorizationStatus: "none",
  });
  const [activity, setActivity] = useState<RecentActivity[]>([]);

  useEffect(() => {
    if (!supabase) return;

    (async () => {
      const [artistsResult, recordingsResult, modelsResult, sessionsResult, authResult] = await Promise.all([
        supabase.from("artists").select("id", { count: "exact", head: true }),
        supabase.from("recordings").select("id", { count: "exact", head: true }),
        supabase.from("voice_models").select("id", { count: "exact", head: true }),
        supabase.from("restoration_experiments").select("id", { count: "exact", head: true }),
        supabase.from("artist_authorizations").select("status,expires_at,permitted_uses").order("created_at", { ascending: false }).limit(1),
      ]);

      const latestAuth = authResult.data?.[0];
      let authorizationStatus: DashboardMetrics["authorizationStatus"] = "none";
      if (latestAuth) {
        if (latestAuth.status === "approved") {
          const expiresAt = latestAuth.expires_at ? new Date(latestAuth.expires_at).getTime() : null;
          authorizationStatus = expiresAt && expiresAt <= Date.now() ? "restricted" : "approved";
        } else if (latestAuth.status === "draft") {
          authorizationStatus = "pending";
        } else {
          authorizationStatus = "restricted";
        }
      }

      setMetrics({
        artists: artistsResult.count ?? 0,
        recordings: recordingsResult.count ?? 0,
        models: modelsResult.count ?? 0,
        sessions: sessionsResult.count ?? 0,
        authorizationStatus,
      });

      const recent = [
        { id: "audit", label: "Audit log", detail: "Recent security events remain append-only and artist-scoped.", status: "Active" },
        { id: "auth", label: "Authorization", detail: latestAuth ? `Latest authorization: ${latestAuth.status}` : "No active authorization on record.", status: latestAuth ? latestAuth.status : "Missing" },
        { id: "session", label: "Restoration sessions", detail: `${sessionsResult.count ?? 0} session records accessible to this user.`, status: "Visible" },
      ];
      setActivity(recent);
    })();
  }, []);

  const cards = [
    { label: "Enrolled artists", value: String(metrics.artists), detail: "Accessible artist vaults", icon: Users },
    { label: "Voice recordings", value: String(metrics.recordings), detail: "Private recording metadata", icon: FileMusic },
    { label: "Signature voice models", value: String(metrics.models), detail: "Approved model metadata", icon: AudioLines },
    { label: "Restoration sessions", value: String(metrics.sessions), detail: "Recorded within this tenant", icon: Activity },
  ];

  const authorizationTone = {
    approved: { label: "Authorized", className: "status-pill status-secure" },
    pending: { label: "Pending review", className: "status-pill status-progress" },
    restricted: { label: "Restricted", className: "status-pill status-alert" },
    none: { label: "No authorization", className: "status-pill status-progress" },
  }[metrics.authorizationStatus];

  return (
    <div className="stack">
      <div className="hero-card">
        <div>
          <span className="eyebrow">{experienceLabel(experience)} • Operational overview</span>
          <h2>Protect the artist. Preserve the voice.</h2>
          <p>Track artist enrollment, protected recordings, approved model references, and restoration activity inside the authorized workspace. AI model training is not yet available in this release.</p>
        </div>
        <div className="hero-icon"><Mic2 size={46} /></div>
      </div>

      <div className="metric-grid">
        {cards.map(({ label, value, detail, icon: Icon }) => (
          <article className="metric-card" key={label}>
            <div className="metric-icon"><Icon size={20} /></div>
            <div className="metric-value">{value}</div>
            <div className="metric-label">{label}</div>
            <div className="metric-detail">{detail}</div>
          </article>
        ))}
      </div>

      <div className="two-column">
        <article className="panel">
          <div className="panel-heading">
            <h3>Authorization status</h3>
            <span className={authorizationTone.className}>{authorizationTone.label}</span>
          </div>
          <p className="muted">Authorizations are evaluated server-side before processing begins. Expired or revoked records block access, even when the UI is otherwise available.</p>
        </article>

        <article className="panel">
          <div className="panel-heading">
            <h3>Operational quick access</h3>
            <span className="status-pill status-secure">Live routes</span>
          </div>
          <div className="quick-actions">
            <Link className="secondary-button link-button" to="/artists">Artist Management</Link>
            <Link className="secondary-button link-button" to="/voice-library">Voice Library</Link>
            <Link className="secondary-button link-button" to="/restoration-studio">Restoration Studio</Link>
            <Link className="secondary-button link-button" to="/voice-profiles">Voice Model Management</Link>
          </div>
        </article>
      </div>

      <div className="two-column">
        <article className="panel">
          <div className="panel-heading">
            <h3>Recent activity</h3>
            <span className="status-pill status-secure">Authorized view</span>
          </div>
          <ul className="check-list">
            {activity.map(item => (
              <li key={item.id}>
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
                <small>{item.status}</small>
              </li>
            ))}
          </ul>
        </article>

        <article className="panel">
          <div className="panel-heading">
            <h3>Availability</h3>
            <span className="status-pill status-progress">Not yet available</span>
          </div>
          <ul className="check-list">
            <li>AI singing voice conversion training</li>
            <li>GPU-backed model provisioning</li>
            <li>Unrestricted live AI performance automation</li>
          </ul>
          <p className="muted">This release preserves the authorized DSP workflow and the protected artist data model. Any future AI model work remains separate from the current operations dashboard.</p>
        </article>
      </div>

      <div className="inline-security"><ShieldCheck size={16} /> Administrative security controls, environment validation, and technical implementation details remain on the security pages and in the GitHub milestone documentation.</div>
    </div>
  );
}
