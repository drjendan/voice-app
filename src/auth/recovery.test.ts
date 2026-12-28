import { describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { developmentProject } from "../lib/environment";
import { exchangeRecovery, passwordProblem, proveFactor, recoveryCode, recoveryStorage, resetDestination, resetPath, revokeSessions, savePassword } from "./recovery";

const origin = "http://127.0.0.1:5173";
const url = origin + resetPath;
function storageFixture() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key:string) => map.get(key) ?? null,
    setItem: (key:string, value:string) => map.set(key, value),
    removeItem: (key:string) => map.delete(key),
  };
  return { map, storage };
}

describe("reset destination", () => {
  it.each([origin, "http://localhost:5173", "https://voice-app-dev.netlify.app"])("allows %s", base => {
    expect(resetDestination(base)).toBe(base + resetPath);
    expect(recoveryCode(new URL(base + resetPath + "?code=fixture-123"))).toBe("fixture-123");
  });
  it.each(["https://example.invalid", "https://voice-app-dev.netlify.app.example.invalid", "http://localhost:9999"])("rejects %s", base => {
    expect(resetDestination(base)).toBeNull();
    expect(recoveryCode(new URL(base + resetPath + "?code=fixture-123"))).toBeNull();
  });
  it.each(["", "?code=", "?code=fixture-123&next=/", "?code=fixture-123&code=fixture-456",
    "?error=expired", "?code=fixture-123#access_token=fixture", "/other?code=fixture-123"])("rejects ambiguous or invalid callback %s", suffix => {
    expect(recoveryCode(new URL(url + suffix))).toBeNull();
  });
});

it("uses the SDK recovery event and consumes a PKCE verifier only once across two private clients", async () => {
  const { map, storage } = storageFixture();
  const request = vi.fn(async (endpoint: RequestInfo | URL) => {
    if (String(endpoint).includes("/recover")) return Response.json({});
    if (!String(endpoint).includes("grant_type=pkce")) throw Error();
    return Response.json({ access_token:"synthetic-access", refresh_token:"synthetic-refresh",
      expires_in:3600, token_type:"bearer", user:{id:"test"} });
  });
  const create = (key: string) => createClient(developmentProject, "fixture", {
    global:{fetch:request},
    auth:{storageKey:key, flowType:"pkce", storage:recoveryStorage(key, storage),
      detectSessionInUrl:false, persistSession:true, autoRefreshToken:false},
  });
  const first = create("request");
  const sent = await first.auth.resetPasswordForEmail("test@example.invalid", {redirectTo:url});
  expect(sent.error).toBeNull();
  const second = create("callback");
  const events: string[] = [];
  second.auth.onAuthStateChange(event => { events.push(event); });
  const result = await second.auth.exchangeCodeForSession("test-code");
  expect(result.error).toBeNull();
  expect(events).toContain("PASSWORD_RECOVERY");
  expect(JSON.stringify([...map])).not.toContain("synthetic");
  expect((await create("replay").auth.exchangeCodeForSession("test-code")).error).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});

function fixture() {
  const user = { id:"test", factors:[{id:"factor",factor_type:"totp",status:"verified"}] };
  const session = { access_token:"fixture", expires_at:Math.floor(Date.now()/1000)+300, user };
  const claims = { iss:developmentProject+"/auth/v1", sub:user.id, role:"authenticated", aud:"authenticated", aal:"aal1", exp:session.expires_at };
  let callback: (event:string, s: typeof session) => void;
  const auth = {
    onAuthStateChange: (fn: typeof callback) => { callback=fn; return {data:{subscription:{unsubscribe:vi.fn()}}}; },
    exchangeCodeForSession: async (event:string) => { callback(event, session); return {data:{session}}; },
    getUser: async () => ({data:{user}}),
    getClaims: async () => ({data:{claims}}),
    getSession: async () => ({data:{session}}),
    mfa: {challengeAndVerify:vi.fn(async () => ({error:null}))},
    updateUser:vi.fn(async () => ({data:{user}})),
    signOut:vi.fn(async () => ({error:null})),
  };
  return { client:{auth} as unknown as SupabaseClient, auth, claims, session };
}

it.each(["SIGNED_IN","INITIAL_SESSION","TOKEN_REFRESHED"])("rejects %s in place of a recovery exchange", async event => {
  const f = fixture();
  await expect(exchangeRecovery(f.client,event)).rejects.toThrow();
});
it.each([{sub:"other"},{exp:1},{iss:"https://example.invalid"},{aal:"unknown"}])("rejects invalid recovery identity %j",async patch => {
  const f = fixture();
  Object.assign(f.claims, patch);
  await expect(exchangeRecovery(f.client,"PASSWORD_RECOVERY")).rejects.toThrow();
});
it("requires verified AAL2 before a password write with an existing factor", async () => {
  const f = fixture();
  const identity = await exchangeRecovery(f.client,"PASSWORD_RECOVERY");
  await expect(savePassword(f.client,identity,"example-new-password")).rejects.toThrow();
  await expect(proveFactor(f.client,identity.user,"unknown","123456")).rejects.toThrow();
  expect(f.auth.mfa.challengeAndVerify).not.toHaveBeenCalled();
  await expect(proveFactor(f.client,identity.user,"factor","123456")).rejects.toThrow();
  expect(f.auth.updateUser).not.toHaveBeenCalled();
  f.claims.aal = "aal2";
  const verified = await proveFactor(f.client,identity.user,"factor","123456");
  await savePassword(f.client,verified,"example-new-password");
  expect(f.auth.updateUser).toHaveBeenCalledTimes(1);
});
it("rejects a changed session before writing", async () => {
  const f = fixture();
  f.claims.aal = "aal2";
  const identity = await exchangeRecovery(f.client,"PASSWORD_RECOVERY");
  f.auth.getSession = async () => ({data:{session:{...f.session,access_token:"changed"}}});
  await expect(savePassword(f.client,identity,"example-new-password")).rejects.toThrow();
  expect(f.auth.updateUser).not.toHaveBeenCalled();
});
it("does not sign out a different application account",async () => {
  const recovery = fixture(), app = fixture();
  expect(await revokeSessions(recovery.client,app.client,"another")).toBe(true);
  expect(recovery.auth.signOut).toHaveBeenCalledWith({scope:"global"});
  expect(app.auth.signOut).not.toHaveBeenCalled();
});
it("reports failed revocation and attempts local cleanup",async () => {
  const recovery = fixture(), app = fixture();
  recovery.auth.signOut.mockRejectedValueOnce(Error());
  expect(await revokeSessions(recovery.client,app.client,"test")).toBe(false);
  expect(app.auth.signOut).toHaveBeenCalledWith({scope:"local"});
});
it("rejects short, mismatched or repeated passwords", () => {
  const p = "example-password";
  expect(passwordProblem("😀".repeat(6),"😀".repeat(6))).toBeTruthy();
  expect(passwordProblem("short","short")).toBeTruthy();
  expect(passwordProblem(p,"different")).toBeTruthy();
  expect(passwordProblem(p,p,p)).toBeTruthy();
  expect(passwordProblem(p,p)).toBe("");
});
