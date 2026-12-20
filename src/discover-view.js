import './discover-view.css'
import { renderCatalogFilters, renderCatalogAge, renderDiscoverGenres } from './catalog-filters.js'

const arrowLeft = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8H3m0 0 4 4M3 8l4-4"/></svg>'
const arrowRight = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10m0 0-4-4m4 4-4 4"/></svg>'
const episodesPlural = new Intl.PluralRules('cs')

export function renderDiscover({ available, loading, remoteReady, isSignedIn, skippedCount, catalogStatus,
  useDemo, hasMore, pendingAction, poster, safe, h, filters, filtersOpen, personalized }) {
  const anime = available[0]
  const hasCard = anime && !loading && (!isSignedIn || remoteReady)
  const intro = h(
    '<header class="discover-intro"><div class="discover-heading"><h1 class="page-title" tabindex="-1">Objevovat</h1><p class="discover-catalog catalog-attribution">$0</p></div>$1</header>',
    useDemo ? 'Testovací katalog (náhrada)' : 'Katalog a plakáty: <a href="https://kitsu.app/" target="_blank" rel="noopener noreferrer">Kitsu</a>',
    hasCard ? '<p class="discover-gesture" id="discover-gesture">Tahem doleva přeskočíš, doprava uložíš.</p>' : '',
  )
  const panel = renderCatalogFilters(filters, 'discover', { open: filtersOpen })
  const genres = renderDiscoverGenres(filters?.genre)
  const view = (body) => h('<section class="discover-view">$0$1$2$3</section>', intro, genres, panel, body)

  if (loading) return view('<div class="empty-state"><p role="status">Načítám knihovnu.</p></div>')
  if (isSignedIn && !remoteReady) {
    return view('<div class="empty-state"><h2 tabindex="-1">Knihovna není dostupná</h2><p>Až se načte, můžu ti ukázat tituly, které v ní ještě nemáš.</p><button class="button button-secondary" type="button" data-action="refresh">Obnovit knihovnu</button></div>')
  }
  const retry = '<button class="button button-secondary" type="button" data-action="catalog-retry">Zkusit Kitsu znovu</button>'
  const next = '<button class="button button-secondary" type="button" data-action="catalog-next">Načíst další tituly</button>'
  const repeat = skippedCount ? '<button class="button button-ghost" type="button" data-action="reset-skipped">Ukázat přeskočené znovu</button>' : ''
  if (!anime) {
    if (catalogStatus === 'idle' || catalogStatus === 'loading') {
      const pending = ['catalog-next', 'catalog-retry'].includes(pendingAction)
        ? h('<button class="button button-secondary" type="button" data-action="$0" aria-disabled="true">Načítám…</button>', pendingAction)
        : ''
      return view(h('<div class="empty-state"><p>Načítám tituly z Kitsu.</p>$0</div>', pending))
    }
    if (catalogStatus === 'error') {
      return view(h('<div class="empty-state"><h2 tabindex="-1">Kitsu teď není dostupné</h2><p>$0</p><div class="catalog-actions">$1$2</div></div>', useDemo ? 'V testovací nabídce už další titul není.' : 'Výsledky s tímto nastavením teď nejdou načíst.', retry, repeat))
    }
    if (hasMore) {
      return view(h('<div class="empty-state"><h2 tabindex="-1">V této várce teď nic není</h2><p>Zkus další tituly z Kitsu.</p><div class="catalog-actions">$0$1</div></div>', next, repeat))
    }
    if ((filters?.genre && filters.genre !== 'all') || (filters?.age && filters.age !== 'all')) {
      return view(h('<div class="empty-state"><h2 tabindex="-1">Žádný další titul neodpovídá filtrům</h2><p>Zkus změnit žánr nebo věkové hodnocení.</p>$0</div>', repeat))
    }
    return view(h('<div class="empty-state"><h2 tabindex="-1">V nabídce už další anime není</h2><p>$0</p>$1</div>',
      skippedCount ? 'Přeskočené tituly můžeš projít znovu.' : 'Všechny načtené tituly už máš v knihovně.', repeat))
  }
  const tone = /^#[0-9a-f]{6}$/i.test(anime.accent || '') ? anime.accent : '#586f75'
  const unit = { one: 'díl', few: 'díly' }[episodesPlural.select(anime.episodes)] || 'dílů'
  const metadata = anime.episodes == null ? anime.genre : `${anime.genre} · ${anime.episodes} ${unit}`
  const artwork = poster(anime, true)
  const notice = catalogStatus === 'error' ? h('<div class="catalog-notice"><p>Kitsu se nepodařilo načíst. $0</p>$1</div>',
    useDemo ? 'Teď vidíš ukázkové tituly bez plakátů.' : 'Můžeš dál procházet už načtené tituly.', retry) : ''
  const ranking = personalized === true && !useDemo && (filters?.sort ?? 'recommended') === 'recommended'
    ? '<p class="discover-ranking">Pořadí zohledňuje tvoji knihovnu a nedávná přeskočení.</p>' : ''
  const synopsis = anime.description
    ? h('<details class="catalog-synopsis"><summary>Celý popis</summary><p>$0</p></details>', safe(anime.description)) : ''
  return view(h(
    '<div class="discover-stage"><article class="discover-card$0" data-anime-id="$1" aria-labelledby="discover-title" aria-describedby="discover-gesture"><div class="discover-art$2" style="--discover-tone:$3" aria-hidden="true"><span class="discover-emblem"></span>$4</div><div class="discover-content"><p class="anime-meta catalog-title-meta">$5$12</p><h2 class="anime-title" id="discover-title" tabindex="-1">$6</h2><p class="discover-description">$7</p></div></article></div><div class="discover-actions"><button class="button button-secondary" type="button" data-action="skip" data-id="$1">$8<span>Přeskočit</span></button><button class="button button-primary" type="button" data-action="save-discovery" data-id="$1"><span>Do „Chci vidět“</span>$9</button></div>$13$10$11',
    artwork ? ' has-catalog-poster' : '', safe(anime.id), artwork ? ' catalog-discovery-art' : '', tone, artwork,
    safe(metadata), safe(anime.title), safe(anime.description || 'Popis není k dispozici.'), arrowLeft, arrowRight, synopsis, notice, renderCatalogAge(anime.ageRating), ranking,
  ))
}
