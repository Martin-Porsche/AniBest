import './styles.css'
import './editor.css'
import './catalog-posters.css'
import { renderLibrary } from './library-view.js'
import { continueRecords, readProgressRecency, recordProgressRecency } from './library-state.js'
import { describeDiscoveryAction, renderDiscover } from './discover-view.js'
import { createDiscoveryCameo } from './discovery-cameo.js'
import cameoPortrait from './assets/charlie-kirk.jpg'
import brandMark from './anibest-mark.svg?no-inline'
import { catalog, statuses, statusLabel, filterDiscovery, normalizeCatalogAnime, normalizeEntry, normalizeWatchedEpisodes, episodeProgressLimit } from './domain.js'
import { catalogFilters, searchAnime, discoverAnime } from './catalog-api.js'
import { renderCatalogFilters } from './catalog-filters.js'
import { runEditorSearch } from './editor-search.js'
import { sync } from './sync.js'
import { planEntryEdit, rowToken, sameInstance, storedEntry } from './watchlist-edit.js'
import { makeGuestLibrary } from './guest-library.js'
import { renderProfile } from './profile-view.js'
import { PROFILE_BIO_LIMIT, normalizePrivateBio, normalizePrivateAvatar, prepareProfileAvatar } from './profile-data.js'
import { recommendationDeck } from './recommendations.js'
import { loadRecommendationPool } from './discovery-pool.js'
import { createDiscoverPageCache } from './discover-cache.js'
import { filterSeriesOrder } from './series-order.js'
import { tr, currentLocale, setLocale, readGuestLocale, saveGuestLocale, normalizeLocale, localizeGenre, episodeProgressLabel } from './i18n.js'

const app = document.querySelector('#app')
const legacyGuestKey = 'anibest:demo:v1'
const guestChangeKey = 'anibest:demo:v2:changed'
const tabs = { library: ['Moje anime', 'My anime'], discover: ['Objevovat', 'Discover'] }
const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const show = (msg, error = false) => {
  const box = document.querySelector('#feedback')
  if (box) {
    box.dataset.error = String(error)
    box.textContent = msg
  }
}
function legacyGuestEntries() {
  const data = JSON.parse(localStorage.getItem(legacyGuestKey) || '[]')
  if (!Array.isArray(data)) throw new TypeError('Invalid legacy guest library')
  return data.flatMap(entry => {
    try { return [storedEntry(entry)] } catch { return [] }
  })
}

