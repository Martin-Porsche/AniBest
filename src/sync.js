import { createClient } from "@supabase/supabase-js";

function publicApiKey(key) {
  if (/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key)) return true;

  // Older Supabase installations can still use the legacy public anon key.
  const parts = key.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return false;
  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload))?.role === "anon";
  } catch {
    return false;
  }
}

function supabaseUrl(value) {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\?#]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) return null;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url.href : null;
  } catch {
    return null;
  }
}

function configuredClient() {
  const value = import.meta.env?.VITE_SUPABASE_URL?.trim() ?? "";
  const key = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  if (!value && !key) return null;

  const url = supabaseUrl(value);
  if (!url || !publicApiKey(key)) {
    console.warn("[AniBest] Synchronizace je vypnutá. Zkontrolujte adresu Supabase a veřejný klíč.");
    return null;
  }
  try {
    return createClient(url, key);
  } catch {
    console.warn("[AniBest] Synchronizaci se nepodařilo spustit.");
    return null;
  }
}

const client = configuredClient();

const table = "watchlist";
const columns = "anime_id,status,rating,note";
const pageSize = 500;

function requireClient() {
  if (!client) throw new Error("Synchronizace zatím není nastavená.");
  return client;
}

export const sync = {
  configured: Boolean(client),

  async session() {
    if (!client) return null;
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return data.session;
  },

  onChange(callback) {
    if (!client) return () => {};
    let active = true;
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      // The app may call Supabase in its handler; run it after the SDK releases its auth lock.
      setTimeout(() => {
        if (active) callback(session, event);
      }, 0);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  },

  async sendLink(email, redirect) {
    const { error } = await requireClient().auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: redirect },
    });
    if (error) throw error;
  },

  async signOut() {
    const { error } = await requireClient().auth.signOut({ scope: "local" });
    if (error) throw error;
  },

  async load(userId) {
    const sdk = requireClient();
    const entries = [];
    let afterId = null;
    for (;;) {
      let query = sdk.from(table).select(columns)
        .eq("user_id", userId)
        .order("anime_id")
        .limit(pageSize);
      if (afterId !== null) query = query.gt("anime_id", afterId);
      const { data, error } = await query;
      if (error) throw error;
      entries.push(...data);
      if (data.length < pageSize) return entries;
      afterId = data.at(-1).anime_id;
    }
  },

  async save(userId, entry) {
    const { error } = await requireClient().from(table).upsert({
      user_id: userId,
      anime_id: entry.anime_id,
      status: entry.status,
      rating: entry.rating ?? null,
      note: entry.note ?? "",
    }, { onConflict: "user_id,anime_id" });
    if (error) throw error;
  },

  async remove(userId, animeId) {
    const { error } = await requireClient().from(table).delete()
      .eq("user_id", userId)
      .eq("anime_id", animeId);
    if (error) throw error;
  },
};
