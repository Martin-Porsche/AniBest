import './styles.css'
import './editor.css'
import './catalog-posters.css'
import { renderLibrary } from './library-view.js'
import { renderDiscover } from './discover-view.js'
import brandMark from './anibest-mark.svg?no-inline'
import { catalog, statuses, statusLabel, catalogSearch, filterDiscovery, normalizeCatalogAnime, normalizeEntry, normalizeWatchedEpisodes, episodeProgressLimit } from './domain.js'
import { catalogFilters, searchAnime, discoverAnime } from './catalog-api.js'
import { renderCatalogFilters } from './catalog-filters.js'
import { sync } from './sync.js'
import { renderProfile } from './profile-view.js'
import { PROFILE_BIO_LIMIT, normalizePrivateBio, normalizePrivateAvatar, prepareProfileAvatar } from './profile-data.js'
import { recommendationDeck } from './recommendations.js'
import { loadRecommendationPool } from './discovery-pool.js'
import { filterSeriesOrder } from './series-order.js'
import { tr, currentLocale, setLocale, readGuestLocale, saveGuestLocale, normalizeLocale, localizeGenre, episodeProgressLabel } from './i18n.js'

const app = document.querySelector('#app')
const guestKey = 'anibest:demo:v1'
const tabs = { library: ['Moje anime', 'My anime'], discover: ['Objevovat', 'Discover'] }
const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const show = (msg, error = false) => {
  const box = document.querySelector('#feedback')
  if (box) {
    box.dataset.error = String(error)
    box.textContent = msg
  }
}
function guestEntries() {
  try {
    const data = JSON.parse(localStorage.getItem(guestKey) || '[]')
    return Array.isArray(data) ? data.flatMap((entry) => {
      try { return [normalizeEntry(entry)] } catch { return [] }
    }) : []
  } catch { return [] }
}

let entries = guestEntries()
let session = null
let view = 'library'
let filter = 'all'
let editId = ''
let search = ''
const skipped = new Map()
const uncertainProgress = new Set()
const recentDecisions = []
let lastDiscoveryAction = null
let loading = false
let busy = false
let loadVersion = 0
let authVersion = 0
let redrawAfterDialog = false
let remoteReady = false
let loginBusy = false
let localeSave = null
let deferredLocale = null
let localeVersion = 0
let privateProfile = null

const catalogCache = new Map()
const demoById = new Map(catalog.map((anime) => [anime.id, anime]))
const defaultCatalogFilters = Object.freeze({ genre: 'all', age: 'all', sort: 'popular' })
const defaultDiscoveryFilters = Object.freeze({ ...defaultCatalogFilters, sort: 'recommended' })
const newDiscoverySeed = () => (Math.random() * 0x100000000) >>> 0
const discovery = {
  seed: newDiscoverySeed(), pool: undefined,
  related: new Map(), seriesMetadata: new Map(),
  status: 'idle', items: [], page: 0, hasMore: true, controller: null, pendingAction: '',
  filters: { ...defaultDiscoveryFilters }, filtersOpen: false, displayedId: '', genreScroll: 0,
}
const editorRequests = new WeakMap()

