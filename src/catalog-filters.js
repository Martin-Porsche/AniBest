import './catalog-filters.css'
import { tr } from './i18n.js'

const genres = [
  ['all', 'Všechny žánry', 'All genres'], ['action', 'Akční', 'Action'], ['adventure', 'Dobrodružné', 'Adventure'],
  ['comedy', 'Komedie', 'Comedy'], ['drama', 'Drama', 'Drama'], ['fantasy', 'Fantasy', 'Fantasy'],
  ['horror', 'Horor', 'Horror'], ['mystery', 'Mystérium', 'Mystery'], ['romance', 'Romantika', 'Romance'],
  ['science-fiction', 'Sci-fi', 'Sci-fi'], ['slice-of-life', 'Ze života', 'Slice of Life'], ['sports', 'Sport', 'Sports'],
]
const ages = [
  ['all', 'Všechna dostupná', 'All available'], ['G', 'G · Pro všechny', 'G · General audiences'],
  ['PG', 'PG · S dohledem', 'PG · Parental guidance'], ['R', 'R · Omezené publikum', 'R · Restricted'],
]
const sorts = [
  ['recommended', 'Pro tebe', 'For You'], ['popular', 'Podle popularity', 'Most popular'],
  ['recent', 'Od nejnovějších', 'Newest first'], ['rated', 'Nejlépe hodnocené', 'Highest rated'],
]
const sliders = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 5.5h12m-12 7h12"/><path d="M7 3.5v4m4 3v4" stroke-width="2"/></svg>'
const chevron = '<svg class="catalog-filter-chevron" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>'

function choice(options, value) {
  return options.some(([id]) => id === value) ? value : options[0][0]
}

function field(key, label, options, value) {
  const choices = options.map(([id, cs, en]) =>
    '<option value="' + id + '"' + (id === value ? ' selected' : '') + '>' + tr(cs, en) + '</option>').join('')
  return '<label class="catalog-filter-field"><span>' + label + '</span><select data-catalog-filter="' + key + '">' + choices + '</select></label>'
}

export function renderCatalogAge(rating) {
  return ages.slice(1).some(([code]) => code === rating)
    ? '<span class="catalog-age-code">Kitsu: ' + rating + '</span>' : ''
}

const discoverThemes = [
  ['all', 'All'], ['isekai', 'Isekai'], ['romantic-comedy', 'Romcom'],
  ['school-life', 'School Life'], ['supernatural', 'Supernatural'], ['mecha', 'Mecha'],
]

export function renderDiscoverGenres(selectedGenre = 'all') {
  const selected = choice(discoverThemes, selectedGenre)
  const buttons = discoverThemes.map(([id, name]) =>
    '<button class="button button-secondary catalog-genre" type="button" data-action="discover-genre" data-id="' + id
    + '" aria-pressed="' + (selected === id) + '"><span lang="en">' + name + '</span></button>').join('')
  return '<div class="catalog-genres" role="group" aria-label="' + tr('Témata anime', 'Anime themes') + '" data-discover-genre-list>' + buttons + '</div>'
}

export function renderCatalogFilters(filters = {}, scope = 'discover', options = {}) {
  const search = scope === 'search'
  const genre = choice(genres, filters?.genre)
  const age = choice(ages, filters?.age)
  const sort = choice(sorts, filters?.sort)
  const active = Number(age !== 'all') + Number(search ? genre !== 'all' : sort !== 'recommended')
  const count = search
    ? [tr('0 filtrů', '0 filters'), tr('1 filtr', '1 filter'), tr('2 filtry', '2 filters')][active]
    : [tr('Výchozí', 'Default'), tr('1 změna', '1 change'), tr('2 změny', '2 changes')][active]
  const reset = active
    ? '<button class="button button-ghost catalog-filter-reset" type="button" data-action="reset-catalog-filters">'
      + (search ? tr('Obnovit výchozí', 'Reset filters') : tr('Obnovit výchozí nastavení', 'Reset settings')) + '</button>' : ''
  return '<details class="catalog-filters" data-catalog-filters="' + (search ? 'search' : 'discover') + '"' + (options?.open ? ' open' : '') + '>'
    + '<summary class="catalog-filter-summary" data-catalog-filter-toggle><span class="catalog-filter-label">' + sliders
    + '<span>' + (search ? tr('Filtry', 'Filters') : tr('Další nastavení', 'More settings')) + '</span></span>'
    + '<span class="catalog-filter-count' + (active ? ' is-active' : '') + '">' + count + '</span>' + chevron + '</summary>'
    + '<div class="catalog-filter-controls">' + (search ? field('genre', tr('Žánr', 'Genre'), genres, genre) : '')
    + field('age', tr('Věkové označení Kitsu', 'Kitsu age rating'), ages, age)
    + (search ? '' : field('sort', tr('Řazení', 'Sort by'), sorts, sort)) + '</div>' + reset + '</details>'
}
