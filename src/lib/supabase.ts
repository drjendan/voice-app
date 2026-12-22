import { createClient } from "@supabase/supabase-js";

import { developmentProject } from "./environment";

const url = import.meta.env.VITE_SUPABASE_URL === developmentProject ? developmentProject : undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  console.warn("Supabase is not configured. Real artist data must remain disabled.");
}

export const supabase = url && anonKey ? createClient(url, anonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
}) : null;
