import { useAuth } from "../auth/AuthProvider";
import { FormEvent, useEffect, useState } from "react";
import { Building2, Plus } from "lucide-react";
import { supabase } from "../lib/supabase";

type Org = { id:string; name:string };

export function OrganizationSetupPage() {
  const { refreshRoles, platformAdmin, roles } = useAuth();
  const [orgs,setOrgs]=useState<Org[]>([]);
  const [name,setName]=useState("");
  const [message,setMessage]=useState("");
  const [inviteOrg,setInviteOrg]=useState("");
  const [inviteEmail,setInviteEmail]=useState("");
  const [inviteRole,setInviteRole]=useState("artist_manager");

  async function load() {
    if (!supabase) return;
    const { data,error } = await supabase.from("organizations").select("id,name").order("created_at");
    if (error) setMessage(error.message); else setOrgs(data ?? []);
  }
  useEffect(()=>{ void load(); },[]);

  async function create(e:FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    const { error } = await supabase.rpc("create_organization",{org_name:name});
    if (error) setMessage(error.message); else { setName(""); setMessage("Organization created."); await Promise.all([load(), refreshRoles()]); }
  }

  async function invite(e:FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    const { error } = await supabase.rpc("create_invitation",{target_org:inviteOrg||orgs[0]?.id,invite_email:inviteEmail,invite_role:inviteRole});
    if (error) setMessage(error.message); else { setInviteEmail(""); setMessage("Invitation recorded. An administrator must send the Auth invitation separately for new accounts. Recipients review each offer after password sign-in and MFA."); }
  }

  return <div className="stack">
    <div className="page-heading"><div><span className="eyebrow">Tenant setup</span><h2>Organizations</h2><p>Organizations form the first isolation boundary for artist data.</p></div></div>
    <section className="panel">
      {platformAdmin && <form className="inline-form" onSubmit={create}><label>Organization name<input required minLength={2} value={name} onChange={e=>setName(e.target.value)} placeholder="Evolve Entertainment"/></label><button className="primary-button"><Plus size={17}/> Create</button></form>}
      {message && <div className="form-message">{message}</div>}
    </section>
    {roles.includes("platform_owner") && <section className="panel">
      <h3>Invite a user</h3>
      <form className="inline-form" onSubmit={invite}>
        <label>Organization<select value={inviteOrg} onChange={e=>setInviteOrg(e.target.value)}>{orgs.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
        <label>Email<input type="email" required value={inviteEmail} onChange={e=>setInviteEmail(e.target.value)}/></label>
        <label>Role<select value={inviteRole} onChange={e=>setInviteRole(e.target.value)}><option value="artist_owner">Artist owner</option><option value="artist_manager">Artist manager</option><option value="audio_engineer">Audio engineer</option><option value="model_engineer">Model engineer</option><option value="viewer">Viewer</option></select></label>
        <button className="primary-button" disabled={orgs.length===0}><Plus size={17}/> Invite</button>
      </form>
    </section>}
    <div className="security-grid">{orgs.map(o=><article className="security-card" key={o.id}><Building2 size={20}/><div><strong>{o.name}</strong><p>{o.id}</p></div></article>)}</div>
  </div>
}
