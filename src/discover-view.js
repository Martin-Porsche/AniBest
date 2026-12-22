import './discover-view.css'
import { renderCatalogFilters, renderCatalogAge, renderDiscoverGenres } from './catalog-filters.js'
import { currentLocale, localizeGenre, localizeSynopsis, tr } from './i18n.js'

const arrowLeft = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8H3m0 0 4 4M3 8l4-4"/></svg>'
const arrowRight = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10m0 0-4-4m4 4-4 4"/></svg>'
const episodesPlural = { cs: new Intl.PluralRules('cs'), en: new Intl.PluralRules('en') }

function episodeText(episodes) {
  if (episodes == null) return ''
  const form = (episodesPlural[currentLocale] ?? episodesPlural.en).select(episodes)
  const unit = form === 'one' ? tr('díl', 'episode') : tr(form === 'few' ? 'díly' : 'dílů', 'episodes')
  return new Intl.NumberFormat(currentLocale).format(episodes) + ' ' + unit
}

export function describeDiscoveryAction(decision) {
  const title = decision?.anime?.title
  if (typeof title !== 'string' || !title) return ''
  return decision.action === 'save' ? tr('Uloženo „' + title + '“', 'Saved “' + title + '”') :
    decision.action === 'skip' ? tr('Přeskočeno „' + title + '“', 'Skipped “' + title + '”') : ''
}