function hasCatalogFilters(filters, defaults = defaultCatalogFilters) {
  return Object.keys(defaults).some((key) => filters[key] !== defaults[key])
}
function retainDiscoverDisclosure() {
  const details = document.querySelector('.discover-view [data-catalog-filters="discover"]')
  if (details) discovery.filtersOpen = details.open
  const genres = document.querySelector('[data-discover-genre-list]')
  if (genres) discovery.genreScroll = genres.scrollLeft
}
function restoreGenreScroll() {
  const genres = document.querySelector('[data-discover-genre-list]')
  if (genres) genres.scrollLeft = discovery.genreScroll
}
const genreButton = (id) => '[data-action="discover-genre"][data-id="' + id + '"]'
function rememberAnime(items) {
  return items.flatMap((item) => {
    try {
      const anime = normalizeCatalogAnime(item)
      if (!anime) return []
      const live = item.ageRating !== 'all' && catalogFilters.age.includes(item.ageRating) ? { ...anime, ageRating: item.ageRating } : anime
      catalogCache.set(live.id, live)
      return [live]
    } catch { return [] }
  })
}
function mergeSeriesRecord(previous, next) {
  if (!previous) return next
  const previousComplete = previous.seriesDataIncomplete === false
  const nextComplete = next.seriesDataIncomplete === false
  const prerequisites = previousComplete !== nextComplete
    ? (previousComplete ? previous.prerequisites : next.prerequisites)
    : [...new Set([...(previous.prerequisites ?? []), ...(next.prerequisites ?? [])])]
  const strongest = previousComplete && !nextComplete ? previous : next
  return { ...strongest, prerequisites: prerequisites ?? [],
    titleAliases: [...new Set([...(previous.titleAliases ?? []), ...(next.titleAliases ?? [])])] }
}
function rememberDiscoverySeries(items) {
  const metadataById = new Map(items.map(item => [item.id, item]))
  return rememberAnime(items).map(anime => {
    const source = metadataById.get(anime.id)
    return { ...source, ...anime }
  })
}
function savedAnime(id, snapshot) {
  if (snapshot?.id === id) return snapshot
  const persisted = entries.find((entry) => entry.anime_id === id)?.anime
  return persisted?.id === id ? persisted : catalogCache.get(id)
}
function byId(id, snapshot) {
  const known = savedAnime(id, snapshot) || demoById.get(id)
  if (known) return known
  if (typeof id === 'string' && /^kitsu-[0-9]+$/.test(id) && entries.some((entry) => entry.anime_id === id)) {
    return { id, title: tr('Anime z Kitsu (#', 'Kitsu anime (#') + id.slice(6) + ')', genre: tr('Podrobnosti nejsou dostupné', 'Details are unavailable'), accent: '#586f75' }
  }
}
function poster(anime, eager = false) {
  let url
  try { url = new URL(anime.poster) } catch { return '' }
  if (url.protocol !== 'https:' || url.hostname !== 'media.kitsu.app' || url.username || url.password || url.port) return ''
  return h('<img class="catalog-poster" src="$0" alt="" width="140" height="200" decoding="async" loading="$1" draggable="false" referrerpolicy="no-referrer">', safe(url.href), eager ? 'eager' : 'lazy')
}
function cover(anime) {
  const color = /^#[0-9a-f]{6}$/i.test(anime.accent || '') ? anime.accent : '#586f75'
  const picture = poster(anime)
  if (picture) return h('<div class="anime-cover catalog-cover" style="--cover:$0" aria-hidden="true">$1</div>', color, picture)
  return h('<div class="anime-cover" style="--cover:$0" aria-hidden="true"><span>$1</span><strong>$2</strong></div>', color,
    demoById.has(anime.id) ? tr('UKÁZKA', 'DEMO') : 'KITSU', safe(anime.title))
}
const recommendationLookup = (id) => catalogCache.get(id) || demoById.get(id)
const recommendDiscovery = () => discovery.filters.sort === 'recommended'
function currentDiscoveryDeck() {
  const eligible = filterSeriesOrder(discovery.items, entries, skipped.keys(), [...discovery.related.values()], [...discovery.seriesMetadata.values()])
  const useDemo = discovery.status === 'error' && !hasCatalogFilters(discovery.filters, defaultDiscoveryFilters) && !eligible.length
  const candidates = useDemo ? filterDiscovery(catalog, entries, skipped.keys()) : eligible
  const recommendation = recommendDiscovery()
    ? recommendationDeck(candidates, entries, skipped, recommendationLookup, recentDecisions, discovery.seed)
    : { items: candidates, hasSignals: false }
  const ranked = recommendation.items
  const pinned = ranked.find((anime) => anime.id === discovery.displayedId)
  const items = pinned ? [pinned, ...ranked.filter((anime) => anime.id !== pinned.id)] : ranked
  const personalized = !useDemo && recommendation.hasSignals
  return { items, useDemo, personalized }
}
function available() { return currentDiscoveryDeck().items }
function discover() {
  const { items, useDemo, personalized } = currentDiscoveryDeck()
  if (!loading && (!session?.user || remoteReady)) discovery.displayedId = items[0]?.id ?? ''
  return renderDiscover({ available: items, loading, remoteReady, isSignedIn: Boolean(session?.user), skippedCount: skipped.size,
    catalogStatus: discovery.status, useDemo, loadingNext: discovery.page > 0, lastAction: lastDiscoveryAction?.action, hasMore: discovery.hasMore, pendingAction: discovery.pendingAction, filters: discovery.filters, filtersOpen: discovery.filtersOpen, personalized, poster, safe, h })
}
function catalogFeedback(message) {
  const status = document.querySelector('#catalog-feedback')
  if (status) status.textContent = message
}
function catalogView(focus) {
  if (view !== 'discover') return
  const current = document.querySelector('.discover-view')
  if (!current) return
  retainDiscoverDisclosure()
  const focused = document.activeElement
  const inView = current.contains(focused)
  const activeAction = inView ? focused.dataset.action : ''
  const focusedFilter = inView ? focused.dataset.catalogFilter : ''
  const focusedGenre = activeAction === 'discover-genre' && catalogFilters.genre.includes(focused.dataset.id) ? focused.dataset.id : ''
  const target = focus || (focusedGenre ? genreButton(focusedGenre) : focusedFilter && Object.hasOwn(defaultCatalogFilters, focusedFilter) ? '[data-catalog-filter="' + focusedFilter + '"]' :
    activeAction ? '[data-action="' + activeAction + '"]' : inView && focused.matches('[data-catalog-filter-toggle]') ? '[data-catalog-filter-toggle]' :
    inView && focused.matches('.catalog-attribution a') ? '.catalog-attribution a' :
    inView && focused.matches('.catalog-synopsis summary') ? '.catalog-synopsis summary' : inView && focused.id === 'discover-title' ? '#discover-title' : '')
  const template = document.createElement('template')
  template.innerHTML = discover()
  current.replaceWith(template.content)
  restoreGenreScroll()
  if (busy) setBusy(true)
  wireSwipe()
  if (focus || inView) {
    const nextView = document.querySelector('.discover-view')
    const nextTitle = activeAction === 'catalog-next' || activeAction === 'catalog-retry' ? nextView?.querySelector('#discover-title') : null
    ;(nextView?.querySelector(target || '.page-title') || nextTitle || nextView?.querySelector('.page-title'))?.focus({ preventScroll: true })
  }
}
function cancelDiscoveryRequest() {
  if (!discovery.controller) return
  discovery.controller.abort()
  discovery.controller = null
  discovery.pendingAction = ''
  discovery.status = discovery.page ? 'ready' : 'idle'
}
async function loadDiscoveryPage(trigger = '', focus = '') {
  if (view !== 'discover' || discovery.controller || loading || (session?.user && !remoteReady)) return
  if (!discovery.hasMore && discovery.status !== 'idle' && discovery.status !== 'error') return
  const controller = new AbortController()
  discovery.controller = controller
  discovery.pendingAction = trigger
  discovery.status = 'loading'
  const filters = { ...discovery.filters }
  const recommended = recommendDiscovery()
  catalogView(focus)
  catalogFeedback(tr('Načítám tituly z Kitsu.', 'Loading titles from Kitsu.'))
  const page = discovery.page + 1
  try {
    const options = { signal: controller.signal, filters }
    const result = recommended ? await loadRecommendationPool(discovery.pool, options) : await discoverAnime(page, options)
    if (discovery.controller !== controller || controller.signal.aborted || view !== 'discover') return
    const combined = new Map(discovery.items.map((anime) => [anime.id, anime]))
    for (const anime of rememberDiscoverySeries(result.items)) combined.set(anime.id, mergeSeriesRecord(combined.get(anime.id), anime))
    for (const anime of rememberDiscoverySeries(result.related ?? [])) {
      discovery.related.set(anime.id, mergeSeriesRecord(discovery.related.get(anime.id), anime))
    }
    for (const meta of result.seriesMetadata ?? []) {
      if (typeof meta?.id !== 'string' || !/^kitsu-[1-9][0-9]{0,15}$/.test(meta.id)) continue
      discovery.seriesMetadata.set(meta.id, mergeSeriesRecord(discovery.seriesMetadata.get(meta.id), meta))
    }
    discovery.items = [...combined.values()]
    if (recommended) discovery.pool = result.state
    discovery.page = page
    discovery.hasMore = Boolean(result.hasMore)
    discovery.status = 'ready'
  } catch {
    if (discovery.controller !== controller || controller.signal.aborted || view !== 'discover') return
    discovery.status = 'error'
  } finally {
    if (discovery.controller === controller) {
      discovery.controller = null
      discovery.pendingAction = ''
      const currentCard = document.querySelector('.discover-card')?.dataset.animeId
      if (discovery.status !== 'ready' || !currentCard || available()[0]?.id !== currentCard) catalogView()
      catalogFeedback(discovery.status === 'error' ? tr('Kitsu není dostupné.', 'Kitsu is unavailable.') :
        available().length ? tr('Tituly z Kitsu jsou načtené.', 'Kitsu titles are loaded.') :
        discovery.hasMore ? tr('Tato várka nemá vhodné tituly.', 'There are no eligible titles on this page.') : tr('V nabídce už další anime není.', 'There are no more anime to show.'))
    }
  }
}
function resetDiscoveryDeck() {
  discovery.items = []
  discovery.related.clear()
  discovery.seriesMetadata.clear()
  discovery.pool = undefined
  discovery.page = 0
  discovery.hasMore = true
  discovery.status = 'idle'
  discovery.displayedId = ''
}
function resetDiscoveryPage(filters, focus) {
  lastDiscoveryAction = null
  cancelDiscoveryRequest()
  discovery.filters = filters
  resetDiscoveryDeck()
  if (loading || (session?.user && !remoteReady)) catalogView(focus)
  else void loadDiscoveryPage('', focus)
}
function h(template, ...values) {
  return template.replace(/\$(\d+)/g, (_, position) => String(values[Number(position)] ?? ''))
}
function library() {
  return renderLibrary({ entries, filter, loading, remoteReady, isSignedIn: Boolean(session?.user), statuses: Object.fromEntries(Object.keys(statuses).map((id) => [id, statusLabel(id)])), byId, cover, safe, h })
}
function render() {
  discardPrivateProfile()
  // A full render replaces any editor; apply a locale deferred for its draft now.
  if (deferredLocale) {
    setLocale(deferredLocale)
    deferredLocale = null
  }
  retainDiscoverDisclosure()
  stopEditorSearch(document.querySelector('#editor'))
  const feedback = '<p id="feedback" class="status-message" role="status" aria-atomic="true"></p>'
  app.innerHTML = h('<div class="app-shell"><header class="site-header"><a href="#library" class="brand"><img class="brand-mark" src="$3" alt="" width="34" height="34">AniBest</a><div class="top-actions"><button class="button button-ghost" data-action="account">$1</button></div><nav class="main-nav" aria-label="$4">$0</nav></header><main id="obsah" class="workspace" tabindex="-1">$5$2$6</main><span class="catalog-sr-only" id="catalog-feedback" role="status" aria-atomic="true"></span></div><dialog class="dialog" id="editor" aria-labelledby="editor-title"></dialog><dialog class="dialog" id="account" aria-labelledby="account-title"></dialog>',
    Object.entries(tabs).map(([id,label]) => h('<a href="#$0" class="nav-link"$1>$2</a>', id, id === view ? ' aria-current="page"' : '', tr(...label))).join(''),
    session?.user ? tr('Účet', 'Account') : sync.configured ? tr('Přihlásit se', 'Sign in') : tr('Místní demo', 'Local demo'),
    view === 'library' ? library() : discover(), brandMark, tr('Hlavní navigace', 'Main navigation'), view === 'library' ? feedback : '', view === 'discover' ? feedback : '')
  document.title = tr(...tabs[view]) + ' · AniBest'
  if (busy || uncertainProgress.size) setBusy(busy)
  if (view === 'discover') {
    restoreGenreScroll()
    wireSwipe()
    if (discovery.status === 'idle') void loadDiscoveryPage()
  }
}
function rerender(focus) {
  render()
  if (focus) (document.querySelector(focus) || document.querySelector('.empty-state h2') || document.querySelector('.page-title'))?.focus()
}
function setBusy(next) {
  busy = next
  document.querySelectorAll('[data-action="increment-progress"],[data-action="save-discovery"],[data-action="skip"],[data-action="undo-discovery"],[data-action="remove"],[data-action="change-title"],#entry-form button[type=submit]').forEach((btn) => { if (next || (btn.dataset.action === 'increment-progress' && uncertainProgress.has(btn.dataset.id))) btn.setAttribute('aria-disabled','true'); else btn.removeAttribute('aria-disabled') })
}
function updateEntries(entry, deleteId, from = entries) {
  const id = deleteId || entry.anime_id
  return [...(entry ? [entry] : []), ...from.filter((item) => item.anime_id !== id)]
}
async function mutate(entry, deleteId, writeProgress = false) {
  if (busy || loading || (session?.user && !remoteReady)) return false
  const userId = session?.user?.id
  const accountVersion = authVersion
  setBusy(true)
  const progress = document.querySelector('#editor[open] [data-edit-message]')
  if (progress) progress.textContent = tr('Ukládám…', 'Saving…')
  else show(tr('Ukládám…', 'Saving…'))
  ++loadVersion
  const current = userId ? entries : guestEntries()
  const existing = entry && current.find((item) => item.anime_id === entry.anime_id)
  const next = updateEntries(entry && !writeProgress ? { ...entry, watched_episodes: existing?.watched_episodes ?? null } : entry, deleteId, current)
  try {
    if (userId) {
      if (deleteId) await sync.remove(userId, deleteId)
      else {
        const { watched_episodes, ...record } = entry
        await sync.save(userId, writeProgress ? { ...record, watched_episodes } : record)
      }
    } else {
      localStorage.setItem(guestKey, JSON.stringify(next))
    }
    if (accountVersion === authVersion) { entries = next; return true }
    return false
  } catch (error) {
    if (accountVersion !== authVersion) return false
    const box = document.querySelector('#editor[open] [data-edit-message]')
    const message = error?.code === 'PROGRESS_SCHEMA_REQUIRED' ? error.message : tr('Změnu se nepodařilo uložit. Zkus to znovu.', 'We couldn’t save the change. Try again.')
    if (box) box.textContent = message
    else show(message, true)
    return false
  } finally { if (accountVersion === authVersion) setBusy(false) }
}
async function incrementProgress(id) {
  if (busy || loading || (session?.user && !remoteReady)) return
  if (uncertainProgress.has(id)) {
    show(tr('Obnov stránku, než znovu přičteš díl.', 'Reload the page before adding another episode.'), true)
    return
  }
  const userId = session?.user?.id
  const accountVersion = authVersion
  const current = userId ? entries : guestEntries()
  const entry = current.find((item) => item.anime_id === id)
  const anime = byId(id, entry?.anime)
  if (entry?.status !== 'watching' || !anime) return
  const limit = episodeProgressLimit(anime)
  if ((entry.watched_episodes ?? 0) >= limit) return
  const action = '[data-action="increment-progress"][data-id="' + CSS.escape(id) + '"]'
  const edit = '[data-action="edit"][data-id="' + CSS.escape(id) + '"]'
  setBusy(true)
  ++loadVersion
  try {
    const next = userId ? await sync.incrementProgress(userId, id, limit) : (entry.watched_episodes ?? 0) + 1
    if (accountVersion !== authVersion) return
    const updated = current.map((item) => item.anime_id === id ? { ...item, watched_episodes: next } : item)
    if (!userId) localStorage.setItem(guestKey, JSON.stringify(updated))
    entries = updated
    if (view === 'library') {
      const button = document.querySelector(action)
      const row = button?.closest('.library-progress')
      if (row) {
        const total = anime.episodes === limit ? limit : null
        const format = new Intl.NumberFormat(currentLocale)
        row.querySelector('.library-progress-count strong').textContent =
          total === null ? format.format(next) : format.format(next) + ' / ' + format.format(total)
        row.querySelector('.library-progress-count .library-sr-only').textContent = episodeProgressLabel(next, total)
        if (next >= limit) {
          if (document.activeElement === button) document.querySelector(edit)?.focus({ preventScroll: true })
          button.disabled = true
        }
        show(anime.title + ': ' + episodeProgressLabel(next, total))
      }
    }
  } catch (error) {
    if (accountVersion === authVersion) {
      if (userId) uncertainProgress.add(id)
      show(error?.code === 'PROGRESS_SCHEMA_REQUIRED' ? error.message : userId ? tr('Uložení dílu se nepodařilo potvrdit. Než to zkusíš znovu, obnov stránku.',
        "Couldn't confirm the episode was saved. Reload the page before trying again.") :
        tr('Díl se nepodařilo uložit. Zkus to znovu.', "Couldn't save the episode. Try again."), true)
    }
  } finally {
    if (accountVersion === authVersion) setBusy(false)
  }
}

