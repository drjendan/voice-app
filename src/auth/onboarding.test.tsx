import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import App from "../App";

const auth = vi.hoisted(() => ({ stage: "ready", session: { user: { id: "fixture" }, expires_at: 4102444800 }, platformAdmin: true, roles: [] as string[], aal: "aal2", experience: "platform_admin", needsPassword: false }));
vi.mock("./AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../lib/supabase", () => ({ supabase: null }));
function render(path = "/") {
  return renderToStaticMarkup(<StaticRouter location={path}><App /></StaticRouter>);
}

describe("identity-specific rendering", () => {
  beforeEach(() => {
    Object.assign(auth, { stage: "ready", platformAdmin: true, roles: [], aal: "aal2", experience: "platform_admin", needsPassword: false });
  });
  it.each(["checking", "signed-out", "password", "reauthenticate", "mfa", "pending", "denied", "error"])(
    "never mounts the application during %s, including direct links", stage => {
      Object.assign(auth, { stage, needsPassword: stage === "password" });
      for (const path of ["/", "/organizations", "/voice-library", "/account/security", "/security-setup", "/restoration-studio"]) {
        const html = render(path);
        expect(html).not.toMatch(/app-shell|sidebar|Organization name|Admin Dashboard/);
      }
    });
  it("requires explicit decisions even on direct dashboard links", () => {
    Object.assign(auth, {stage:"review", offers:[
      {invitation_id:"a",organization_name:"North Studio",role:"artist_manager",artist_name:"Aurora",expires_at:"2030-01-01"},
      {invitation_id:"b",organization_name:"South Studio",role:"viewer",artist_name:null,expires_at:"2030-01-02"}
    ]});
    const html = render("/organizations");
    for (const label of ["North Studio","South Studio","artist manager","Aurora","No artist grant","Expires","Accept","Decline"])
      expect(html).toContain(label);
    expect(html).not.toMatch(/app-shell|sidebar/);
  });
  it("rejects an inconsistent ready snapshot even for an administrator", () => {
    auth.aal = "aal1";
    expect(render("/organizations")).not.toContain("app-shell");
  });

  it.each(["/login", "/auth/mfa/verify", "/auth/invitation"])("does not challenge ready accounts at %s", path => {
    expect(render(path)).not.toMatch(/Verify your identity|Set up your authenticator|Set up account|Welcome back/);
  });

  it("keeps lost authenticator assistance separate from the protected layout", () => {
    const html = render("/auth/lost-authenticator");
    expect(html).toContain("Lost your authenticator?");
    expect(html).not.toMatch(/app-shell|sidebar|Remove authenticator/);
  });

  it("exposes both sign-out scopes and no factor removal control", () => {
    const html = render("/account/security");
    expect(html).toContain("Sign out here");
    expect(html).toContain("Sign out everywhere");
    expect(html).not.toContain("Remove authenticator");
  });

  it("shows administration before first membership without a password prompt", () => {
    const html = render();
    expect(html).toContain("Platform Administrator Dashboard");
    expect(html).toContain("Admin Dashboard");
    expect(html).toContain("Manage organizations");
    expect(render("/organizations")).toContain("Organization name");
    expect(render("/account/security")).toContain("Change password");
    expect(html).not.toContain("Artist Portal");
  });

  it("does not confer organization creation on a tenant owner", () => {
    Object.assign(auth, { platformAdmin: false, roles: ["platform_owner"], experience: "organization_owner" });
    expect(render("/organizations")).toContain("Invite a user");
    expect(render("/organizations")).not.toContain("Organization name");
    expect(render()).not.toContain("Platform Administrator Dashboard");
  });

  it("keeps platform controls out of the artist experience", () => {
    Object.assign(auth, { platformAdmin: false, roles: ["artist_owner"], experience: "artist" });
    const html = render();
    expect(html).not.toContain("Platform Administrator Dashboard");
    expect(render("/organizations")).toContain("Access denied");
    expect(render("/organizations")).not.toContain("app-shell");
    expect(render("/account/security")).toContain("Change password");
  });

  it("shows pending authorization after an invitation password is saved", () => {
    Object.assign(auth, { platformAdmin: false, roles: [], experience: "pending", stage: "password", needsPassword: true });
    const setup = () => render("/security-setup");
    expect(setup()).toContain("Set up account");
    auth.needsPassword = false;
    auth.stage = "pending";
    expect(setup()).toContain("Access pending");
    expect(setup()).not.toContain("Save password");
  });
});
