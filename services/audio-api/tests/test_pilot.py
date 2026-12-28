from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import os
import secrets
from time import time
from uuid import uuid4

import numpy as np
import pytest
from cryptography.exceptions import InvalidTag

from app import pilot
from app.pilot_store import Store
from native_audio import encode
from offline_lab import synthetic
from tests.conftest import (ARTIST_A,AUTH_A,MODEL_A,ORG_A,REC_A,USER_OWNER_A as owner,
                            USER_VIEWER_A as reviewer,USER_ENGINEER_B as foreign,token_for)

BASE="/v1/restoration"


def setup_fixtures(folder,fake,engine="native"):
    os.environ.update(PILOT_PRIVATE_DIR=str(folder),PILOT_FIXTURE_KEY=secrets.token_hex(32),
                      APP_ENV="development",SUPABASE_URL=pilot.DEV,ENABLE_POC_TEST_MODE="true",
                      PILOT_TEST_USER_IDS=",".join([owner,reviewer,foreign]))
    history_id = str(uuid4())
    wavs = [encode(synthetic(165,1.5,i,48000),48000,"wav24") for i in (3,0)]
    tables = fake.tables
    tables["voice_models"][0]["version"]="1"
    tables["artist_authorizations"][0]["permitted_uses"]=["pilot_export","pilot_review","studio_restoration","model_training","model_inference"]
    tables["recordings"][0].update(recording_type="current",checksum_sha256=sha256(wavs[0]).hexdigest())
    tables["recordings"].append(dict(id=history_id,artist_id=ARTIST_A,recording_type="historical",
        training_eligible=True,checksum_sha256=sha256(wavs[1]).hexdigest()))
    manifest=dict(artist_id=ARTIST_A,organization_id=ORG_A,authorization_id=AUTH_A,
        input_recording_id=REC_A,reference_id=history_id,model_id=MODEL_A,version="1",engine=engine,
        fixture_only=True,expires=time()+3600,label="Atlas · "+engine,
        access={owner:["process","approve","export","review","train","infer"],reviewer:["review"]})
    fake.assignments={(user,ARTIST_A,AUTH_A,MODEL_A,REC_A,history_id,action)
                      for user,actions in manifest["access"].items() for action in actions}
    store = Store()
    return store,store.seed(manifest,*wavs),manifest,wavs


@pytest.fixture
def env(client,tmp_path,monkeypatch,fake_db,request):
    for k in ("PILOT_PRIVATE_DIR","PILOT_FIXTURE_KEY","APP_ENV","SUPABASE_URL","ENABLE_POC_TEST_MODE","PILOT_TEST_USER_IDS"):
        monkeypatch.setenv(k,"")
    store,scope,m,wavs=setup_fixtures(tmp_path,fake_db,getattr(request,"param","native"))
    original=fake_db.rpc
    monkeypatch.setattr(fake_db,"rpc",lambda fn,t,p: t.endswith("|aal2") if fn=="is_aal2" else original(fn,t,p))
    return client,store,scope,fake_db.tables,wavs


def submit(env,user=owner,strength=55):
    return env[0].post(BASE+"/jobs",headers=token_for(user),json=dict(artist_id=ARTIST_A,
        authorization_id=AUTH_A,model_id=MODEL_A,input_recording_id=REC_A,scope=env[2],strength=strength))


def post(env,path,user=owner,body=None):
    return env[0].post(BASE+path,headers=token_for(user),json=body)


def run(env):
    jid=submit(env).json()["id"]
    assert post(env,"/jobs/"+jid+"/run").status_code==202
    assert pilot.lookup(env[1],jid)["state"]=="complete"
    return "/jobs/"+jid


