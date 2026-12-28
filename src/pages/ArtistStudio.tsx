import { useEffect, useRef, useState } from "react";
import { audioApiFetch } from "../lib/audioApi";
import "./artistStudio.css";

type Ref = {id:string; year:number; name:string};
type Artist = {id:string; name:string; refs:Ref[]; export:boolean};
type Clip = {wav:string; peaks:number[]; metrics:Record<string,number|null>};
type Result = {matched?:string[]; job:string; version:string; original:Clip; restored?:Clip; history:Record<string,Clip>; ms:number;
  info:{sha256:string;rate:number; channels:number; codec:string}};
const endpoint = "/v1/poc/studio";

type Access = () => Promise<void>;

function usePlayback(authorize:Access){
  const player=useRef<HTMLAudioElement>(null);
  const granted=useRef(false);
  const generation=useRef(0);
  useEffect(()=>{
    const interval=setInterval(()=>{
      if(granted.current && !player.current?.paused) void authorize().catch(()=>player.current?.pause());
    },8000);
    return ()=>{generation.current++;clearInterval(interval)};
  },[authorize]);
  async function play(){
    const p=player.current;
    if(!p||granted.current)return;
    p.pause();
    const ticket=++generation.current;
    try{
      await authorize();
      if(!p.isConnected||ticket!==generation.current)return;
      granted.current=true;
      await p.play();
    }catch{p.pause();granted.current=false}
  }
  return {player,play,stop:()=>{granted.current=false}};
}

const criteria=["Identity similarity","Naturalness","Intelligibility","Expression preserved","Freedom from artifacts","Professional suitability"];
function Blind({result,authorize}:{result:Result;authorize:Access}){
  const [first]=useState(()=>crypto.getRandomValues(new Uint8Array(1))[0]%2);
  const [track,setTrack]=useState(0);
  const [heard,mark]=useState([false,false]);
  const [saved,save]=useState(false);
  const {player,play,stop}=usePlayback(authorize);
  const sources=[result.matched![first],result.matched![1-first],Object.values(result.history)[0].wav];
  return <section className="panel"><h3>Blind listening</h3>
    <p>Compare A and B at matched RMS. Use the historical take to judge identity. Keep device volume fixed.</p>
    <div className="take-tabs">{["A","B","Historical take"].map((name,i)=>
      <button key={i} aria-pressed={i===track} onClick={()=>{player.current?.pause();stop();setTrack(i)}}>{name}</button>)}</div>
    <audio controls controlsList="nodownload" ref={player} muted={false} onPlay={play} onPause={stop}
      onPlaying={()=>{if(!player.current?.paused&&track<2)mark(old=>old.map((v,i)=>v||i===track))}}
      src={"data:audio/wav;base64,"+sources[track]}/>
    <form onSubmit={e=>{
      e.preventDefault();
      const report={job:result.job,version:result.version,ratings:Object.fromEntries(new FormData(e.currentTarget)),
        mapping:first===0?["original","restored"]:["restored","original"]};
      const link=document.createElement("a");
      link.download="listening-"+result.job+".json";
      link.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
      link.click();save(true);setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    }}>
    <p>Rate each take from 1 (poor) to 5 (excellent).</p>
    <table><thead><tr><th>Criterion</th><th>A</th><th>B</th></tr></thead><tbody>
    {criteria.map(c=><tr key={c}><th>{c}</th>{["A","B"].map(k=><td key={k}>
      <select required aria-label={c+" "+k} name={c+" "+k} defaultValue=""><option value="">–</option>
      {[1,2,3,4,5].map(n=><option key={n}>{n}</option>)}</select></td>)}</tr>)}</tbody></table>
    <label>Overall preference<select name="preference" required defaultValue=""><option value="">Choose</option>
      <option>A</option><option>B</option><option>No preference</option></select></label>
    <button className="primary-button" disabled={saved||!heard.every(Boolean)}>Save listening assessment</button>
    {saved&&<p>Assessment exported with the answer key. Keep the file private.</p>}</form></section>;
}