async function refresh(full = false) {

  const userId = session?.user?.id
  if (!userId || busy || loading) return
  const ticket = ++loadVersion
  if (full) { loading = true; render() }
  try {
    const next = await sync.load(userId)
    if (ticket !== loadVersion) return
    const checked = next.map(normalizeEntry)
    const changed = !remoteReady || JSON.stringify(checked) !== JSON.stringify(entries)
    entries = checked
    uncertainProgress.clear()
    setBusy(false)
    remoteReady = true
    const active = document.querySelector('dialog[open]')
    loading = false
    if (full || (changed && !active)) render()
    else if (changed) redrawAfterDialog = true
  } catch {
    if (ticket !== loadVersion) return
    loading = false
    if (full) { render(); show(tr('Databázi se nepodařilo načíst.', 'We couldn’t load your library.'), true) }
  }
}
const accountLocale = (user) => normalizeLocale(user?.user_metadata?.anibest_locale) ?? 'en'
async function refreshAccountLocale() {
  const userId = session?.user?.id
  if (!userId || localeSave) return
  const ticket = ++localeVersion
  const accountVersion = authVersion
  try {
    const profile = await sync.accountProfile()
    if (ticket !== localeVersion || accountVersion !== authVersion || localeSave || profile?.id !== userId) return
    session = { ...session, user: profile }
    applyLocale(accountLocale(profile))
  } catch {
    // Keep the last known account language when profile refresh fails.
  }
}
function setSession(next, event) {
  const prev = session?.user?.id
  session = next
  const id = next?.user?.id
  if (id === prev) {
    if (id && event === 'USER_UPDATED' && !localeSave) void refreshAccountLocale()
    return
  }
  ++loadVersion
  ++authVersion
  discardPrivateProfile()
  ++localeVersion
  localeSave = null
  deferredLocale = null
  setLocale(id ? accountLocale(next.user) : readGuestLocale())
  busy = false
  redrawAfterDialog = false
  skipped.clear()
  uncertainProgress.clear()
  recentDecisions.length = 0
  lastDiscoveryAction = null
  discovery.seed = newDiscoverySeed()
  cancelDiscoveryRequest()
  resetDiscoveryDeck()
  entries = id ? [] : guestEntries()
  remoteReady = false
  loading = false
  if (id) {
    void refresh(true)
    void refreshAccountLocale()
  } else rerender('.page-title')
}
const episodePlurals = { cs: new Intl.PluralRules('cs'), en: new Intl.PluralRules('en') }
const editorDrafts = new WeakMap()
function stopEditorSearch(dialog) {
  const state = dialog && editorRequests.get(dialog)
  if (!state) return
  clearTimeout(state.timer)
  state.controller?.abort()
  state.controller = null
  ++state.version
}
function catalogResults(dialog) {
  const state = editorRequests.get(dialog)
  const count = dialog.querySelector('[data-result-count]')
  const list = dialog.querySelector('[data-entry-results]')
  const title = dialog.querySelector('[data-catalog-heading]')
  const retry = dialog.querySelector('[data-catalog-retry]')
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null
  if (retry.hidden === false && state.status !== 'error' && document.activeElement === retry) dialog.querySelector('#title-search').focus()
  const showDemo = state.status === 'error' && !hasCatalogFilters(state.filters)
  title.textContent = showDemo ? tr('Testovací katalog (náhrada)', 'Demo catalog (fallback)') : tr('Katalog Kitsu', 'Kitsu catalog')
  retry.hidden = state.status !== 'error'
  list.setAttribute('aria-busy', String(state.status === 'loading'))
  count.textContent = state.status === 'loading' ? tr('Hledám v Kitsu.', 'Searching Kitsu.') :
    state.status === 'error' ? (showDemo ? tr('Kitsu není dostupné. Zobrazuji ukázky.', 'Kitsu is unavailable. Showing demo titles.') : tr('Kitsu není dostupné. Výsledky filtrů nelze načíst.', 'Kitsu is unavailable. We couldn’t load your filtered results.')) :
    state.status === 'ready' ? tr('Počet titulů: ', 'Titles found: ') + state.items.length : tr('Zadej alespoň dva znaky.', 'Enter at least two characters.')
  const examples = showDemo ? catalogSearch(catalog, search) : []
  const found = showDemo ? (examples.length > 0 ? examples : catalog) : state.items
  list.innerHTML = found.length ? h('<ul class="editor-result-list" role="list">$0</ul>', found.map((anime) =>
    h('<li><button type="button" class="editor-result" data-action="pick" data-id="$0"><span class="editor-poster" aria-hidden="true">$1</span><span class="editor-result-copy"><strong>$2</strong><span class="editor-meta">$3</span></span><span class="editor-chevron" aria-hidden="true">›</span></button></li>',
      safe(anime.id), poster(anime), safe(anime.title), safe(editorMetadata(anime)))).join('')) :
    state.status === 'ready' ? h('<div class="editor-no-results"><p>$0</p><button type="button" class="button button-ghost" data-action="clear-title-search">$1</button></div>', tr('Kitsu nenašlo žádný odpovídající titul.', 'Kitsu found no matching titles.'), tr('Vymazat hledání', 'Clear search')) : ''
  if (focused) {
    const replacement = [...list.querySelectorAll('[data-id]')].find((item) => item.dataset.id === focused)
    ;(replacement || dialog.querySelector('#title-search'))?.focus()
  }
}
function queueEditorSearch(dialog, immediate = false) {
  const state = editorRequests.get(dialog)
  stopEditorSearch(dialog)
  const query = search.trim()
  const version = state.version
  const { genre, age } = state.filters
  const filters = { genre, age }
  state.items = []
  state.status = [...query].length >= 2 ? 'loading' : 'idle'
  catalogResults(dialog)
  if (state.status !== 'loading') return
  state.timer = setTimeout(async () => {
    if (!dialog.isConnected || !dialog.open || editId || version !== state.version) return
    const controller = new AbortController()
    state.controller = controller
    const current = () => dialog.isConnected && dialog.open && !editId && version === state.version && !controller.signal.aborted
    try {
      const items = await searchAnime(query, { signal: controller.signal, filters })
      if (!current()) return
      state.items = rememberAnime(items)
      state.status = 'ready'
    } catch {
      if (!current()) return
      state.status = 'error'
    } finally {
      if (current()) {
        state.controller = null
        catalogResults(dialog)
      }
    }
  }, immediate ? 0 : 280)
}
function updatePickerFilters(dialog, filters, focus) {
  const state = editorRequests.get(dialog)
  const holder = dialog.querySelector('[data-editor-filters]')
  const open = holder.querySelector('details')?.open ?? false
  state.filters = filters
  holder.innerHTML = renderCatalogFilters(filters, 'search', { open })
  ;(holder.querySelector(focus) || holder.querySelector('[data-catalog-filter-toggle]'))?.focus()
  queueEditorSearch(dialog)
}
function editorMetadata(anime) {
  const genre = localizeGenre(anime.genre)
  if (anime.episodes == null) return genre
  const plurals = episodePlurals[currentLocale].select(anime.episodes)
  const unit = tr({ one: 'díl', few: 'díly' }[plurals] || 'dílů', plurals === 'one' ? 'episode' : 'episodes')
  return `${genre} · ${anime.episodes} ${unit}`
}
function editor(id = '') {
  if (id && !byId(id)) return
  editId = id
  search = ''
  const dialog = document.querySelector('#editor')
  dialog.dataset.mode = id ? 'edit' : 'add'
  editorDrafts.set(dialog, new Map())
  const filters = { ...defaultCatalogFilters }
  editorRequests.set(dialog, { status: 'idle', items: [], version: 0, timer: null, controller: null, filters })
  dialog.setAttribute('aria-describedby', 'editor-description')
  dialog.innerHTML = h(`<header class="editor-header"><div><h2 id="editor-title">$0</h2><p id="editor-description">$1</p></div><button type="button" class="button button-ghost editor-close" data-action="close">${tr('Zavřít', 'Close')}</button></header><div class="editor-catalog" data-title-search><label class="field">${tr('Název anime', 'Anime title')}<input type="search" id="title-search" placeholder="${tr('Např. Naruto', 'E.g. Naruto')}" maxlength="100" autocomplete="off"></label><div data-editor-filters>$2</div><div class="editor-results-heading"><h3 data-catalog-heading>${tr('Katalog Kitsu', 'Kitsu catalog')}</h3><span data-result-count role="status" aria-atomic="true"></span></div><div data-entry-results></div><button hidden type="button" class="button button-secondary" data-catalog-retry data-action="retry-search">${tr('Zkusit Kitsu znovu', 'Retry Kitsu')}</button><p class="catalog-attribution">${tr('Data a plakáty:', 'Catalog and posters:')} <a href="https://kitsu.app/" target="_blank" rel="noopener noreferrer">Kitsu</a></p></div><form id="entry-form"><div id="entry-fields"></div><p data-edit-message role="status" aria-atomic="true"></p></form>`,
    id ? tr('Upravit záznam', 'Edit entry') : tr('Zapsat anime', 'Add anime'),
    id ? tr('Změň stav, počet zhlédnutých dílů, hodnocení nebo poznámku.', 'Change the status, episodes watched, rating, or note.') : tr('Vyhledej titul v katalogu Kitsu.', 'Search the Kitsu catalog for an anime.'), renderCatalogFilters(filters, 'search'))
  renderEntryFields()
  dialog.showModal()
  dialog.querySelector(id ? 'select[name="status"]' : '#title-search')?.focus()
}
function renderEntryFields() {
  const dialog = document.querySelector('#editor')
  const form = dialog.querySelector('#entry-form')
  const catalogPane = dialog.querySelector('[data-title-search]')
  const box = form.querySelector('#entry-fields')
  const description = dialog.querySelector('#editor-description')
  if (!editId) {
    catalogPane.hidden = false
    form.hidden = true
    description.textContent = tr('Vyhledej titul v katalogu Kitsu.', 'Search the Kitsu catalog for an anime.')
    catalogResults(dialog)
    return
  }
  const anime = byId(editId)
  if (!anime) return
  catalogPane.hidden = true
  form.hidden = false
  form.querySelector('[data-edit-message]').textContent = ''
  const record = entries.find((entry) => entry.anime_id === editId)
  const draft = editorDrafts.get(dialog).get(editId)
  const values = draft ?? record
  const progressBaseline = draft?.progressBaseline ?? record?.watched_episodes ?? ""
  const editorProgress = draft?.watched_episodes ?? record?.watched_episodes ?? ""
  const maxProgress = Math.max(episodeProgressLimit(anime), record?.watched_episodes ?? 0)
  description.textContent = record ? tr('Změň stav, počet zhlédnutých dílů, hodnocení nebo poznámku.', 'Change the status, episodes watched, rating, or note.') : tr('Zvol stav a případně doplň hodnocení.', 'Choose a status and add an optional rating.')
  const options = Object.keys(statuses).map((id) => h('<option value="$0"$1>$2</option>',
    id, id === (values?.status || 'completed') ? ' selected' : '', safe(statusLabel(id)))).join('')
  box.innerHTML = h(`<header class="editor-selected"><div><h3 id="editor-selected-title" tabindex="-1">$0</h3><p class="editor-meta">$1</p></div>$2</header><div class="editor-fields"><label class="field">${tr('Stav', 'Status')}<select name="status">$3</select></label><div class="field"><label for="editor-rating">${tr('Hodnocení', 'Rating')} <small class="editor-optional">${tr('nepovinné', 'optional')}</small></label><input id="editor-rating" type="number" name="rating" min="1" max="10" inputmode="numeric" aria-describedby="editor-rating-help" value="$4"><small class="editor-meta" id="editor-rating-help">${tr('Od 1 do 10', 'From 1 to 10')}</small></div><label class="field"><span>$8</span><input type="number" name="watched_episodes" min="0" max="$9" step="1" inputmode="numeric" value="$10" data-initial-progress="$11"></label><label class="field editor-notes"><span>${tr('Poznámka', 'Note')} <small class="editor-optional">${tr('nepovinná', 'optional')}</small></span><textarea name="note" rows="3" maxlength="1000">$5</textarea></label></div><div class="editor-actions"><button class="button button-primary" type="submit">$6</button></div>$7`,
    safe(anime.title), safe(editorMetadata(anime)),
    dialog.dataset.mode === 'add' ? h('<button type="button" class="button button-ghost" data-action="change-title">$0</button>', tr('Vybrat jiný titul', 'Choose a different title')) : '',
    options, safe(values?.rating ?? ''), safe(values?.note ?? ''),
    record ? tr('Uložit změny', 'Save changes') : tr('Přidat do knihovny', 'Add to library'),
    record ? h('<div class="editor-remove"><p class="editor-meta">$0</p><button type="button" class="button button-ghost" data-action="remove">$1</button></div>', tr('Odebráním se smaže i hodnocení a poznámka.', 'Removing this entry also deletes your rating and note.'), tr('Odebrat z knihovny', 'Remove from library')) : '',
    tr('Zhlédnuté díly', 'Episodes watched'), maxProgress, safe(editorProgress), safe(progressBaseline))
}
function account({ email = '', focus = '' } = {}) {
  const dialog = document.querySelector('#account')
  if (dialog.open) return
  discardPrivateProfile()
  if (session?.user?.id) {
    privateProfile = { dialog, userId: session.user.id, controller: new AbortController(), mode: 'loading',
      bio: '', avatar: null, baseline: null, busy: false, processing: false, fileVersion: 0 }
  }
  drawAccount(dialog, email)
  dialog.showModal()
  ;(focus ? dialog.querySelector(focus) : dialog.querySelector('#account-title'))?.focus({ preventScroll: true })
  if (privateProfile) void loadProfileEditor(privateProfile)
}
function drawAccount(dialog, email = '') {
  const signedIn = Boolean(session?.user?.id)
  dialog.classList.toggle('account-settings', signedIn)
  const login = signedIn ? '' : sync.configured
    ? h('<form id="login-form" class="form-stack"><p>$0</p><label class="field">$1<input type="email" name="email" autocomplete="email" required value="$2"></label><button class="button button-primary" type="submit">$3</button></form>',
      tr('Na mobilu i PC použij stejný e-mail. Místní demo se do účtu automaticky nepřenáší.', 'Use the same email on mobile and desktop. Demo entries don\'t transfer to your account.'),
      tr('E-mail', 'Email'), safe(email), tr('Poslat přihlašovací odkaz', 'Send sign-in link'))
    : h('<p>$0</p>', tr('Teď zkoušíš místní demo. Záznamy zůstávají jen v tomhle prohlížeči.', 'You\'re in the local demo. Your entries stay in this browser.'))
  const selected = localeSave?.locale ?? currentLocale
  const language = h('<label class="field" for="account-language">$0<select id="account-language" aria-describedby="account-language-help"$1><option value="en" lang="en"$2>English</option><option value="cs" lang="cs"$3>Čeština</option></select></label><p class="editor-meta" id="account-language-help">$4</p>',
    tr('Jazyk aplikace', 'App language'), localeSave ? ' aria-disabled="true" aria-busy="true"' : '',
    selected === 'en' ? ' selected' : '', selected === 'cs' ? ' selected' : '',
    signedIn ? tr('Jazyk se ukládá k účtu.', 'Saved to your account.') : tr('Jazyk se ukládá v tomto prohlížeči.', 'Saved in this browser.'))
  const identity = signedIn ? h('<p class="account-settings-email">$0 <strong>$1</strong></p>',
    tr('Přihlášený účet:', 'Signed in as:'), safe(session.user.email)) : ''
  const profile = signedIn ? '<section id="private-profile" data-account-profile aria-labelledby="private-profile-title"></section>' : ''
  const signOut = signedIn ? h('<button type="button" class="button button-secondary" data-action="sign-out">$0</button>', tr('Odhlásit se', 'Sign out')) : ''
  const heading = signedIn ? tr('Můj účet', 'My account') : sync.configured ? tr('Účet AniBest', 'AniBest account') : tr('Místní demo', 'Local demo')
  dialog.innerHTML = h('<header class="account-settings-header"><h2 id="account-title" tabindex="-1">$0</h2><button type="button" class="button button-ghost" data-action="close">$1</button>$2</header><div class="account-box">$3$4<section class="account-settings-options" aria-label="$7">$5<p role="status" aria-atomic="true" data-account-message></p>$6</section></div>',
    heading, tr('Zavřít', 'Close'), identity, login, profile, language, signOut, tr('Nastavení účtu', 'Account settings'))
  if (signedIn && privateProfile?.dialog === dialog) {
    drawPrivateProfile(privateProfile)
    refreshProfileControls(privateProfile)
  }
}