export function renderDiscover({ available, loading, remoteReady, isSignedIn, skippedCount, catalogStatus,
  useDemo, hasMore, pendingAction, poster, safe, h, filters, filtersOpen, personalized, lastAction, loadingNext, cameoArtwork = '' }) {
  const anime = available[0]
  const hasCard = anime && !loading && (!isSignedIn || remoteReady)
  const placeholder = !hasCard && catalogStatus === 'loading' &&
    !['catalog-next', 'catalog-retry'].includes(pendingAction) && !loading && (!isSignedIn || remoteReady)
  const attribution = useDemo
    ? tr('Testovací katalog', 'Demo catalog')
    : h('$0 <a href="https://kitsu.app/" target="_blank" rel="noopener noreferrer">Kitsu</a>', tr('Katalog a plakáty:', 'Catalog and posters:'))
  const intro = h(
    '<header class="discover-intro"><h1 class="page-title" tabindex="-1">$0</h1></header>',
    tr('Objevovat', 'Discover'),
  )
  const gesture = hasCard
    ? h('<p class="discover-gesture" id="discover-gesture">$0</p>',
      tr('Tahem doleva přeskočíš, doprava uložíš.', 'Swipe left to skip, right to save.')) : ''
  const source = h('<p class="discover-catalog catalog-attribution">$0</p>', attribution)
  const panel = renderCatalogFilters(filters, 'discover', { open: filtersOpen })
  const genres = renderDiscoverGenres(filters?.genre)
  const lastResult = describeDiscoveryAction(lastAction)
  const undo = lastResult && !loading && (!isSignedIn || remoteReady)
    ? h('<div class="discover-undo"><p id="discover-last-action" title="$0">$0</p><button class="button button-ghost" type="button" data-action="undo-discovery" aria-describedby="discover-last-action">$1</button></div>',
      safe(lastResult), tr('Vrátit', 'Undo')) : ''
  const view = (body, inlineUndo = false) => h(
    '<section class="discover-view">$0<div class="discover-workbench"><div class="discover-controls">$1$2</div><div class="discover-deck">$3$4$5</div></div></section>',
    intro, genres, panel, body, inlineUndo ? '' : undo, source,
  )

  if (loading) return view(h('<div class="empty-state"><p role="status">$0</p></div>', tr('Načítám knihovnu.', 'Loading your library.')))
  if (isSignedIn && !remoteReady) {
    return view(h('<div class="empty-state"><h2 tabindex="-1">$0</h2><p>$1</p><button class="button button-secondary" type="button" data-action="refresh">$2</button></div>',
      tr('Knihovna není dostupná', 'Your library is unavailable'),
      tr('Až se načte, můžu ti ukázat tituly, které v ní ještě nemáš.', 'Once it loads, you’ll see titles you haven’t saved yet.'),
      tr('Obnovit knihovnu', 'Reload library')))
  }
  const retry = h('<button class="button button-secondary" type="button" data-action="catalog-retry">$0</button>', tr('Zkusit Kitsu znovu', 'Retry Kitsu'))
  const next = h('<button class="button button-secondary" type="button" data-action="catalog-next">$0</button>', tr('Načíst další tituly', 'Load more titles'))
  const repeat = skippedCount ? h('<button class="button button-ghost" type="button" data-action="reset-skipped">$0</button>',
    tr('Ukázat přeskočené znovu', 'Show skipped titles again')) : ''
  if (placeholder) {
    return view(h('<div class="discover-stage" aria-hidden="true"><article class="discover-card discover-card-loading"><div class="discover-art"><span class="discover-emblem"></span></div><div class="discover-content"><p class="anime-meta catalog-title-meta"><span class="discover-meta-text"></span></p><h2 class="anime-title"></h2><p class="discover-description">$0</p></div></article></div><div class="discover-actions"><button class="button button-secondary" type="button" disabled>$1<span>$2</span></button><button class="button button-primary" type="button" disabled><span>$3</span>$4</button></div>$5$6',
      loadingNext ? tr('Načítám další tituly.', 'Loading more titles.') : tr('Načítám tituly z Kitsu.', 'Loading titles from Kitsu.'), arrowLeft, tr('Přeskočit', 'Skip'), tr('Do „Chci vidět“', 'Add to Watchlist'), arrowRight, undo, gesture), true)
  }
  if (!anime) {
    if (catalogStatus === 'idle' || catalogStatus === 'loading') {
      const pending = ['catalog-next', 'catalog-retry'].includes(pendingAction)
        ? h('<button class="button button-secondary" type="button" data-action="$0" aria-disabled="true">$1</button>', pendingAction, tr('Načítám…', 'Loading…'))
        : ''
      return view(h('<div class="empty-state"><p>$0</p>$1</div>', tr('Načítám tituly z Kitsu.', 'Loading titles from Kitsu.'), pending))
    }
    if (catalogStatus === 'error') {
      return view(h('<div class="empty-state"><h2 tabindex="-1">$0</h2><p>$1</p><div class="catalog-actions">$2$3</div></div>',
        tr('Kitsu teď není dostupné', 'Kitsu is unavailable right now'),
        useDemo ? tr('V testovací nabídce už další titul není.', 'There are no more titles in the demo catalog.')
          : tr('Výsledky s tímto nastavením teď nejdou načíst.', 'Results for these settings couldn’t be loaded.'), retry, repeat))
    }
    if (hasMore) {
      return view(h('<div class="empty-state"><h2 tabindex="-1">$0</h2><p>$1</p><div class="catalog-actions">$2$3</div></div>',
        tr('V této várce teď nic není', 'No more titles in this batch'),
        tr('Zkus další tituly z Kitsu.', 'Try loading another batch from Kitsu.'), next, repeat))
    }
    if ((filters?.genre && filters.genre !== 'all') || (filters?.age && filters.age !== 'all')) {
      return view(h('<div class="empty-state"><h2 tabindex="-1">$0</h2><p>$1</p>$2</div>',
        tr('Žádný další titul neodpovídá filtrům', 'No more titles match your filters'),
        tr('Zkus změnit téma nebo věkové označení.', 'Try changing the theme or age rating.'), repeat))
    }
    return view(h('<div class="empty-state"><h2 tabindex="-1">$0</h2><p>$1</p>$2</div>',
      tr('V nabídce už další anime není', 'No more anime to discover'),
      skippedCount ? tr('Přeskočené tituly můžeš projít znovu.', 'You can revisit the titles you skipped.')
        : tr('Pokračování se nabídne, až máš v knihovně předchozí řady.', 'Later seasons appear once their earlier seasons are in your library.'), repeat))
  }
  if (cameoArtwork) {
    return view(h(
      '<div class="discover-stage"><article class="discover-card discover-cameo" data-discovery-cameo aria-labelledby="discover-title" aria-describedby="discover-gesture"><div class="discover-art catalog-discovery-art" aria-hidden="true"><span class="discover-emblem"></span><img class="catalog-poster" src="$0" alt="" width="500" height="667" decoding="async" draggable="false"></div><div class="discover-content"><p class="anime-meta catalog-title-meta"><span class="discover-meta-text">$1</span></p><h2 class="anime-title" id="discover-title" tabindex="-1">Charlie Kirk</h2><p class="discover-description">$2</p></div></article></div><div class="discover-actions"><button class="button button-primary discover-cameo-continue" type="button" data-action="dismiss-discovery-cameo" aria-describedby="discover-title"><span>$3</span>$4</button></div>$5<p class="discover-gesture" id="discover-gesture">$6</p><p class="catalog-attribution discover-cameo-credit"><a href="./credits/charlie-kirk.txt" target="_blank" rel="noopener">$7</a></p>',
      safe(cameoArtwork), tr('Bonusová karta', 'Bonus card'),
      tr('Neukládá se do knihovny.', 'Not saved to your watchlist.'),
      tr('Pokračovat na anime', 'Continue to anime'), arrowRight, undo,
      tr('Tahem na libovolnou stranu pokračuješ.', 'Swipe either way to continue.'),
      tr('Foto: Gage Skidmore', 'Photo: Gage Skidmore'),
    ), true)
  }
  const tone = /^#[0-9a-f]{6}$/i.test(anime.accent || '') ? anime.accent : '#586f75'
  const metadata = [localizeGenre(anime.genre), episodeText(anime.episodes)].filter(Boolean).join(' · ')
  const artwork = poster(anime, true)
  const notice = catalogStatus === 'error' ? h('<div class="catalog-notice"><p>$0 $1</p>$2</div>',
    tr('Kitsu se nepodařilo načíst.', 'Kitsu couldn’t be loaded.'),
    useDemo ? tr('Teď vidíš ukázkové tituly bez plakátů.', 'You’re seeing demo titles without posters.')
      : tr('Můžeš dál procházet už načtené tituly.', 'You can keep browsing the titles already loaded.'), retry) : ''
  const ranking = !useDemo && (filters?.sort ?? 'recommended') === 'recommended'
    ? h('<p class="discover-ranking">$0</p>', personalized
      ? tr('Pořadí reaguje na tvoji knihovnu a poslední volby.', 'This order adapts to your library and recent choices.')
      : tr('Zkus něco uložit nebo přeskočit. Výběr se přizpůsobí.', 'Save or skip titles to shape what comes next.')) : ''
  const description = localizeSynopsis(anime)
  const synopsis = h('<details class="catalog-synopsis"><summary>$0</summary><p><strong>$1</strong></p>$3<p>$2</p></details>',
    tr('Podrobnosti o anime', 'Anime details'), safe(anime.title),
    safe(description || tr('Popis není k dispozici.', 'No description available.')),
    metadata ? h('<p>$0</p>', safe(metadata)) : '')
  return view(h(
    '<div class="discover-stage"><article class="discover-card$0" data-anime-id="$1" aria-labelledby="discover-title" aria-describedby="discover-gesture"><div class="discover-art$2" style="--discover-tone:$3" aria-hidden="true"><span class="discover-emblem"></span>$4</div><div class="discover-content"><p class="anime-meta catalog-title-meta"><span class="discover-meta-text">$5</span>$12</p><h2 class="anime-title" id="discover-title" tabindex="-1">$6</h2><p class="discover-description">$7</p></div></article></div><div class="discover-actions"><button class="button button-secondary" type="button" data-action="skip" data-id="$1" aria-describedby="discover-title">$8<span>$14</span></button><button class="button button-primary" type="button" data-action="save-discovery" data-id="$1" aria-describedby="discover-title"><span>$15</span>$9</button></div>$16$17$10$13$11',
    artwork ? ' has-catalog-poster' : '', safe(anime.id), artwork ? ' catalog-discovery-art' : '', tone, artwork,
    safe(metadata), safe(anime.title), safe(description || tr('Popis není k dispozici.', 'No description available.')),
    arrowLeft, arrowRight, synopsis, notice, renderCatalogAge(anime.ageRating), ranking,
    tr('Přeskočit', 'Skip'), tr('Do „Chci vidět“', 'Add to Watchlist'), undo, gesture,
  ), true)
}
