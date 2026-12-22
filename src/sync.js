import { createClient } from "@supabase/supabase-js";
import { normalizeCatalogAnime } from "./domain.js";
import { normalizeLocale, tr } from "./i18n.js";
import { normalizePrivateBio, normalizePrivateAvatar } from "./profile-data.js";
import { editStampColumns, makeWatchlistTransport, missingEditStamps } from "./watchlist-transport.js";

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
const watchlist = makeWatchlistTransport({
  endpoint, apiKey: configuredKey, getSession: () => requireClient().auth.getSession(),
});
const pageSize = 500;

const profileColumns = "user_id,bio,avatar_jpeg";
const profileAbortTimeout = 10000;

function profileSchemaNeeded() {
  return Object.assign(
    new Error(tr("Soukromý profil vyžaduje aktualizaci databáze.", "Private profiles require a database update.")),
    { code: "PROFILE_SCHEMA_REQUIRED" },
  );
}

function profileAccountChanged() {
  return Object.assign(new Error("Account changed"), { code: "PROFILE_ACCOUNT_CHANGED" });
}

function profileRequestFailed() {
  return new Error(tr("Soukromý profil se nepodařilo načíst nebo uložit.", "Could not load or save your private profile."));
}

async function requestPrivateProfile(expectedUserId, profile, signal) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  const timeout = setTimeout(() => {
    controller.abort(new DOMException("Private profile request timed out", "TimeoutError"));
  }, profileAbortTimeout);
  signal?.addEventListener("abort", abort, { once: true });
  let rejectAbort;
  const aborted = new Promise((_, reject) => {
    rejectAbort = () => reject(controller.signal.reason);
    controller.signal.addEventListener("abort", rejectAbort, { once: true });
  });
  try {
    // The SDK's session lookup cannot be aborted; do not keep the UI waiting for it.
    return await Promise.race([fetchPrivateProfile(expectedUserId, profile, controller.signal), aborted]);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", rejectAbort);
  }
}