function discardPrivateProfile() {
  const state = privateProfile
  privateProfile = null
  state?.controller.abort()
}
function livePrivateProfile(state) {
  return state && state === privateProfile && state.userId === session?.user?.id &&
    state.dialog.open && state.dialog.isConnected
}
function drawPrivateProfile(state) {
  const region = state.dialog.querySelector('[data-account-profile]')
  if (region) region.innerHTML = renderProfile(state, safe, h)
}
function privateProfileStatus(state, message, error = false) {
  const status = state.dialog.querySelector('[data-profile-status]')
  if (status) {
    status.dataset.error = String(error)
    status.textContent = message
  }
}
function refreshProfileControls(state) {
  const form = state.dialog.querySelector('#private-profile-form')
  if (!form) return
  const avatar = state.dialog.querySelector('#profile-avatar-image')
  if (avatar) {
    if (state.avatar) {
      if (avatar.getAttribute('src') !== state.avatar) avatar.src = state.avatar
    } else avatar.removeAttribute('src')
    avatar.hidden = !state.avatar
  }
  const empty = state.dialog.querySelector('#profile-avatar-empty')
  if (empty) empty.hidden = Boolean(state.avatar)
  const remove = state.dialog.querySelector('[data-action="profile-remove-avatar"]')
  if (remove) remove.hidden = !state.avatar && !state.processing
  const size = [...state.bio].length
  const count = state.dialog.querySelector('[data-profile-count]')
  if (count) count.textContent = new Intl.NumberFormat(currentLocale).format(size) + ' / ' + PROFILE_BIO_LIMIT
  const submit = form.querySelector('button[type="submit"]')
  if (submit) {
    submit.textContent = state.busy ? tr('Ukládám…', 'Saving…') : tr('Uložit profil', 'Save profile')
    if (state.busy || state.processing || size > PROFILE_BIO_LIMIT) submit.setAttribute('aria-disabled', 'true')
    else submit.removeAttribute('aria-disabled')
  }
  const file = form.querySelector('#profile-avatar-file')
  if (file) file.disabled = state.busy
  if (remove) remove.disabled = state.busy
  const bio = form.elements.namedItem('bio')
  bio.readOnly = state.busy
  if (size > PROFILE_BIO_LIMIT) bio.setAttribute('aria-invalid', 'true')
  else bio.removeAttribute('aria-invalid')
  state.dialog.querySelectorAll('#profile-avatar-file, [data-action="profile-remove-avatar"], [data-action="close"], [data-action="sign-out"]').forEach((el) => {
    if (state.busy) el.setAttribute('aria-disabled', 'true')
    else el.removeAttribute('aria-disabled')
  })
}
function profileError(error, saving = false) {
  if (error?.code === 'PROFILE_SCHEMA_REQUIRED') return tr('Profil zatím není v databázi dostupný.', 'The profile is not available in the database yet.')
  return saving
    ? tr('Profil se nepodařilo uložit. Zkus to znovu.', "Couldn't save your profile. Try again.")
    : tr('Profil se nepodařilo načíst. Zkus to znovu.', "Couldn't load your profile. Try again.")
}
async function loadProfileEditor(state, retry = false) {
  if (!livePrivateProfile(state)) return
  state.mode = 'loading'
  drawPrivateProfile(state)
  if (retry) state.dialog.querySelector('#private-profile-title')?.focus({ preventScroll: true })
  try {
    const saved = await sync.loadPrivateProfile(state.userId, { signal: state.controller.signal })
    if (!livePrivateProfile(state)) return
    state.bio = normalizePrivateBio(saved.bio)
    state.avatar = normalizePrivateAvatar(saved.avatar)
    state.baseline = { bio: state.bio, avatar: state.avatar }
    const wasFocused = document.activeElement?.closest('[data-account-profile]')
    state.mode = 'ready'
    drawPrivateProfile(state)
    refreshProfileControls(state)
    if (retry && wasFocused) {
      state.dialog.querySelector('#private-profile-title')?.focus({ preventScroll: true })
    }
  } catch (error) {
    if (!livePrivateProfile(state)) return
    const wasFocused = document.activeElement?.closest('[data-account-profile]')
    state.mode = 'error'
    drawPrivateProfile(state)
    privateProfileStatus(state, profileError(error), true)
    if (wasFocused) state.dialog.querySelector('[data-action="profile-retry"]')?.focus({ preventScroll: true })
  }
}
async function selectProfileAvatar(input) {
  const state = privateProfile
  if (!livePrivateProfile(state) || state.mode !== 'ready' || state.busy || !input.files?.length) return
  const file = input.files[0]
  input.value = ''
  const ticket = ++state.fileVersion
  state.processing = true
  refreshProfileControls(state)
  privateProfileStatus(state, tr('Připravuju fotku…', 'Preparing your photo…'))
  try {
    const avatar = await prepareProfileAvatar(file)
    if (!livePrivateProfile(state) || ticket !== state.fileVersion) return
    state.avatar = normalizePrivateAvatar(avatar)
    privateProfileStatus(state, tr('Fotka je připravená. Změnu potvrdíš uložením.', 'Photo ready. Save to apply it.'))
  } catch {
    if (!livePrivateProfile(state) || ticket !== state.fileVersion) return
    privateProfileStatus(state, tr('Zkus fotku ve formátu JPG, PNG nebo WebP do 8 MB. HEIC nejdřív převeď na JPG.',
      'Try a JPG, PNG or WebP under 8 MB. Convert HEIC to JPG first.'), true)
  } finally {
    if (livePrivateProfile(state) && ticket === state.fileVersion) {
      state.processing = false
      refreshProfileControls(state)
    }
  }
}
async function persistPrivateProfile(form) {
  const state = privateProfile
  if (!livePrivateProfile(state) || state.mode !== 'ready' || state.busy || state.processing) return
  state.bio = form.elements.namedItem('bio').value
  let value
  try {
    if ([...state.bio].length > PROFILE_BIO_LIMIT) throw new RangeError()
    value = { bio: normalizePrivateBio(state.bio), avatar: normalizePrivateAvatar(state.avatar) }
  } catch {
    privateProfileStatus(state, tr('Zkontroluj bio. Může mít nejvýš 160 znaků.', 'Check your bio. It can be up to 160 characters.'), true)
    return
  }
  const patch = {}
  for (const field of ['bio', 'avatar']) {
    if (value[field] !== state.baseline[field]) patch[field] = value[field]
  }
  if (!Object.keys(patch).length) {
    privateProfileStatus(state, tr('Nemáš žádné změny k uložení.', 'No changes to save.'))
    return
  }
  state.busy = true
  refreshProfileControls(state)
  privateProfileStatus(state, tr('Ukládám profil…', 'Saving your profile…'))
  try {
    const saved = await sync.savePrivateProfile(state.userId, patch, { signal: state.controller.signal })
    if (!livePrivateProfile(state)) return
    state.bio = normalizePrivateBio(saved.bio)
    state.avatar = normalizePrivateAvatar(saved.avatar)
    state.baseline = { bio: state.bio, avatar: state.avatar }
    const activeBio = state.dialog.querySelector('#profile-bio')
    if (activeBio) activeBio.value = state.bio
    privateProfileStatus(state, tr('Profil je uložený.', 'Profile saved.'))
  } catch (error) {
    if (livePrivateProfile(state)) privateProfileStatus(state, profileError(error, true), true)
  } finally {
    if (livePrivateProfile(state)) {
      state.busy = false
      refreshProfileControls(state)
    }
  }
}

