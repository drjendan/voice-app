"""Authenticated local pilot. No privileged Supabase secret or public object links."""
import asyncio
import hmac
import base64
import json
from hashlib import sha256
import os
import secrets
import sqlite3
from time import time
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, UploadFile, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from . import security, supabase_client as db, runtime_db
from .hosted_store import HostedStore
from .authz import PROCESSING_ROLES, RestorationRequest
from .pilot_store import Store, fingerprint, packed
from .settings import get_settings

router = APIRouter(prefix="/v1/restoration")
DENIED = "Pilot access denied"
DEV = "https://cvnqdwunhibzbzutnryo.supabase.co"


def require(ok):
    if not ok:
        raise HTTPException(403,DENIED)


def context(user=Depends(security.current_user),token=Depends(security.get_bearer_token)):
    return open_context(user,token)


def open_context(user,token,charge=True):
    settings = get_settings()
    hosted=runtime_db.enabled() and os.getenv("EVOLVE_PILOT")=="enabled"
    require((hosted or (settings.app_env=="development" and settings.enable_poc_test_mode)) and settings.supabase_url==DEV
            and user.aal=="aal2" and str(user.id) in os.getenv("PILOT_TEST_USER_IDS","").split(","))
    if charge:
        security.enforce_user_rate_limit(user)
    store = HostedStore() if hosted else Store()
    store.sweep()
    return store,str(user.id),token


async def one(table,token,select,**filters):
    rows = await db.postgrest_get(table,token,{"select":select,"limit":"2",
        **{k:"eq."+v for k,v in filters.items()}})
    require(len(rows)==1)
    return rows[0]


async def check(ctx,scope,action):
    store,actor,token = ctx
    with store.transaction() as conn:
        m = store.manifest(conn,scope)
    return await authorize_manifest(ctx,m,action)


async def authorize_manifest(ctx,m,action):
    _,actor,token=ctx
    require(actor in m["access"] and action in m["access"][actor])
    require(await db.postgrest_rpc("is_aal2",token,{}) is True)
    artist,auth = m["artist_id"],m["authorization_id"]
    await one("artists",token,"id",id=artist,organization_id=m["organization_id"])
    org = await one("organization_memberships",token,"role",organization_id=m["organization_id"],user_id=actor)
    role = (await one("artist_memberships",token,"role",artist_id=artist,user_id=actor))["role"]
    if action!="review":
        require(role in PROCESSING_ROLES and org["role"]!="viewer")
    if action in ("approve","delete","upload"):
        require(role=="artist_owner")
    require(await db.postgrest_rpc("authorization_is_active",token,
        {"target_authorization":auth,"target_artist":artist}) is True)
    consent = await one("artist_authorizations",token,"permitted_uses",id=auth,artist_id=artist)
    uses = set(consent["permitted_uses"])
    require("studio_restoration" in uses)
    if action in ("review","export"):
        require("pilot_"+action in uses)
    model = await one("voice_models",token,"status,version",artist_id=artist,authorization_id=auth,
                      id=m["model_id"],version=m["version"])
    require(model["status"] in ("approved","active"))
    for kind,key in [("current","input_recording_id"),("historical","reference_id")]:
        row = await one("recordings",token,"training_eligible",id=m[key],artist_id=artist,
                        recording_type=kind,checksum_sha256=m["current_hash" if kind=="current" else "history_hash"])
        if kind=="historical" and m["engine"]=="neural" and action=="process":
            require(role in ("artist_owner","model_engineer") and row["training_eligible"] is True
                    and {"train","infer"}<=set(m["access"][actor])
                    and {"model_training","model_inference"}<=uses)
    # Validate the whole pair in one database snapshot. Two separate grants
    # must never combine to authorize an unassigned current/history pairing.
    purposes = ["process" if action in ("upload","delete") else action]
    if action=="process" and m["engine"]=="neural":
        purposes.append("train")
    for purpose in purposes:
        require(await db.postgrest_rpc("pilot_media_allowed",token,{
            "target_artist":artist,"target_authorization":auth,"target_model":m["model_id"],
            "target_current":m["input_recording_id"],"target_history":m["reference_id"],
            "target_action":purpose}) is True)
    return m


def lookup(store,jid):
    with store.transaction() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id=?",(jid,)).fetchone()
    require(row is not None)
    return dict(row)


def transition(store,jid,claim,state,progress):
    with store.transaction() as conn:
        changed = conn.execute("UPDATE jobs SET state=?,progress=? WHERE id=? AND claim=? AND state='running'",
                               (state,progress,jid,claim)).rowcount
        if changed:
            store.event(conn,"worker",state+str(progress),jid)
        return changed


