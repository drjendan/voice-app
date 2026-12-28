import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { developmentProject } from "../lib/environment";
import { accessCoordinator, canEnter, locked, resolveAccess, type Access } from "./access";
import { accessFor, ROUTE_RULES } from "./roles";

function fixture() {
  const user: { id: string; invited_at?: string } = { id: "account", invited_at: "2026-01-01" };
  const session = { user, access_token: "fixture", expires_at: 4102444800 } as Session;
  const claims = { sub: user.id, exp: session.expires_at, iss: developmentProject + "/auth/v1",
    role: "authenticated", aud: "authenticated", aal: "aal2", amr: [{ method: "password" }] };
  const auth = {
    getClaims: vi.fn(async () => ({ data: { claims } })),
    getUser: vi.fn(async () => ({ data: { user } })),
  };
  const org = { data: [{ role: "viewer" }], error: false };
  const artist = { data: [] as {role: string}[], error: false };
  const admin = { data: false, error: false };
  const invite = { data: [] as unknown[], error: false };
  const rpc = vi.fn(async (name: string) => name === "list_pending_invitations" ? invite : admin);
  const from = vi.fn((table: string) => ({
    select: () => ({ eq: async () => table === "organization_memberships" ? org : artist }),
  }));
  const db = vi.fn(() => ({ rpc, from } as unknown as SupabaseClient));
  const read = (pending = false, current = () => true) =>
    resolveAccess({ auth } as unknown as SupabaseClient, db, session, current, () => pending);
  return { read, claims, user, session, auth, db, org, artist, admin, invite, rpc, from };
}

describe("verified application access", () => {
  it.each(ROUTE_RULES["/"].roles)("requires AAL2 for %s before loading permissions", async role => {
    const f = fixture();
    f.org.data = [{ role }];
    f.claims.aal = "aal1";
    expect((await f.read()).stage).toBe("mfa");
    expect(f.db).not.toHaveBeenCalled();
    expect(accessFor("/", [role], "aal1")).toBe("needs_mfa");
    f.claims.aal = "aal2";
    expect(canEnter(await f.read())).toBe(true);
    expect(f.db).toHaveBeenCalledWith(f.session.access_token);
    expect(f.rpc.mock.calls).toEqual([["list_pending_invitations"], ["is_platform_admin"]]);
  });

  it("previews multiple offers without claiming or loading dashboard permissions", async () => {
    const f = fixture();
    const offer = {organization_name:"Studio", artist_name:null, role:"viewer", expires_at:"2030-01-01"};
    f.invite.data = ["a","b"].map(invitation_id => ({...offer, invitation_id}));
    expect(await f.read()).toMatchObject({ stage:"review", offers:f.invite.data });
    expect(f.rpc.mock.calls).toEqual([["list_pending_invitations"]]);
    expect(f.from).not.toHaveBeenCalled();
    f.invite.data = [{...offer, invitation_id:"c", role:"platform_owner"}];
    expect((await f.read()).stage).toBe("error");
  });

  it("keeps invitation and recovery sessions outside even after local flags disappear", async () => {
    const f = fixture();
    f.claims.amr = [{ method: "otp" }];
    expect((await f.read(true)).stage).toBe("password");
    expect((await f.read()).stage).toBe("reauthenticate");
    f.claims.amr = [];
    expect((await f.read()).stage).toBe("reauthenticate");
    expect(f.db).not.toHaveBeenCalled();
  });

  it("does not offer invitation setup on a browser marker alone", async () => {
    const f = fixture();
    delete f.user.invited_at;
    f.claims.amr = [{ method: "otp" }];
    expect((await f.read(true)).stage).toBe("reauthenticate");
    expect(f.db).not.toHaveBeenCalled();
  });

  it.each([{ sub: "other" }, { iss: "https://example.invalid" }, { role: "anon" },
    { aud: "other" }, { exp: 0 }, { aal: "unknown" }])("rejects mismatched claims %j", async patch => {
    const f = fixture();
    Object.assign(f.claims, patch);
    expect(await f.read()).toEqual(locked("error"));
    expect(f.db).not.toHaveBeenCalled();
  });

  it.each(["org", "artist", "admin", "invite"] as const)("fails closed on %s failure", async key => {
    const f = fixture();
    f[key].error = true;
    expect(await f.read()).toEqual(locked("error"));
    if (key === "invite") expect(f.from).not.toHaveBeenCalled();
  });

  it("distinguishes pending, admin, invalid roles and artist membership", async () => {
    const f = fixture();
    f.org.data = [];
    expect((await f.read()).stage).toBe("pending");
    f.admin.data = true;
    expect(canEnter(await f.read())).toBe(true);
    f.artist.data = [{ role: "invalid" }];
    expect((await f.read()).stage).toBe("denied");
    f.admin.data = false;
    f.artist.data = [{ role: "artist_owner" }];
    expect((await f.read()).roles).toEqual(["artist_owner"]);
  });

  it("does not promote an artist-scoped row to organization owner", async () => {
    const f = fixture();
    f.artist.data = [{ role: "platform_owner" }];
    const result = await f.read();
    expect(result.stage).toBe("denied");
    expect(canEnter(result)).toBe(false);
  });

  it("rejects an identity mismatch independent of local session data", async () => {
    const f = fixture();
    f.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "different" } } });
    expect(await f.read()).toEqual(locked("error"));
    expect(f.db).not.toHaveBeenCalled();
  });

  it("stops an obsolete invitation response before permission reads", async () => {
    const f = fixture();
    expect(await f.read(false, vi.fn().mockReturnValueOnce(true).mockReturnValue(false))).toEqual(locked("error"));
    expect(f.from).not.toHaveBeenCalled();
  });
});

