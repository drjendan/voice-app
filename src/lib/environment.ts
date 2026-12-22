export const developmentProject = "https://cvnqdwunhibzbzutnryo.supabase.co";

export function developmentApi(value?: string): string {
  // Only loopback processing is available until a development API is approved.
  return value && /^http:\/\/(127\.0\.0\.1|localhost):8000\/?$/.test(value)
    ? value.replace(/\/$/, "") : "";
}