async def submit(ctx,scope,strength,req):
    store,actor,_ = ctx
    m = await check(ctx,scope,"process")
    require(req.operation=="studio_restoration" and all(str(getattr(req,k))==m[k]
            for k in ("artist_id","model_id","authorization_id","input_recording_id")))
    jid = fingerprint([scope,actor,strength,"pilot-v1"])
    with store.transaction() as conn:
        store.manifest(conn,scope)
        created = conn.execute("INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,'queued',0,0,0,NULL,NULL)",
                               (jid,scope,actor,strength)).rowcount
        store.event(conn,actor,"queued" if created else "duplicate",jid)
    return {"id":jid,"state":lookup(store,jid)["state"]}


def render(current,history,engine,strength,weights=None):
    import numpy as np
    from studio import decode, match_levels, neural
    from native_audio import adaptive, encode, read_native
    from offline_lab import audio, encode_pcm16_wav, to_mono
    src,_ = decode(current,"current.wav")
    ref,_ = decode(history,"history.wav")
    x,r = to_mono(src),to_mono(ref)
    result = {"normalized":encode_pcm16_wav(src),"reference":encode_pcm16_wav(ref)}
    if engine=="native":
        master,rate = read_native(current)
        wet = adaptive(master,rate,strength,r)
        result["export"] = encode(wet,rate,"float")
        restored,_ = decode(result["export"],"review.wav")
        y = to_mono(restored)
    else:
        with sqlite3.connect(":memory:") as memory:
            if weights is not None:
                memory.execute("CREATE TABLE neural(version TEXT PRIMARY KEY, weights BLOB NOT NULL)")
                memory.execute("INSERT INTO neural VALUES('readout',?)",(weights,))
            wet = neural(x,r,memory,"readout")
            result["weights"] = memory.execute("SELECT weights FROM neural").fetchone()[0]
        y = x+(wet-x)*(strength/100)
        y /= max(1,float(np.max(abs(y)))/.999)
        result["export"] = encode_pcm16_wav(audio(y))
    for name,wav in zip(("dry","wet"),match_levels(x,y)):
        result[name] = base64.b64decode(wav)
    return result


def load_sources(store,scope,engine):
    with store.transaction() as conn:
        store.manifest(conn,scope)
        sources=[store.read(conn,scope,k) for k in ("current","history")]
        if engine=="neural":
            prior=conn.execute("SELECT id FROM jobs WHERE scope=? AND state='complete' ORDER BY id LIMIT 1",
                               (scope,)).fetchone()
            if prior:
                sources.append(store.read(conn,scope,prior[0]+"/weights"))
        return sources


async def worker(ctx,jid,claim):
    store,actor,_ = ctx
    try:
        row = lookup(store,jid)
        scope = row["scope"]
        m = await check(ctx,scope,"process")
        current,history,*weights=await asyncio.to_thread(load_sources,store,scope,m["engine"])
        await check(ctx,scope,"process")
        if not transition(store,jid,claim,"running",35):
            return
        outputs = await asyncio.to_thread(render,current,history,m["engine"],row["strength"],*weights)
        if not transition(store,jid,claim,"running",85):
            return
        await check(ctx,scope,"process")
        with store.transaction() as conn:
            store.manifest(conn,scope)
            phase,progress=("publishing",95) if isinstance(store,HostedStore) else ("complete",100)
            if not conn.execute("UPDATE jobs SET state=?,progress=? WHERE id=? AND claim=? AND state='running' AND lease>?",
                                (phase,progress,jid,claim,time())).rowcount:
                return
            for name,data in outputs.items():
                store.put(conn,scope,jid+"/"+name,data)
            store.event(conn,actor,phase,jid)
        if isinstance(store,HostedStore):
            await asyncio.to_thread(store.drain)
    except HTTPException as e:
        transition(store,jid,claim,"cancelled" if e.status_code==403 else "failed",0)
    except Exception:
        transition(store,jid,claim,"failed",0)


@router.get("/assignments")
async def assignments(ctx=Depends(context)):
    store,actor,_ = ctx
    with store.transaction() as conn:
        scopes = [r[0] for r in conn.execute("SELECT scope FROM packs WHERE active=1")]
    out = []
    for scope in scopes:
        with store.transaction() as conn:
            m = store.manifest(conn,scope)
        allowed = []
        for action in ("process","review","approve","export","delete"):
            if action not in m["access"].get(actor,[]):
                continue
            try:
                await check(ctx,scope,action)
                allowed.append(action)
            except HTTPException as e:
                if e.status_code!=403:
                    raise
        if not allowed:
            continue
        with store.transaction() as conn:
            jobs = [dict(r) for r in conn.execute("""SELECT id,state,strength,progress,attempts,approved IS NOT NULL AS approved,
                (SELECT count(*) FROM votes WHERE job=jobs.id) AS reviews,
                EXISTS(SELECT 1 FROM votes WHERE job=jobs.id AND actor=?) AS assessed
                FROM jobs WHERE scope=? AND (actor=? OR state='complete') ORDER BY id DESC""",(actor,scope,actor))]
        item = dict(scope=scope,label=m["label"],actions=allowed,jobs=jobs)
        if "process" in allowed:
            item["request"] = {k:m[k] for k in ("artist_id","authorization_id","input_recording_id","model_id")}
        out.append(item)
    return out


