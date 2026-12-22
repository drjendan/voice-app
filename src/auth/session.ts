// Supabase refreshes tokens automatically. Reject stale snapshots while it recovers.
export function sessionIsCurrent(expiresAt: number | undefined, now = Date.now()) {
  return expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt * 1000 > now;
}

// An invitation callback is a display hint only. Never persist callback tokens.
export function isInvitationCallback(hash: string) {
  const params = new URLSearchParams(hash.slice(1));
  return params.get("type") === "invite" && !!params.get("access_token");
}
