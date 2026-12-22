// Supabase refreshes tokens automatically. Reject stale snapshots while it recovers.
export function sessionIsCurrent(expiresAt: number | undefined, now = Date.now()) {
  return expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt * 1000 > now;
}
