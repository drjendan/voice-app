import {useEffect, useRef, useState} from "react";
import {audioApiFetch} from "../lib/audioApi";
import "./artistStudio.css";

const api="/v1/restoration";
type Job={id:string; state:string; progress:number; attempts:number; approved:number; assessed:number; reviews:number; strength:number};
type Assignment={label:string; scope:string; actions:string[]; jobs:Job[]; request?:Record<string,string>};
const dimensions=["Identity similarity","Naturalness","Intelligibility","Expression preserved","Freedom from artifacts","Professional suitability"];

export function PilotReviewPage(){
  const [uploads,setUploads]=useState<{label:string;scope:string}[]>([]);
  const [items,setItems]=useState<Assignment[]>([]);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [level,setLevel]=useState(55);
  const [track,setTrack]=useState("");
  const player=useRef<HTMLAudioElement>(null);
  const request=useRef<AbortController|null>(null);
  const active=useRef("");
  function release(){
    player.current?.pause();
    player.current?.removeAttribute("src");
    player.current?.load();
    if(active.current) URL.revokeObjectURL(active.current);
    active.current="";
  }
  async function execute(work?:(post:(path:string,body?:unknown)=>Promise<Response>)=>Promise<string>){
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    const signal=controller.signal;
    const post=(path:string,body?:unknown)=>audioApiFetch(api+path,{signal,method:"POST",
      headers:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
    setBusy(true);
    setMessage("");
    release();
    setTrack("");
    try{
      const notice=work?await work(post):"";
      if(signal.aborted)return;
      setMessage(notice);
      if(active.current||notice==="Approved WAV downloaded.")return;
      const list=await (await audioApiFetch(api+"/assignments",{signal})).json();
      const pending=import.meta.env.VITE_SECURITY_PHASE==="pilot" ? await (await audioApiFetch(api+"/uploads",{signal})).json() : [];
      if(!signal.aborted){setItems(list);setUploads(pending)}
    }catch(e){
      if(!signal.aborted){
        release();setUploads([]);setItems([]);setTrack("");
        setMessage(e instanceof Error?e.message:"Unable to confirm access. Refresh assignments.");
      }
    }finally{if(!signal.aborted)setBusy(false)}
  }
  useEffect(()=>{void execute();return ()=>{request.current?.abort();release()}},[]);
  function play(job:Job,kind:string){
    void execute(async post=>{
      const ticket=await (await post("/jobs/"+job.id+"/access/"+kind)).json();
      const blob=await (await post("/media",ticket)).blob();
      if(!player.current)return "";
      const url=URL.createObjectURL(blob);
      if(kind==="export"){
        const a=document.createElement("a");
        a.href=url;a.download="approved-"+job.id.slice(0,10)+".wav";a.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
        return "Approved WAV downloaded.";
      }
      active.current=url;
      player.current.src=url;
      await player.current.play();
      setTrack(kind+" · "+job.id.slice(0,8));
      return "";
    });
  }
  return <div className="artist-studio stack">
    <header className="page-heading"><div><span className="eyebrow">Development · Assigned fixtures</span>
      <h2>Pilot review</h2><p>Use the reference to judge identity. A and B are level matched and randomized for each reviewer.</p></div>
      <button className="secondary-button" disabled={busy} onClick={()=>void execute()}>Refresh assignments</button>
    </header>
    <audio ref={player} onEnded={()=>{release();setTrack("")}}/>
    {track&&<button className="secondary-button" onClick={()=>{release();setTrack("")}}>Stop {track}</button>}
    <div role="status">{busy?"Checking access…":message||(!items.length?"No active assignments.":"")}</div>
    {uploads.map(u=><form key={u.scope} className="panel" onSubmit={event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      void execute(async()=>{
        await audioApiFetch(api+"/uploads/"+u.scope,{method:"POST",body:data,signal:request.current?.signal});
        return "Approved pair archived. Processing may take a moment.";
      });
    }}>
      <h3>{u.label} · Approved fixture pair</h3>
      <label>Current WAV<input name="current" required type="file" accept=".wav"/></label>
      <label>Historical WAV<input name="history" required type="file" accept=".wav"/></label>
      <button disabled={busy} className="primary-button">Upload approved pair</button>
    </form>)}
    {items.map(a=><fieldset key={a.scope} disabled={busy}>
      <section className="panel"><h3>{a.label}</h3>
        {a.actions.includes("delete")&&<button className="secondary-button" onClick={()=>{
          if(window.confirm("Permanently remove this pair, derived recordings, models and assessments?"))void execute(async()=>{
            await audioApiFetch(api+"/uploads/"+a.scope,{method:"DELETE",signal:request.current?.signal});
            return "Package withdrawn. Private object cleanup requested.";
          });
        }}>Delete package</button>}
        {a.request&&<>
          <label>Intensity · {level}%<input type="range" value={level} onChange={e=>setLevel(Number(e.target.value))}/></label>
          <button className="primary-button" onClick={()=>void execute(async post=>{
            const job=await (await post("/jobs",{...a.request,scope:a.scope,strength:level})).json();
            if(job.state==="queued")await post("/jobs/"+job.id+"/run");
            return "Job submitted. Refresh for current progress.";
          })}>Queue restoration</button></>}
      </section>
      {a.jobs.map(j=><section key={j.id} className="panel">
        <h3>Take {j.id.slice(0,8)} · {j.strength}%</h3>
        <p>{j.state} · {j.progress}% · {j.reviews} assessments {j.approved?"· Artist approved":""}</p>
        {a.request&&["queued","failed","interrupted"].includes(j.state)&&j.attempts<3&&
          <button className="secondary-button" onClick={()=>void execute(async post=>{
            await post("/jobs/"+j.id+"/run"+(j.state==="queued"?"":"?retry=true"));return "Processing requested.";
          })}>{j.state==="queued"?"Start job":"Retry job"}</button>}
        {j.state==="complete"&&<>
          {a.actions.includes("review")&&<>
            <div className="take-tabs">{["reference","A","B"].map(k=><button key={k} onClick={()=>play(j,k)}>Play {k}</button>)}</div>
            {!j.assessed&&<form onSubmit={e=>{
              e.preventDefault();
              const data=new FormData(e.currentTarget);
              const scores=dimensions.flatMap(d=>["A","B"].map(k=>Number(data.get(d+k))));
              void execute(async post=>{
                await post("/jobs/"+j.id+"/assess",{scores,preference:data.get("preference")});
                return "Individual assessment recorded.";
              });
            }}>
              <p>Rate from 1 (poor) to 5 (excellent).</p>
              <table><thead><tr><th>Criterion</th><th>A</th><th>B</th></tr></thead><tbody>
                {dimensions.map(d=><tr key={d}><th>{d}</th>{["A","B"].map(k=><td key={k}>
                  <select required aria-label={d+" "+k} name={d+k} defaultValue=""><option value="">–</option>
                    {[1,2,3,4,5].map(v=><option key={v}>{v}</option>)}</select></td>)}</tr>)}
              </tbody></table>
              <label>Overall preference<select name="preference" required defaultValue=""><option value="">Choose</option>
                <option>A</option><option>B</option><option value="tie">No preference</option></select></label>
              <button className="primary-button">Submit assessment</button>
            </form>}
          </>}
          {!!j.reviews&&!j.approved&&a.actions.includes("approve")&&
            <div className="button-row"><button className="secondary-button" onClick={()=>play(j,"result")}>Play result for approval</button>
            <button className="secondary-button" onClick={()=>void execute(async post=>{
              await post("/jobs/"+j.id+"/approve");return "Artist approval recorded.";
            })}>Approve result</button></div>}
          {!!j.approved&&a.actions.includes("export")&&<button className="primary-button" onClick={()=>play(j,"export")}>Download approved WAV</button>}
        </>}
      </section>)}
    </fieldset>)}
  </div>;
}
