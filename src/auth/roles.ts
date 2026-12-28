export type PlatformRole =
  | "platform_owner"
  | "artist_owner"
  | "artist_manager"
  | "audio_engineer"
  | "model_engineer"
  | "viewer";

export type Experience = "pending" | "organization_owner" | "viewer" | "platform_admin" | "artist_manager" | "engineer" | "artist";

export function experienceForRoles(roles: PlatformRole[], platformAdmin = false): Experience {
  if (platformAdmin) return "platform_admin";
  if (!roles.length) return "pending";
  if (roles.includes("platform_owner")) return "organization_owner";
  if (roles.includes("artist_manager")) return "artist_manager";
  if (roles.includes("audio_engineer") || roles.includes("model_engineer")) return "engineer";
  return roles.includes("artist_owner") ? "artist" : "viewer";
}

export function experienceLabel(experience: Experience): string {
  return {
    platform_admin: "Platform Administrator",
    organization_owner: "Organization Owner",
    pending: "Pending authorization",
    viewer: "Viewer",
    artist_manager: "Artist Manager",
    engineer: "Engineer",
    artist: "Artist Portal",
  }[experience];
}

const ALL_ROLES: PlatformRole[] = ["platform_owner","artist_owner","artist_manager","audio_engineer","model_engineer","viewer"];
export function isPlatformRole(role: unknown): role is PlatformRole {
  return ALL_ROLES.some(known => known === role);
}

const WORKING_ROLES: PlatformRole[] = ["platform_owner","artist_owner","artist_manager","audio_engineer","model_engineer"];

export type RouteRule = { roles: PlatformRole[]; mfa: boolean };

// UI gating only. The database (RLS) and the audio API remain the authoritative enforcement points.
export const ROUTE_RULES: Record<string, RouteRule> = {
  "/": { roles: ALL_ROLES, mfa: true },
  "/account/security": { roles: ALL_ROLES, mfa: true },
  "/organizations": { roles: ["platform_owner"], mfa: true },
  "/artist-enrollment": { roles: ["platform_owner"], mfa: true },
  "/artists": { roles: WORKING_ROLES, mfa: true },
  "/authorizations": { roles: ["platform_owner","artist_owner","artist_manager"], mfa: true },
  "/secure-upload": { roles: ["platform_owner","artist_owner","artist_manager","audio_engineer"], mfa: true },
  "/voice-library": { roles: ALL_ROLES, mfa: true },
  "/voice-profiles": { roles: ALL_ROLES, mfa: true },
  "/restoration-experiments": { roles: WORKING_ROLES, mfa: true },
  "/pilot-review": { roles: ALL_ROLES, mfa: true },
  "/restoration-studio": { roles: WORKING_ROLES, mfa: true },
  "/live-performance": { roles: WORKING_ROLES, mfa: true },
  "/security-audit": { roles: ["platform_owner","artist_owner","artist_manager"], mfa: true },
};

export type AccessDecision = "allowed" | "needs_role" | "needs_mfa";

export function accessFor(path: string, roles: PlatformRole[], aal: "aal1" | "aal2" | null, platformAdmin = false): AccessDecision {
  if ((path === "/" || path === "/organizations" || path === "/account/security") && platformAdmin) return aal === "aal2" ? "allowed" : "needs_mfa";
  const rule = ROUTE_RULES[path];
  if (!rule) return "needs_role";
  if (!rule.roles.some(role => roles.includes(role))) return "needs_role";
  if (rule.mfa && aal !== "aal2") return "needs_mfa";
  return "allowed";
}
