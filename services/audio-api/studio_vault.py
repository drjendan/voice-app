"""Local-only fixture vault. One database per grant, subject and tenant."""
from contextlib import contextmanager
from hashlib import sha256
import json
import sqlite3
from time import time
from uuid import uuid4


@contextmanager
def vault(root, key, user):
    folder = root/".studio-private"
    folder.mkdir(mode=0o700,exist_ok=True)
    if folder.is_symlink() or folder.resolve().parent != root:
        raise PermissionError("Invalid private storage")
    name = sha256((str(user)+":"+key).encode()).hexdigest()
    db = sqlite3.connect(folder/(name+".sqlite"))
    try:
        db.executescript("""
            PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS consent(snapshot TEXT PRIMARY KEY,active INTEGER);
            CREATE TABLE IF NOT EXISTS audit(at INTEGER, event TEXT, subject TEXT);
            CREATE TABLE IF NOT EXISTS masters(hash TEXT, purpose TEXT, bytes BLOB, until INTEGER,
                PRIMARY KEY(hash,purpose));
            CREATE TABLE IF NOT EXISTS neural(version TEXT PRIMARY KEY, weights BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS models(version TEXT PRIMARY KEY, refs TEXT, until INTEGER);
            CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, started INTEGER, action TEXT,
                version TEXT, source TEXT, status TEXT);
        """)
        yield db
    finally:
        db.close()


def log(db,event,subject):
    db.execute("INSERT INTO audit VALUES(?,?,?)",(int(time()),event,subject))


def delete_model(db,version):
    db.execute("DELETE FROM neural WHERE version=?",(version,))
    db.execute("DELETE FROM models WHERE version=?",(version,))
    log(db,"model_deleted",version)


def maintain(db):
    now = int(time())
    for version, in db.execute("SELECT version FROM models WHERE until<=?",(now,)).fetchall():
        delete_model(db,version)
    count = db.execute("DELETE FROM masters WHERE until<=?",(now,)).rowcount
    if count:
        log(db,"recordings_expired",str(count))
    db.execute("UPDATE jobs SET status='interrupted' WHERE status='running' AND started<?",(now-900,))


def observe(db,row,active):
    snapshot = json.dumps(row,sort_keys=True)
    with db:
        db.execute("BEGIN IMMEDIATE")
        maintain(db)
        if db.execute("SELECT snapshot,active FROM consent").fetchone()!=(snapshot,int(active)):
            db.execute("DELETE FROM consent")
            db.execute("INSERT INTO consent VALUES(?,?)",(snapshot,int(active)))
            for version, in db.execute("SELECT version FROM models").fetchall():
                delete_model(db,version)
            db.execute("DELETE FROM masters")
            log(db,"grant_active" if active else "grant_revoked",snapshot)


def archive(db,raw,purpose):
    key = sha256(raw).hexdigest()
    db.execute("INSERT OR IGNORE INTO masters VALUES(?,?,?,?)",
               (key,purpose,raw,int(time())+7*86400))


@contextmanager
def job(db,action,version,source,refs):
    ident = uuid4().hex
    with db:
        db.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?)",(ident,int(time()),action,version,source,"running"))
        log(db,"started",ident)
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT OR IGNORE INTO models VALUES(?,?,?)",
                       (version,json.dumps(sorted(refs)),int(time())+7*86400))
            yield ident
            db.execute("UPDATE jobs SET status='complete' WHERE id=?",(ident,))
            log(db,"complete",ident)
    except Exception:
        with db:
            db.execute("UPDATE jobs SET status='failed' WHERE id=?",(ident,))
            log(db,"failed",ident)
        raise


if __name__=="__main__":
    import argparse
    from pathlib import Path
    parser = argparse.ArgumentParser(description="Offline maintenance on a private fixture vault")
    parser.add_argument("vault",type=Path)
    parser.add_argument("--delete-version")
    args = parser.parse_args()
    if args.vault.parent.name!=".studio-private" or not args.vault.is_file():
        parser.error("Select one existing fixture vault")
    with sqlite3.connect(args.vault) as db:
        db.execute("PRAGMA secure_delete=ON")
        maintain(db)
        if args.delete_version:
            delete_model(db,args.delete_version)
        for line in db.execute("SELECT id,action,version,status FROM jobs ORDER BY started DESC LIMIT 20"):
            print(*line)
