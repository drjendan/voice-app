import {audioApiFetch} from "../lib/audioApi";
import {useEffect,useState} from "react";
import {permissionClient} from "../lib/supabase";
import {AuthLayout} from "./AuthLayout";
import {sameSession} from "./Authentication";
import {BackupAuthenticator} from "../pages/SecuritySetupPage";

export function ReserveAccess({token,exit}:{token:string;exit:()=>void}){
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [warning,warn]=useState("");
  async function notify(){
    try{
      await audioApiFetch("/v1/recovery/notify",{method:"POST"});
      warn("");
    }catch{
      warn("Alert dispatch could not be confirmed. Verify the independent owner inbox and outbox.");
    }
  }
  useEffect(()=>{void notify()},[token]);
  return <AuthLayout title="Emergency recovery" onExit={exit} busy={busy}
    description="This account can request a review of the designated administrator only. Each request is recorded.">
    <form onSubmit={async e=>{
      e.preventDefault();
      const reason=String(new FormData(e.currentTarget).get("reason"));
      setBusy(true);
      try{
        if(!await sameSession(token))throw Error();
        const result=await permissionClient(token).rpc("reserve_action",{reason});
        if(result.error||result.data!=="queued")throw Error();
        void notify();
        setMessage("Review recorded. Notification queued. Verify receipt separately. No permissions changed.");
      }catch{setMessage("Review could not be confirmed. Contact the organization owner through a known channel.")}
      finally{setBusy(false)}
    }}>
      <label>Reason<select name="reason">
        <option value="lost_mfa">Lost authenticator</option><option value="password">Password recovery</option>
        <option value="role_failure">Missing administrator access</option><option value="migration">Migration lockout</option>
      </select></label>
      <button className="entry-action" disabled={busy}>Request administrator review</button>
      <p role="status">{message}</p>
    </form>
    {warning&&<p role="alert">{warning}</p>}
    <BackupAuthenticator token={token}/>
  </AuthLayout>;
}
