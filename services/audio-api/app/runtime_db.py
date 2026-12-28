"""Development service connections. Never accept database targets from the client."""
from contextlib import contextmanager
import os
from urllib.parse import urlsplit

import psycopg

from .settings import get_settings

REF="cvnqdwunhibzbzutnryo"
ORIGIN="https://"+REF+".supabase.co"


def enabled():
    config=get_settings()
    return (config.app_env=="staging" and config.supabase_url==ORIGIN and config.require_mfa
            and not config.enable_poc_test_mode and os.getenv("EVOLVE_TARGET")=="voice-app-dev"
            and config.allowed_origins==["https://voice-app-dev.netlify.app"])


class Row(dict):
    def __getitem__(self,key):
        return tuple(self.values())[key] if isinstance(key,int) else super().__getitem__(key)


def rows(cur):
    columns=[c.name for c in cur.description or ()]
    return lambda values: Row(zip(columns,values))


class Queries:
    def __init__(self,conn):
        self.conn=conn

    def execute(self,statement,args=()):
        # Only static internal statements from the shared SQLite/Postgres store.
        sql=statement.replace("?","%s")
        if sql.startswith("INSERT OR IGNORE INTO"):
            sql=sql.replace("INSERT OR IGNORE INTO","INSERT INTO",1)+" ON CONFLICT DO NOTHING"
        return self.conn.execute(sql,args)


@contextmanager
def transaction(kind):
    if not enabled() or kind not in ("dispatch","worker"):
        raise RuntimeError("Development runtime disabled")
    url=urlsplit(os.environ["EVOLVE_"+kind.upper()+"_DSN"])
    login="evolve_"+kind+"_login"
    valid=(url.hostname=="db."+REF+".supabase.co" and url.username==login) or (
        (url.hostname or "").endswith(".pooler.supabase.com") and url.username==login+"."+REF)
    if not valid or url.scheme not in ("postgres","postgresql") or url.path!="/postgres" or url.query or url.fragment:
        raise RuntimeError("Unexpected database configuration")
    from urllib.parse import unquote
    with psycopg.connect(host=url.hostname,port=url.port or 5432,dbname="postgres",user=url.username,
                         password=unquote(url.password or ""),sslmode="verify-full",
                         sslrootcert=os.environ["EVOLVE_DB_CA"],connect_timeout=5,prepare_threshold=None,
                         row_factory=rows) as conn:
        conn.execute("SET LOCAL statement_timeout='15s'")
        conn.execute("SET LOCAL lock_timeout='5s'")
        if kind=="worker":
            conn.execute("SET LOCAL ROLE evolve_worker")
            conn.execute("SET LOCAL search_path=pilot_runtime,pg_catalog")
        else:
            conn.execute("SET LOCAL ROLE evolve_dispatch")
            conn.execute("SET LOCAL search_path=reserve_private,pg_catalog")
        yield Queries(conn)
