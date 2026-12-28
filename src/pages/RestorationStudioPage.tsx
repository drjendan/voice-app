import { PilotReviewPage } from "./PilotReviewPage";
import { ArtistStudio } from "./ArtistStudio";
import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { audioApiFetch, API_URL } from "../lib/audioApi";
import { AudioLines, Download, FlaskConical, History, RotateCcw, WandSparkles } from "lucide-react";

function Compare({ original, restored }: { original: string; restored: string }) {
  const player = useRef<HTMLAudioElement>(null);
  const [output, setOutput] = useState(false);
  const [rating, setRating] = useState("");
  const position = useRef<{ time: number; resume: boolean } | null>(null);
  function switchTrack(next: boolean) {
    const audio = player.current;
    if (!audio || next === output) return;
    position.current ??= { time: audio.currentTime, resume: !audio.paused };
    audio.pause();
    setOutput(next);
  }
  return <section className="panel">
    <h3>Compare at the same position</h3>
    <button aria-pressed={!output} onClick={() => switchTrack(false)}>A · Original</button>
    <button aria-pressed={output} onClick={() => switchTrack(true)}>B · Restored DSP</button>
    <audio ref={player} className="audio-player" controls preload="auto"
      src={output ? restored : original} onLoadedMetadata={event => {
        const saved = position.current;
        if (!saved) return;
        position.current = null;
        const audio = event.currentTarget;
        audio.currentTime = Math.min(saved.time, audio.duration);
        if (saved.resume && saved.time < audio.duration) void audio.play().catch(() => {});
      }}/>
    <label>Which sounds more natural? (session only)
      <select value={rating} onChange={event => setRating(event.target.value)}>
        <option value="">Listen first</option><option>Original</option><option>Restored</option><option>No difference</option>
      </select>
    </label>
    <a className="secondary-button download-link" href={restored} download="evolve-restored-poc.wav"><Download size={17}/> Export test result</a>
  </section>;
}

type Analysis = {
  duration_seconds: number;
  sample_rate_hz: number;
  channels: number;
  bit_depth: number;
  peak_dbfs: number;
  rms_dbfs: number;
  crest_factor_db: number;
  clipping_ratio: number;
  dc_offset: number;
  zero_crossing_rate: number;
  quality_score: number;
  training_readiness: boolean;
};



export function RestorationStudioPage() {
  const [artist, switchMode] = useState(true);
  if(import.meta.env.VITE_SECURITY_PHASE==="pilot") return <PilotReviewPage/>;
  if(import.meta.env.VITE_SECURITY_PHASE==="reserve") return <p>Processing is paused during recovery verification.</p>;
  if (!import.meta.env.DEV) return <TestStudio/>;
  return <div className="stack">
    <div className="button-row">
      <button className="secondary-button" aria-pressed={artist} onClick={()=>switchMode(true)}>Artist workflow</button>
      <button className="secondary-button" aria-pressed={!artist} onClick={()=>switchMode(false)}>DSP sandbox</button>
    </div>
    {artist ? <ArtistStudio/> : <TestStudio/>}
  </div>;
}

