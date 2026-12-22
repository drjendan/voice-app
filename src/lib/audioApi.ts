import { sessionIsCurrent } from "../auth/session";
import { supabase } from "./supabase";

import { developmentApi } from "./environment";

export const API_URL = import.meta.env.DEV ? developmentApi(import.meta.env.VITE_AUDIO_API_URL) : "";

const FALLBACK_MESSAGES: Record<number, string> = {
  401: "Your session has expired. Please sign in again.",
  403: "You are not permitted to run this operation.",
  404: "Test processing is disabled in this environment.",
  413: "That file is too large.",
  415: "Unsupported file type. Use a 16-bit PCM WAV file.",
  429: "Too many requests. Please wait a minute and try again.",
};

export function describeApiError(status: number, detail?: string): string {
  if (status === 403 && detail) return detail;
  if (status === 400 && detail) return detail;
  return FALLBACK_MESSAGES[status] ?? detail ?? "Request failed.";
}

// All audio API calls carry the signed-in user's Supabase access token.
export async function audioApiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!API_URL || !/^\/(?![\/\\])/.test(path)) throw new Error("Development processing is unavailable.");
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token || !sessionIsCurrent(data.session?.expires_at)) throw new Error(FALLBACK_MESSAGES[401]);

  const response = await fetch(API_URL + path, {
    ...init,
    redirect: "error",
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    let detail: string | undefined;
    try {
      const body = await response.clone().json();
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      // Non-JSON error body.
    }
    throw new Error(describeApiError(response.status, detail));
  }
  return response;
}
