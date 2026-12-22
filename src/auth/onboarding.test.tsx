import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import App from "../App";

const auth = vi.hoisted(() => ({ session: { user: {}, expires_at: 4102444800 }, platformAdmin: true, roles: [] as string[], aal: "aal2", experience: "platform_admin", needsPassword: false }));
vi.mock("./AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../lib/supabase", () => ({ supabase: null }));
function render(path = "/") {
  return renderToStaticMarkup(<StaticRouter location={path}><App /></StaticRouter>);
}

describe("identity-specific rendering", () => {
  beforeEach(() => {
    Object.assign(auth, { platformAdmin: true, roles: [], aal: "aal2", experience: "platform_admin", needsPassword: false });
  });
  it("shows administration before first membership without a password prompt", () => {
    const html = render();
    expect(html).toContain("Platform Administrator Dashboard");
    expect(html).toContain("Admin Dashboard");
    expect(html).toContain("Manage organizations");
    expect(render("/organizations")).toContain("Organization name");
    expect(render("/security-setup")).not.toContain("Save password");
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
    expect(render("/organizations")).toContain("Access restricted");
    expect(render("/security-setup")).not.toContain("Save password");
  });

  it("shows pending authorization after an invitation password is saved", () => {
    Object.assign(auth, { platformAdmin: false, roles: [], experience: "pending", needsPassword: true });
    const setup = () => render("/security-setup");
    expect(setup()).toContain("Save password");
    auth.needsPassword = false;
    expect(setup()).toContain("Pending authorization");
    expect(setup()).not.toContain("Save password");
  });
});
