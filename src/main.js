import './styles.css'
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
function cards() {
  const visible = entries.filter((entry) => filter === 'all' || filter === entry.status)
  if (loading) return '<div class="empty-state"><p>Načítám knihovnu…</p></div>'
  if (session?.user && !remoteReady) return '<div class="empty-state"><h2>Knihovna není dostupná</h2><p>Zkus obnovit připojení.</p><button class="button button-secondary" data-action="refresh">Zkusit znovu</button></div>'
  if (!visible.length) return '<div class="empty-state"><h2>Tady zatím nic není</h2><p>Přidej anime z katalogu nebo objev něco nového.</p><button class="button button-primary" data-action="add">Zapsat anime</button></div>'
  return h('<div class="watchlist-grid">$0</div>', visible.map((entry) => {
    const anime = byId(entry.anime_id)
    if (!anime) return ''
    return h('<article class="anime-card">$0<div class="anime-card-body"><p class="status-chip">$1</p><h2 class="anime-title">$2</h2><p class="anime-meta">$3$4</p>$5<div class="entry-actions"><button class="button button-secondary" data-action="edit" data-id="$6" aria-label="Upravit $2">Upravit</button></div></div></article>',
      cover(anime), safe(statuses[entry.status]), safe(anime.title), safe(anime.genre),
      entry.rating == null ? '' : h(' · $0/10', safe(entry.rating)),
      entry.note ? h('<p class="note">$0</p>', safe(entry.note)) : '', safe(anime.id))
  }).join(''))
}
function library() {
  const counts = Object.entries(statuses).map(([id,label]) => h(
    '<div class="summary-card"><span class="summary-label">$0</span><strong class="summary-value">$1</strong></div>',
    safe(label), loading ? '–' : entries.filter((entry) => entry.status === id).length))
  const filters = [['all','Všechno'], ...Object.entries(statuses)].map(([id,label]) => h(
    '<button class="button button-secondary" data-action="filter" data-id="$0" aria-pressed="$1">$2</button>',
    safe(id), filter === id, safe(label))).join('')
  return h('<header class="section-header"><div><p class="page-kicker">Tvoje knihovna</p><h1 class="page-title" tabindex="-1">Moje anime</h1><p class="page-description">Co sleduješ, co máš v plánu a co už máš za sebou.</p></div><button class="button button-primary" data-action="add">+ Zapsat anime</button></header><div class="summary-grid">$0</div><div class="toolbar" role="group" aria-label="Stav anime">$1</div>$2', counts.join(''), filters, cards())
}
function available() { return filterDiscovery(catalog, entries, skipped) }
function discover() {
  const anime = available()[0]
  const intro = '<header class="section-header"><div><p class="page-kicker">Testovací katalog</p><h1 class="page-title" tabindex="-1">Objevovat</h1><p class="page-description">Doprava uložit, doleva přeskočit. Fungují i tlačítka.</p></div></header>'
  if (loading || (session?.user && !remoteReady)) return intro + '<div class="empty-state"><p>Nejdřív potřebuju načíst tvoji knihovnu.</p><button class="button button-secondary" data-action="refresh">Obnovit knihovnu</button></div>'
  if (!anime) return intro + h('<div class="empty-state"><h2 tabindex="-1">Pro dnešek hotovo</h2><p>Prošel jsi celý testovací katalog.</p>$0</div>', skipped.size ? '<button class="button button-secondary" data-action="reset-skipped">Ukázat přeskočené znovu</button>' : '')
  return intro + h('<div class="discover-layout"><article class="discover-card anime-card">$0<div class="anime-card-body"><h2 class="anime-title">$1</h2><p class="anime-meta">$2 · $3 dílů</p><p>$4</p></div></article><div class="discover-actions"><button class="button button-secondary" data-action="skip">← Přeskočit</button><button class="button button-primary" data-action="save-discovery">Uložit →</button></div></div>',
    cover(anime), safe(anime.title), safe(anime.genre), safe(anime.episodes), safe(anime.description))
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
  document.querySelectorAll('[data-action="save-discovery"],[data-action="skip"],[data-action="remove"],#entry-form button[type=submit]').forEach((btn) => { if (next) btn.setAttribute('aria-disabled','true'); else btn.removeAttribute('aria-disabled') })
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
function editor(id = '') {
  editId = id
  search = ''
  const dialog = document.querySelector('#editor')
  dialog.innerHTML = h('<button type="button" class="button button-ghost" data-action="close">Zavřít</button><h2 id="editor-title">$0</h2><div class="form-stack">$1<form id="entry-form"><div id="entry-fields"></div><p data-edit-message role="status"></p></form></div>',
    id ? 'Upravit záznam' : 'Zapsat anime',
    id ? '' : '<label class="field" data-title-search>Najdi titul v testovacím katalogu<input type="search" id="title-search" autocomplete="off"></label>')
  renderEntryFields()
  dialog.showModal()
  dialog.querySelector('#title-search, select')?.focus()
}
function renderEntryFields() {
  const box = document.querySelector('#entry-fields')
  if (editId && !byId(editId)) return
  if (!editId) {
    const found = catalogSearch(catalog, search)
    box.innerHTML = found.length ? h('<div class="form-stack">$0</div>', found.map((anime) => h('<button type="button" class="button button-secondary" data-action="pick" data-id="$0">$1</button>', safe(anime.id), safe(anime.title))).join('')) : '<p>V testovacím katalogu tenhle titul není.</p>'
    return
  }
  const record = entries.find((entry) => entry.anime_id === editId)
  box.innerHTML = h('<h3>$0</h3><div class="form-stack"><label class="field">Stav<select name="status">$1</select></label><label class="field">Hodnocení (nepovinné, 1–10)<input type="number" name="rating" min="1" max="10" inputmode="numeric" value="$2"></label><label class="field">Poznámka (nepovinná)<textarea name="note" rows="3" maxlength="1000">$3</textarea></label><div class="entry-actions"><button class="button button-primary" type="submit">Uložit záznam</button>$4</div></div>',
    safe(byId(editId).title), Object.entries(statuses).map(([id,label]) => h('<option value="$0"$1>$2</option>', id, id === (record?.status || 'completed') ? ' selected' : '', label)).join(''),
    safe(record?.rating ?? ''), safe(record?.note ?? ''), record ? '<button type="button" class="button button-ghost" data-action="remove">Odebrat z knihovny</button>' : '')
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
  if (action === 'pick') {
    editId = id
    document.querySelector('[data-title-search]').hidden = true
    renderEntryFields()
    document.querySelector('#editor select')?.focus()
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