async function fetchPrivateProfile(expectedUserId, profile, signal) {
  const { data: current, error } = await requireClient().auth.getSession();
  signal.throwIfAborted();
  if (error) throw error;
  const session = current?.session;
  if (!expectedUserId || session?.user?.id !== expectedUserId || !session.access_token) throw profileAccountChanged();

  // Capture this specific session's bearer so an account switch cannot send the request as another user.
  const url = new URL("rest/v1/account_profiles", endpoint.endsWith("/") ? endpoint : endpoint + "/");
  url.searchParams.set("select", profileColumns);
  const headers = { apikey: configuredKey, Authorization: "Bearer " + session.access_token };
  const options = { cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", headers, signal };
  if (profile === undefined) {
    url.searchParams.set("user_id", "eq." + expectedUserId);
  } else {
    url.searchParams.set("on_conflict", "user_id");
    const row = { user_id: expectedUserId, ...profile };
    // Only sent columns participate in ON CONFLICT SET, so unrelated device edits survive.
    url.searchParams.set("columns", Object.keys(row).join(","));
    options.method = "POST";
    headers["Content-Type"] = "application/json";
    headers.Prefer = "resolution=merge-duplicates,return=representation,missing=default";
    options.body = JSON.stringify(row);
  }
  const response = await fetch(url, options);
  signal.throwIfAborted();
  const payload = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (!response.ok) {
    if (["42P01", "PGRST204", "PGRST205"].includes(payload?.code)) throw profileSchemaNeeded();
    throw profileRequestFailed();
  }
  if (!Array.isArray(payload)) throw profileRequestFailed();
  if (profile === undefined && payload.length === 0) return { bio: "", avatar: null };
  const row = payload[0];
  if (payload.length !== 1 || row?.user_id !== expectedUserId) throw profileRequestFailed();
  if (profile !== undefined && Object.entries(profile).some(([column, value]) => row[column] !== value)) {
    throw profileRequestFailed();
  }
  if (!Object.hasOwn(row, "avatar_jpeg")) throw profileRequestFailed();
  try {
    normalizePrivateBio(row.bio);
    return { bio: row.bio, avatar: normalizePrivateAvatar(row.avatar_jpeg) };
  } catch {
    throw profileRequestFailed();
  }
}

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

function discoveryRow(expectedUserId, entry) {
  const id = entry?.anime_id;
  if (typeof expectedUserId !== "string" || !expectedUserId ||
      typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(id) ||
      entry.status !== "planned" || entry.rating != null || (entry.note ?? "") !== "" ||
      entry.watched_episodes != null) {
    throw new TypeError("Invalid discovery entry.");
  }
  const anime = normalizeCatalogAnime(entry.anime);
  if (id.startsWith("kitsu-") && anime?.id !== id) {
    throw new TypeError("Discovery save requires its catalog snapshot.");
  }
  return {
    user_id: expectedUserId,
    anime_id: id,
    status: "planned",
    rating: null,
    note: "",
    ...(anime?.id === id ? { anime } : {}),
  };
}

function discoveryRequestFailed(code = "DISCOVERY_SAVE_FAILED") {
  return Object.assign(
    new Error(tr("Změnu v seznamu se nepodařilo potvrdit.", "Could not confirm the watchlist change.")),
    { code },
  );
}

async function discoveryMutation(expectedUserId, entry, undo, stamps = false) {
  const row = discoveryRow(expectedUserId, entry);
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(discoveryRequestFailed());
    }, 10000);
  });
  try {
    // The SDK lookup cannot be interrupted, but its eventual result cannot start a late mutation.
    return await Promise.race([fetchDiscoveryMutation(row, undo, controller.signal, stamps, entry), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDiscoveryMutation(row, undo, signal, stamps, entry) {
  const { data: current, error } = await requireClient().auth.getSession();
  if (signal.aborted || error) throw discoveryRequestFailed();
  const session = current?.session;
  if (session?.user?.id !== row.user_id || !session.access_token) {
    throw discoveryRequestFailed("DISCOVERY_ACCOUNT_CHANGED");
  }
  // Capture the same account's token, even if the SDK session switches before transport starts.
  const url = new URL("rest/v1/" + table, endpoint.endsWith("/") ? endpoint : endpoint + "/");
  url.searchParams.set("select", "user_id,anime_id" + (stamps ? "," + editStampColumns : ""));
  const headers = { apikey: configuredKey, Authorization: "Bearer " + session.access_token };
  const options = {
    method: undo ? "DELETE" : "POST", cache: "no-store", credentials: "omit", redirect: "error",
    referrerPolicy: "no-referrer", headers, signal,
  };
  if (undo) {
    // All predicates are part of the one conditional DELETE; a concurrent edit must not be overwritten.
    url.searchParams.set("user_id", "eq." + row.user_id);
    url.searchParams.set("anime_id", "eq." + row.anime_id);
    url.searchParams.set("status", "eq.planned");
    url.searchParams.set("rating", "is.null");
    url.searchParams.set("note", "eq.");
    if (entry.entry_instance) url.searchParams.set("entry_instance", "eq." + entry.entry_instance);
    if (entry.entry_revision) url.searchParams.set("entry_revision", "eq." + entry.entry_revision);
    url.searchParams.set("watched_episodes", "is.null");
    url.searchParams.set("anime", row.anime ? "eq." + JSON.stringify(row.anime) : "is.null");
    headers.Prefer = "return=representation";
  } else {
    url.searchParams.set("on_conflict", "user_id,anime_id");
    headers.Prefer = "resolution=ignore-duplicates,return=representation,missing=default";
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(row);
  }
  let response;
  let payload;
  try {
    response = await fetch(url, options);
    payload = await response.json();
  } catch {
    throw discoveryRequestFailed();
  }
  if (!response.ok) {
    if (missingProgressColumn(payload) || missingSnapshotColumn(payload) || missingEditStamps(payload)) {
      throw discoveryRequestFailed("DISCOVERY_SCHEMA_REQUIRED");
    }
    throw discoveryRequestFailed();
  }
  if (!Array.isArray(payload)) throw discoveryRequestFailed();
  if (payload.length === 0) return false;
  if (payload.length !== 1 || payload[0]?.user_id !== row.user_id || payload[0]?.anime_id !== row.anime_id) {
    throw discoveryRequestFailed();
  }
  return stamps ? payload[0] : true;
}

function libraryLoadError(code) {
  return Object.assign(new Error("Could not load the watchlist."), { code });
}

async function loadEntries(userId, columns, headers, signal) {
  const entries = [];
  let afterId = null;
  for (;;) {
    signal.throwIfAborted();
    const url = new URL("rest/v1/" + table, endpoint.endsWith("/") ? endpoint : endpoint + "/");
    url.searchParams.set("select", "user_id," + columns);
    url.searchParams.set("user_id", "eq." + userId);
    url.searchParams.set("order", "anime_id.asc");
    url.searchParams.set("limit", String(pageSize));
    if (afterId !== null) url.searchParams.set("anime_id", "gt." + afterId);
    const response = await fetch(url, { headers, signal, cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    const data = await response.json();
    signal.throwIfAborted();
    if (!response.ok) throw Object.assign(libraryLoadError(data?.code || "WATCHLIST_REQUEST_FAILED"), { message: data?.message || "Could not load the watchlist." });
    if (!Array.isArray(data) || data.length > pageSize) throw libraryLoadError("WATCHLIST_RESPONSE_INVALID");
    for (const row of data) {
      if (row?.user_id !== userId || typeof row.anime_id !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(row.anime_id) || (afterId !== null && row.anime_id <= afterId)) throw libraryLoadError("WATCHLIST_RESPONSE_INVALID");
      afterId = row.anime_id;
      const { user_id, ...entry } = row;
      entries.push(entry);
    }
    if (data.length < pageSize) return entries;
  }
}

async function loadWatchlist(userId, signal) {
  const { data: current, error } = await requireClient().auth.getSession();
  signal.throwIfAborted();
  if (error || !userId || current?.session?.user?.id !== userId || !current.session.access_token) {
    throw libraryLoadError("WATCHLIST_ACCOUNT_CHANGED");
  }
  // Every page must use the same account, even if the SDK session changes in the meantime.
  const headers = { apikey: configuredKey, Authorization: "Bearer " + current.session.access_token };
  let hasSnapshot = true;
  let hasProgress = true;
  let hasEditStamps = true;
  for (;;) {
    const columns = (hasSnapshot ? snapshotColumns : legacyColumns) + (hasProgress ? "," + progressColumn : "") + (hasEditStamps ? "," + editStampColumns : "");
    try {
      const entries = await loadEntries(userId, columns, headers, signal);
      return hasProgress ? entries : entries.map((entry) => ({ ...entry, watched_episodes: null }));
    } catch (error) {
      if (hasProgress && missingProgressColumn(error)) hasProgress = false;
      else if (hasSnapshot && missingSnapshotColumn(error)) hasSnapshot = false;
      else if (hasEditStamps && missingEditStamps(error)) hasEditStamps = false;
      else throw error;
    }
  }
}

async function boundedRequest(execute, timeoutCode) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = Object.assign(new Error("Request timed out."), { code: timeoutCode });
      controller.abort(error);
      reject(error);
    }, 10000);
  });
  try {
    return await Promise.race([execute(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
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
    return boundedRequest(async (signal) => {
      const { data, error } = await requireClient().auth.getUser();
      signal.throwIfAborted();
      if (error) throw error;
      return data.user;
    }, "ACCOUNT_PROFILE_TIMEOUT");
  },

  async loadPrivateProfile(expectedUserId, { signal } = {}) {
    return requestPrivateProfile(expectedUserId, undefined, signal);
  },

  async savePrivateProfile(expectedUserId, patch, { signal } = {}) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new TypeError("Invalid private profile changes.");
    const profile = {};
    if (Object.hasOwn(patch, "bio")) profile.bio = normalizePrivateBio(patch.bio);
    if (Object.hasOwn(patch, "avatar")) {
      if (patch.avatar === undefined) throw new TypeError("Invalid profile picture.");
      profile.avatar_jpeg = normalizePrivateAvatar(patch.avatar);
    }
    if (!Object.keys(profile).length) throw new TypeError("No private profile changes provided.");
    return requestPrivateProfile(expectedUserId, profile, signal);
  },

  async saveLocale(locale, expectedUserId) {
    if (!normalizeLocale(locale)) throw new TypeError("Invalid locale");
    return boundedRequest(async (signal) => {
      const { auth } = requireClient();
      const { data: current, error: sessionError } = await auth.getSession();
      signal.throwIfAborted();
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
        signal, cache: "no-store", referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error("Account language update failed");
      const payload = await response.json();
      signal.throwIfAborted();
      const user = payload?.user ?? payload;
      if (user?.id !== expectedUserId || user.user_metadata?.anibest_locale !== locale) throw new Error("Account language update not confirmed");
      return user;
    }, "ACCOUNT_LANGUAGE_TIMEOUT");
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
    return boundedRequest(signal => loadWatchlist(userId, signal), "WATCHLIST_TIMEOUT");
  },

  createEntry: watchlist.create,
  editEntry: watchlist.edit,
  removeEntry: watchlist.remove,
  incrementProgress: watchlist.increment,

  async saveDiscovery(userId, entry, { stamps = false } = {}) {
    return discoveryMutation(userId, entry, false, stamps);
  },

  async undoDiscoverySave(userId, entry) {
    return discoveryMutation(userId, entry, true);
  },

};
