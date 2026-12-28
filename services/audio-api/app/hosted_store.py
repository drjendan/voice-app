"""Encrypted media in Supabase Storage, durable control state in private PostgreSQL."""
from contextlib import contextmanager
from hashlib import sha256
import hmac
import os
import secrets
from time import time

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException

from . import runtime_db
from .pilot_store import Store, packed


class Bucket:
    def __init__(self):
        key=os.environ["EVOLVE_STORAGE_SECRET"]
        if not runtime_db.enabled() or not key.startswith("sb_secret_"):
            raise RuntimeError("Private storage configuration missing")
        self.headers={"apikey":key,"Content-Type":"application/octet-stream"}
        self.base=runtime_db.ORIGIN+"/storage/v1"

    def request(self,method,path,**kwargs):
        return httpx.request(method,self.base+path,headers=self.headers,timeout=12,
                             follow_redirects=False,trust_env=False,**kwargs)

    def verify(self):
        response=self.request("GET","/bucket/pilot-sealed")
        if response.status_code!=200 or response.json().get("public") is not False:
            raise RuntimeError("A private pilot-sealed bucket is required")

    def get(self,key,digest):
        response=self.request("GET","/object/authenticated/pilot-sealed/"+key)
        if response.status_code!=200 or not hmac.compare_digest(sha256(response.content).hexdigest(),digest):
            raise HTTPException(503,"Media verification failed")
        return response.content

    def upload(self,key,data,digest):
        response=self.request("POST","/object/pilot-sealed/"+key,content=data)
        # A previous upload can have succeeded before the DB acknowledgement.
        if response.status_code not in (200,201,409) and not (
                response.status_code==400 and response.json().get("error")=="Duplicate"):
            raise HTTPException(503,"Private storage unavailable")
        self.get(key,digest)

    def remove(self,key):
        response=self.request("DELETE","/object/pilot-sealed/"+key)
        if response.status_code not in (200,204,404):
            raise HTTPException(503,"Media removal pending")


class HostedStore(Store):
    def __init__(self):
        self.bucket=Bucket()
        key=bytes.fromhex(os.environ["EVOLVE_MEDIA_KEY"])
        if len(key)!=32:
            raise RuntimeError("Expected 256-bit media key")
        self.cipher=AESGCM(key)
        self.mac=hmac.digest(key,b"pilot-audit-v1","sha256")

    @contextmanager
    def transaction(self):
        with runtime_db.transaction("worker") as db:
            yield db

    def event(self,db,actor,action,target):
        db.execute("select pg_advisory_xact_lock(7148301)")
        super().event(db,actor,action,target)

    def put(self,db,scope,name,data):
        if name=="manifest" or "/vote/" in name:
            return super().put(db,scope,name,data)
        nonce=secrets.token_bytes(12)
        sealed=nonce+self.cipher.encrypt(nonce,data,packed([scope,name]))
        object_id=scope+"/"+secrets.token_hex(24)
        db.execute("INSERT INTO media VALUES(?,?,?,?,?)",
                   (scope,name,object_id,sha256(sealed).hexdigest(),sealed))

    def read(self,db,scope,name):
        if name=="manifest" or "/vote/" in name:
            return super().read(db,scope,name)
        row=db.execute("SELECT object_id,digest,staging IS NOT NULL AS pending FROM media WHERE scope=? AND name=?",
                       (scope,name)).fetchone()
        if not row or row["pending"]:
            raise HTTPException(503,"Private media pending")
        data=self.bucket.get(row["object_id"],row["digest"])
        return self.cipher.decrypt(data[:12],data[12:],packed([scope,name]))

    def stage_purge(self,db,scope):
        db.execute("INSERT INTO removals SELECT object_id FROM media WHERE scope=? ON CONFLICT DO NOTHING",(scope,))
        db.execute("DELETE FROM media WHERE scope=?",(scope,))

    def drain(self,limit=12):
        self.bucket.verify()
        # Keep a row lock through transfer so purge and retry cannot orphan a write.
        for _ in range(limit):
            with self.transaction() as db:
                dead=db.execute("SELECT object_id FROM removals LIMIT 1 FOR UPDATE SKIP LOCKED").fetchone()
                if dead:
                    self.bucket.remove(dead[0])
                    db.execute("DELETE FROM removals WHERE object_id=?",(dead[0],))
                    continue
                row=db.execute("""SELECT object_id,staging,digest FROM media WHERE staging IS NOT NULL
                    ORDER BY object_id LIMIT 1 FOR UPDATE SKIP LOCKED""").fetchone()
                if not row:
                    break
                self.bucket.upload(row[0],row[1],row[2])
                db.execute("UPDATE media SET staging=NULL WHERE object_id=?",(row[0],))
        with self.transaction() as db:
            for row in db.execute("""UPDATE jobs j SET state='complete',progress=100 WHERE state='publishing'
              AND NOT EXISTS (SELECT FROM media m WHERE m.scope=j.scope AND m.staging IS NOT NULL)
              AND EXISTS (SELECT FROM packs p WHERE p.scope=j.scope AND active=1 AND expires>?)
              RETURNING id,actor""",(time(),)).fetchall():
                self.event(db,row["actor"],"complete",row["id"])
