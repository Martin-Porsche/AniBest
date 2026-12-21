import { createClient } from "@supabase/supabase-js";
import { normalizeCatalogAnime, normalizeWatchedEpisodes } from "./domain.js";
import { normalizeLocale, tr } from "./i18n.js";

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

const configuredUrl = import.meta.env?.VITE_SUPABASE_URL?.trim() ?? "";
const configuredKey = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
const endpoint = supabaseUrl(configuredUrl);

function configuredClient() {
  if (!configuredUrl && !configuredKey) return null;
  if (!endpoint || !publicApiKey(configuredKey)) {
    console.warn("[AniBest] Synchronizace je vypnutá. Zkontrolujte adresu Supabase a veřejný klíč.");
    return null;
  }
  try {
    return createClient(endpoint, configuredKey);
  } catch {
    console.warn("[AniBest] Synchronizaci se nepodařilo spustit.");
    return null;
  }
}

const client = configuredClient();

const table = "watchlist";
const legacyColumns = "anime_id,status,rating,note";
const snapshotColumns = legacyColumns + ",anime";
const progressColumn = "watched_episodes";
const progressRpc = "increment_watch_progress";
const pageSize = 500;

function requireClient() {
  if (!client) throw new Error("Synchronizace zatím není nastavená.");
  return client;
}

function missingSnapshotColumn(error) {
  return ["42703", "PGRST204"].includes(error?.code) && /\banime\b/i.test(error?.message ?? "");
}

function missingProgressColumn(error) {
  return ["42703", "PGRST204"].includes(error?.code) && /\bwatched_episodes\b/i.test(error?.message ?? "");
}

function progressMigrationNeeded() {
  return Object.assign(new Error(tr("Ukládání postupu vyžaduje aktualizaci databáze.", "Saving episode progress requires a database update.")), { code: "PROGRESS_SCHEMA_REQUIRED" });
}

async function loadEntries(sdk, userId, columns) {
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

  async accountProfile() {
    const { data, error } = await requireClient().auth.getUser();
    if (error) throw error;
    return data.user;
  },

  async saveLocale(locale, expectedUserId) {
    if (!normalizeLocale(locale)) throw new TypeError("Invalid locale");
    const { auth } = requireClient();
    const { data: current, error: sessionError } = await auth.getSession();
    if (sessionError) throw sessionError;
    if (!expectedUserId || current.session?.user?.id !== expectedUserId || !current.session.access_token) throw new Error("Account changed");
    // Bind this write to the captured session, not whichever account is signed in after the await.
    const response = await fetch(new URL("auth/v1/user", endpoint.endsWith("/") ? endpoint : endpoint + "/"), {
      method: "PUT",
      credentials: "omit",
      redirect: "error",
      headers: {
        apikey: configuredKey,
        Authorization: "Bearer " + current.session.access_token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ data: { anibest_locale: locale } }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("Account language update failed");
    const payload = await response.json();
    const user = payload?.user ?? payload;
    if (user?.id !== expectedUserId || user.user_metadata?.anibest_locale !== locale) throw new Error("Account language update not confirmed");
    return user;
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
    let hasSnapshot = true;
    let hasProgress = true;
    for (;;) {
      const columns = (hasSnapshot ? snapshotColumns : legacyColumns) + (hasProgress ? "," + progressColumn : "");
      try {
        const entries = await loadEntries(sdk, userId, columns);
        return hasProgress ? entries : entries.map((entry) => ({ ...entry, watched_episodes: null }));
      } catch (error) {
        // Retry only for the two optional columns when reading an older deployment.
        if (hasProgress && missingProgressColumn(error)) hasProgress = false;
        else if (hasSnapshot && missingSnapshotColumn(error)) hasSnapshot = false;
        else throw error;
      }
    }
  },

  async save(userId, entry) {
    const sdk = requireClient();
    const anime = normalizeCatalogAnime(entry.anime);
    const changes = {
      status: entry.status,
      rating: entry.rating ?? null,
      note: entry.note ?? "",
    };
    // A metadata-only edit must not resend progress last seen on this device.
    if (Object.hasOwn(entry, progressColumn) && entry.watched_episodes !== undefined) {
      changes.watched_episodes = normalizeWatchedEpisodes(entry.watched_episodes);
    }
    if (entry.anime_id.startsWith("kitsu-") && anime?.id !== entry.anime_id) {
      // A metadata-less edit may keep an existing snapshot, but must not create an orphan.
      const { data, error } = await sdk.from(table).update(changes)
        .eq("user_id", userId)
        .eq("anime_id", entry.anime_id)
        .select("anime_id")
        .maybeSingle();
      if (Object.hasOwn(changes, progressColumn) && missingProgressColumn(error)) throw progressMigrationNeeded();
      if (error) throw error;
      if (!data) throw new Error("Tenhle titul nejdřív načti v katalogu, aby se uložil i jeho název a obal.");
      return;
    }
    const row = { user_id: userId, anime_id: entry.anime_id, ...changes };
    if (anime?.id === entry.anime_id) row.anime = anime;
    const { error } = await sdk.from(table).upsert(row, {
      onConflict: "user_id,anime_id",
      defaultToNull: false,
    });
    if (Object.hasOwn(changes, progressColumn) && missingProgressColumn(error)) throw progressMigrationNeeded();
    if (row.anime && missingSnapshotColumn(error)) {
      throw new Error("Ukládání titulů z katalogu vyžaduje aktualizaci databáze.");
    }
    if (error) throw error;
  },


  async incrementProgress(userId, animeId, maxEpisodes = null) {
    if (typeof userId !== "string" || !userId || typeof animeId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(animeId) ||
        (maxEpisodes !== null && (!Number.isInteger(maxEpisodes) || maxEpisodes < 1 || maxEpisodes > 9999))) {
      throw new TypeError(tr("Neplatné anime nebo počet epizod.", "Invalid anime or episode limit."));
    }
    const { data, error } = await requireClient().rpc(progressRpc, {
      p_expected_user_id: userId,
      p_anime_id: animeId,
      p_max_episodes: maxEpisodes,
    });
    if (missingProgressColumn(error) ||
        (["42883", "PGRST202"].includes(error?.code) && /\bincrement_watch_progress\b/i.test(error?.message ?? ""))) {
      throw progressMigrationNeeded();
    }
    if (error) throw error;
    if (!Number.isInteger(data) || data < 0 || data > 9999) {
      throw new Error(tr("Uložený postup se nepodařilo ověřit.", "Could not verify the saved episode progress."));
    }
    return data;
  },

  async remove(userId, animeId) {
    const { error } = await requireClient().from(table).delete()
      .eq("user_id", userId)
      .eq("anime_id", animeId);
    if (error) throw error;
  },
};