let guestChannel = null
try { guestChannel = new BroadcastChannel(guestChangeKey) } catch {}
const guestLibrary = makeGuestLibrary({
  openDatabase: (name, version) => indexedDB.open(name, version),
  legacyEntries: legacyGuestEntries,
  onChange: () => {
    if (guestChannel) guestChannel.postMessage('changed')
    else localStorage.setItem(guestChangeKey, String(Date.now()) + ':' + Math.random())
  },
})
let guestLoadVersion = 0
let guestRefreshQueued = false
let guestReady = false
let entries = []
let session = null
let view = 'library'
let filter = 'all'
let libraryQuery = ''
let continuingIds = []
let libraryEditorScroll = 0
let editId = ''
let search = ''
const skipped = new Map()
const uncertainProgress = new Map()
const recentDecisions = []
let lastDiscoveryAction = null
let loading = true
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
const discoveryCameo = createDiscoveryCameo()
const discovery = {
  seed: newDiscoverySeed(), pool: undefined,
  related: new Map(), seriesMetadata: new Map(), preview: null, revoked: new Set(),
  status: 'idle', items: [], page: 0, hasMore: true, controller: null, pendingAction: '',
  filters: { ...defaultDiscoveryFilters }, filtersOpen: false, displayedId: '', genreScroll: 0,
}
const discoveryFirstPages = createDiscoverPageCache({
  onHardRevocations: applyHardDiscoveryRevocations,
  fetchFirst: (filters, { signal, onPreview }) => filters.sort === 'recommended'
    ? loadRecommendationPool(undefined, { signal, filters, onPreview })
    : discoverAnime(1, { signal, filters, onPreview }),
})
let discoveryWarmHint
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
function isDiscoveryRevoked(id) {
  return discovery.revoked.has(id) || discoveryFirstPages.isInvalidated(id)
}
const allowedDiscoveryRow = item => !isDiscoveryRevoked(item?.id)
function currentDiscoveryDeck() {
  const publicRows = discovery.preview
  const eligible = filterSeriesOrder(
    (publicRows?.items ?? discovery.items).filter(allowedDiscoveryRow), entries, skipped.keys(),
    (publicRows?.related ?? [...discovery.related.values()]).filter(allowedDiscoveryRow),
    (publicRows?.seriesMetadata ?? [...discovery.seriesMetadata.values()]).filter(allowedDiscoveryRow),
  ).filter(allowedDiscoveryRow)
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
function renderedDiscoveryId() {
  const card = document.querySelector('.discover-view .discover-card')
  return card?.hasAttribute('data-discovery-cameo') ? discoveryCameo.activeId : card?.dataset.animeId
}
function discover() {
  const { items, useDemo, personalized } = currentDiscoveryDeck()
  const ready = !loading && (!session?.user || remoteReady)
  const id = ready ? items[0]?.id : undefined
  if (ready) discovery.displayedId = id ?? ''
  const cameoArtwork = !useDemo && discoveryCameo.observe(id) ? cameoPortrait : ''
  return renderDiscover({ available: items, cameoArtwork, loading, remoteReady, isSignedIn: Boolean(session?.user), skippedCount: skipped.size,
    catalogStatus: discovery.status, useDemo, loadingNext: discovery.page > 0, lastAction: lastDiscoveryAction, hasMore: discovery.hasMore, pendingAction: discovery.pendingAction, filters: discovery.filters, filtersOpen: discovery.filtersOpen, personalized, poster, safe, h })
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
    const cameoContinue = nextView?.querySelector('[data-action="dismiss-discovery-cameo"]')
    ;(nextView?.querySelector(target || '.page-title') || nextTitle || cameoContinue || nextView?.querySelector('.page-title'))?.focus({ preventScroll: true })
  }
}
function cancelDiscoveryRequest() {
  if (!discovery.controller) return
  discovery.controller.abort()
  discovery.controller = null
  discovery.pendingAction = ''
  discovery.preview = null
  discovery.status = discovery.page ? 'ready' : 'idle'
}
// A retained request can disprove a title already copied into a different active theme.
function applyHardDiscoveryRevocations(ids) {
  const shown = view === 'discover' ? renderedDiscoveryId() : null
  for (const id of ids) {
    discovery.revoked.add(id)
    discovery.related.delete(id)
    discovery.seriesMetadata.delete(id)
  }
  discovery.items = discovery.items.filter(allowedDiscoveryRow)
  if (discovery.preview) {
    for (const field of ['items', 'related', 'seriesMetadata']) {
      discovery.preview[field] = discovery.preview[field].filter(allowedDiscoveryRow)
    }
  }
  if (shown && shown !== available()[0]?.id) catalogView()
}
function recordDiscoveryRevocations(result) {
  const hard = Array.isArray(result.hardRevokedIds) ? result.hardRevokedIds : []
  if (hard.length) discoveryFirstPages.invalidateTitles(hard)
  const current = Array.isArray(result.revokedIds) ? result.revokedIds : []
  for (const id of [...current, ...hard]) {
    if (typeof id === 'string' && /^kitsu-[1-9][0-9]{0,15}$/.test(id)) discovery.revoked.add(id)
  }
}
function acceptDiscoveryPreview(snapshot) {
  recordDiscoveryRevocations(snapshot)
  const safeRows = list => (Array.isArray(list) ? list : []).flatMap(item => {
    try {
      const anime = normalizeCatalogAnime(item)
      return anime && allowedDiscoveryRow(anime) ? [{ ...item, ...anime }] : []
    } catch { return [] }
  })
  discovery.preview = {
    items: safeRows(snapshot.items), related: safeRows(snapshot.related),
    seriesMetadata: Array.isArray(snapshot.seriesMetadata)
      ? snapshot.seriesMetadata.filter(allowedDiscoveryRow) : [],
  }
}
function acceptDiscoveryPage(result, page, recommended) {
  discovery.preview = null
  recordDiscoveryRevocations(result)
  const allowed = allowedDiscoveryRow
  const combined = new Map(discovery.items.filter(allowed).map(anime => [anime.id, anime]))
  for (const id of discovery.revoked) {
    discovery.related.delete(id)
    discovery.seriesMetadata.delete(id)
  }
  for (const anime of rememberDiscoverySeries(result.items.filter(allowed))) combined.set(anime.id, mergeSeriesRecord(combined.get(anime.id), anime))
  for (const anime of rememberDiscoverySeries((result.related ?? []).filter(allowed))) {
    discovery.related.set(anime.id, mergeSeriesRecord(discovery.related.get(anime.id), anime))
  }
  for (const meta of result.seriesMetadata ?? []) {
    if (!allowed(meta) || typeof meta?.id !== 'string' || !/^kitsu-[1-9][0-9]{0,15}$/.test(meta.id)) continue
    discovery.seriesMetadata.set(meta.id, mergeSeriesRecord(discovery.seriesMetadata.get(meta.id), meta))
  }
  discovery.items = [...combined.values()]
  if (recommended) discovery.pool = result.state
  discovery.page = page
  discovery.hasMore = Boolean(result.hasMore)
  discovery.status = 'ready'
}
function announceDiscoveryPage() {
  if (lastDiscoveryAction) return
  catalogFeedback(discovery.status === 'error' ? tr('Kitsu není dostupné.', 'Kitsu is unavailable.') :
    available().length ? tr('Tituly z Kitsu jsou načtené.', 'Kitsu titles are loaded.') :
    discovery.hasMore ? tr('Tato várka nemá vhodné tituly.', 'There are no eligible titles on this page.') : tr('V nabídce už další anime není.', 'There are no more anime to show.'))
}
function needsDeferredRecent(result, page) {
  return page === 1 && result.deferredRecent === true && discovery.hasMore && !available().length
}
async function loadDiscoveryPage(trigger = '', focus = '', { recentOnly = false } = {}) {
  if (view !== 'discover' || discovery.controller || loading || (session?.user && !remoteReady)) return
  if (!discovery.hasMore && discovery.status !== 'idle' && discovery.status !== 'error') return
  const filters = { ...discovery.filters }
  const recommended = recommendDiscovery()
  const page = discovery.page + 1
  const useCache = trigger !== 'catalog-retry'
  const firstPage = page === 1
  const cached = firstPage && useCache ? discoveryFirstPages.read(filters) : undefined
  if (cached) {
    acceptDiscoveryPage(cached, page, recommended)
    if (needsDeferredRecent(cached, page)) {
      // The user may already have saved or skipped every cached candidate.
      void loadDiscoveryPage('', focus, { recentOnly: true })
      return
    }
    catalogView(focus)
    announceDiscoveryPage()
    return
  }
  const controller = new AbortController()
  discovery.controller = controller
  discovery.pendingAction = trigger
  discovery.status = 'loading'
  catalogView(focus)
  if (!lastDiscoveryAction) catalogFeedback(tr('Načítám tituly z Kitsu.', 'Loading titles from Kitsu.'))
  let recoverDeferred = false
  let continueAfterPreview = false
  let announcedPreview = ''
  const active = () => discovery.controller === controller && !controller.signal.aborted && view === 'discover'
  function onPreview(snapshot) {
    if (!active()) return
    const previouslyShown = renderedDiscoveryId()
    acceptDiscoveryPreview(snapshot)
    const next = available()[0]?.id
    if (previouslyShown === next) return
    if (previouslyShown) discovery.displayedId = ''
    catalogView()
    if (!lastDiscoveryAction && next) {
      announcedPreview = next
      catalogFeedback(discoveryCameo.activeId === next ? tr('Bonusová karta.', 'Bonus card.') :
        tr('Titul je připravený.', 'An anime is ready.'))
    }
  }
  try {
    const options = { signal: controller.signal, filters, ...(recentOnly ? { recentOnly: true } : {}) }
    const result = firstPage ? await discoveryFirstPages.load(filters, { signal: controller.signal, useCache, onPreview })
      : recommended ? await loadRecommendationPool(discovery.pool, options) : await discoverAnime(page, options)
    if (!active()) return
    const actedDuringPreview = Boolean(discovery.preview && lastDiscoveryAction)
    acceptDiscoveryPage(result, page, recommended)
    recoverDeferred = needsDeferredRecent(result, page)
    continueAfterPreview = firstPage && actedDuringPreview && discovery.hasMore && !available().length
  } catch {
    if (!active()) return
    discovery.preview = null
    discovery.status = 'error'
  } finally {
    if (discovery.controller === controller) {
      discovery.controller = null
      discovery.pendingAction = ''
      if (recoverDeferred) {
        // Only the first deferred batch can continue automatically, using the retained cursor.
        void loadDiscoveryPage('', '', { recentOnly: true })
      } else if (continueAfterPreview) {
        void loadDiscoveryPage('')
      } else {
        const currentCard = renderedDiscoveryId()
        const keepsCard = discovery.status === 'ready' && currentCard && available()[0]?.id === currentCard
        if (!keepsCard) catalogView()
        if (!keepsCard || announcedPreview !== currentCard) announceDiscoveryPage()
      }
    }
  }
}
function cancelDiscoveryWarmHint() {
  clearTimeout(discoveryWarmHint?.timer)
  discoveryWarmHint = null
}
function cancelDiscoveryWarm(keep) {
  cancelDiscoveryWarmHint()
  discoveryFirstPages.cancelPrefetch(keep)
}
function hintDiscoveryGenre(button) {
  if (!button || view !== 'discover' || loading || busy || discovery.status !== 'ready' ||
      (session?.user && !remoteReady) || navigator.onLine === false || document.hidden) return
  const genre = button.dataset.id
  if (!catalogFilters.genre.includes(genre) || genre === discovery.filters.genre) return
  const connection = navigator.connection
  if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? '')) return
  const selected = discovery.filters
  if (discoveryWarmHint?.button === button) return
  cancelDiscoveryWarmHint()
  const timer = setTimeout(() => {
    discoveryWarmHint = null
    if (!button.isConnected || view !== 'discover' || busy || loading || discovery.status !== 'ready' ||
        selected !== discovery.filters || document.hidden || (session?.user && !remoteReady)) return
    discoveryFirstPages.prefetch({ ...selected, genre })
  }, 160)
  discoveryWarmHint = { timer, button }
}
function resetDiscoveryDeck() {
  discovery.items = []
  discovery.related.clear()
  discovery.seriesMetadata.clear()
  discovery.preview = null
  discovery.revoked.clear()
  discovery.pool = undefined
  discovery.page = 0
  discovery.hasMore = true
  discovery.status = 'idle'
  discovery.displayedId = ''
}
function resetDiscoveryPage(filters, focus) {
  lastDiscoveryAction = null
  catalogFeedback('')
  show('')
  cancelDiscoveryWarm(filters)
  if (discovery.page === 0 && discovery.preview && discovery.filters.age === filters.age && discovery.filters.sort === filters.sort) {
    discoveryFirstPages.retainPreviewed(discovery.filters)
  }
  cancelDiscoveryRequest()
  discovery.filters = filters
  resetDiscoveryDeck()
  if (loading || (session?.user && !remoteReady)) catalogView(focus)
  else void loadDiscoveryPage('', focus)
}
function h(template, ...values) {
  return template.replace(/\$(\d+)/g, (_, position) => String(values[Number(position)] ?? ''))
}
const libraryStorage = () => { try { return globalThis.localStorage } catch { return null } }
function library() {
  if (!loading && (!session?.user || remoteReady)) {
    const records = entries.flatMap(entry => {
      const anime = byId(entry.anime_id, entry.anime)
      return anime ? [{ entry, anime }] : []
    })
    continuingIds = continueRecords(records, readProgressRecency(libraryStorage(), session?.user?.id), continuingIds)
      .map(({ anime }) => anime.id)
  }
  return renderLibrary({ entries, filter, query: libraryQuery, continuingIds, loading, remoteReady,
    isSignedIn: Boolean(session?.user), byId, cover, safe, h })
}
function updateLibraryResults({ syncCounts = false } = {}) {
  const results = document.querySelector('#library-results')
  if (!results || view !== 'library') return false
  const template = document.createElement('template')
  template.innerHTML = library()
  const next = template.content.querySelector('#library-results')
  if (!next) return false
  results.replaceWith(next)
  for (const button of document.querySelectorAll('.library-filters [data-action="filter"]')) {
    button.setAttribute('aria-pressed', String(button.dataset.id === filter))
    if (syncCounts) {
      const currentCount = button.querySelector('.library-filter-count')
      const nextCount = template.content.querySelector('.library-filters ' + libraryActionSelector('filter', button.dataset.id) + ' .library-filter-count')
      if (currentCount && nextCount) currentCount.textContent = nextCount.textContent
    }
  }
  if (busy || uncertainProgress.size) setBusy(busy)
  return true
}
function announceLibraryResults() {
  const status = document.querySelector('#library-results-feedback')
  if (!status) return
  const count = document.querySelectorAll('#library-results [data-library-entry]').length
  const message = count
    ? h(tr('Zobrazené tituly: $0.', count === 1 ? '$0 title shown.' : '$0 titles shown.'), new Intl.NumberFormat(currentLocale).format(count))
    : tr('V tomto výběru nejsou žádné tituly.', 'No titles match this view.')
  if (status.textContent !== message) status.textContent = message
}
function updateLibraryQuery(query) {
  const next = String(query ?? '')
  if (next === libraryQuery) return
  libraryQuery = next
  if (updateLibraryResults()) announceLibraryResults()
}
function libraryActionSelector(action, id) {
  return '[data-action="' + CSS.escape(action) + '"]' + (id == null ? '' : '[data-id="' + CSS.escape(id) + '"]')
}
function libraryPosition(active = document.activeElement) {
  const selector = active?.id ? '#' + CSS.escape(active.id)
    : active?.dataset.action ? libraryActionSelector(active.dataset.action, active.dataset.id)
      : ['#library-first-add input', '#library-first-add button', '.brand', '.main-nav [aria-current="page"]']
        .find(known => active?.matches(known))
  const selection = typeof active?.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null
  return { selector, selection, scroll: window.scrollY }
}
function keepLibraryFocusVisible(target) {
  if (!target) return
  const box = target.getBoundingClientRect()
  const nav = document.querySelector('.main-nav')
  const bottom = nav && getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : window.innerHeight
  if (box.top < 0 || box.bottom > bottom) target.scrollIntoView({ block: 'center', inline: 'nearest' })
}
function restoreLibraryPosition(position, fallback = '#library-search') {
  if (!position || view !== 'library') return
  const target = (position.selector && document.querySelector(position.selector)) || document.querySelector(fallback) || document.querySelector('.page-title')
  target?.focus({ preventScroll: true })
  if (position.selection && typeof target?.selectionStart === 'number') target.setSelectionRange(...position.selection)
  window.scrollTo(0, position.scroll)
  keepLibraryFocusVisible(target)
}
function updateLibraryViews() {
  if (document.querySelector('dialog[open]')) { redrawAfterDialog = true; return }
  if (view === 'library') {
    const position = libraryPosition()
    const active = document.activeElement
    if (!updateLibraryResults({ syncCounts: true })) render()
    // Search/account controls outside the refreshed results keep the same DOM node and native caret.
    if (position.selector && (active !== document.activeElement || !active?.isConnected)) restoreLibraryPosition(position)
  } else {
    const shown = renderedDiscoveryId()
    if (discovery.status === 'idle') render()
    else if (!shown || shown !== available()[0]?.id) catalogView()
  }
}
function libraryFeedbackAction(message, label, action, id, { error = false, focus = true } = {}) {
  document.querySelector('.library-show-saved')?.remove()
  show(message, error)
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'button button-secondary library-show-saved'
  button.dataset.action = action
  button.dataset.id = id
  button.textContent = label
  document.querySelector('#feedback')?.after(button)
  if (focus) button.focus()
}
function activateLibraryFilter(id, { clearSearch = false } = {}) {
  const searchInput = document.querySelector('#library-search')
  const changed = filter !== id || Boolean(clearSearch && libraryQuery)
  filter = id
  if (clearSearch && searchInput) { searchInput.value = ''; libraryQuery = '' }
  const focus = libraryActionSelector('filter', id)
  document.querySelector('.library-show-saved')?.remove()
  show('')
  if (updateLibraryResults()) {
    document.querySelector('.library-filters ' + focus)?.focus({ preventScroll: true })
    if (changed) announceLibraryResults()
  } else rerender('.library-filters ' + focus)
}
function returnToLibrary(entry, scroll, { added = false } = {}) {
  const title = byId(entry.anime_id, entry.anime)?.title ?? ''
  const dialog = document.querySelector('#editor[open]')
  if (dialog) {
    // Release native modal focus before replacing its DOM (required in WebKit).
    dialog.close()
    redrawAfterDialog = false // This render already includes any deferred update.
  }
  render()
  if (view !== 'library') return
  const edit = document.querySelector(libraryActionSelector('edit', entry.anime_id))
  if (edit) {
    edit.focus({ preventScroll: true })
    window.scrollTo(0, scroll)
    keepLibraryFocusVisible(edit)
    catalogFeedback(tr('Záznam je uložený.', 'Entry saved.'))
    return
  }
  if (filter !== 'all' && entry.status !== filter) {
    const label = statusLabel(entry.status)
    libraryFeedbackAction(h(tr('„$0“ je teď v seznamu $1.', '“$0” is now in $1.'), title, label),
      h(tr('Otevřít $0', 'Open $0'), label), 'show-library-status', entry.status)
    return
  }
  if (libraryQuery.trim()) {
    libraryFeedbackAction(h(tr('„$0“ je uložené, ale nezobrazuje se při tomto hledání.', '“$0” is saved but hidden by this search.'), title),
      tr('Ukázat uložený titul', 'Show saved title'), 'show-library-entry', entry.anime_id)
    return
  }
  const fallback = document.querySelector(added ? '.page-title' : '#library-search') ?? document.querySelector('.page-title')
  fallback?.focus({ preventScroll: true })
  window.scrollTo(0, scroll)
  catalogFeedback(tr('Záznam je uložený.', 'Entry saved.'))
}
function headerLanguage() {
  const selected = localeSave?.locale ?? currentLocale
  return h('<select id="app-language" class="header-language" aria-label="$0" aria-describedby="app-language-help"$1><option value="en" lang="en"$2>English</option><option value="cs" lang="cs"$3>Čeština</option></select><span id="app-language-help" class="catalog-sr-only">$4</span>',
    tr('Jazyk aplikace', 'App language'), localeSave ? ' aria-disabled="true" aria-busy="true"' : '',
    selected === 'en' ? ' selected' : '', selected === 'cs' ? ' selected' : '',
    session?.user?.id ? tr('Jazyk se ukládá k účtu.', 'Saved to your account.') : tr('Jazyk se ukládá v tomto prohlížeči.', 'Saved in this browser.'))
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
  app.innerHTML = h('<div class="app-shell"><header class="site-header"><a href="#library" class="brand"><img class="brand-mark" src="$3" alt="" width="34" height="34">AniBest</a><nav class="main-nav" aria-label="$4">$0</nav><div class="top-actions"><button class="button button-ghost" data-action="account">$1</button>$7</div><p class="header-language-feedback" role="status" aria-atomic="true"></p></header><main id="obsah" class="workspace" tabindex="-1">$5$2$6</main><span class="catalog-sr-only" id="catalog-feedback" role="status" aria-atomic="true"></span></div><dialog class="dialog" id="editor" aria-labelledby="editor-title"></dialog><dialog class="dialog" id="account" aria-labelledby="account-title"></dialog>',
    Object.entries(tabs).map(([id,label]) => h('<a href="#$0" class="nav-link"$1>$2</a>', id, id === view ? ' aria-current="page"' : '', tr(...label))).join(''),
    session?.user ? tr('Účet', 'Account') : sync.configured ? tr('Přihlásit se', 'Sign in') : tr('Místní demo', 'Local demo'),
    view === 'library' ? library() : discover(), brandMark, tr('Hlavní navigace', 'Main navigation'), view === 'library' ? feedback : '', view === 'discover' ? feedback : '', headerLanguage())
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
  if (!next && guestRefreshQueued && !session?.user) {
    guestRefreshQueued = false
    queueMicrotask(() => void refreshGuestLibrary())
  }
  document.querySelectorAll('[data-action="increment-progress"],[data-action="complete-progress"],[data-action="save-discovery"],[data-action="skip"],[data-action="dismiss-discovery-cameo"],[data-action="undo-discovery"],[data-action="remove"],[data-action="change-title"],#entry-form button[type=submit]').forEach((btn) => { if (next || (btn.dataset.action === 'increment-progress' && uncertainProgress.get(btn.dataset.id)?.blocked)) btn.setAttribute('aria-disabled','true'); else btn.removeAttribute('aria-disabled') })
}
function updateEntries(entry, deleteId, from = entries) {
  const id = deleteId || entry.anime_id
  if (!entry) return from.filter(item => item.anime_id !== id)
  if (from.some(item => item.anime_id === id)) return from.map(item => item.anime_id === id ? entry : item)
  return [entry, ...from]
}
function mutateGuest(operation, accountVersion = authVersion) {
  ++guestLoadVersion
  return guestLibrary.mutate(() => accountVersion === authVersion && !session?.user, operation)
}
async function refreshGuestLibrary() {
  if (session?.user) return
  if (busy) { guestRefreshQueued = true; return }
  const ticket = ++guestLoadVersion
  const accountVersion = authVersion
  let checked
  let failure
  try { checked = await guestLibrary.read() }
  catch (error) {
    failure = error
    // A legacy backup is viewable when storage is disabled; it is never used for unprotected writes.
    checked = entries
    if (!guestReady) { try { checked = legacyGuestEntries() } catch {} }
  }
  if (ticket !== guestLoadVersion || accountVersion !== authVersion || session?.user) return
  if (busy) { guestRefreshQueued = true; return }
  const changed = !guestReady || JSON.stringify(checked) !== JSON.stringify(entries)
  guestReady = true
  loading = false
  if (changed) {
    entries = checked
    updateLibraryViews()
  }
  if (failure) show(mutationError(failure), true)
}
function editResultMessage(state) {
  switch (state) {
    case 'deleted': return tr('Titul mezitím někdo odebral. Rozepsané změny zůstaly tady.', 'Someone removed this title. Your draft is still here.')
    case 'replaced': return tr('Titul byl mezitím odebrán a přidán znovu. Tvůj formulář nic nepřepsal.', 'This title was removed and added again. Your draft did not overwrite it.')
    case 'exists': return tr('Titul už je v knihovně. Nic se nepřepsalo.', 'This title is already in your library. Nothing was overwritten.')
    case 'metadata-missing': return tr('Titul nejdřív načti v katalogu, ať můžeme uložit i název.', 'Find this title in the catalog first so its name can be saved.')
    case 'changed': return tr('Záznam se mezitím změnil. Otevři ho znovu, než ho odebereš.', 'This entry changed. Reopen it before removing it.')
    case 'contended': return tr('Záznam se znovu změnil. Rozepsané údaje zůstaly, zkus uložení znovu.', 'The entry changed again. Your draft is still here; try saving again.')
    default: return tr('Záznam se mezitím změnil. Otevři ho znovu.', 'This entry changed. Reopen it to try again.')
  }
}
function mutationError(error) {
  if (error?.code === 'WATCHLIST_SCHEMA_REQUIRED') return error.message
  if (error?.code === 'GUEST_STORE_UNAVAILABLE') return tr('Místní úložiště teď není dostupné. Zkontroluj nastavení úložiště prohlížeče.', 'Local storage is unavailable. Check your browser’s storage settings.')
  return tr('Změnu se nepodařilo potvrdit. Rozepsané údaje zůstaly.', 'Could not confirm the change. Your draft is still here.')
}
function freezeSubmittedFields(form) {
  const restore = []
  for (const field of form?.querySelectorAll('input, textarea, select') ?? []) {
    if (field.disabled) continue
    const property = field.matches('select, input[type="radio"], input[type="checkbox"]') ? 'disabled' : 'readOnly'
    if (field[property]) continue
    field[property] = true
    restore.push(() => { field[property] = false })
  }
  return () => { for (const undo of restore) undo() }
}
async function mutate(entry, deleteId, baseline, options = {}) {
  if (busy || loading || (session?.user && !remoteReady)) return false
  const userId = session?.user?.id
  const accountVersion = authVersion
  const form = options.form
  const active = () => !form || (form.isConnected && form.closest('dialog')?.open)
  const report = result => {
    if (!active()) return
    if (form) renderEntryResolution(form, result, deleteId ? null : baseline)
    else if (options.completeAt && result.state === 'changed') {
      if (view === 'library') {
        const { action, id: focusedId } = document.activeElement?.dataset ?? {}
        const scroll = window.scrollY
        render()
        const previous = action && focusedId && document.querySelector(libraryActionSelector(action, focusedId))
        const next = previous && !previous.hidden && !previous.disabled ? previous
          : document.querySelector(libraryActionSelector('edit', id))
        ;(next || document.querySelector('.page-title'))?.focus({ preventScroll: true })
        window.scrollTo(0, scroll)
      }
      show(tr('Počet dílů se mezitím změnil. Stav jsem nezměnila.', 'Episode progress changed in the meantime. Status wasn’t changed.'), true)
    } else show(editResultMessage(result.state), true)
  }
  setBusy(true)
  const releaseFields = freezeSubmittedFields(form)
  if (form) form.querySelector('[data-edit-message]').textContent = tr('Ukládám…', 'Saving…')
  else show(tr('Ukládám…', 'Saving…'))
  ++loadVersion
  const id = deleteId || entry.anime_id
  try {
    let result
    if (userId) {
      result = deleteId ? await sync.removeEntry(userId, baseline)
        : baseline ? await sync.editEntry(userId, baseline, entry, options.choices, { completeAt: options.completeAt })
          : await sync.createEntry(userId, entry)
    } else {
      result = await mutateGuest(current => {
        const latest = current.find(item => item.anime_id === id)
        if (deleteId) {
          if (!latest || !sameInstance(latest, baseline)) return { state: latest ? 'replaced' : 'deleted', current: latest, next: current }
          if (JSON.stringify(latest) !== JSON.stringify(baseline)) return { state: 'changed', current: latest, next: current }
          return { state: 'saved', next: updateEntries(null, id, current) }
        }
        if (baseline) {
          if (options.completeAt && sameInstance(baseline, latest) &&
              (latest.status !== 'watching' || (latest.watched_episodes ?? 0) < options.completeAt)) {
            return { state: 'changed', current: latest, next: current }
          }
          const plan = planEntryEdit(baseline, entry, latest, options.choices)
          const next = plan.state === 'saved' && Object.keys(plan.patch).length
            ? updateEntries({ ...plan.entry, entry_revision: crypto.randomUUID() }, undefined, current) : current
          return { ...plan, current: latest, next, progressChanged: Boolean(plan.patch && Object.hasOwn(plan.patch, 'watched_episodes')) }
        }
        if (latest) return { state: 'exists', entry: latest, next: current }
        if (id.startsWith('kitsu-') && !entry.anime) return { state: 'metadata-missing', next: current }
        const created = { ...entry, entry_instance: crypto.randomUUID(), entry_revision: crypto.randomUUID() }
        return { state: 'saved', entry: created, next: updateEntries(created, undefined, current), progressChanged: created.watched_episodes != null }
      }, accountVersion)
    }
    if (accountVersion !== authVersion || !result) return false
    if (result.next) entries = result.next
    else if (result.state === 'saved') entries = updateEntries(result.entry ?? null, deleteId, entries)
    else if (result.entry || result.current) entries = updateEntries(result.current ?? result.entry, undefined, entries)
    else if (result.state === 'deleted') entries = updateEntries(null, id, entries)
    if (result.state === 'saved') {
      options.onSaved?.(result.entry, result.progressChanged)
      return true
    }
    if (form && active()) redrawAfterDialog = true
    else if (form) updateLibraryViews()
    report(result)
    return false
  } catch (error) {
    if (accountVersion !== authVersion || !active()) return false
    if (form) form.querySelector('[data-edit-message]').textContent = mutationError(error)
    else show(mutationError(error), true)
    return false
  } finally {
    releaseFields()
    if (accountVersion === authVersion) setBusy(false)
  }
}

