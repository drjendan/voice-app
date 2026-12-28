import { clearInvitationPassword, invitationPasswordRequired, isInvitationCallback, sessionIsCurrent } from "./session";
import { describe, expect, it } from "vitest";
import { experienceForRoles, accessFor, ROUTE_RULES } from "./roles";

describe("accessFor", () => {
  it("denies users without any role", () => {
    expect(accessFor("/", [], "aal2")).toBe("needs_role");
  });

  it("requires MFA for sensitive routes", () => {
    expect(accessFor("/restoration-studio", ["audio_engineer"], "aal1")).toBe("needs_mfa");
    expect(accessFor("/restoration-studio", ["audio_engineer"], "aal2")).toBe("allowed");
  });

  it("requires MFA for account security", () => {
    expect(accessFor("/account/security", ["viewer"], "aal1")).toBe("needs_mfa");
  });

  it("restricts organization admin pages to platform owners", () => {
    expect(accessFor("/organizations", ["artist_manager"], "aal2")).toBe("needs_role");
    expect(accessFor("/artist-enrollment", ["platform_owner"], "aal2")).toBe("allowed");
  });

  it("keeps viewers out of processing and upload routes", () => {
    for (const path of ["/restoration-studio", "/secure-upload", "/live-performance"]) {
      expect(accessFor(path, ["viewer"], "aal2")).toBe("needs_role");
    }
  });

  it("denies unknown routes", () => {
    expect(accessFor("/nope", ["platform_owner"], "aal2")).toBe("needs_role");
    expect(Object.keys(ROUTE_RULES)).toContain("/restoration-studio");
  });
});

it("allows onboarding without granting tenant access", () => {
  expect(accessFor("/account/security", [], "aal1")).toBe("needs_role");
  expect(accessFor("/organizations", [], "aal2")).toBe("needs_role");
  expect(accessFor("/organizations", [], "aal1", true)).toBe("needs_mfa");
  expect(accessFor("/organizations", [], "aal2", true)).toBe("allowed");
  expect(accessFor("/voice-library", [], "aal2", true)).toBe("needs_role");
});

it("fails closed for missing and expired sessions at the expiry boundary", () => {
  expect(sessionIsCurrent(undefined, 1000)).toBe(false);
  expect(sessionIsCurrent(1, 1000)).toBe(false);
  expect(sessionIsCurrent(1, 1001)).toBe(false);
  expect(sessionIsCurrent(2, 1000)).toBe(true);
});

it("distinguishes platform administration from tenant roles and pending access", () => {
  expect(experienceForRoles([], true)).toBe("platform_admin");
  expect(experienceForRoles(["platform_owner"])).toBe("organization_owner");
  expect(experienceForRoles([])).toBe("pending");
  expect(experienceForRoles(["artist_owner"])).toBe("artist");
  expect(experienceForRoles(["viewer"])).toBe("viewer");
});

it("guards the administrator dashboard and organization controls with MFA", () => {
  expect(accessFor("/", [], "aal2", true)).toBe("allowed");
  expect(accessFor("/", ["viewer"], "aal1", true)).toBe("needs_mfa");
  expect(accessFor("/organizations", ["artist_owner"], "aal2")).toBe("needs_role");
});

it("detects only the invitation callback for initial password setup", () => {
  expect(isInvitationCallback("#access_token=fixture&type=invite", "https://voice-app-dev.netlify.app/login")).toBe(true);
  expect(isInvitationCallback("#access_token=fixture&type=recovery", "https://voice-app-dev.netlify.app/login")).toBe(false);
  expect(isInvitationCallback("#type=invite", "https://voice-app-dev.netlify.app/login")).toBe(false);
  expect(isInvitationCallback("#access_token=fixture&type=invite", "https://voice-app-dev.netlify.app/")).toBe(false);
  expect(isInvitationCallback("", "https://voice-app-dev.netlify.app/login")).toBe(false);
});

it("retains unfinished invitation setup across reloads only for the invited user", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };

  expect(invitationPasswordRequired(storage, "invitee", true)).toBe(true);
  expect(invitationPasswordRequired(storage, "other-user", false)).toBe(false);
  expect(invitationPasswordRequired(storage, "invitee", false)).toBe(true);
  clearInvitationPassword(storage, "other-user");
  expect(invitationPasswordRequired(storage, "invitee", false)).toBe(true);
  clearInvitationPassword(storage, "invitee");
  expect(invitationPasswordRequired(storage, "invitee", false)).toBe(false);
});


it("keeps assigned review distinct from general processing",()=>{
  expect(accessFor("/pilot-review",["viewer"],"aal2")).toBe("allowed");
  expect(accessFor("/pilot-review",["viewer"],"aal1")).toBe("needs_mfa");
  expect(accessFor("/restoration-studio",["viewer"],"aal2")).toBe("needs_role");
});