function accountFeedback(message, error = false) {
  const feedback = document.querySelector('#account[open] [data-account-message]')
  if (feedback) {
    feedback.dataset.error = String(error)
    feedback.textContent = message
  } else show(message, error)
}
function accountFocus(active) {
  if (active?.id === 'account-language') return '#account-language'
  if (active?.matches('input[name="email"]')) return 'input[name="email"]'
  if (active?.matches('#login-form button[type="submit"]')) return '#login-form button[type="submit"]'
  if (active?.dataset.action === 'sign-out') return '[data-action="sign-out"]'
  if (['account-title', 'private-profile-title', 'profile-bio', 'profile-avatar-file'].includes(active?.id)) return '#' + active.id
  if (active?.dataset.action === 'profile-remove-avatar') return '[data-action="profile-remove-avatar"]'
  if (active?.dataset.action === 'profile-retry') return '[data-action="profile-retry"]'
  if (active?.matches('#private-profile-form button[type="submit"]')) return '#private-profile-form button[type="submit"]'
  return '[data-action="close"]'
}
function applyLocale(locale, fromAccount = false) {
  if (locale === currentLocale) { deferredLocale = null; return }
  // An external profile refresh should not discard an unsaved editor form.
  if (document.querySelector('#editor[open]') || (livePrivateProfile(privateProfile) && !fromAccount)) { deferredLocale = locale; return }
  if (livePrivateProfile(privateProfile)) {
    const { dialog } = privateProfile
    const active = document.activeElement
    const focus = accountFocus(active)
    const selection = active?.id === 'profile-bio' ? [active.selectionStart, active.selectionEnd] : null
    const scroll = dialog.scrollTop
    deferredLocale = null
    setLocale(locale)
    drawAccount(dialog)
    const target = dialog.querySelector(focus)
    target?.focus({ preventScroll: true })
    if (selection && target?.id === 'profile-bio') target.setSelectionRange(...selection)
    dialog.scrollTop = scroll
    redrawAfterDialog = true
    return
  }
  deferredLocale = null
  const openAccount = document.querySelector('#account[open]')
  const email = openAccount?.querySelector('input[name="email"]')?.value ?? ''
  const active = document.activeElement
  const focus = openAccount ? accountFocus(active) : ''
  setLocale(locale)
  render()
  if (openAccount) {
    document.querySelector('[data-action="account"]')?.focus({ preventScroll: true })
    account({ email, focus })
  } else if (active && active !== document.body) {
    const next = active.id ? document.getElementById(active.id) : null
    ;(next || document.querySelector('.page-title'))?.focus({ preventScroll: true })
  }
}
async function changeLocale(select) {
  const locale = normalizeLocale(select.value)
  if (!locale || localeSave || loginBusy) {
    select.value = localeSave?.locale ?? currentLocale
    return
  }
  if (locale === currentLocale) return
  const userId = session?.user?.id
  if (!userId) {
    const saved = saveGuestLocale(locale)
    applyLocale(locale)
    if (!saved) accountFeedback(tr('Jazyk se změnil, ale v prohlížeči se neuložil.', 'The language changed, but this browser couldn’t save it.'), true)
    return
  }
  const ticket = { locale, userId, accountVersion: authVersion }
  ++localeVersion
  localeSave = ticket
  const active = () => localeSave === ticket && ticket.accountVersion === authVersion && session?.user?.id === userId
  select.setAttribute('aria-disabled', 'true')
  select.setAttribute('aria-busy', 'true')
  accountFeedback(tr('Ukládám jazyk účtu…', 'Saving account language…'))
  try {
    const profile = await sync.saveLocale(locale, userId)
    if (!active()) return
    if (profile?.id !== userId || normalizeLocale(profile.user_metadata?.anibest_locale) !== locale) throw new Error('Unconfirmed account language')
    session = { ...session, user: profile }
    localeSave = null
    applyLocale(locale, true)
    accountFeedback(tr('Jazyk účtu je uložený.', 'Account language saved.'))
  } catch {
    if (!active()) return
    localeSave = null
    const control = document.querySelector('#account-language')
    if (control) {
      control.value = currentLocale
      control.removeAttribute('aria-disabled')
      control.removeAttribute('aria-busy')
    }
    accountFeedback(tr('Jazyk účtu se nepodařilo uložit. Zkus to znovu.', 'We couldn’t save your account language. Try again.'), true)
  }
}