const progressQueueKey = (userId, id) => 'anibest:progress:v1:' + userId + ':' + id
function savedProgressOperation(userId, id) {
  const memory = uncertainProgress.get(id)?.operation
  if (memory) return memory
  try {
    const operation = JSON.parse(sessionStorage.getItem(progressQueueKey(userId, id)) || 'null')
    if (operation && rowToken.test(operation.key) && rowToken.test(operation.instance) &&
        Number.isInteger(operation.limit) && operation.limit > 0 && operation.limit <= 9999 &&
        Number.isFinite(Date.parse(operation.requestedAt))) return operation
  } catch {}
  return null
}
function keepProgressOperation(userId, id, operation) {
  try { sessionStorage.setItem(progressQueueKey(userId, id), JSON.stringify(operation)) } catch {}
}
function retireProgressOperation(userId, id, operation) {
  try {
    const key = progressQueueKey(userId, id)
    // An old completion must not clear a newer queued operation after an account switch.
    if (JSON.parse(sessionStorage.getItem(key) || 'null')?.key === operation?.key) sessionStorage.removeItem(key)
  } catch {}
}
async function commitProgress(id, limit, userId, accountVersion) {
  const base = entries.find(item => item.anime_id === id)
  if (userId && uncertainProgress.get(id)?.blocked) throw Object.assign(new Error(), { code: '22023' })
  if (!userId) {
    const result = await mutateGuest(current => {
      const row = current.find(item => item.anime_id === id)
      const currentLimit = episodeProgressLimit(byId(id, row?.anime))
      if (!sameInstance(base, row) || row.status !== 'watching' || (row.watched_episodes ?? 0) >= Math.min(limit, currentLimit)) return { next: current }
      const entry = { ...row, watched_episodes: (row.watched_episodes ?? 0) + 1, entry_revision: crypto.randomUUID() }
      return { next: updateEntries(entry, undefined, current), entry }
    }, accountVersion)
    if (!result || accountVersion !== authVersion) return null
    if (!result.entry) { entries = result.next; return null }
    return { entries: result.next, entry: result.entry }
  }
  if (!base?.entry_instance) throw Object.assign(new Error(tr('Bezpečné počítadlo vyžaduje aktualizaci databáze.',
    'Safe episode tracking requires a database update.')), { code: 'WATCHLIST_SCHEMA_REQUIRED' })
  let operation = savedProgressOperation(userId, id)
  if (operation && operation.instance !== base.entry_instance) {
    retireProgressOperation(userId, id, operation)
    uncertainProgress.delete(id)
    throw Object.assign(new Error(), { code: 'PROGRESS_ENTRY_CHANGED' })
  }
  operation ??= { key: crypto.randomUUID(), instance: base.entry_instance, requestedAt: new Date().toISOString(), limit }
  keepProgressOperation(userId, id, operation)
  try {
    const result = await sync.incrementProgress(userId, id, operation)
    retireProgressOperation(userId, id, operation)
    if (accountVersion !== authVersion) return null
    uncertainProgress.delete(id)
    const current = result.current
    if (!sameInstance(base, current) || current.status !== 'watching') {
      entries = current ? updateEntries(current, undefined, entries) : updateEntries(null, id, entries)
      throw Object.assign(new Error(), { code: 'PROGRESS_ENTRY_CHANGED' })
    }
    return { entries: updateEntries(current, undefined, entries), entry: current }
  } catch (error) {
    if (error?.code === 'PROGRESS_UNCONFIRMED') {
      if (accountVersion === authVersion) uncertainProgress.set(id, { operation })
    } else {
      // Only a definitive failure or confirmed receipt retires the pending request.
      if (['22023', 'P0002', '55000', 'PROGRESS_ENTRY_CHANGED'].includes(error?.code)) retireProgressOperation(userId, id, operation)
      if (accountVersion === authVersion) {
        if (error?.code === '22023') uncertainProgress.set(id, { blocked: true })
        else uncertainProgress.delete(id)
      }
    }
    throw error
  }
}
function progressError(error) {
  if (error?.code === 'PROGRESS_UNCONFIRMED') return tr('Díl se nepodařilo potvrdit. Další klepnutí ověří stejný díl, nepřičte druhý.',
    'Could not confirm the episode. Tap again to confirm the same episode without counting it twice.')
  if (['P0002', '55000', 'PROGRESS_ENTRY_CHANGED'].includes(error?.code)) return tr('Titul se mezitím změnil. Obnov knihovnu.',
    'This title changed. Refresh your library.')
  if (error?.code === '22023') return tr('Požadavek vypršel. Obnov knihovnu a zkontroluj počet dílů.',
    'The request expired. Refresh your library and check the episode count.')
  return mutationError(error)
}
async function incrementProgress(id) {
  if (busy || loading || (session?.user && !remoteReady)) return
  const userId = session?.user?.id
  const accountVersion = authVersion
  const current = entries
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
    const result = await commitProgress(id, limit, userId, accountVersion)
    if (accountVersion !== authVersion || !result) return
    entries = result.entries
    const next = result.entry.watched_episodes
    recordProgressRecency(libraryStorage(), userId, id)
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
          const finish = row.closest('[data-library-entry]')?.querySelector('[data-action="complete-progress"]')
          if (finish) finish.hidden = false
          if (document.activeElement === button) document.querySelector(edit)?.focus({ preventScroll: true })
          button.disabled = true
        }
        show('')
        catalogFeedback(anime.title + ': ' + episodeProgressLabel(next, total))
      }
    }
  } catch (error) {
    if (accountVersion === authVersion) {
      if (view === 'library' && error?.code === '22023') {
        libraryFeedbackAction(progressError(error), tr('Obnovit knihovnu', 'Refresh library'), 'refresh', id,
          { error: true, focus: document.activeElement?.matches(action) })
      } else show(progressError(error), true)
    }
  } finally {
    if (accountVersion === authVersion) setBusy(false)
  }
}