function TestStudio() {
  const [file, setFile] = useState<File | null>(null);
  const [referenceFile, setReferenceFile] = useState<File | null>(null);
  const [originalUrl, setOriginalUrl] = useState("");
  const [restoredUrl, setRestoredUrl] = useState("");
  const [strength, setStrength] = useState(55);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [busy, setBusy] = useState<"analyze"|"restore"|null>(null);
  const [message, setMessage] = useState("Test processing requires an MFA session and an authorized test account. Use dummy/test WAV audio only.");
  const [referenceProfile, setReferenceProfile] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    return () => {
      if (originalUrl) URL.revokeObjectURL(originalUrl);
    };
  }, [originalUrl]);

  useEffect(() => {
    return () => {
      if (restoredUrl) URL.revokeObjectURL(restoredUrl);
    };
  }, [restoredUrl]);

  const apiReady = useMemo(() => Boolean(API_URL), []);

  function reset() {
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    if (restoredUrl) URL.revokeObjectURL(restoredUrl);
    setFile(null);
    setReferenceFile(null);
    setReferenceProfile(null);
    setOriginalUrl("");
    setRestoredUrl("");
    setAnalysis(null);
    setStrength(55);
    setMessage("Reset. Select a 16-bit PCM WAV test file.");
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.files?.[0] || null;
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    if (restoredUrl) URL.revokeObjectURL(restoredUrl);
    setRestoredUrl("");
    setAnalysis(null);
    setFile(next);
    setOriginalUrl(next ? URL.createObjectURL(next) : "");
    setMessage(next ? next.name + " selected. Analyze it before processing." : "Select a test WAV file.");
  }

  function chooseReference(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.files?.[0] || null;
    setReferenceFile(next);
    setReferenceProfile(null);
    setRestoredUrl("");
    setMessage(next ? next.name + " selected as the historical reference." : "Select an optional historical reference WAV.");
  }

  async function analyzeReference() {
    if (!referenceFile || !API_URL) return;
    setBusy("analyze");
    setMessage("Analyzing historical reference profile…");
    try {
      const form = new FormData();
      form.append("reference", referenceFile);
      const response = await audioApiFetch("/v1/poc/reference-profile", { method: "POST", body: form });
      const payload = await response.json();
      setReferenceProfile(payload.profile);
      setMessage("Historical reference profile ready. Process Vocal will now use reference-conditioned DSP.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Reference analysis failed.");
    } finally {
      setBusy(null);
    }
  }

  async function analyzeFile() {
    if (!file || !API_URL) return;
    setBusy("analyze");
    setMessage("Analyzing test vocal…");
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await audioApiFetch("/v1/poc/analyze", { method: "POST", body: form });
      const payload = await response.json();
      setAnalysis(payload);
      setMessage("Analysis complete.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Analysis failed.");
    } finally {
      setBusy(null);
    }
  }

  async function processVocal() {
    if (!file || !API_URL) return;
    setBusy("restore");
    setMessage("Processing restoration request…");
    try {
      const form = new FormData();
      let endpoint = "/v1/poc/restore?strength=" + (strength / 100).toFixed(2);
      if (referenceFile) {
        form.append("current", file);
        form.append("reference", referenceFile);
        endpoint = "/v1/poc/restore-reference?strength=" + (strength / 100).toFixed(2);
      } else {
        form.append("file", file);
      }
      const response = await audioApiFetch(endpoint, { method: "POST", body: form });
      const blob = await response.blob();
      if (restoredUrl) URL.revokeObjectURL(restoredUrl);
      setRestoredUrl(URL.createObjectURL(blob));
      setMessage(referenceFile ? "Reference-conditioned restoration complete. Compare the current and restored audio." : "Restoration complete. Compare the original and restored audio.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Restoration failed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Reference-conditioned DSP workflow</span>
          <h2>Restoration Studio</h2>
          <p>Analyze a current test vocal, optionally add a historical reference profile, and compare a controlled before/after restoration. Real artist audio remains gated by authorization and security verification.</p>
        </div>
        <span className={apiReady ? "status-pill status-secure" : "status-pill status-progress"}>
          {apiReady ? "Audio API configured" : "Audio API URL needed"}
        </span>
      </div>

      <section className="panel">
        <div className="panel-heading">
          <div><h3>Test Vocal</h3><p className="muted">16-bit PCM WAV • synthetic or explicitly authorized test audio only</p></div>
          <FlaskConical size={22} />
        </div>
        <div className="poc-upload-row">
          <input type="file" accept=".wav,audio/wav" onChange={chooseFile} />
          <button className="secondary-button" disabled={!file || !apiReady || busy !== null} onClick={()=>void analyzeFile()}>
            <AudioLines size={17}/>{busy === "analyze" ? "Analyzing…" : "Analyze"}
          </button>
        </div>
        <div className="form-message">{message}</div>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <h3>Historical Reference <span className="status-pill">Optional reference target</span></h3>
            <p className="muted">Use a second dummy/test WAV to condition broad acoustic characteristics such as presence, dynamics, and spectral balance. This is not voice cloning.</p>
          </div>
          <History size={22} />
        </div>
        <div className="poc-upload-row">
          <input type="file" accept=".wav,audio/wav" onChange={chooseReference} />
          <button className="secondary-button" disabled={!referenceFile || !apiReady || busy !== null} onClick={()=>void analyzeReference()}>
            <AudioLines size={17}/>{busy === "analyze" ? "Analyzing…" : "Analyze Reference"}
          </button>
        </div>
        {referenceProfile && <div className="analysis-grid reference-profile-grid">
          <div><strong>{referenceProfile.spectral_centroid_hz} Hz</strong><span>Spectral centroid</span></div>
          <div><strong>{referenceProfile.rms_dbfs} dBFS</strong><span>Reference RMS</span></div>
          <div><strong>{referenceProfile.crest_factor_db} dB</strong><span>Crest factor</span></div>
          <div><strong>{Math.round(referenceProfile.presence_energy_ratio * 100)}%</strong><span>Presence energy</span></div>
          <div><strong>{Math.round(referenceProfile.low_energy_ratio * 100)}%</strong><span>Low energy</span></div>
          <div><strong>{Math.round(referenceProfile.high_energy_ratio * 100)}%</strong><span>High energy</span></div>
        </div>}
      </section>

      {originalUrl && restoredUrl ?
        <Compare key={restoredUrl} original={originalUrl} restored={restoredUrl}/> :
        <section className="panel"><h3>Original Vocal</h3>
          {originalUrl ? <audio className="audio-player" controls src={originalUrl}/> : <div className="wave-placeholder">Select a test WAV file</div>}
        </section>}

      {analysis && (
        <section className="panel">
          <div className="panel-heading"><h3>Audio Intelligence</h3><span className={analysis.training_readiness ? "status-pill status-secure" : "status-pill status-progress"}>{analysis.quality_score}/100 quality</span></div>
          <div className="analysis-grid">
            <div><strong>{analysis.duration_seconds}s</strong><span>Duration</span></div>
            <div><strong>{analysis.sample_rate_hz.toLocaleString()} Hz</strong><span>Sample rate</span></div>
            <div><strong>{analysis.bit_depth}-bit</strong><span>Bit depth</span></div>
            <div><strong>{analysis.peak_dbfs} dBFS</strong><span>Peak</span></div>
            <div><strong>{analysis.rms_dbfs} dBFS</strong><span>RMS</span></div>
            <div><strong>{analysis.training_readiness ? "Ready" : "Review"}</strong><span>Training suitability</span></div>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-heading"><h3>Restoration Controls</h3><span className="status-pill">DSP control set</span></div>
        <div className="control-grid">
          <label className="range-control restoration-strength">
            <span>Restoration strength: {strength}%</span>
            <input type="range" min="0" max="100" value={strength} onChange={e=>setStrength(Number(e.target.value))} />
          </label>
          {["Clarity","Presence","Warmth","Breath","Dynamics"].map(label => (
            <label className="range-control" key={label}>
              <span>{label}</span>
              <input type="range" min="0" max="100" defaultValue="50" disabled />
            </label>
          ))}
        </div>
        <div className="button-row">
          <button className="secondary-button" onClick={reset}><RotateCcw size={17}/> Reset</button>
          <button className="primary-button" disabled={!file || !apiReady || busy !== null} onClick={()=>void processVocal()}>
            <WandSparkles size={17}/>{busy === "restore" ? "Processing…" : referenceFile ? "Process to Reference" : "Process Vocal"}
          </button>
        </div>
      </section>
    </div>
  );
}