function rememberDiscoveryDecision(anime, action, savedEntry) {
  lastDiscoveryAction = { anime, action, savedEntry, previous: recentDecisions.slice() }
  recentDecisions.push({ anime, action })
  if (recentDecisions.length > 2) recentDecisions.shift()
  lastDiscoveryAction.after = recentDecisions.slice()
}

function uneditedDiscoveryEntry(current, expected) {
  return current?.anime_id === expected.anime_id && current.status === 'planned' &&
    current.rating == null && current.watched_episodes == null && current.note === '' &&
    JSON.stringify(current.anime ?? null) === JSON.stringify(expected.anime ?? null)
}

async function changeDiscoveryLibrary(entry, undo = false) {
  if (busy || loading || (session?.user && !remoteReady)) return false
  const userId = session?.user?.id
  const version = authVersion
  const current = userId ? entries : guestEntries()
  const existing = current.find((record) => record.anime_id === entry.anime_id)
  if (undo ? !uneditedDiscoveryEntry(existing, entry) : Boolean(existing)) return false
  setBusy(true)
  ++loadVersion
  try {
    let written = true
    if (userId) {
      written = undo ? await sync.undoDiscoverySave(userId, entry) : await sync.saveDiscovery(userId, entry)
    } else {
      localStorage.setItem(guestKey, JSON.stringify(updateEntries(undo ? null : entry, undo ? entry.anime_id : '', current)))
    }
    if (version !== authVersion || !written) return false
    entries = updateEntries(undo ? null : entry, undo ? entry.anime_id : '', current)
    return true
  } finally {
    if (version === authVersion) setBusy(false)
  }
}

