import './styles.css'
import './editor.css'
import './catalog-posters.css'
import { renderLibrary } from './library-view.js'
import { renderDiscover } from './discover-view.js'
import brandMark from './anibest-mark.svg?no-inline'
import { catalog, statuses, catalogSearch, filterDiscovery, normalizeCatalogAnime, normalizeEntry } from './domain.js'
import { catalogFilters, searchAnime, discoverAnime } from './catalog-api.js'
import { renderCatalogFilters } from './catalog-filters.js'
import { sync } from './sync.js'
import { rankRecommendations } from './recommendations.js'

const app = document.querySelector('#app')
const guestKey = 'anibest:demo:v1'
const tabs = { library: 'Moje anime', discover: 'Objevovat' }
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
const recentDecisions = []
let loading = false
let busy = false
let loadVersion = 0
let authVersion = 0
let redrawAfterDialog = false
let remoteReady = false
let loginBusy = false

const catalogCache = new Map()
const demoById = new Map(catalog.map((anime) => [anime.id, anime]))
const defaultCatalogFilters = Object.freeze({ genre: 'all', age: 'all', sort: 'popular' })
const defaultDiscoveryFilters = Object.freeze({ ...defaultCatalogFilters, sort: 'recommended' })
const discovery = {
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
function savedAnime(id, snapshot) {
  if (snapshot?.id === id) return snapshot
  const persisted = entries.find((entry) => entry.anime_id === id)?.anime
  return persisted?.id === id ? persisted : catalogCache.get(id)
}
function byId(id, snapshot) {
  const known = savedAnime(id, snapshot) || demoById.get(id)
  if (known) return known
  if (typeof id === 'string' && /^kitsu-[0-9]+$/.test(id) && entries.some((entry) => entry.anime_id === id)) {
    return { id, title: 'Anime z Kitsu (#' + id.slice(6) + ')', genre: 'Podrobnosti nejsou dostupné', accent: '#586f75' }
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
    demoById.has(anime.id) ? 'UKÁZKA' : 'KITSU', safe(anime.title))
}
const recommendationLookup = (id) => catalogCache.get(id) || demoById.get(id)
const recommendDiscovery = () => discovery.filters.sort === 'recommended'
function currentDiscoveryDeck() {
  const eligible = filterDiscovery(discovery.items, entries, skipped.keys())
  const useDemo = discovery.status === 'error' && !hasCatalogFilters(discovery.filters, defaultDiscoveryFilters) && !eligible.length
  const ranked = useDemo ? filterDiscovery(catalog, entries, skipped.keys()) :
    recommendDiscovery() ? rankRecommendations(eligible, entries, skipped, recommendationLookup, recentDecisions) : eligible
  const pinned = ranked.find((anime) => anime.id === discovery.displayedId)
  const items = pinned ? [pinned, ...ranked.filter((anime) => anime.id !== pinned.id)] : ranked
  const personalized = !useDemo && recommendDiscovery() && items.some((anime, index) => anime.id !== eligible[index]?.id)
  return { items, useDemo, personalized }
}
function available() { return currentDiscoveryDeck().items }
function discover() {
  const { items, useDemo, personalized } = currentDiscoveryDeck()
  if (!loading && (!session?.user || remoteReady)) discovery.displayedId = items[0]?.id ?? ''
  return renderDiscover({ available: items, loading, remoteReady, isSignedIn: Boolean(session?.user), skippedCount: skipped.size,
    catalogStatus: discovery.status, useDemo, hasMore: discovery.hasMore, pendingAction: discovery.pendingAction, filters: discovery.filters, filtersOpen: discovery.filtersOpen, personalized, poster, safe, h })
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
    inView && focused.matches('.catalog-attribution a') ? '.catalog-attribution a' : inView && focused.id === 'discover-title' ? '#discover-title' : '')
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
  const filters = { ...discovery.filters, sort: recommendDiscovery() ? 'popular' : discovery.filters.sort }
  catalogView(focus)
  catalogFeedback('Načítám tituly z Kitsu.')
  const page = discovery.page + 1
  try {
    const result = await discoverAnime(page, { signal: controller.signal, filters })
    if (discovery.controller !== controller || controller.signal.aborted || view !== 'discover') return
    const combined = new Map(discovery.items.map((anime) => [anime.id, anime]))
    for (const anime of rememberAnime(result.items)) combined.set(anime.id, anime)
    discovery.items = [...combined.values()]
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
      catalogFeedback(discovery.status === 'error' ? 'Kitsu není dostupné.' :
        available().length ? 'Tituly z Kitsu jsou načtené.' :
        discovery.hasMore ? 'Tato várka nemá vhodné tituly.' : 'V nabídce už další anime není.')
    }
  }
}
function resetDiscoveryDeck() {
  discovery.items = []
  discovery.page = 0
  discovery.hasMore = true
  discovery.status = 'idle'
  discovery.displayedId = ''
}
function resetDiscoveryPage(filters, focus) {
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
  return renderLibrary({ entries, filter, loading, remoteReady, isSignedIn: Boolean(session?.user), statuses, byId, cover, safe, h })
}
function render() {
  retainDiscoverDisclosure()
  stopEditorSearch(document.querySelector('#editor'))
  app.innerHTML = h('<div class="app-shell"><header class="site-header"><a href="#library" class="brand"><img class="brand-mark" src="$3" alt="" width="34" height="34">AniBest</a><div class="top-actions"><button class="button button-ghost" data-action="account">$1</button></div><nav class="main-nav" aria-label="Hlavní navigace">$0</nav></header><main id="obsah" class="workspace" tabindex="-1"><p id="feedback" class="status-message" role="status" aria-atomic="true"></p>$2</main><span class="catalog-sr-only" id="catalog-feedback" role="status" aria-atomic="true"></span></div><dialog class="dialog" id="editor" aria-labelledby="editor-title"></dialog><dialog class="dialog" id="account" aria-labelledby="account-title"></dialog>',
    Object.entries(tabs).map(([id,label]) => h('<a href="#$0" class="nav-link"$1>$2</a>', id, id === view ? ' aria-current="page"' : '', label)).join(''),
    session?.user ? 'Účet' : sync.configured ? 'Přihlásit se' : 'Místní demo',
    view === 'library' ? library() : discover(), brandMark)
  document.title = tabs[view] + ' · AniBest'
  if (busy) setBusy(true)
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
  document.querySelectorAll('[data-action="save-discovery"],[data-action="skip"],[data-action="remove"],[data-action="change-title"],#entry-form button[type=submit]').forEach((btn) => { if (next) btn.setAttribute('aria-disabled','true'); else btn.removeAttribute('aria-disabled') })
}
function updateEntries(entry, deleteId, from = entries) {
  const id = deleteId || entry.anime_id
  return [...(entry ? [entry] : []), ...from.filter((item) => item.anime_id !== id)]
}
async function mutate(entry, deleteId) {
  if (busy || loading || (session?.user && !remoteReady)) return false
  const userId = session?.user?.id
  const accountVersion = authVersion
  setBusy(true)
  const progress = document.querySelector('#editor[open] [data-edit-message]')
  if (progress) progress.textContent = 'Ukládám…'
  else show('Ukládám…')
  ++loadVersion
  const next = updateEntries(entry, deleteId, userId ? entries : guestEntries())
  try {
    if (userId) {
      if (deleteId) await sync.remove(userId, deleteId)
      else await sync.save(userId, entry)
    } else {
      localStorage.setItem(guestKey, JSON.stringify(next))
    }
    if (accountVersion === authVersion) { entries = next; return true }
    return false
  } catch {
    if (accountVersion !== authVersion) return false
    const box = document.querySelector('#editor[open] [data-edit-message]')
    if (box) box.textContent = 'Změnu se nepodařilo uložit. Zkus to znovu.'
    else show('Změnu se nepodařilo uložit. Zkus to znovu.', true)
    return false
  } finally { if (accountVersion === authVersion) setBusy(false) }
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
    remoteReady = true
    const active = document.querySelector('dialog[open]')
    loading = false
    if (full || (changed && !active)) render()
    else if (changed) redrawAfterDialog = true
  } catch {
    if (ticket !== loadVersion) return
    loading = false
    if (full) { render(); show('Databázi se nepodařilo načíst.', true) }
  }
}
function setSession(next) {
  const prev = session?.user?.id
  session = next
  const id = next?.user?.id
  if (id === prev) return
  ++loadVersion
  ++authVersion
  busy = false
  redrawAfterDialog = false
  skipped.clear()
  recentDecisions.length = 0
  cancelDiscoveryRequest()
  resetDiscoveryDeck()
  entries = id ? [] : guestEntries()
  remoteReady = false
  loading = false
  if (id) void refresh(true)
  else rerender('.page-title')
}
const episodePlurals = new Intl.PluralRules('cs')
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
  title.textContent = showDemo ? 'Testovací katalog (náhrada)' : 'Katalog Kitsu'
  retry.hidden = state.status !== 'error'
  list.setAttribute('aria-busy', String(state.status === 'loading'))
  count.textContent = state.status === 'loading' ? 'Hledám v Kitsu.' :
    state.status === 'error' ? (showDemo ? 'Kitsu není dostupné. Zobrazuji ukázky.' : 'Kitsu není dostupné. Výsledky filtrů nelze načíst.') :
    state.status === 'ready' ? 'Počet titulů: ' + state.items.length : 'Zadej alespoň dva znaky.'
  const examples = showDemo ? catalogSearch(catalog, search) : []
  const found = showDemo ? (examples.length > 0 ? examples : catalog) : state.items
  list.innerHTML = found.length ? h('<ul class="editor-result-list" role="list">$0</ul>', found.map((anime) =>
    h('<li><button type="button" class="editor-result" data-action="pick" data-id="$0"><span class="editor-poster" aria-hidden="true">$1</span><span class="editor-result-copy"><strong>$2</strong><span class="editor-meta">$3</span></span><span class="editor-chevron" aria-hidden="true">›</span></button></li>',
      safe(anime.id), poster(anime), safe(anime.title), safe(editorMetadata(anime)))).join('')) :
    state.status === 'ready' ? '<div class="editor-no-results"><p>Kitsu nenašlo žádný odpovídající titul.</p><button type="button" class="button button-ghost" data-action="clear-title-search">Vymazat hledání</button></div>' : ''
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
  if (anime.episodes == null) return anime.genre
  const unit = { one: 'díl', few: 'díly' }[episodePlurals.select(anime.episodes)] || 'dílů'
  return `${anime.genre} · ${anime.episodes} ${unit}`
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
  dialog.innerHTML = h('<header class="editor-header"><div><h2 id="editor-title">$0</h2><p id="editor-description">$1</p></div><button type="button" class="button button-ghost editor-close" data-action="close">Zavřít</button></header><div class="editor-catalog" data-title-search><label class="field">Název anime<input type="search" id="title-search" placeholder="Např. Naruto" maxlength="100" autocomplete="off"></label><div data-editor-filters>$2</div><div class="editor-results-heading"><h3 data-catalog-heading>Katalog Kitsu</h3><span data-result-count role="status" aria-atomic="true"></span></div><div data-entry-results></div><button hidden type="button" class="button button-secondary" data-catalog-retry data-action="retry-search">Zkusit Kitsu znovu</button><p class="catalog-attribution">Data a plakáty: <a href="https://kitsu.app/" target="_blank" rel="noopener noreferrer">Kitsu</a></p></div><form id="entry-form"><div id="entry-fields"></div><p data-edit-message role="status" aria-atomic="true"></p></form>',
    id ? 'Upravit záznam' : 'Zapsat anime',
    id ? 'Změň stav, hodnocení nebo svou poznámku.' : 'Vyhledej titul v katalogu Kitsu.', renderCatalogFilters(filters, 'search'))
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
    description.textContent = 'Vyhledej titul v katalogu Kitsu.'
    catalogResults(dialog)
    return
  }
  const anime = byId(editId)
  if (!anime) return
  catalogPane.hidden = true
  form.hidden = false
  form.querySelector('[data-edit-message]').textContent = ''
  const record = entries.find((entry) => entry.anime_id === editId)
  const values = editorDrafts.get(dialog).get(editId) ?? record
  description.textContent = record ? 'Změň stav, hodnocení nebo svou poznámku.' : 'Zvol stav a případně doplň hodnocení.'
  const options = Object.entries(statuses).map(([id,label]) => h('<option value="$0"$1>$2</option>',
    id, id === (values?.status || 'completed') ? ' selected' : '', safe(label))).join('')
  box.innerHTML = h('<header class="editor-selected"><div><h3 id="editor-selected-title" tabindex="-1">$0</h3><p class="editor-meta">$1</p></div>$2</header><div class="editor-fields"><label class="field">Stav<select name="status">$3</select></label><div class="field"><label for="editor-rating">Hodnocení <small class="editor-optional">nepovinné</small></label><input id="editor-rating" type="number" name="rating" min="1" max="10" inputmode="numeric" aria-describedby="editor-rating-help" value="$4"><small class="editor-meta" id="editor-rating-help">Od 1 do 10</small></div><label class="field editor-notes"><span>Poznámka <small class="editor-optional">nepovinná</small></span><textarea name="note" rows="3" maxlength="1000">$5</textarea></label></div><div class="editor-actions"><button class="button button-primary" type="submit">$6</button></div>$7',
    safe(anime.title), safe(editorMetadata(anime)),
    dialog.dataset.mode === 'add' ? '<button type="button" class="button button-ghost" data-action="change-title">Vybrat jiný titul</button>' : '',
    options, safe(values?.rating ?? ''), safe(values?.note ?? ''),
    record ? 'Uložit změny' : 'Přidat do knihovny',
    record ? '<div class="editor-remove"><p class="editor-meta">Odebráním se smaže i hodnocení a poznámka.</p><button type="button" class="button button-ghost" data-action="remove">Odebrat z knihovny</button></div>' : '')
}
function account() {
  const dialog = document.querySelector('#account')
  const content = session?.user
    ? h('<p>Přihlášený účet: <strong>$0</strong></p><p>Záznamy tohoto účtu se ukládají do databáze. Místní demo je oddělené.</p><button class="button button-secondary" data-action="sign-out">Odhlásit se</button>', safe(session.user.email))
    : sync.configured
      ? '<form id="login-form" class="form-stack"><p>Na mobilu i PC použij stejný e-mail. Místní demo se do účtu automaticky nepřenáší.</p><label class="field">E-mail<input type="email" name="email" autocomplete="email" required></label><button class="button button-primary" type="submit">Poslat přihlašovací odkaz</button></form>'
      : '<p>Teď zkoušíš místní demo. Záznamy zůstávají jen v tomhle prohlížeči. Přihlášení a synchronizace vyžadují funkční připojení k databázi.</p>'
  dialog.innerHTML = h('<button type="button" class="button button-ghost" data-action="close">Zavřít</button><div class="account-box"><h2 id="account-title">$0</h2>$1<p role="status" data-account-message></p></div>', sync.configured ? 'Účet AniBest' : 'Místní demo', content)
  dialog.showModal()
}
function rememberDiscoveryDecision(anime, action) {
  recentDecisions.push({ anime, action })
  if (recentDecisions.length > 2) recentDecisions.shift()
}
async function discoveryAction(action, id) {
  const anime = available()[0]
  if (!anime || anime.id !== id || busy || (session?.user && !remoteReady)) return
  if (action === 'skip') {
    skipped.set(anime.id, anime)
    rememberDiscoveryDecision(anime, 'skip')
    discovery.displayedId = ''
    catalogView('[data-action="skip"]')
    if (!available().length && discovery.status === 'ready' && discovery.hasMore) void loadDiscoveryPage()
    return
  }
  const originalCard = document.querySelector('.discover-card')
  const originalFilters = discovery.filters
  const accountVersion = authVersion
  if (await mutate(normalizeEntry({anime_id: anime.id, anime: savedAnime(anime.id), status:'planned', rating:null, note:''}))) {
    if (accountVersion !== authVersion) return
    rememberDiscoveryDecision(anime, 'save')
    const visibleCard = document.querySelector('.discover-card')
    if (view === 'discover' && visibleCard?.dataset.animeId === anime.id) {
      const sameCard = visibleCard === originalCard && discovery.filters === originalFilters
      if (sameCard) discovery.displayedId = ''
      const focused = document.activeElement?.dataset
      const keepSaveFocus = sameCard && focused?.action === 'save-discovery' && focused.id === anime.id
      catalogView(keepSaveFocus ? '[data-action="save-discovery"]' : '')
      if (!available().length && discovery.status === 'ready' && discovery.hasMore) void loadDiscoveryPage()
    }
    show(anime.title + ' je v „Chci vidět“.')
  }
}
function wireSwipe() {
  const card = document.querySelector('.discover-card')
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
app.addEventListener('close', (event) => {
  if (event.target.id === 'editor') stopEditorSearch(event.target)
  if (redrawAfterDialog) { redrawAfterDialog = false; rerender('.page-title') }
}, true)
app.addEventListener('input', (event) => {
  if (event.target.id === 'title-search' && !editId) {
    search = event.target.value
    queueEditorSearch(event.target.closest('#editor'))
  }
})
app.addEventListener('change', (event) => {
  const select = event.target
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
  const btn = event.target.closest('button[data-action]')
  if (!btn) return
  const { action,id } = btn.dataset
  if (action === 'account') {
    if (loading) { show('Načítám knihovnu…'); return }
    return account()
  }
  if (action === 'close') return btn.closest('dialog').close()
  if (action === 'refresh') return refresh(true)
  if (action === 'filter') { filter = id; return rerender('[data-action="filter"][aria-pressed=true]') }
  if (action === 'add' || action === 'edit') {
    if (loading || busy || (session?.user && !remoteReady)) {
      show('Nejdřív načti svoji knihovnu.', true)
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
      editorDrafts.get(dialog).set(editId, { status: fields.get('status'), rating: fields.get('rating'), note: fields.get('note') })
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
  if (action === 'reset-skipped') {
    skipped.clear()
    recentDecisions.length = 0
    return catalogView('[data-action="skip"]')
  }
  if (action === 'skip' || action === 'save-discovery') return discoveryAction(action === 'skip' ? 'skip' : 'save', id)
  if (action === 'remove' && !busy && confirm('Odebrat anime i tvoji poznámku z knihovny?')) {
    if (await mutate(null,editId)) { rerender('.page-title'); show('Anime je odebrané.') }
  }
  if (action === 'sign-out') {
    btn.disabled = true
    try { await sync.signOut(); setSession(null) } catch {
      const box = document.querySelector('[data-account-message]')
      if (box) box.textContent = 'Odhlášení se nepodařilo.'
      btn.disabled = false
    }
  }
})
app.addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = event.target
  if (form.id === 'entry-form' && editId) {
    const data = new FormData(form)
    let entry
    try { entry = normalizeEntry({anime_id:editId,anime:savedAnime(editId),status:data.get('status'),rating:data.get('rating'),note:data.get('note')}) }
    catch (error) { form.querySelector('[data-edit-message]').textContent = error.message; return }
    if (await mutate(entry)) { filter = 'all'; rerender('.page-title'); show('Záznam je uložený.') }
  }
  if (form.id === 'login-form' && !loginBusy) {
    const button = form.querySelector('button')
    const box = document.querySelector('[data-account-message]')
    const destination = new URL(location.href)
    destination.search = ''
    destination.hash = ''
    loginBusy = true
    button.setAttribute('aria-disabled','true')
    box.textContent = 'Odesílám přihlašovací odkaz…'
    try {
      await sync.sendLink(new FormData(form).get('email').trim(), destination.href)
      box.textContent = 'Pokud odkaz dorazí, otevři ho ve stejném prohlížeči.'
    } catch { box.textContent = 'Odkaz se nepodařilo odeslat. Zkus to znovu za chvíli.' }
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
render()
if (sync.configured) {
  let authRevision = 0
  sync.onChange((next) => {
    ++authRevision
    setSession(next)
  })
  const initial = authRevision
  sync.session().then((next) => { if (initial === authRevision) setSession(next) })
    .catch(() => show('Přihlášení není dostupné.', true))
  window.addEventListener('focus', () => { if (!document.querySelector('dialog[open]')) void refresh() })
}