@router.post("/jobs/{jid}/run",status_code=202)
async def start(jid:str,tasks:BackgroundTasks,retry:bool=False,ctx=Depends(context)):
    store,actor,_ = ctx
    row = lookup(store,jid)
    require(actor==row["actor"])
    try:
        await check(ctx,row["scope"],"process")
    except HTTPException as e:
        if e.status_code==403:
            with store.transaction() as conn:
                conn.execute("UPDATE jobs SET state='cancelled' WHERE id=? AND state!='complete'",(jid,))
                store.event(conn,actor,"cancelled",jid)
        raise
    claim = secrets.token_hex(16)
    with store.transaction() as conn:
        allowed = ("failed","interrupted") if retry else ("queued","queued")
        if not conn.execute("""UPDATE jobs SET state='running',claim=?,lease=?,progress=5,attempts=attempts+1
             WHERE id=? AND state IN (?,?) AND attempts<3""",(claim,time()+900,jid,*allowed)).rowcount:
            raise HTTPException(409,"Job is already claimed or ineligible")
        store.event(conn,actor,"claimed",jid)
    tasks.add_task(worker,ctx,jid,claim)
    return {"state":"running"}


def flip(store,jid,actor):
    return hmac.digest(store.mac,packed(["order",jid,actor]),"sha256")[0]%2


async def complete(ctx,jid,action):
    row = lookup(ctx[0],jid)
    require(row["state"]=="complete")
    await check(ctx,row["scope"],action)
    return row


def signed_ticket(store,nonce,actor,jid,kind,expiry):
    tag=hmac.digest(store.mac,packed(["media-v1",nonce,actor,jid,kind,expiry]),"sha256")
    return nonce+"."+base64.urlsafe_b64encode(tag).decode().rstrip("=")


@router.post("/jobs/{jid}/access/{kind}")
async def issue(jid:str,kind:Literal["A","B","reference","result","export"],ctx=Depends(context)):
    store,actor,_ = ctx
    row = await complete(ctx,jid,{"export":"export","result":"approve"}.get(kind,"review"))
    require(kind!="export" or row["approved"] is not None)
    expiry=time()+30
    token=signed_ticket(store,secrets.token_urlsafe(32),actor,jid,kind,expiry)
    with store.transaction() as conn:
        if kind=="result":
            require(conn.execute("SELECT 1 FROM votes WHERE job=?",(jid,)).fetchone())
        conn.execute("INSERT INTO tokens VALUES(?,?,?,?,?)",(fingerprint(token),jid,actor,kind,expiry))
        store.event(conn,actor,"access_"+kind,jid)
    return {"ticket":token}


class Ticket(BaseModel):
    ticket: str = Field(pattern=r"^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$")


@router.post("/media")
async def redeem(req:Ticket,ctx=Depends(context)):
    store,actor,_ = ctx
    with store.transaction() as conn:
        token = conn.execute("SELECT * FROM tokens WHERE hash=? AND actor=? AND expires>?",
                             (fingerprint(req.ticket),actor,time())).fetchone()
        require(token is not None)
        expected=signed_ticket(store,req.ticket.split(".")[0],actor,token["job"],token["kind"],token["expires"])
        require(hmac.compare_digest(expected,req.ticket))
        require(conn.execute("DELETE FROM tokens WHERE hash=?",(token["hash"],)).rowcount==1)
    jid,kind = token["job"],token["kind"]
    row = await complete(ctx,jid,{"export":"export","result":"approve"}.get(kind,"review"))
    require(token["expires"]>time() and (kind!="export" or row["approved"] is not None))
    key = ("dry","wet")[flip(store,jid,actor)^(kind=="B")] if kind in ("A","B") else ("wet" if kind=="result" else kind)
    def load_media():
        with store.transaction() as conn:
            store.manifest(conn,row["scope"])
            return store.read(conn,row["scope"],jid+"/"+key)
    data=await asyncio.to_thread(load_media)
    await check(ctx,row["scope"],{"export":"export","result":"approve"}.get(kind,"review"))
    require(token["expires"]>time())
    with store.transaction() as conn:
        store.manifest(conn,row["scope"])
        conn.execute("INSERT OR IGNORE INTO delivered VALUES(?,?,?)",(jid,actor,kind))
        store.event(conn,actor,"delivered_"+kind,jid)
    return Response(data,media_type="audio/wav",headers={"Cache-Control":"private, no-store"})


