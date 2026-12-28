// Supabase refreshes tokens automatically. Reject stale snapshots while it recovers.
export function sessionIsCurrent(expiresAt: number | undefined, now = Date.now()) {
  return expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt * 1000 > now;
}

// An invitation callback is a display hint only. Never persist callback tokens.
export function isInvitationCallback(hash: string, destination: string) {
  if (destination !== "https://voice-app-dev.netlify.app/login") return false;
  const params = new URLSearchParams(hash.slice(1));
  return params.get("type") === "invite" && !!params.get("access_token");
}

const pendingPasswordKey = "invitation-password-user";
type PasswordStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function invitationPasswordRequired(storage: PasswordStorage, userId: string, callback: boolean) {
  if (callback) storage.setItem(pendingPasswordKey, userId);
  return storage.getItem(pendingPasswordKey) === userId;
}

export function clearInvitationPassword(storage: PasswordStorage, userId: string) {
  if (storage.getItem(pendingPasswordKey) === userId) storage.removeItem(pendingPasswordKey);
}
