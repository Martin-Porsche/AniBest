import './styles.css'
import './editor.css'
import { renderLibrary } from './library-view.js'
import { renderDiscover } from './discover-view.js'
import brandMark from './anibest-mark.svg?no-inline'
import { catalog, statuses, catalogSearch, filterDiscovery, normalizeEntry } from './domain.js'
import { sync } from './sync.js'

const app = document.querySelector('#app')
const guestKey = 'anibest:demo:v1'
const tabs = { library: 'Moje anime', discover: 'Objevovat' }
const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const byId = (id) => catalog.find((anime) => anime.id === id)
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
let skipped = new Set()
let loading = false
let busy = false
let loadVersion = 0
let authVersion = 0
let redrawAfterDialog = false
let remoteReady = false
let loginBusy = false

function cover(anime) {
  const color = /^#[0-9a-f]{6}$/i.test(anime.accent || '') ? anime.accent : '#586f75'
  return h('<div class="anime-cover" style="--cover:$0" aria-hidden="true"><span>ANIBEST / $1</span><strong>$2</strong></div>', color, String(catalog.indexOf(anime) + 1).padStart(2, '0'), safe(anime.title))
}
function h(template, ...values) {
  return template.replace(/\$(\d+)/g, (_, position) => String(values[Number(position)] ?? ''))
}
function library() {
  return renderLibrary({ entries, filter, loading, remoteReady, isSignedIn: Boolean(session?.user), statuses, byId, cover, safe, h })
}
function available() { return filterDiscovery(catalog, entries, skipped) }
function discover() {
  return renderDiscover({ available: available(), loading, remoteReady, isSignedIn: Boolean(session?.user), skippedCount: skipped.size, cover, safe, h })
}
function render() {
  app.innerHTML = h('<div class="app-shell"><header class="site-header"><a href="#library" class="brand"><img class="brand-mark" src="$3" alt="" width="34" height="34">AniBest</a><div class="top-actions"><button class="button button-ghost" data-action="account">$1</button></div><nav class="main-nav" aria-label="Hlavní navigace">$0</nav></header><main id="obsah" class="workspace" tabindex="-1"><p id="feedback" class="status-message" role="status" aria-atomic="true"></p>$2</main></div><dialog class="dialog" id="editor" aria-labelledby="editor-title"></dialog><dialog class="dialog" id="account" aria-labelledby="account-title"></dialog>',
    Object.entries(tabs).map(([id,label]) => h('<a href="#$0" class="nav-link"$1>$2</a>', id, id === view ? ' aria-current="page"' : '', label)).join(''),
    session?.user ? 'Účet' : sync.configured ? 'Přihlásit se' : 'Místní demo',
    view === 'library' ? library() : discover(), brandMark)
  document.title = tabs[view] + ' · AniBest'
  if (busy) setBusy(true)
  if (view === 'discover') wireSwipe()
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
    const checked = next.map(normalizeEntry).filter((entry) => byId(entry.anime_id))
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
  entries = id ? [] : guestEntries()
  remoteReady = false
  loading = false
  if (id) void refresh(true)
  else rerender('.page-title')
}
const episodePlurals = new Intl.PluralRules('cs')
const editorDrafts = new WeakMap()
function editorMetadata(anime) {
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
  dialog.setAttribute('aria-describedby', 'editor-description')
  dialog.innerHTML = h('<header class="editor-header"><div><h2 id="editor-title">$0</h2><p id="editor-description">$1</p></div><button type="button" class="button button-ghost editor-close" data-action="close">Zavřít</button></header><div class="editor-catalog" data-title-search><label class="field">Název anime<input type="search" id="title-search" placeholder="Např. Šesté nebe" autocomplete="off"></label><div class="editor-results-heading"><h3>Katalog</h3><span data-result-count role="status" aria-atomic="true"></span></div><div data-entry-results></div></div><form id="entry-form"><div id="entry-fields"></div><p data-edit-message role="status" aria-atomic="true"></p></form>',
    id ? 'Upravit záznam' : 'Zapsat anime',
    id ? 'Změň stav, hodnocení nebo svou poznámku.' : 'Vyber titul z testovacího katalogu.')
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
    description.textContent = 'Vyber titul z testovacího katalogu.'
    const found = catalogSearch(catalog, search)
    dialog.querySelector('[data-result-count]').textContent = 'Počet titulů: ' + found.length
    dialog.querySelector('[data-entry-results]').innerHTML = found.length ? h('<ul class="editor-result-list" role="list">$0</ul>', found.map((anime) =>
      h('<li><button type="button" class="editor-result" data-action="pick" data-id="$0"><span class="editor-result-copy"><strong>$1</strong><span class="editor-meta">$2</span></span><span class="editor-chevron" aria-hidden="true">›</span></button></li>',
        safe(anime.id), safe(anime.title), safe(editorMetadata(anime)))).join('')) :
      '<div class="editor-no-results"><p>V katalogu není žádný odpovídající titul.</p><button type="button" class="button button-ghost" data-action="clear-title-search">Vymazat hledání</button></div>'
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
async function discoveryAction(action) {
  const anime = available()[0]
  if (!anime || busy || (session?.user && !remoteReady)) return
  if (action === 'skip') { skipped.add(anime.id); rerender('[data-action="skip"]'); return }
  if (await mutate(normalizeEntry({anime_id: anime.id, status:'planned', rating:null, note:''}))) {
    rerender('[data-action="save-discovery"]')
    show(anime.title + ' je v „Chci vidět“.')
  }
}
function wireSwipe() {
  const card = document.querySelector('.discover-card')
  if (!card) return
  let start
  card.addEventListener('pointerdown', (event) => {
    if (busy || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return
    start = {id:event.pointerId, x:event.clientX, y:event.clientY}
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
    start = null
    card.style.transform = ''
    if (event.type === 'pointerup' && Math.abs(dx) >= 55 && Math.abs(dx) >= Math.abs(dy) * 1.3) void discoveryAction(dx > 0 ? 'save' : 'skip')
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) card.addEventListener(event,end)
}
app.addEventListener('close', () => {
  if (redrawAfterDialog) { redrawAfterDialog = false; rerender('.page-title') }
}, true)
app.addEventListener('input', (event) => {
  if (event.target.id === 'title-search' && !editId) { search = event.target.value; renderEntryFields() }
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
    input.focus()
    return
  }
  if (action === 'reset-skipped') { skipped.clear(); return rerender('[data-action="skip"]') }
  if (action === 'skip' || action === 'save-discovery') return discoveryAction(action === 'skip' ? 'skip' : 'save')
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
    try { entry = normalizeEntry({anime_id:editId,status:data.get('status'),rating:data.get('rating'),note:data.get('note')}) }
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
  if (next !== view) { route(); rerender('.page-title') }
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