async function undoDiscovery() {
  const last = lastDiscoveryAction
  if (!last || view !== 'discover' || busy || loading || (session?.user && !remoteReady)) return
  const version = authVersion
  const filters = discovery.filters
  if (last.action === 'save') {
    try {
      if (!(await changeDiscoveryLibrary(last.savedEntry, true))) {
        if (version !== authVersion) return
        if (lastDiscoveryAction === last) lastDiscoveryAction = null
        if (session?.user) await refresh()
        if (version === authVersion && view === 'discover') {
          catalogView()
          show(tr('Záznam už se změnil. Nic jsem neodebrala.', 'This entry has changed. Nothing was removed.'), true)
        }
        return
      }
    } catch {
      if (version === authVersion && view === 'discover') {
        show(tr('Vrácení se nepodařilo potvrdit. Zkontroluj seznam.', "Couldn't confirm the undo. Check your watchlist."), true)
      }
      return
    }
  } else {
    skipped.delete(last.anime.id)
  }
  if (version !== authVersion) return
  const inContext = lastDiscoveryAction === last
  if (inContext) lastDiscoveryAction = null
  const sameHistory = recentDecisions.length === last.after.length && recentDecisions.every((item, index) => item === last.after[index])
  if (sameHistory) {
    recentDecisions.splice(0, recentDecisions.length, ...last.previous)
  } else {
    const index = recentDecisions.findLastIndex((item) => item.anime.id === last.anime.id && item.action === last.action)
    if (index >= 0) recentDecisions.splice(index, 1)
  }
  if (view === 'discover') {
    const restore = inContext && discovery.filters === filters
    const active = document.activeElement
    if (restore) discovery.displayedId = last.anime.id
    const focus = restore && (active?.dataset.action === 'undo-discovery' || active === document.body) ? '#discover-title' : ''
    catalogView(focus)
    show(tr('Poslední tah byl vrácen.', 'Last swipe undone.'))
  } else if (document.querySelector('dialog[open]')) redrawAfterDialog = true
  else render()
}