function Listen({result, refs,authorize}:{result:Result; refs:Ref[];authorize:Access}) {
  const tracks = [
    {label:"Original",clip:result.original},
    ...(result.restored ? [{label:"Restored",clip:result.restored}] : []),
    ...refs.map(r => ({label:r.year+" · "+r.name,clip:result.history[r.id]}))
  ];
  const [index,select] = useState(result.restored ? 1 : 0);
  const [progress,update] = useState(0);
  const {player,play,stop}=usePlayback(authorize);
  const pending = useRef<{at:number; play:boolean} | null>(null);
  const {clip} = tracks[index];
  return <section className="panel">
    <div className="panel-heading"><h3>Compare takes</h3><small>{result.info.codec} · {result.info.rate/1000} kHz · {result.info.channels} ch</small></div>
    <div className="take-tabs">{tracks.map(({label},i)=><button key={i} aria-pressed={index===i} onClick={()=>{
      const p = player.current;
      if (!p || index===i) return;
      pending.current ??= {at:p.currentTime,play:!p.paused};
      p.pause();
      select(i);
    }}>{label}</button>)}</div>
    <svg viewBox="0 0 720 92" role="img" aria-label="Peak waveform" preserveAspectRatio="none">
      {clip.peaks.map((v,i)=><rect key={i} x={i*4} width="2.8" rx="1.4" y={45-v*43} height={2+v*86}
        fill={i<progress*180?"#16b3ba":"#6765cd"}/>)}
    </svg>
    <audio controls controlsList="nodownload" preload="auto" ref={player} onPlay={play} onPause={stop} src={"data:audio/wav;base64,"+clip.wav}
      onTimeUpdate={({currentTarget:p})=>update(p.currentTime/p.duration||0)}
      onLoadedMetadata={({currentTarget:p})=>{
        const saved=pending.current;
        pending.current=null;
        if (!saved) return;
        p.currentTime=Math.min(saved.at,p.duration);
        if (saved.play && saved.at<p.duration) void p.play().catch(()=>{});
      }}/>
    <p className="muted">Switch at the same elapsed time. Historical takes may contain different phrases.</p>
    <div className="table-scroll"><table><thead><tr><th>Take</th><th>Quality / 100</th><th>Pitch Hz</th><th>Centroid Hz</th><th>Peak band Hz</th><th>Range dB</th><th>RMS dBFS</th></tr></thead>
      <tbody>{tracks.map(({label,clip:c},i)=><tr key={i} aria-selected={i===index}><th>{label}</th>
        {["quality_score","pitch_hz","spectral_centroid_hz","resonance_band_hz","dynamic_range_db","rms_dbfs"].map(k=><td key={k}>{c.metrics[k]??"—"}</td>)}</tr>)}</tbody></table></div>
    <small>Job {result.job.slice(0,8)} complete · Level-based estimate · Model {result.version.slice(0,12)} · {result.ms} ms</small>
  </section>;
}

