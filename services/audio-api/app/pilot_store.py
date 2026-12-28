"""Private local object store for disposable fixture rehearsals only."""
from contextlib import contextmanager
from hashlib import sha256
import hmac
import json
import os
from pathlib import Path
import secrets
import sqlite3
from time import time

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException
from .settings import get_settings


def packed(value):
    return json.dumps(value,sort_keys=True,separators=(",",":")).encode()


def fingerprint(value):
    return sha256(packed(value)).hexdigest()


class Store:
    def __init__(self):
        root = os.getenv("PILOT_PRIVATE_DIR")
        if not root or get_settings().app_env!="development":
            raise HTTPException(503,"Local pilot storage disabled")
        folder = Path(root).resolve()
        if folder.is_relative_to(Path(__file__).resolve().parents[3]) or not folder.is_dir():
            raise HTTPException(503,"Private directory outside the application required")
        try:
            secret = bytes.fromhex(os.environ["PILOT_FIXTURE_KEY"])
            if len(secret)!=32:
                raise ValueError()
        except (KeyError,ValueError):
            raise HTTPException(503,"Private storage key unavailable")
        self.cipher = AESGCM(secret)
        self.mac = hmac.digest(secret,b"pilot-audit-v1","sha256")
        self.file = folder/"pilot.sqlite"
        if self.file.is_symlink():
            raise HTTPException(503,"Invalid storage location")
        with self.transaction() as db:
            for ddl in (
                "packs(scope text primary key, expires real, active integer)",
                "objects(scope text, name text, data blob, primary key(scope,name))",
                "jobs(id text primary key, scope text, actor text, strength integer, state text, progress integer, attempts integer, lease real, claim text, approved text)",
                "tokens(hash text primary key, job text, actor text, kind text, expires real)",
                "delivered(job text, actor text, kind text, primary key(job,actor,kind))",
                "votes(job text, actor text, primary key(job,actor))",
                "audit(seq integer primary key, body blob, tag blob)"):
                db.execute("CREATE TABLE IF NOT EXISTS "+ddl)

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.file,timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("PRAGMA secure_delete=ON")
                db.execute("BEGIN IMMEDIATE")
                yield db
        finally:
            db.close()

    def put(self,db,scope,name,data):
        nonce = secrets.token_bytes(12)
        sealed = nonce+self.cipher.encrypt(nonce,data,packed([scope,name]))
        db.execute("INSERT INTO objects VALUES(?,?,?)",(scope,name,sealed))

    def read(self,db,scope,name):
        row = db.execute("SELECT data FROM objects WHERE scope=? AND name=?",(scope,name)).fetchone()
        if not row:
            raise HTTPException(404,"Private asset unavailable")
        data = row[0]
        return self.cipher.decrypt(data[:12],data[12:],packed([scope,name]))

    def event(self,db,actor,action,target):
        last = db.execute("SELECT tag FROM audit ORDER BY seq DESC LIMIT 1").fetchone()
        body = packed([time(),actor,action,target])
        tag = hmac.digest(self.mac,(last[0] if last else b"")+body,"sha256")
        db.execute("INSERT INTO audit(body,tag) VALUES(?,?)",(body,tag))

    def verify(self,expected_head=None):
        last = b""
        with self.transaction() as db:
            for row in db.execute("SELECT body,tag FROM audit ORDER BY seq"):
                body,tag=row[0],row[1]
                last = hmac.digest(self.mac,last+body,"sha256")
                if not hmac.compare_digest(last,tag):
                    raise ValueError("Audit verification failed")
        if expected_head is not None and last.hex()!=expected_head:
            raise ValueError("Unexpected audit head")
        return last.hex()

    def seed(self,manifest,current,history):
        """Trusted operator only. Never exposed as an upload endpoint."""
        m = dict(manifest)
        if m.get("fixture_only") is not True or not time()<m["expires"]<=time()+7*86400:
            raise ValueError("Only time-limited fixtures")
        if m["engine"] not in ("native","neural") or m["input_recording_id"]==m["reference_id"]:
            raise ValueError("Invalid package")
        if current==history or max(map(len,(current,history)))>24*1024**2:
            raise ValueError("Distinct bounded assets required")
        m.update(current_hash=sha256(current).hexdigest(),history_hash=sha256(history).hexdigest())
        scope = fingerprint(m)
        with self.transaction() as db:
            db.execute("INSERT INTO packs VALUES(?,?,1)",(scope,m["expires"]))
            for name,data in (("manifest",packed(m)),("current",current),("history",history)):
                self.put(db,scope,name,data)
            self.event(db,"operator","fixture_grant",scope)
        return scope

    def manifest(self,db,scope):
        if not db.execute("SELECT 1 FROM packs WHERE scope=? AND active=1 AND expires>?",(scope,time())).fetchone():
            raise HTTPException(403,"Assignment expired or withdrawn")
        m = json.loads(self.read(db,scope,"manifest"))
        if fingerprint(m)!=scope or m["expires"]<=time():
            raise HTTPException(403,"Invalid grant")
        return m

    def stage_purge(self,db,scope):
        pass

    def purge(self,scope,actor='operator'):
        with self.transaction() as db:
            db.execute("UPDATE packs SET active=0 WHERE scope=?",(scope,))
            for table in ("tokens","votes","delivered"):
                db.execute("DELETE FROM "+table+" WHERE job IN (SELECT id FROM jobs WHERE scope=?)",(scope,))
            self.stage_purge(db,scope)
            db.execute("DELETE FROM objects WHERE scope=?",(scope,))
            db.execute("DELETE FROM jobs WHERE scope=?",(scope,))
            self.event(db,actor,"purged",scope)

    def sweep(self):
        with self.transaction() as db:
            stale = db.execute("SELECT scope FROM packs WHERE active=1 AND expires<=?",(time(),)).fetchall()
            db.execute("DELETE FROM tokens WHERE expires<=?",(time(),))
            for row in db.execute("SELECT id,attempts FROM jobs WHERE state='running' AND lease<=?",(time(),)).fetchall():
                state = "failed" if row["attempts"]>=3 else "interrupted"
                db.execute("UPDATE jobs SET state=?,claim=NULL WHERE id=?",(state,row["id"]))
                self.event(db,"worker",state,row["id"])
        for row in stale:
            self.purge(row[0])


if __name__=="__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--purge")
    args = parser.parse_args()
    store = Store()
    store.verify()
    if args.purge:
        store.purge(args.purge)
    store.sweep()
    print(store.verify())