async function discoveryAction(action, id) {
  const anime = available()[0]
  if (view !== 'discover' || !anime || anime.id !== id || busy || loading || (session?.user && !remoteReady)) return
  if (action === 'skip') {
    skipped.set(anime.id, anime)
    rememberDiscoveryDecision(anime, 'skip')
    discovery.displayedId = ''
    const hasNext = available().length > 0
    const focus = hasNext ? '[data-action="skip"]' : '[data-action="undo-discovery"]'
    if (!hasNext && discovery.status === 'ready' && discovery.hasMore) void loadDiscoveryPage('', focus)
    else catalogView(focus)
    return
  }
  const filters = discovery.filters
  const version = authVersion
  const entry = normalizeEntry({ anime_id: anime.id, anime: savedAnime(anime.id), status: 'planned', rating: null, note: '' })
  try {
    if (!(await changeDiscoveryLibrary(entry))) {
      if (version !== authVersion) return
      if (session?.user) await refresh()
      if (version === authVersion && view === 'discover') show(tr('Titul už byl v knihovně. Nic jsem nepřepsala.', 'The title was already in your watchlist. Nothing was overwritten.'))
      return
    }
    if (version !== authVersion) return
    if (discovery.filters === filters) rememberDiscoveryDecision(anime, 'save', entry)
    if (view === 'discover') {
      const currentCard = document.querySelector('.discover-card')
      const keepFocus = currentCard?.dataset.animeId === id && document.activeElement?.dataset.action === 'save-discovery'
      if (discovery.displayedId === id) discovery.displayedId = ''
      const hasNext = available().length > 0
      const focus = keepFocus ? (hasNext ? '[data-action="save-discovery"]' : '[data-action="undo-discovery"]') : ''
      if (!hasNext && discovery.status === 'ready' && discovery.hasMore) void loadDiscoveryPage('', focus)
      else catalogView(focus)
    } else if (document.querySelector('dialog[open]')) redrawAfterDialog = true
    else render()
    show(tr('Přidáno do seznamu Chci vidět.', 'Added to Plan to watch.'))
  } catch {
    if (version === authVersion) show(tr('Titul se nepodařilo přidat. Zkus to znovu.', "Couldn't add the title. Try again."), true)
  }
}
function wireSwipe() {
  const card = document.querySelector('.discover-card[data-anime-id]')
  if (!card) return
  let start
  card.addEventListener('pointerdown', (event) => {
    if (busy || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return
    start = {id:event.pointerId, animeId:card.dataset.animeId, x:event.clientX, y:event.clientY}
    card.setPointerCapture(event.pointerId)
  })
  card.addEventListener('pointermove', (event) => {
    if (start?.id !== event.pointerId || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const dx = event.clientX - start.x
    if (Math.abs(dx) > Math.abs(event.clientY - start.y)) card.style.transform = 'translateX(' + Math.max(-28, Math.min(28, dx / 3)) + 'px)'
  })
  const end = (event) => {
    if (!start || start.id !== event.pointerId) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    const animeId = start.animeId
    start = null
    card.style.transform = ''
    if (event.type === 'pointerup' && Math.abs(dx) >= 55 && Math.abs(dx) >= Math.abs(dy) * 1.3) void discoveryAction(dx > 0 ? 'save' : 'skip', animeId)
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) card.addEventListener(event,end)
}
app.addEventListener('error', (event) => {
  if (event.target.matches?.('img.catalog-poster')) event.target.hidden = true
}, true)
app.addEventListener('cancel', (event) => {
  if (event.target.id === 'account' && privateProfile?.busy) event.preventDefault()
}, true)
app.addEventListener('close', (event) => {
  const id = event.target.id
  if (id === 'account' && event.target.open) return
  if (id === 'account' && privateProfile?.dialog === event.target) {
    discardPrivateProfile()
    event.target.replaceChildren()
  }
  if (id === 'editor') stopEditorSearch(event.target)
  if (id === 'editor' || id === 'account') {
    if (deferredLocale) {
      redrawAfterDialog = false
      applyLocale(deferredLocale)
      if (id === 'account') document.querySelector('[data-action="account"]')?.focus({ preventScroll: true })
    }
  }
  if (redrawAfterDialog && !document.querySelector('dialog[open]')) { redrawAfterDialog = false; rerender(id === 'account' ? '[data-action="account"]' : '.page-title') }
}, true)
app.addEventListener('input', (event) => {
  if (event.target.matches('#private-profile-form textarea[name="bio"]') && livePrivateProfile(privateProfile)) {
    privateProfile.bio = event.target.value
    refreshProfileControls(privateProfile)
    return
  }
  if (event.target.id === 'title-search' && !editId) {
    search = event.target.value
    queueEditorSearch(event.target.closest('#editor'))
  }
})
app.addEventListener('change', (event) => {
  const select = event.target
  if (select.id === 'profile-avatar-file') { void selectProfileAvatar(select); return }
  if (select.id === 'account-language' && select.closest('#account')?.open) {
    void changeLocale(select)
    return
  }
  const field = select.dataset?.catalogFilter
  const recommendedSort = field === 'sort' && select.value === 'recommended' && select.closest('.discover-view')
  if (!recommendedSort && (!Object.hasOwn(catalogFilters, field) || !catalogFilters[field].includes(select.value))) return
  const focus = '[data-catalog-filter="' + field + '"]'
  const picker = select.closest('#editor')
  if (picker?.open && !editId && field !== 'sort') {
    const state = editorRequests.get(picker)
    if (state.filters[field] !== select.value) updatePickerFilters(picker, { ...state.filters, [field]: select.value }, focus)
  } else if (view === 'discover' && select.closest('.discover-view') && discovery.filters[field] !== select.value) {
    resetDiscoveryPage({ ...discovery.filters, [field]: select.value }, focus)
  }
})
app.addEventListener('click', async (event) => {
  if (privateProfile?.busy && event.target.closest('.profile-file')) { event.preventDefault(); return }
  const btn = event.target.closest('button[data-action]')
  if (!btn) return
  const { action,id } = btn.dataset
  if (action === 'account') {
    if (loading) { show(tr('Načítám knihovnu…', 'Loading your library…')); return }
    return account()
  }
  if (action === 'close') {
    const dialog = btn.closest('dialog')
    if (dialog?.id === 'account' && privateProfile?.busy) return
    return dialog?.close()
  }
  if (action === 'profile-retry' && privateProfile?.mode === 'error') return loadProfileEditor(privateProfile, true)
  if (action === 'profile-remove-avatar' && livePrivateProfile(privateProfile) && !privateProfile.busy) {
    ++privateProfile.fileVersion
    privateProfile.processing = false
    privateProfile.avatar = null
    refreshProfileControls(privateProfile)
    privateProfile.dialog.querySelector('#profile-avatar-file')?.focus({ preventScroll: true })
    return privateProfileStatus(privateProfile, tr('Fotka se odebere po uložení.', 'The photo will be removed when you save.'))
  }
  if (action === 'refresh') return refresh(true)
  if (action === 'increment-progress') return incrementProgress(id)
  if (action === 'filter') { filter = id; return rerender('[data-action="filter"][aria-pressed=true]') }
  if (action === 'add' || action === 'edit') {
    if (loading || busy || (session?.user && !remoteReady)) {
      show(tr('Nejdřív načti svoji knihovnu.', 'Load your library first.'), true)
      return
    }
    return editor(id)
  }
  if (action === 'pick' && byId(id)) {
    stopEditorSearch(btn.closest('#editor'))
    editId = id
    renderEntryFields()
    document.querySelector('#editor-selected-title')?.focus()
    return
  }
  if (action === 'change-title' || action === 'clear-title-search') {
    const dialog = btn.closest('#editor')
    if (!dialog || busy) return
    if (action === 'change-title') {
      const fields = new FormData(dialog.querySelector('#entry-form'))
      const progressInput = dialog.querySelector('[name=watched_episodes]')
      const watched = fields.get('watched_episodes')
      const baseline = progressInput?.dataset.initialProgress
      editorDrafts.get(dialog).set(editId, { status: fields.get('status'), rating: fields.get('rating'), note: fields.get('note'),
        ...(baseline !== undefined && watched !== baseline ? { watched_episodes: watched, progressBaseline: baseline } : {}) })
    }
    editId = ''
    const input = dialog.querySelector('#title-search')
    if (action === 'clear-title-search') { search = ''; input.value = '' }
    renderEntryFields()
    if (action === 'clear-title-search' || editorRequests.get(dialog).status === 'loading') queueEditorSearch(dialog)
    input.focus()
    return
  }
  if (action === 'retry-search') { const dialog = btn.closest('#editor'); dialog.querySelector('#title-search').focus(); return queueEditorSearch(dialog, true) }
  if (action === 'discover-genre') {
    if (view === 'discover' && btn.closest('[data-discover-genre-list]') && catalogFilters.genre.includes(id) && discovery.filters.genre !== id) {
      resetDiscoveryPage({ ...discovery.filters, genre: id }, genreButton(id))
    }
    return
  }
  if (action === 'reset-catalog-filters') {
    const focus = '[data-catalog-filter="genre"]'
    const picker = btn.closest('#editor')
    if (picker?.open && !editId && hasCatalogFilters(editorRequests.get(picker).filters)) updatePickerFilters(picker, { ...defaultCatalogFilters }, focus)
    else if (view === 'discover' && btn.closest('.discover-view') &&
      (discovery.filters.age !== defaultDiscoveryFilters.age || discovery.filters.sort !== defaultDiscoveryFilters.sort)) {
      resetDiscoveryPage({ ...defaultDiscoveryFilters, genre: discovery.filters.genre }, '[data-catalog-filter="age"]')
    }
    return
  }
  if (action === 'catalog-next' || action === 'catalog-retry') return loadDiscoveryPage(action)
  if (action === 'undo-discovery') return undoDiscovery()
  if (action === 'reset-skipped') {
    lastDiscoveryAction = null
    skipped.clear()
    recentDecisions.length = 0
    return catalogView('[data-action="skip"]')
  }
  if (action === 'skip' || action === 'save-discovery') return discoveryAction(action === 'skip' ? 'skip' : 'save', id)
  if (action === 'remove' && !busy && confirm(tr('Odebrat anime i tvoji poznámku z knihovny?', 'Remove this anime and your note from your library?'))) {
    if (await mutate(null,editId)) { rerender('.page-title'); show(tr('Anime je odebrané.', 'Anime removed.')) }
  }
  if (action === 'sign-out') {
    if (privateProfile?.busy || localeSave) return
    btn.disabled = true
    try { await sync.signOut(); setSession(null) } catch {
      const box = document.querySelector('[data-account-message]')
      if (box) box.textContent = tr('Odhlášení se nepodařilo.', 'We couldn’t sign you out.')
      btn.disabled = false
    }
  }
})
app.addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = event.target
  if (form.id === 'private-profile-form') return persistPrivateProfile(form)
  if (form.id === 'entry-form' && editId) {
    const data = new FormData(form)
    const note = data.get('note')
    const progressInput = form.elements.namedItem('watched_episodes')
    const progressValue = data.get('watched_episodes')
    let writeProgress = Boolean(progressInput && progressValue !== progressInput.dataset.initialProgress)
    let watched_episodes = null
    if (writeProgress) {
      try {
        watched_episodes = normalizeWatchedEpisodes(progressValue)
        writeProgress = watched_episodes !== normalizeWatchedEpisodes(progressInput.dataset.initialProgress)
        if (writeProgress && watched_episodes !== null && watched_episodes > Number(progressInput.max)) throw new RangeError()
      } catch {
        form.querySelector('[data-edit-message]').textContent = tr('Zadej platný počet zhlédnutých dílů.', 'Enter a valid number of watched episodes.')
        return
      }
    }
    let entry
    try { entry = normalizeEntry({anime_id:editId,anime:savedAnime(editId),status:data.get('status'),rating:data.get('rating'),note,...(writeProgress ? { watched_episodes } : {})}) }
    catch (error) {
      const noteTooLong = typeof note === 'string' && note.trim().length > 1000
      const message = noteTooLong ? tr('Poznámka může mít nejvýše 1 000 znaků.', 'Your note can be at most 1,000 characters.') :
        error instanceof RangeError ? tr('Hodnocení musí být celé číslo od 1 do 10.', 'Enter a whole-number rating from 1 to 10.') :
        tr('Zkontroluj název, stav a poznámku.', 'Check the title, status, and note.')
      form.querySelector('[data-edit-message]').textContent = message
      return
    }
    if (await mutate(entry, undefined, writeProgress)) { filter = 'all'; rerender('.page-title'); show(tr('Záznam je uložený.', 'Entry saved.')) }
  }
  if (form.id === 'login-form' && !loginBusy) {
    const button = form.querySelector('button')
    const box = document.querySelector('[data-account-message]')
    const destination = new URL(location.href)
    destination.search = ''
    destination.hash = ''
    loginBusy = true
    button.setAttribute('aria-disabled','true')
    box.textContent = tr('Odesílám přihlašovací odkaz…', 'Sending your sign-in link…')
    try {
      await sync.sendLink(new FormData(form).get('email').trim(), destination.href)
      box.textContent = tr('Pokud odkaz dorazí, otevři ho ve stejném prohlížeči.', 'If the link arrives, open it in this browser.')
    } catch { box.textContent = tr('Odkaz se nepodařilo odeslat. Zkus to znovu za chvíli.', 'We couldn’t send the link. Try again in a moment.') }
    finally { loginBusy = false; button.removeAttribute('aria-disabled') }
  }
})
function route() {
  view = location.hash === '#discover' ? 'discover' : 'library'
}
document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault()
  const target = document.querySelector('#obsah')
  target?.focus({ preventScroll: true })
  target?.scrollIntoView()
})
window.addEventListener('storage', (event) => {
  if ((event.key === guestKey || event.key === null) && !session?.user) {
    entries = guestEntries()
    if (!document.querySelector('dialog[open]')) render()
    else redrawAfterDialog = true
  }
})
window.addEventListener('hashchange', () => {
  const next = location.hash === '#discover' ? 'discover' : 'library'
  if (next !== view) {
    if (next !== 'discover') cancelDiscoveryRequest()
    route(); rerender('.page-title')
  }
})
route()
setLocale(readGuestLocale())
render()
if (sync.configured) {
  let authRevision = 0
  sync.onChange((next, event) => {
    ++authRevision
    setSession(next, event)
  })
  const initial = authRevision
  sync.session().then((next) => { if (initial === authRevision) setSession(next) })
    .catch(() => show(tr('Přihlášení není dostupné.', 'Sign-in is unavailable.'), true))
  window.addEventListener('focus', () => {
    void refreshAccountLocale()
    if (!document.querySelector('dialog[open]')) void refresh()
  })
}