export function ArtistStudio(){
  const [artists,load]=useState<Artist[]>([]);
  const [id,pick]=useState("");
  const [from,start]=useState("");
  const [to,end]=useState("");
  const [ids,check]=useState<string[]>([]);
  const [file,upload]=useState<File>();
  const [blind,hide]=useState(false);
  const [delivery,format]=useState("review");
  const [mode,choose]=useState("neural");
  const [strength,adjust]=useState(55);
  const [result,show]=useState<Result>();
  const [busy,work]=useState("");
  const [error,warn]=useState("");
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>{
    const request=new AbortController();
    audioApiFetch(endpoint,{signal:request.signal}).then(r=>r.json()).then((rows:Artist[])=>{
      if(request.signal.aborted) return;
      load(rows);
      if(rows.length) pick(rows[0].id);
      else warn("No active test grants. Ask the catalog owner to review access.");
    }).catch(e=>{if(!request.signal.aborted) warn(e.message)});
    return ()=>{request.abort();controller.current?.abort()};
  },[]);
  const artist=artists.find(a=>a.id===id);
  const available=artist?.refs.filter(r=>(!from||r.year>=Number(from))&&(!to||r.year<=Number(to)))??[];
  const selected=available.filter(r=>ids.includes(r.id));
  function clear(){show(undefined);warn("")}
  async function authorize(){
    if(!file) throw Error();
    const form=new FormData();
    if(!result)throw Error();
    form.set("source_hash",result.info.sha256);
    selected.forEach(r=>form.append("refs",r.id));
    for(const [key,value] of Object.entries({artist:id,action:result?.restored?"listen":"reference_check",mode,strength:String(strength)})) form.set(key,value);
    try {await audioApiFetch(endpoint,{method:"POST",body:form})}
    catch(e){clear();hide(false);warn("Playback permission could not be confirmed. Analyze again.");throw e}
  }
  async function run(action:string){
    if(!file || busy) return;
    const request=new AbortController();
    controller.current=request;
    work(action);
    warn("");
    try{
      const form=new FormData();
      if(result&&action!=="analyze")form.set("source_hash",result.info.sha256);
      else form.set("current",file);
      if(action==="export")form.set("delivery",delivery);
      selected.forEach(r=>form.append("refs",r.id));
      for(const [key,value] of Object.entries({artist:id,action,mode,strength:String(strength)})) form.set(key,value);
      const response=await audioApiFetch(endpoint,{method:"POST",body:form,signal:request.signal});
      if(action==="export"){
        const a=document.createElement("a");
        a.href=URL.createObjectURL(await response.blob());
        a.download="evolve-"+result?.version.slice(0,12)+"-"+strength+"-"+delivery+(delivery==="flac"?".flac":".wav");
        if(!request.signal.aborted) a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      }else show(await response.json());
    }catch(e){
      show(undefined);
      warn(e instanceof Error?e.message:"Check the local processing service.");
    }finally{work("")}
  }
  return <div className="artist-studio stack">
    <header className="page-heading"><div><span className="eyebrow">Artist profiles · Local test</span>
      <h2>Restoration Studio</h2><p>Compare approved isolated excerpts. Keep the original master unchanged.</p></div></header>
    {error&&<p role="alert">{error}</p>}
    {!blind&&artist&&<fieldset disabled={!!busy}>
      <section className="panel"><h3>01 · Artist and era</h3>
        <div className="era"><label>Artist<select value={id} onChange={e=>{
          pick(e.target.value);start("");end("");check([]);upload(undefined);clear();
        }}>{artists.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label>From year<input type="number" placeholder="Earliest" value={from} onChange={e=>{start(e.target.value);check([]);clear()}}/></label>
        <label>To year<input type="number" placeholder="Latest" value={to} onChange={e=>{end(e.target.value);check([]);clear()}}/></label></div>
        <p>Choose up to four historical references</p>
        <div className="take-tabs">{available.map(r=><label key={r.id}><input type="checkbox" checked={ids.includes(r.id)}
          disabled={ids.length>=4&&!ids.includes(r.id)} onChange={e=>{check(e.target.checked?[...ids,r.id]:ids.filter(i=>i!==r.id));clear()}}/>
          {r.year} · {r.name}</label>)}
          {!available.length&&"No approved references in this range."}</div>
      </section>
      <section className="panel"><h3>02 · Current performance</h3>
        <p className="muted">WAV, FLAC, MP3, M4A or AIFF · 1–30 seconds · 24 MiB maximum · Test material only</p>
        <input key={id} type="file" aria-label="Current performance" accept=".wav,.mp3,.m4a,.aif,.aiff,.flac"
          onChange={e=>{upload(e.target.files?.[0]);clear()}}/>
        <label>Processor<select value={mode} onChange={e=>{choose(e.target.value);format("review");clear()}}>
          <option value="native">Adaptive DSP · Native mono/stereo</option>
          <option value="neural">Neural spectral restoration · Experimental</option>
          <option value="ridge">Learned denoising · Ridge</option><option value="dsp">Conventional DSP</option>
        </select></label>
        <label>Restoration intensity · {strength}%<input type="range" value={strength} min="0" max="100"
          onChange={e=>{adjust(Number(e.target.value));if(result) show({...result,restored:undefined})}}/></label>
        <p>{mode==="native"?"Native 44.1, 48 or 96 kHz PCM WAV, AIFF or FLAC. Reference analysis and previews use 16 kHz mono.":"This processor runs at 16 kHz mono. Review export only."}</p>
        <label>Export format<select value={delivery} onChange={e=>format(e.target.value)}>
          <option value="review">Review · 16 kHz mono WAV 16-bit</option>
          {mode==="native"&&<><option value="wav16">Native WAV · 16-bit</option><option value="wav24">Native WAV · 24-bit</option>
          <option value="float">Native WAV · 32-bit float</option><option value="flac">Native FLAC · 24-bit</option></>}
        </select></label>
        {!artist.export&&<p>Analysis only. Rendering requires export permission.</p>}
        <div className="button-row"><button className="secondary-button" disabled={!file||!selected.length} onClick={()=>run("analyze")}>Analyze</button>
        <button className="primary-button" disabled={!result||!artist.export} onClick={()=>run("restore")}>Restore</button>
        <button className="secondary-button" disabled={!result?.restored||!artist.export} onClick={()=>run("export")}>{delivery==="flac"?"Export FLAC":"Export WAV"}</button></div>
      </section>
    </fieldset>}
    {busy&&<div role="status"><progress/> {busy==="analyze"?"Analyzing takes":busy==="restore"?"Restoring performance":"Checking export permission"}…</div>}
    {result?.restored&&result.matched&&<button className="secondary-button" onClick={()=>hide(!blind)}>{blind?"Exit blind listening":"Blind listening"}</button>}
    {blind&&result?.matched?<Blind result={result} authorize={authorize}/>:result&&<Listen authorize={authorize} key={String(!!result.restored)+result.version} result={result} refs={selected}/>}
  </div>
}