class Ballot(BaseModel):
    model_config = ConfigDict(extra="forbid",strict=True)
    scores: list[int] = Field(min_length=12,max_length=12)
    preference: Literal["A","B","tie"]


@router.post("/jobs/{jid}/assess")
async def assess(jid:str,vote:Ballot,ctx=Depends(context)):
    store,actor,_ = ctx
    row = await complete(ctx,jid,"review")
    if not all(1<=n<=5 for n in vote.scores):
        raise HTTPException(422,"Scores must be between 1 and 5")
    with store.transaction() as conn:
        store.manifest(conn,row["scope"])
        require(conn.execute("SELECT count(*) FROM delivered WHERE job=? AND actor=? AND kind IN ('A','B','reference')",
                             (jid,actor)).fetchone()[0]==3)
        if not conn.execute("INSERT OR IGNORE INTO votes VALUES(?,?)",(jid,actor)).rowcount:
            raise HTTPException(409,"Already assessed")
        store.put(conn,row["scope"],jid+"/vote/"+actor,packed([vote.model_dump(),flip(store,jid,actor)]))
        store.event(conn,actor,"assessed",jid)
    return {"saved":True}


@router.post("/jobs/{jid}/approve")
async def approve(jid:str,ctx=Depends(context)):
    store,actor,_ = ctx
    row = await complete(ctx,jid,"approve")
    with store.transaction() as conn:
        store.manifest(conn,row["scope"])
        require(conn.execute("SELECT 1 FROM votes WHERE job=?",(jid,)).fetchone())
        require(conn.execute("SELECT 1 FROM delivered WHERE job=? AND actor=? AND kind='result'",(jid,actor)).fetchone())
        if not conn.execute("UPDATE jobs SET approved=? WHERE id=? AND approved IS NULL",(actor,jid)).rowcount:
            raise HTTPException(409,"Already approved")
        store.event(conn,actor,"artist_approved",jid)
    return {"approved":True}


def packages():
    # Trusted deployment manifest. No client-provided identities, hashes or paths.
    path=os.environ["EVOLVE_FIXTURE_MANIFEST"]
    with open(path,encoding="utf-8-sig") as stream:
        items=json.load(stream)
    return {fingerprint(m):m for m in items if m.get("fixture_only") is True and time()<m["expires"]}


@router.get("/uploads")
async def uploads(ctx=Depends(context)):
    store,actor,_=ctx
    if not isinstance(store,HostedStore):
        return []
    result=[]
    for scope,m in packages().items():
        if "upload" not in m["access"].get(actor,[]):
            continue
        with store.transaction() as conn:
            if conn.execute("SELECT 1 FROM packs WHERE scope=?",(scope,)).fetchone():
                continue
        try:
            await authorize_manifest(ctx,m,"upload")
        except HTTPException as exc:
            if exc.status_code!=403:
                raise
            continue
        result.append({"scope":scope,"label":m["label"]})
    return result


@router.post("/uploads/{scope}",status_code=201)
async def ingest(scope:str,current:UploadFile,history:UploadFile,ctx=Depends(context)):
    store,actor,_=ctx
    require(isinstance(store,HostedStore))
    m=packages().get(scope)
    require(m is not None)
    await authorize_manifest(ctx,m,"upload")
    sources=[]
    from studio import decode
    from native_audio import read_native
    for name,file in (("current",current),("history",history)):
        raw=await file.read(24*1024**2+1)
        require(len(raw)<=24*1024**2 and sha256(raw).hexdigest()==m[name+"_hash"])
        try:
            await asyncio.to_thread(decode,raw,"input.wav")
            if name=="current" and m["engine"]=="native":
                await asyncio.to_thread(read_native,raw)
        except (ValueError,OSError,RuntimeError):
            raise HTTPException(400,"Unsupported fixture WAV")
        sources.append(raw)
    await authorize_manifest(ctx,m,"upload")
    await asyncio.to_thread(store.bucket.verify)
    import psycopg
    try:
        await asyncio.to_thread(store.seed,m,*sources)
    except psycopg.errors.UniqueViolation:
        raise HTTPException(409,"Package already registered")
    with store.transaction() as conn:
        store.event(conn,actor,"ingested",scope)
    await asyncio.to_thread(store.drain)
    return {"scope":scope}


@router.delete("/uploads/{scope}")
async def remove(scope:str,ctx=Depends(context)):
    store,actor,_=ctx
    require(isinstance(store,HostedStore))
    await check(ctx,scope,"delete")
    with store.transaction() as conn:
        store.event(conn,actor,"purge_requested",scope)
    await asyncio.to_thread(store.purge,scope,actor)
    await asyncio.to_thread(store.drain)
    return {"access_revoked":True,"cleanup":"scheduled"}