@pytest.mark.parametrize("env",["native","neural"],indirect=True)
def test_review_export(env):
    client,store,scope,tables,wavs=env
    path=run(env)
    roster=client.get(BASE+"/assignments",headers=token_for(reviewer)).json()[0]
    assert "request" not in roster and roster["actions"]==["review"]
    assert submit(env,reviewer).status_code==403
    assert post(env,path+"/access/export").status_code==403
    assert post(env,path+"/approve").status_code==403
    assert post(env,path+"/access/weights",reviewer).status_code==422
    assert post(env,path+"/assess",reviewer,{"scores":[3]*12,"preference":"tie"}).status_code==403
    for kind in ("A","B","reference"):
        ticket=post(env,path+"/access/"+kind,reviewer).json()
        assert post(env,"/media",foreign,ticket).status_code==403
        assert post(env,"/media",reviewer,ticket).content.startswith(b"RIFF")
        assert post(env,"/media",reviewer,ticket).status_code==403
    vote={"scores":[4]*12,"preference":"B"}
    assert post(env,path+"/assess",reviewer,vote).status_code==200
    assert post(env,path+"/assess",reviewer,vote).status_code==409
    assert post(env,path+"/approve",reviewer).status_code==403
    assert post(env,path+"/approve").status_code==403
    assert post(env,path+"/access/result",reviewer).status_code==403
    result=post(env,path+"/access/result").json()
    assert post(env,"/media",owner,result).status_code==200
    assert post(env,path+"/approve").status_code==200
    assert post(env,path+"/access/export",reviewer).status_code==403
    ticket=post(env,path+"/access/export").json()
    assert post(env,"/media",owner,ticket).content.startswith(b"RIFF")
    ticket=post(env,path+"/access/A",reviewer).json()
    tables["artist_authorizations"][0]["active"]=False
    assert post(env,"/media",reviewer,ticket).status_code==403
    assert post(env,path+"/access/export").status_code==403
    assert wavs[0][:100] not in store.file.read_bytes()
    store.verify()
    store.purge(scope)
    with store.transaction() as db:
        for table in ("objects","votes","tokens","jobs"):
            assert db.execute("SELECT count(*) FROM "+table).fetchone()[0]==0


@pytest.mark.parametrize("fault",["org","current","reference","version","active","training","inference","role"])
@pytest.mark.parametrize("env",["neural"],indirect=True)
def test_direct_denials(env,fault):
    t=env[3]
    if fault=="org": t["organization_memberships"].clear()
    if fault=="current": t["recordings"][0]["checksum_sha256"]="unrelated"
    if fault=="reference": t["recordings"][-1]["recording_type"]="current"
    if fault=="version": t["voice_models"][0]["version"]="2"
    if fault=="active": t["artist_authorizations"][0]["active"]=False
    if fault=="training": t["recordings"][-1]["training_eligible"]=False
    if fault=="inference": t["artist_authorizations"][0]["permitted_uses"].remove("model_inference")
    if fault=="role": t["artist_memberships"][0]["role"]="audio_engineer"
    assert submit(env).status_code==403


def test_race(env):
    with ThreadPoolExecutor(4) as pool:
        ids=list(pool.map(lambda _:submit(env).json()["id"],range(4)))
        assert len(set(ids))==1
        status=list(pool.map(lambda _:post(env,"/jobs/"+ids[0]+"/run").status_code,range(4)))
        assert sorted(status)==[202,409,409,409]
        assert pilot.lookup(env[1],ids[0])["attempts"]==1
        more=[submit(env,strength=i).json()["id"] for i in (40,50)]
        assert list(pool.map(lambda j:post(env,"/jobs/"+j+"/run").status_code,more))==[202,202]
        assert all(pilot.lookup(env[1],j)["state"]=="complete" for j in more)


def test_revoked_during_processing(env,monkeypatch):
    original=pilot.render
    def revoke(*args):
        data=original(*args)
        env[3]["artist_authorizations"][0]["active"]=False
        return data
    monkeypatch.setattr(pilot,"render",revoke)
    jid=submit(env).json()["id"]
    post(env,"/jobs/"+jid+"/run")
    assert pilot.lookup(env[1],jid)["state"]=="cancelled"
    with env[1].transaction() as db:
        assert db.execute("SELECT count(*) FROM objects").fetchone()[0]==3


def test_interruption_and_retry(env,monkeypatch):
    jid=submit(env).json()["id"]
    url="/jobs/"+jid+"/run"
    with env[1].transaction() as db:
        db.execute("UPDATE jobs SET state='running',lease=0,attempts=1")
    env[1].sweep()
    assert pilot.lookup(env[1],jid)["state"]=="interrupted"
    assert post(env,url).status_code==409
    with monkeypatch.context() as m:
        m.setattr(pilot,"render",lambda *args:1/0)
        assert post(env,url+"?retry=true").status_code==202
        assert pilot.lookup(env[1],jid)["state"]=="failed"
    assert post(env,url+"?retry=true").status_code==202
    assert pilot.lookup(env[1],jid)["state"]=="complete"
    assert post(env,url+"?retry=true").status_code==409