async function finishLibraryProgress(id) {
  if (busy || loading || (session?.user && !remoteReady)) return
  const current = () => entries.find(entry => entry.anime_id === id)
  const pending = current()
  const anime = pending && byId(id, pending.anime)
  const canFinish = entry => entry?.status === 'watching' && anime?.episodes &&
    (entry.watched_episodes ?? 0) >= anime.episodes
  if (!canFinish(pending)) return
  if (!confirm(h(tr('Označit „$0“ jako dokoukané?', 'Mark “$0” as completed?'), anime.title))) return
  const base = current()
  if (!sameInstance(pending, base) || !canFinish(base)) {
    show(tr('Záznam se mezitím změnil. Nic jsem nepřepsala.', 'The entry changed. Nothing was overwritten.'), true)
    return
  }
  const scroll = window.scrollY
  const completed = { ...base, status: 'completed' }
  const originFilter = filter, originQuery = libraryQuery
  let saved
  if (!await mutate(completed, undefined, base, { completeAt: anime.episodes, onSaved: row => { saved = row } })) return
  // Only an explicit change of status releases this shortcut for the next anime.
  continuingIds = continuingIds.filter(savedId => savedId !== id)
  if (view === 'library' && !document.querySelector('dialog[open]') && filter === originFilter && libraryQuery === originQuery) {
    returnToLibrary(saved ?? completed, scroll)
  } else updateLibraryViews()
}

