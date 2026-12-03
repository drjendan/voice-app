import { describe, expect, it } from "vitest";
import { accessFor, ROUTE_RULES } from "./roles";

describe("accessFor", () => {
  it("denies users without any role", () => {
    expect(accessFor("/", [], "aal2")).toBe("needs_role");
  });

  it("requires MFA for sensitive routes", () => {
    expect(accessFor("/restoration-studio", ["audio_engineer"], "aal1")).toBe("needs_mfa");
    expect(accessFor("/restoration-studio", ["audio_engineer"], "aal2")).toBe("allowed");
  });

  it("does not require MFA for the MFA setup page", () => {
    expect(accessFor("/security-setup", ["viewer"], "aal1")).toBe("allowed");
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
