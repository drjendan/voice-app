"""Durable reserve alerts. Explicit opt-in, fixed HTTPS provider and recipient."""
import asyncio
import logging
import os
import re
import uuid
from contextlib import asynccontextmanager

import httpx

from . import runtime_db

logger=logging.getLogger("evolve.delivery")


def deliver_one():
    if os.getenv("RESERVE_DELIVERY")!="resend" or not runtime_db.enabled():
        return False
    sender=os.environ["RESERVE_FROM"]
    recipient=os.environ["RESERVE_TO"]
    api_key=os.environ["RESEND_API_KEY"]
    if not api_key or not all(re.fullmatch(r"[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+",a) for a in (sender,recipient)):
        raise RuntimeError("Notification configuration invalid")
    lease=uuid.uuid4()
    with runtime_db.transaction("dispatch") as db:
        db.execute("UPDATE outbox SET state='failed' WHERE state='sending' AND attempts>=5 AND due<=now()")
        row=db.execute("""SELECT o.event,e.kind FROM outbox o JOIN events e ON e.id=o.event
          WHERE state IN ('pending','sending') AND due<=now() AND attempts<5
          ORDER BY due LIMIT 1 FOR UPDATE OF o SKIP LOCKED""").fetchone()
        if not row:
            return False
        db.execute("""UPDATE outbox SET state='sending',due=now()+interval '2 minutes',
                    attempts=attempts+1,lease=? WHERE event=?""",(lease,row[0]))
    provider_id=None
    try:
        response=httpx.post("https://api.resend.com/emails",headers={
            "Authorization":"Bearer "+api_key,"Idempotency-Key":"reserve-"+str(row[0])},
            json={"from":sender,"to":[recipient],"subject":"Evolve development emergency access",
                  "text":f"Reserve event {row[0]} ({row[1]}). Check the independent owner console and verify the request through a known channel. No access change was made."},
            follow_redirects=False,trust_env=False,timeout=8)
        if response.status_code in (200,201):
            provider_id=str(uuid.UUID(response.json()["id"]))
    except (httpx.HTTPError,ValueError,TypeError,KeyError):
        pass
    with runtime_db.transaction("dispatch") as db:
        if provider_id:
            db.execute("UPDATE outbox SET state='accepted',provider_id=? WHERE event=? AND lease=?",
                       (provider_id,row[0],lease))
        else:
            db.execute("""UPDATE outbox SET state=CASE WHEN attempts>=5 THEN 'failed' ELSE 'pending' END,
                due=now()+interval '30 seconds'*power(2,attempts-1) WHERE event=? AND lease=?""",(row[0],lease))
            logger.error("Reserve alert unconfirmed event=%s",row[0])
    return True


def maintain():
    if not runtime_db.enabled():
        return
    try:
        for _ in range(8):
            if not deliver_one():
                break
    except Exception:
        logger.error("Reserve delivery unavailable. Inspect private outbox.")
    if os.getenv("EVOLVE_PILOT")=="enabled":
        from .hosted_store import HostedStore
        store=HostedStore()
        store.sweep()
        store.drain()


def verify_dispatch():
    if not runtime_db.enabled() or os.getenv("EVOLVE_PILOT") != "off":
        raise RuntimeError("Invalid recovery environment")
    with runtime_db.transaction("dispatch") as db:
        check = db.execute("""
            SELECT session_user='evolve_dispatch_login' AND current_user='evolve_dispatch'
              AND NOT EXISTS (
                SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname IN ('public','auth','storage') AND c.relkind IN ('r','v','p','m')
                AND (has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
                  OR has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER')))
              AND NOT has_any_column_privilege('events','UPDATE,INSERT')
              AND NOT has_column_privilege('events','actor','SELECT')
              AND NOT has_function_privilege('reserve_private.emit(uuid,uuid,text,text)','EXECUTE')
              AND NOT EXISTS (SELECT FROM pg_roles WHERE
                (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
                AND pg_has_role(session_user,oid,'MEMBER')) AS restricted
        """).fetchone()
        if not check["restricted"]:
            raise RuntimeError("Unexpected dispatch privileges")
        db.execute("SELECT o.event,e.kind FROM outbox o JOIN events e ON e.id=o.event LIMIT 0 FOR UPDATE OF o")
    logger.info("Restricted recovery database connection verified")


@asynccontextmanager
async def lifespan(app):
    if os.getenv("EVOLVE_PHASE") == "reserve":
        try:
            await asyncio.to_thread(verify_dispatch)
        except Exception:
            raise RuntimeError("Recovery database preflight failed") from None
    async def poll():
        while True:
            try:
                await asyncio.to_thread(maintain)
            except Exception:
                logger.error("Private media maintenance pending")
            await asyncio.sleep(15)
    task=asyncio.create_task(poll()) if runtime_db.enabled() else None
    try:
        yield
    finally:
        if task:
            task.cancel()
            await asyncio.gather(task,return_exceptions=True)


if __name__=="__main__":
    maintain()
