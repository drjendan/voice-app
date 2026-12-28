export const developmentProject = "https://cvnqdwunhibzbzutnryo.supabase.co";

export function developmentApi(value?: string): string {
  if(["pilot","reserve"].includes(import.meta.env.VITE_SECURITY_PHASE) && value==="https://voice-app-audio-api-dev.onrender.com")return value;
  if(!import.meta.env.DEV)return "";
  return value && /^http:\/\/(127\.0\.0\.1|localhost):8000\/?$/.test(value)
    ? value.replace(/\/$/, "") : "";
}