describe("session transitions", () => {
  afterEach(() => vi.useRealTimers());
  it("discards late account or token responses and locks immediately on refresh", async () => {
    const ready = await fixture().read();
    let snapshot = ready;
    const c = accessCoordinator(next => { snapshot = next; });
    let finish!: (value: Access) => void;
    const first = c.refresh(() => new Promise(resolve => { finish = resolve; }));
    expect(snapshot).toEqual(locked("checking"));
    await c.refresh(async () => locked("signed-out"));
    finish(ready);
    await first;
    expect(snapshot).toEqual(locked("signed-out"));
    await c.refresh(async () => { throw Error(); });
    expect(snapshot).toEqual(locked("error"));
  });
  it("does not expire a long session when the browser timer reaches its limit", async () => {
    vi.useFakeTimers();
    const ready = await fixture().read();
    const publish = vi.fn();
    const c = accessCoordinator(publish);
    await c.refresh(async () => ready);
    vi.advanceTimersByTime(2_147_483_648);
    expect(publish).toHaveBeenLastCalledWith(ready);
    c.invalidate();
  });

  it("expires without a navigation event and cancels a superseded timer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const ready = await fixture().read();
    const publish = vi.fn();
    const c = accessCoordinator(publish);
    for (const expires_at of [2, 3]) {
      await c.refresh(async () => ({ ...ready, session: { ...ready.session!, expires_at } }));
    }
    vi.advanceTimersByTime(1000);
    expect(publish.mock.lastCall?.[0].stage).toBe("ready");
    vi.advanceTimersByTime(1000);
    expect(publish).toHaveBeenLastCalledWith(locked("signed-out"));
  });
});


describe("recovery release phases",()=>{
  afterEach(()=>vi.unstubAllEnvs());
  it.each(["reserve","pilot"])("quarantines verified reserve sessions in %s",async phase=>{
    vi.stubEnv("VITE_SECURITY_PHASE",phase);
    const f=fixture();
    f.rpc.mockResolvedValueOnce({data:"reserve" as never,error:false});
    const result=await f.read();
    expect(result.stage).toBe("reserve");
    expect(canEnter(result)).toBe(false);
    expect(f.from).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("keeps the existing administrator on the 0007 bootstrap path",async()=>{
    vi.stubEnv("VITE_SECURITY_PHASE","reserve");
    const f=fixture();
    f.rpc.mockResolvedValueOnce({data:"ordinary" as never,error:false});
    f.admin.data=true;
    expect(canEnter(await f.read())).toBe(true);
    expect(f.rpc.mock.calls.map(c=>c[0])).toEqual(["reserve_action","is_platform_admin"]);
  });
  it("does not fall through on failed recovery lookup",async()=>{
    vi.stubEnv("VITE_SECURITY_PHASE","pilot");
    const f=fixture();
    f.rpc.mockResolvedValueOnce({data:false,error:true});
    expect(await f.read()).toEqual(locked("error"));
  });
});