async function refresh(full = false) {

  const userId = session?.user?.id
  if (!userId || busy || loading) return
  const ticket = ++loadVersion
  if (full) { loading = true; render() }
  try {
    const next = await sync.load(userId)
    if (ticket !== loadVersion) return
    const checked = next.map(storedEntry)
    const changed = !remoteReady || JSON.stringify(checked) !== JSON.stringify(entries)
    entries = checked
    // Do not discard still-uncertain idempotent operations; only a terminal expiry waits for a verified reload.
    const refreshedRow = document.querySelector('.library-show-saved[data-action="refresh"]')
    if (uncertainProgress.get(refreshedRow?.dataset.id)?.blocked) {
      refreshedRow.remove()
      show('')
    }
    for (const [id, state] of uncertainProgress) if (state.blocked) uncertainProgress.delete(id)
    setBusy(false)
    remoteReady = true
    loading = false
    if (full) render()
    else if (changed) updateLibraryViews()
  } catch {
    if (ticket !== loadVersion) return
    loading = false
    if (full) {
      render()
      const message = tr('Databázi se nepodařilo načíst.', "We couldn't load your library.")
      if (view === 'library' && remoteReady) {
        libraryFeedbackAction(message, tr('Zkusit znovu', 'Try again'), 'refresh', '', { error: true })
      } else show(message, true)
    }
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
  libraryQuery = ''
  continuingIds = []
  recentDecisions.length = 0
  lastDiscoveryAction = null
  discovery.seed = newDiscoverySeed()
  discoveryCameo.reset()
  cancelDiscoveryWarm()
  cancelDiscoveryRequest()
  discoveryFirstPages.clear()
  resetDiscoveryDeck()
  entries = []
  guestReady = false
  guestRefreshQueued = false
  remoteReady = false
  loading = false
  if (id) {
    void refresh(true)
    void refreshAccountLocale()
  } else {
    loading = true
    rerender('.page-title')
    void refreshGuestLibrary()
  }
}
const episodePlurals = { cs: new Intl.PluralRules('cs'), en: new Intl.PluralRules('en') }
const editorDrafts = new WeakMap()
const editorOpeners = new WeakMap()
const editorBaselines = new WeakMap()
const editorConflicts = new WeakMap()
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
  const error = dialog.querySelector('[data-catalog-error]')
  const demo = error.querySelector('[data-action="preview-demo-catalog"]')
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null
  const failed = state.status === 'error'
  const showDemo = failed && state.showDemo
  const input = dialog.querySelector('#title-search')
  if (!failed && error.contains(document.activeElement)) input.focus({ preventScroll: true })
  error.hidden = !failed
  demo.setAttribute('aria-expanded', String(Boolean(showDemo)))
  demo.textContent = showDemo ? tr('Skrýt ukázkové tituly', 'Hide demo titles') : tr('Zobrazit ukázkové tituly', 'Show demo titles')
  title.hidden = failed && !showDemo
  title.textContent = showDemo ? tr('Ukázkové tituly', 'Demo titles') : tr('Katalog Kitsu', 'Kitsu catalog')
  list.setAttribute('aria-busy', String(state.status === 'loading'))
  count.textContent = state.status === 'loading' ? tr('Hledám…', 'Searching…') :
    failed ? tr('Katalog teď není dostupný. Zadaný název zůstane.', 'The catalog is unavailable. Your search stays here.') :
    state.status === 'ready' && state.items.length ? tr('Počet titulů: ', 'Titles found: ') + state.items.length :
    state.status === 'ready' ? tr('Žádný titul neodpovídá.', 'No titles match.') : tr('Zadej alespoň dva znaky.', 'Enter at least two characters.')
  const found = showDemo ? catalog : state.items
  const demoNotice = showDemo ? h('<p class="editor-meta editor-demo-note">$0</p>',
    tr('Toto jsou fiktivní tituly, ne výsledky hledání.', 'These are fictional titles, not search results.')) : ''
  list.innerHTML = found.length ? demoNotice + h('<ul class="editor-result-list" role="list">$0</ul>', found.map((anime) =>
    h('<li><button type="button" class="editor-result" data-action="pick" data-id="$0"><span class="editor-poster" aria-hidden="true">$1</span><span class="editor-result-copy"><strong>$2</strong><span class="editor-meta">$3</span></span><span class="editor-chevron" aria-hidden="true">›</span></button></li>',
      safe(anime.id), poster(anime), safe(anime.title), safe(editorMetadata(anime)))).join('')) :
    state.status === 'ready' ? h('<div class="editor-no-results"><p>$0</p><button type="button" class="button button-ghost" data-action="clear-title-search">$1</button></div>',
      tr('Zkus jiný název nebo uprav filtry.', 'Try another title or change your filters.'), tr('Vymazat hledání', 'Clear search')) : ''
  if (focused) {
    const replacement = [...list.querySelectorAll('[data-id]')].find((item) => item.dataset.id === focused)
    ;(replacement || input)?.focus({ preventScroll: true })
  }
}
function queueEditorSearch(dialog, immediate = false) {
  const state = editorRequests.get(dialog)
  if (!state) return
  stopEditorSearch(dialog)
  state.showDemo = false
  const query = search.trim()
  const version = state.version
  const { genre, age } = state.filters
  const filters = { genre, age }
  state.items = []
  state.status = [...query].length >= 2 ? 'loading' : 'idle'
  catalogResults(dialog)
  if (state.status !== 'loading') return
  state.timer = setTimeout(() => {
    void runEditorSearch({
      state, version, query, filters, load: searchAnime, remember: rememberAnime,
      isPickerOpen: () => dialog.isConnected && dialog.open && !editId && editorRequests.get(dialog) === state,
      render: () => catalogResults(dialog),
    })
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
function editor(id = '', { query = '', trigger = document.activeElement } = {}) {
  if (id && !byId(id)) return
  editId = id
  search = id ? '' : String(query).slice(0, 100)
  const dialog = document.querySelector('#editor')
  editorOpeners.set(dialog, libraryPosition(trigger))
  dialog.dataset.mode = id ? 'edit' : 'add'
  editorDrafts.set(dialog, new Map())
  editorBaselines.set(dialog, new Map())
  const filters = { ...defaultCatalogFilters }
  editorRequests.set(dialog, { status: 'idle', items: [], version: 0, timer: null, controller: null, filters })
  dialog.setAttribute('aria-describedby', 'editor-description')
  dialog.innerHTML = h(`<div class="editor-header"><div><h2 id="editor-title" tabindex="-1">$0</h2><p id="editor-description">$1</p></div><button type="button" class="button button-ghost editor-close" data-action="close">${tr('Zavřít', 'Close')}</button></div><div class="editor-catalog" data-title-search><label class="field">${tr('Název anime', 'Anime title')}<input type="search" id="title-search" value="$3" placeholder="${tr('Např. Naruto', 'E.g. Naruto')}" maxlength="100" autocomplete="off"></label><p class="editor-meta editor-search-status" data-result-count role="status" aria-atomic="true"></p><div class="editor-catalog-error" data-catalog-error hidden><button type="button" class="button button-secondary" data-catalog-retry data-action="retry-search">${tr('Zkusit znovu', 'Try again')}</button><button type="button" class="button button-ghost" data-action="preview-demo-catalog" aria-expanded="false" aria-controls="editor-search-results">${tr('Zobrazit ukázkové tituly', 'Show demo titles')}</button></div><div data-editor-filters>$2</div><div class="editor-results-heading"><h3 data-catalog-heading>${tr('Katalog Kitsu', 'Kitsu catalog')}</h3></div><div id="editor-search-results" data-entry-results></div><p class="catalog-attribution">${tr('Data a plakáty:', 'Catalog and posters:')} <a href="https://kitsu.app/" target="_blank" rel="noopener noreferrer">Kitsu</a></p></div><form id="entry-form"><div id="entry-fields"></div><p data-edit-message role="status" aria-atomic="true"></p></form>`,
    id ? tr('Upravit záznam', 'Edit entry') : tr('Zapsat anime', 'Add anime'),
    id ? tr('Změň stav, počet zhlédnutých dílů, hodnocení nebo poznámku.', 'Change the status, episodes watched, rating, or note.') : tr('Vyhledej titul v katalogu Kitsu.', 'Search the Kitsu catalog for an anime.'), renderCatalogFilters(filters, 'search'), safe(search))
  dialog.querySelector('#entry-form').insertAdjacentHTML('beforeend', '<div data-entry-resolution></div>')
  renderEntryFields()
  dialog.showModal()
  if (!id && search.trim()) queueEditorSearch(dialog)
  dialog.querySelector(id ? '#editor-title' : '#title-search')?.focus({ preventScroll: Boolean(id) })
  if (id) dialog.scrollTop = 0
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
  editorConflicts.delete(form)
  form.querySelector('[data-entry-resolution]').replaceChildren()
  const baselines = editorBaselines.get(dialog)
  if (!baselines.has(editId)) baselines.set(editId, entries.find(entry => entry.anime_id === editId) ?? null)
  const record = baselines.get(editId)
  const draft = editorDrafts.get(dialog).get(editId)
  const values = draft ?? record
  const progressBaseline = record?.watched_episodes ?? ""
  const editorProgress = draft?.watched_episodes ?? record?.watched_episodes ?? ""
  const maxProgress = Math.max(episodeProgressLimit(anime), record?.watched_episodes ?? 0)
  description.textContent = record ? tr('Změň stav, počet zhlédnutých dílů, hodnocení nebo poznámku.', 'Change the status, episodes watched, rating, or note.') : tr('Zvol stav a případně doplň hodnocení.', 'Choose a status and add an optional rating.')
  const chosenStatus = values?.status || ''
  const options = h('<option value="" disabled hidden$0>$1</option>', chosenStatus ? '' : ' selected',
    tr('Vyber stav', 'Choose status')) + Object.keys(statuses).map((id) => h('<option value="$0"$1>$2</option>',
    id, id === chosenStatus ? ' selected' : '', safe(statusLabel(id)))).join('')
  const progressHidden = !record && chosenStatus !== 'watching'
  box.innerHTML = h(`<div class="editor-selected"><div><h3 id="editor-selected-title" tabindex="-1">$0</h3><p class="editor-meta">$1</p></div>$2</div><div class="editor-fields"><label class="field">${tr('Stav', 'Status')}<select name="status" required>$3</select></label><div class="field"><label for="editor-rating">${tr('Hodnocení', 'Rating')} <small class="editor-optional">${tr('nepovinné', 'optional')}</small></label><input id="editor-rating" type="number" name="rating" min="1" max="10" inputmode="numeric" aria-describedby="editor-rating-help" value="$4"><small class="editor-meta" id="editor-rating-help">${tr('Od 1 do 10', 'From 1 to 10')}</small></div><label class="field" data-editor-progress$12><span>$8</span><input$13 type="number" name="watched_episodes" min="0" max="$9" step="1" inputmode="numeric" value="$10" data-initial-progress="$11"></label><label class="field editor-notes"><span>${tr('Poznámka', 'Note')} <small class="editor-optional">${tr('nepovinná', 'optional')}</small></span><textarea name="note" rows="3" maxlength="1000">$5</textarea></label></div><div class="editor-actions"><button class="button button-primary" type="submit">$6</button></div>$7`,
    safe(anime.title), safe(editorMetadata(anime)),
    dialog.dataset.mode === 'add' ? h('<button type="button" class="button button-ghost" data-action="change-title">$0</button>', tr('Vybrat jiný titul', 'Choose a different title')) : '',
    options, safe(values?.rating ?? ''), safe(values?.note ?? ''),
    record ? tr('Uložit změny', 'Save changes') : tr('Přidat do knihovny', 'Add to library'),
    record ? h('<div class="editor-remove"><p class="editor-meta">$0</p><button type="button" class="button button-ghost" data-action="remove">$1</button></div>', tr('Odebráním se smaže i hodnocení a poznámka.', 'Removing this entry also deletes your rating and note.'), tr('Odebrat z knihovny', 'Remove from library')) : '',
    tr('Zhlédnuté díly', 'Episodes watched'), maxProgress, safe(editorProgress), safe(progressBaseline),
    progressHidden ? ' hidden' : '', progressHidden ? ' disabled' : '')
}
const editFieldLabels = {
  status: () => tr('Stav', 'Status'), rating: () => tr('Hodnocení', 'Rating'),
  note: () => tr('Poznámka', 'Note'), watched_episodes: () => tr('Zhlédnuté díly', 'Episodes watched'),
}
function formatConflictValue(field, value) {
  if (value === '' || value === null) return tr('Prázdné', 'Empty')
  return field === 'status' ? statusLabel(value) : String(value)
}
function renderEntryResolution(form, result, baseline) {
  const box = form.querySelector('[data-entry-resolution]')
  const message = form.querySelector('[data-edit-message]')
  const conflicts = result.conflicts ?? []
  editorConflicts.set(form, conflicts)
  if (result.state !== 'conflict') {
    message.textContent = editResultMessage(result.state)
    box.innerHTML = result.state === 'deleted' && (baseline?.anime || demoById.has(baseline?.anime_id))
      ? h('<button type="submit" class="button button-secondary" name="entry-action" value="re-add">$0</button>',
        tr('Přidat titul znovu', 'Add title again')) : ''
    return
  }
  message.textContent = tr('Někdo mezitím upravil stejný údaj. Vyber, kterou hodnotu chceš uložit.',
    'Someone changed the same field. Choose which value to save.')
  box.innerHTML = conflicts.map(({ field, mine, saved }) => h(
    '<fieldset class="editor-conflict"><legend>$0</legend><label><input type="radio" name="resolve-$1" value="mine" required><span><strong>$2</strong><span>$3</span></span></label><label><input type="radio" name="resolve-$1" value="saved" required><span><strong>$4</strong><span>$5</span></span></label></fieldset>',
    editFieldLabels[field](), field, tr('Moje změna', 'My change'), safe(formatConflictValue(field, mine)),
    tr('Uložená hodnota', 'Saved value'), safe(formatConflictValue(field, saved)),
  )).join('') + h('<button type="submit" class="button button-secondary">$0</button>', tr('Uložit vybrané hodnoty', 'Save selected values'))
  box.querySelector('input')?.focus()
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
  const identity = signedIn ? h('<p class="account-settings-email">$0 <strong>$1</strong></p>',
    tr('Přihlášený účet:', 'Signed in as:'), safe(session.user.email)) : ''
  const profile = signedIn ? '<section id="private-profile" data-account-profile aria-labelledby="private-profile-title"></section>' : ''
  const signOut = signedIn ? h('<button type="button" class="button button-secondary" data-action="sign-out">$0</button>', tr('Odhlásit se', 'Sign out')) : ''
  const heading = signedIn ? tr('Můj účet', 'My account') : sync.configured ? tr('Účet AniBest', 'AniBest account') : tr('Místní demo', 'Local demo')
  dialog.innerHTML = h('<div class="account-settings-header"><h2 id="account-title" tabindex="-1">$0</h2><button type="button" class="button button-ghost" data-action="close">$1</button>$2</div><div class="account-box">$3$4<section class="account-settings-options" aria-label="$7"><p role="status" aria-atomic="true" data-account-message></p>$6</section></div>',
    heading, tr('Zavřít', 'Close'), identity, login, profile, '', signOut, tr('Nastavení účtu', 'Account settings'))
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
  const editorTrigger = active?.matches('button[data-action="add"],button[data-action="edit"]')
    ? { action: active.dataset.action, id: active.dataset.id } : null
  const disclosure = document.querySelector('.discover-view .catalog-synopsis[open]')
  const synopsisId = disclosure && document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId
  const synopsisWasFocused = disclosure?.contains(active)
  const scroll = window.scrollY
  setLocale(locale)
  render()
  const restoredSynopsis = synopsisId && synopsisId === document.querySelector('.discover-card[data-anime-id]')?.dataset.animeId
    ? document.querySelector('.discover-view .catalog-synopsis') : null
  if (restoredSynopsis) {
    restoredSynopsis.open = true
    window.scrollTo(0, scroll)
  }
  if (openAccount) {
    document.querySelector('[data-action="account"]')?.focus({ preventScroll: true })
    account({ email, focus })
  } else if (restoredSynopsis && synopsisWasFocused) {
    restoredSynopsis.querySelector('summary')?.focus({ preventScroll: true })
  } else if (active && active !== document.body) {
    const next = (active.id ? document.getElementById(active.id) : null) || (editorTrigger
      ? [...document.querySelectorAll('button[data-action="' + editorTrigger.action + '"]')].find((item) => item.dataset.id === editorTrigger.id) : null)
    ;(next || document.querySelector('.page-title'))?.focus({ preventScroll: true })
  }
}
function languageFeedback(message, error = false) {
  const status = document.querySelector('.header-language-feedback')
  if (status) {
    status.dataset.error = String(error)
    status.textContent = message
  }
}
function releaseLanguageControl(value) {
  const control = document.querySelector('#app-language')
  if (control) {
    control.value = value
    control.removeAttribute('aria-disabled')
    control.removeAttribute('aria-busy')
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
    if (!saved) languageFeedback(tr('Jazyk se změnil, ale v prohlížeči se neuložil.', 'The language changed, but this browser couldn’t save it.'), true)
    return
  }
  const ticket = { locale, userId, accountVersion: authVersion }
  ++localeVersion
  localeSave = ticket
  const active = () => localeSave === ticket && ticket.accountVersion === authVersion && session?.user?.id === userId
  select.setAttribute('aria-disabled', 'true')
  select.setAttribute('aria-busy', 'true')
  languageFeedback(tr('Ukládám jazyk účtu…', 'Saving account language…'))
  try {
    const profile = await sync.saveLocale(locale, userId)
    if (!active()) return
    if (profile?.id !== userId || normalizeLocale(profile.user_metadata?.anibest_locale) !== locale) throw new Error('Unconfirmed account language')
    session = { ...session, user: profile }
    localeSave = null
    releaseLanguageControl(locale)
    applyLocale(locale, true)
    languageFeedback(tr('Jazyk účtu je uložený.', 'Account language saved.'))
  } catch {
    if (!active()) return
    localeSave = null
    releaseLanguageControl(currentLocale)
    languageFeedback(tr('Jazyk účtu se nepodařilo uložit. Zkus to znovu.', 'We couldn’t save your account language. Try again.'), true)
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
  const current = entries
  const existing = current.find((record) => record.anime_id === entry.anime_id)
  if (undo ? !uneditedDiscoveryEntry(existing, entry) || !sameInstance(existing, entry) || existing.entry_revision !== entry.entry_revision : Boolean(existing)) return false
  setBusy(true)
  ++loadVersion
  try {
    let written = true
    if (userId) {
      written = undo ? await sync.undoDiscoverySave(userId, entry) : await sync.saveDiscovery(userId, entry, { stamps: true })
      if (written && !undo) {
        const stamped = storedEntry({ ...entry, ...written })
        if (!stamped.entry_instance || !stamped.entry_revision) throw new Error('Unconfirmed discovery identity')
        entry.entry_instance = stamped.entry_instance
        entry.entry_revision = stamped.entry_revision
      }
    } else {
      const result = await mutateGuest(latest => {
        const existing = latest.find(record => record.anime_id === entry.anime_id)
        if (undo ? !uneditedDiscoveryEntry(existing, entry) || !sameInstance(existing, entry) || existing.entry_revision !== entry.entry_revision : Boolean(existing)) {
          return { next: latest, written: false }
        }
        const created = undo ? null : { ...entry, entry_instance: crypto.randomUUID(), entry_revision: crypto.randomUUID() }
        return { next: updateEntries(created, undo ? entry.anime_id : '', latest), written: true, created }
      }, version)
      if (version !== authVersion || !result) return false
      entries = result.next
      if (result.created) {
        entry.entry_instance = result.created.entry_instance
        entry.entry_revision = result.created.entry_revision
      }
      return result.written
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
  show('')
  const version = authVersion
  const filters = discovery.filters
  if (last.action === 'save') {
    try {
      if (!(await changeDiscoveryLibrary(last.savedEntry, true))) {
        if (version !== authVersion) return
        if (lastDiscoveryAction === last) lastDiscoveryAction = null
        if (session?.user) await refresh()
        if (version !== authVersion) return
        if (view === 'discover' && !document.querySelector('dialog[open]')) {
          catalogView()
          show(tr('Záznam už se změnil. Nic jsem neodebrala.', 'This entry has changed. Nothing was removed.'), true)
        } else {
          // The rejected conditional delete may have adopted a newer guest snapshot.
          // Reconcile the destination view without closing an editor/account dialog.
          updateLibraryViews()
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
    if (restore) catalogFeedback(tr('Tah u „' + last.anime.title + '“ byl vrácen.', 'Undid the action for “' + last.anime.title + '”.'))
  } else if (document.querySelector('dialog[open]')) redrawAfterDialog = true
  else render()
}

async function discoveryAction(action, id) {
  const anime = available()[0]
  if (view !== 'discover' || !anime || anime.id !== id || busy || loading || (session?.user && !remoteReady) ||
      document.querySelector('.discover-view .discover-card')?.dataset.animeId !== id) return
  show('')
  if (action === 'skip') {
    skipped.set(anime.id, anime)
    rememberDiscoveryDecision(anime, 'skip')
    catalogFeedback(describeDiscoveryAction(lastDiscoveryAction))
    discovery.displayedId = ''
    const hasNext = available().length > 0
    const focus = hasNext ? '[data-action="skip"]' : '[data-action="undo-discovery"]'
    if (!hasNext && discovery.status === 'ready' && discovery.hasMore) void loadDiscoveryPage('', focus)
    else catalogView(focus)
    return
  }
  const filters = discovery.filters
  const version = authVersion
  const entry = normalizeEntry({ anime_id: anime.id, anime: savedAnime(anime.id, anime), status: 'planned', rating: null, note: '' })
  try {
    if (!(await changeDiscoveryLibrary(entry))) {
      if (version !== authVersion) return
      if (session?.user) await refresh()
      if (version !== authVersion) return
      // A duplicate guest save can observe another tab's write before its notification.
      // The transaction already adopted that snapshot; refresh the displayed view even
      // when a later notification finds no additional change.
      updateLibraryViews()
      if (view === 'discover' && discovery.filters === filters) show(tr('Titul už byl v knihovně. Nic jsem nepřepsala.', 'The title was already in your watchlist. Nothing was overwritten.'))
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
    if (view === 'discover' && discovery.filters === filters) catalogFeedback(describeDiscoveryAction(lastDiscoveryAction))
  } catch {
    if (version === authVersion && view === 'discover' && discovery.filters === filters) show(tr('Titul se nepodařilo přidat. Zkus to znovu.', "Couldn't add the title. Try again."), true)
  }
}
function dismissDiscoveryCameo(card) {
  if (view !== 'discover' || !card?.isConnected || busy || loading || (session?.user && !remoteReady) ||
      card !== document.querySelector('.discover-view .discover-card[data-discovery-cameo]')) return
  if (discoveryCameo.dismiss(available()[0]?.id)) catalogView('#discover-title')
}
function wireSwipe() {
  const card = document.querySelector('.discover-card:is([data-anime-id], [data-discovery-cameo])')
  if (!card) return
  const isCameo = card.hasAttribute('data-discovery-cameo')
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
    if (event.type !== 'pointerup' || Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.3 || !card.isConnected) return
    if (isCameo) dismissDiscoveryCameo(card)
    else void discoveryAction(dx > 0 ? 'save' : 'skip', animeId)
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
  if ((id === 'account' || id === 'editor') && (event.target.open || !event.target.isConnected)) return
  if (id === 'account' && privateProfile?.dialog === event.target) {
    discardPrivateProfile()
    event.target.replaceChildren()
  }
  const opener = id === 'editor' ? editorOpeners.get(event.target) : null
  if (id === 'editor') stopEditorSearch(event.target)
  if ((id === 'editor' || id === 'account') && deferredLocale) {
    redrawAfterDialog = false
    applyLocale(deferredLocale)
    if (id === 'account') document.querySelector('[data-action="account"]')?.focus({ preventScroll: true })
    else if (!document.querySelector('dialog[open]')) restoreLibraryPosition(opener)
  }
  if (redrawAfterDialog && !document.querySelector('dialog[open]')) {
    redrawAfterDialog = false
    if (opener && view === 'library') {
      render()
      restoreLibraryPosition(opener)
    } else rerender(id === 'account' ? '[data-action="account"]' : '.page-title')
  }
}, true)
app.addEventListener('input', (event) => {
  if (event.target.id === 'library-search') { updateLibraryQuery(event.target.value); return }
  if (event.target.matches('#library-first-add input')) event.target.setCustomValidity('')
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
  if (select.matches('#editor select[name="status"]') && !entries.some(entry => entry.anime_id === editId)) {
    const field = select.closest('form').querySelector('[data-editor-progress]')
    field.hidden = select.value !== 'watching'
    field.querySelector('input').disabled = field.hidden
    return
  }
  if (select.id === 'profile-avatar-file') { void selectProfileAvatar(select); return }
  if (select.id === 'app-language' && select.closest('.site-header')) {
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
app.addEventListener('pointerover', event => {
  if (event.pointerType === 'mouse') hintDiscoveryGenre(event.target.closest('button[data-action="discover-genre"]'))
})
app.addEventListener('focusin', event => {
  if (event.target.matches('button[data-action="discover-genre"]:focus-visible')) hintDiscoveryGenre(event.target)
})
for (const name of ['pointerout', 'focusout']) {
  app.addEventListener(name, event => {
    const button = discoveryWarmHint?.button
    if (button?.contains(event.target) && !button.contains(event.relatedTarget)) cancelDiscoveryWarmHint()
  })
}
document.addEventListener('visibilitychange', () => { if (document.hidden) cancelDiscoveryWarm() })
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
  if (action === 'refresh') {
    await refresh(true)
    if (view === 'library' && id && document.activeElement === document.body) {
      const increment = document.querySelector(libraryActionSelector('increment-progress', id))
      const target = increment && !increment.disabled && increment.getAttribute('aria-disabled') !== 'true'
        ? increment : document.querySelector(libraryActionSelector('edit', id))
      target?.focus({ preventScroll: true })
      keepLibraryFocusVisible(target)
    }
    return
  }
  if (action === 'increment-progress') return incrementProgress(id)
  if (action === 'complete-progress') return finishLibraryProgress(id)
  if (action === 'clear-library-search') {
    const input = document.querySelector('#library-search')
    if (input) { input.value = ''; input.focus({ preventScroll: true }); updateLibraryQuery('') }
    return
  }
  if (action === 'show-library-status' && Object.hasOwn(statuses, id)) return activateLibraryFilter(id, { clearSearch: true })
  if (action === 'show-library-entry') {
    const input = document.querySelector('#library-search')
    if (!input) return
    input.value = ''
    document.querySelector('.library-show-saved')?.remove()
    show('')
    updateLibraryQuery('')
    const edit = document.querySelector(libraryActionSelector('edit', id))
    ;(edit || input).focus({ preventScroll: true })
    keepLibraryFocusVisible(edit || input)
    return
  }
  if (action === 'filter' && (id === 'all' || Object.hasOwn(statuses, id))) return activateLibraryFilter(id)
  if (action === 'add' || action === 'edit') {
    if (loading || busy || (session?.user && !remoteReady)) {
      show(tr('Nejdřív načti svoji knihovnu.', 'Load your library first.'), true)
      return
    }
    libraryEditorScroll = window.scrollY
    return editor(id, { trigger: btn })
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
  if (action === 'retry-search' || action === 'preview-demo-catalog') {
    const dialog = btn.closest('#editor')
    const state = dialog && editorRequests.get(dialog)
    if (!dialog?.open || editId || state?.status !== 'error') return
    if (action === 'preview-demo-catalog') {
      state.showDemo = !state.showDemo
      return catalogResults(dialog)
    }
    dialog.querySelector('#title-search')?.focus({ preventScroll: true })
    return queueEditorSearch(dialog, true)
  }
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
    show('')
    catalogFeedback('')
    skipped.clear()
    recentDecisions.length = 0
    return catalogView('[data-action="skip"]')
  }
  if (action === 'dismiss-discovery-cameo') return dismissDiscoveryCameo(btn.closest('.discover-view')?.querySelector('[data-discovery-cameo]'))
  if (action === 'skip' || action === 'save-discovery') return discoveryAction(action === 'skip' ? 'skip' : 'save', id)
  if (action === 'remove' && !busy && confirm(tr('Odebrat anime i tvoji poznámku z knihovny?', 'Remove this anime and your note from your library?'))) {
    const dialog = btn.closest('#editor')
    const baseline = editorBaselines.get(dialog).get(editId)
    const form = dialog.querySelector('#entry-form')
    if (baseline && await mutate(null, editId, baseline, { form })) {
      if (form.isConnected && dialog.open) {
        dialog.close()
        redrawAfterDialog = false
        rerender('.page-title')
        show(tr('Anime je odebrané.', 'Anime removed.'))
      } else updateLibraryViews()
    }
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
  if (form.id === 'library-first-add') {
    if (loading || busy || (session?.user && !remoteReady)) return
    const input = form.elements.namedItem('title')
    const query = input.value.trim()
    if ([...query].length < 2) {
      input.setCustomValidity(tr('Zadej aspoň dva znaky.', 'Enter at least two characters.'))
      input.reportValidity()
      return
    }
    libraryEditorScroll = window.scrollY
    editor('', { query, trigger: form.contains(document.activeElement) ? document.activeElement : event.submitter ?? input })
    return
  }
  if (form.id === 'entry-form' && editId) {
    if (busy) return
    const data = new FormData(form)
    const note = data.get('note')
    const id = editId
    const dialog = form.closest('#editor')
    const baseline = editorBaselines.get(dialog).get(id)
    const reAdd = event.submitter?.value === 're-add'
    const progressInput = form.elements.namedItem('watched_episodes')
    let watched_episodes
    try {
      watched_episodes = normalizeWatchedEpisodes(data.get('watched_episodes'))
      if (watched_episodes !== null && watched_episodes !== (baseline?.watched_episodes ?? null) && watched_episodes > Number(progressInput.max)) throw new RangeError()
    } catch {
      form.querySelector('[data-edit-message]').textContent = tr('Zadej platný počet zhlédnutých dílů.', 'Enter a valid number of watched episodes.')
      return
    }
    const choices = Object.fromEntries((editorConflicts.get(form) ?? []).flatMap(conflict => {
      const use = data.get('resolve-' + conflict.field)
      return use === 'mine' || use === 'saved' ? [[conflict.field, { ...conflict, use }]] : []
    }))
    let entry
    try {
      entry = normalizeEntry({ anime_id: id, anime: baseline?.anime ?? savedAnime(id),
        status: data.get('status'), rating: data.get('rating'), note, watched_episodes })
    } catch (error) {
      const noteTooLong = typeof note === 'string' && note.trim().length > 1000
      const message = noteTooLong ? tr('Poznámka může mít nejvýše 1 000 znaků.', 'Your note can be at most 1,000 characters.') :
        error instanceof RangeError ? tr('Hodnocení musí být celé číslo od 1 do 10.', 'Enter a whole-number rating from 1 to 10.') :
        tr('Zkontroluj název, stav a poznámku.', 'Check the title, status, and note.')
      form.querySelector('[data-edit-message]').textContent = message
      return
    }
    const added = dialog.dataset.mode === 'add' || reAdd
    const editorScroll = libraryEditorScroll
    const accountId = session?.user?.id
    let saved
    if (await mutate(entry, undefined, reAdd ? null : baseline, { form, choices, onSaved: (row, progressChanged) => {
      saved = row
      if (progressChanged) recordProgressRecency(libraryStorage(), accountId, id)
    } })) {
      if (form.isConnected && dialog.open && view === 'library') returnToLibrary(saved ?? entry, editorScroll, { added })
      else updateLibraryViews()
    }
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
guestChannel?.addEventListener('message', () => void refreshGuestLibrary())
window.addEventListener('storage', event => {
  if (event.key === guestChangeKey || event.key === null) void refreshGuestLibrary()
})
window.addEventListener('focus', () => { if (!session?.user) void refreshGuestLibrary() })
window.addEventListener('hashchange', () => {
  const next = location.hash === '#discover' ? 'discover' : 'library'
  if (next !== view) {
    if (next !== 'discover') { cancelDiscoveryWarm(); cancelDiscoveryRequest() }
    if (next === 'library') continuingIds = []
    route(); rerender('.page-title')
  }
})
route()
setLocale(readGuestLocale())
render()
void refreshGuestLibrary()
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