def test_retention_and_expiry(env):
    path=run(env)
    ticket=post(env,path+"/access/A",reviewer).json()
    with env[1].transaction() as db:
        db.execute("UPDATE tokens SET expires=0")
    assert post(env,"/media",reviewer,ticket).status_code==403
    with env[1].transaction() as db:
        db.execute("UPDATE packs SET expires=0")
    env[1].sweep()
    with env[1].transaction() as db:
        assert db.execute("SELECT count(*) FROM objects").fetchone()[0]==0


def test_tampering(env):
    store=env[1]
    head=store.verify()
    with store.transaction() as db:
        db.execute("UPDATE audit SET body=x'00'")
        db.execute("UPDATE objects SET data=randomblob(128) WHERE name='current'")
        with pytest.raises(InvalidTag):
            store.read(db,env[2],"current")
    with pytest.raises(ValueError):
        store.verify(head)


def test_no_legacy_or_low_assurance_access(env,monkeypatch):
    client=env[0]
    assert client.get("/v1/poc/studio",headers=token_for(owner)).status_code==403
    assert client.get(BASE+"/assignments",headers=token_for(reviewer,"aal1")).status_code==403
    assert client.get(BASE+"/assignments",headers=token_for(foreign)).json()==[]
    monkeypatch.setenv("APP_ENV","production")
    assert client.get(BASE+"/assignments",headers=token_for(owner)).status_code==403


def test_queued_withdrawal(env):
    jid=submit(env).json()["id"]
    env[3]["artist_authorizations"][0]["active"]=False
    assert post(env,"/jobs/"+jid+"/run").status_code==403
    assert pilot.lookup(env[1],jid)["state"]=="cancelled"


def test_live_mfa_refusal(env,monkeypatch):
    async def no_session(*args):
        return False
    monkeypatch.setattr(pilot.db,"postgrest_rpc",no_session)
    assert env[0].get(BASE+"/assignments",headers=token_for(owner)).json()==[]


def test_assignment_revoked_after_issue(env,fake_db):
    path=run(env)
    ticket=post(env,path+"/access/A",reviewer).json()
    fake_db.assignments={a for a in fake_db.assignments if a[0]!=reviewer}
    assert post(env,"/media",reviewer,ticket).status_code==403
    assert post(env,path+"/access/reference",reviewer).status_code==403
    assert env[0].get(BASE+"/assignments",headers=token_for(reviewer)).json()==[]


def test_ticket_integrity_and_deadline(env,monkeypatch):
    path=run(env)
    ticket=post(env,path+"/access/B",reviewer).json()
    with env[1].transaction() as db:
        db.execute("UPDATE tokens SET kind='A'")
    assert post(env,"/media",reviewer,ticket).status_code==403
    ticket=post(env,path+"/access/A",reviewer).json()
    future=time()+31
    monkeypatch.setattr(pilot,"time",lambda:future)
    assert post(env,"/media",reviewer,ticket).status_code==403


@pytest.mark.parametrize("env",["neural"],indirect=True)
def test_training_assignment_independent(env,fake_db):
    fake_db.assignments={a for a in fake_db.assignments if a[-1]!="train"}
    assert submit(env).status_code==403


def test_notification_wakeup_requires_reserve_and_mfa(env,monkeypatch):
    from app import runtime_db,dispatch,supabase_client
    client=env[0]
    path="/v1/recovery/notify"
    calls=[]
    monkeypatch.setattr(dispatch,"maintain",lambda:calls.append(True))
    assert client.post(path,headers=token_for(owner)).status_code==503
    monkeypatch.setattr(runtime_db,"enabled",lambda:True)
    monkeypatch.setenv("RESERVE_DELIVERY","resend")
    async def verify(name,token,body):
        assert name=="reserve_action" and body=={"reason":"access"}
        return "reserve" if token.startswith(foreign) else "ordinary"
    monkeypatch.setattr(supabase_client,"postgrest_rpc",verify)
    assert client.post(path,headers=token_for(owner)).status_code==403
    assert client.post(path,headers=token_for(foreign,"aal1")).status_code==403
    assert not calls
    assert client.post(path,headers=token_for(foreign)).status_code==202
    assert len(calls)==1
