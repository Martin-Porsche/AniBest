# AniBest

Osobní anime knihovna pro mobil i počítač s vyhledáváním skutečných anime a plakátů ve veřejném katalogu Kitsu.

- **Moje anime:** najdi titul, zapiš ho jako dokoukaný, nebo změň stav, hodnocení a poznámku.
- **Objevovat:** swipe doprava nebo Uložit přidá titul do Chci vidět. Doleva nebo Přeskočit přejde na další titul. Uložené tituly se znovu nenabídnou.

## Filtry katalogu

V **Objevovat** vyber téma tlačítkem nad kartou: Isekai, Romcom, School Life, Supernatural nebo Mecha. **All** zruší výběr tématu. Romcom spojuje tituly, které Kitsu řadí zároveň do Romance a Komedie. V **Další nastavení** zůstává věkové označení Kitsu (**G**, **PG**, **R**) a řazení. Při hledání titulu v knihovně vybíráš žánr i věk v původních Filtrech. Označení přebíráme od Kitsu, nejde o místní oficiální věkové limity.

V **Objevovat** je výchozí řazení **Pro tebe**. Zohledňuje žánry z knihovny, stav sledování a hodnocení. Přeskočení je slabší signál a platí jen v aktuální relaci. Bez historie se míchají známé a novější tituly z Kitsu. V každé nové relaci se výběr může lišit; během procházení aktuální karta neskáče. Uložení má okamžitý vliv, přeskočení je slabší signál. Můžeš také vybrat nepřizpůsobené řazení podle popularity, data vydání nebo hodnocení Kitsu. Věkové a žánrové filtry platí ve všech režimech.

Při přeskočení nebo uložení má další karta při stejné šířce stejnou výšku. Celý název a popis najdeš v **Podrobnosti o anime** (**Anime details**) pod tlačítky.

## Katalog a výpadky připojení

Vyhledávání a nabídky v Objevovat používají veřejný [katalog Kitsu](https://kitsu.app/). Plakáty se načítají ze serveru Kitsu. Viz [dokumentaci API Kitsu](https://hummingbird-me.github.io/api-docs/). Katalogové API Kitsu dostává hledaný název a parametry katalogu. Pořadí se počítá v prohlížeči; API nedostává obsah knihovny, odvozené preference, jednotlivá hodnocení, poznámky ani přihlašovací údaje. Při zobrazení plakátu si prohlížeč vyžádá konkrétní obrázek; server obrázků tedy může vidět jeho identifikátor, nikoli celý obsah knihovny, poznámky ani identitu účtu.

Při výpadku Kitsu zůstane dotaz v editoru a hned pod ním lze vyhledávání zopakovat. Fiktivní ukázkové tituly v editoru se zobrazí jen po výslovném výběru. S uloženým titulem zůstávají jeho základní údaje, takže knihovna nemusí znovu kontaktovat Kitsu, aby je zobrazila. Dříve uložené místní záznamy jsou dostupné i bez něj. K načtení knihovny účtu je potřeba Supabase a plakáty bez připojení nemusejí být dostupné.

## Rozběhnutí na počítači

Vyžaduje Node.js 20.19+ nebo 22.12+ (doporučeno Node.js 24).

1. `npm ci`
2. `npm run dev`
3. Otevři adresu vypsanou v terminálu.

Bez konfigurace se spustí **místní demo**. Záznamy se ukládají jen do aktuálního prohlížeče, nejsou sdílené s účtem a automaticky se do něj nepřenášejí. Demo neodesílá e-maily.

Ověření: `npm test` a `npm run build`.

## Zapnutí účtu a synchronizace

1. Připrav pro AniBest samostatný Supabase projekt. Před prvním spuštěním účtu aplikuj všechny soubory v `supabase/migrations/` v pořadí podle čísel `202612200001` až `202612220005` (watchlist, katalog, epizody, soukromý profil, souběžné úpravy). U existující databáze aplikuj jen dosud nepoužité migrace. Každý přihlášený má přístup jen ke svým řádkům.
2. Zkopíruj `.env.example` do `.env.local` a nastav `VITE_SUPABASE_URL` a `VITE_SUPABASE_PUBLISHABLE_KEY` (veřejný klíč určený do prohlížeče). Nikdy nepoužívej tajný nebo service-role klíč. V hostingu nastav tyto hodnoty při sestavení.
3. V Supabase Auth zapni přihlášení e-mailem a nastav adresu webu a přesné povolené návratové adresy, například `http://localhost:5173/` pro vývoj. Na druhém zařízení otevři stejnou veřejně dostupnou adresu, ne localhost. Viz [přihlašovací odkazy](https://supabase.com/docs/reference/javascript/auth-signinwithotp) a [návratové adresy](https://supabase.com/docs/guides/auth/redirect-urls).
4. Na mobilu se přihlas odkazem z e-mailu a ulož anime. Na PC se přihlas stejným e-mailem, ověř stejný záznam, pak změň jeho stav a po přepnutí zpět nebo obnovení ho zkontroluj na mobilu.

`npm run build` připraví statický web v `dist/`. Import existujících seznamů zatím není součástí.

## Jazyk aplikace

V záhlaví lze přepnout **English / Čeština**. Výchozí je angličtina. Nepřihlášeným se volba uloží v aktuálním prohlížeči; přihlášeným do jejich profilu Supabase pod `anibest_locale`. Nejde o oprávnění a změna nemění knihovnu ani přihlášení. Názvy tematických tlačítek zůstávají anglické v obou jazycích. Zdrojová data katalogu a uživatelské poznámky se automaticky nepřekládají.

## Počítadlo epizod

U rozkoukaného titulu v knihovně přičte tlačítko **+1** jeden díl. Počet lze opravit v **Upravit**. Dosažení poslední epizody stav automaticky nemění. Pokud katalog celkový počet nezná, zobrazuje se jen počet zhlédnutých dílů.

Pro počítadlo v přihlášeném účtu aplikuj po migraci katalogu také `supabase/migrations/202612200003_episode_progress.sql` před nasazením této verze webu. Bez přihlášení je postup uložen jen v aktuálním prohlížeči.

## Soukromý profil

Po přihlášení otevři **Účet** (**Account**). V okně **Můj účet** upravíš bio do 160 znaků, nahraješ nebo odebereš profilovku. Jazyk najdeš v záhlaví. Profilové změny potvrď tlačítkem **Uložit profil**.

**English:** Open **Account** to edit your bio and profile picture, or sign out in the same **My account** popup. Select **Save profile** to apply your profile changes.

Profilovka může být ve formátu JPG, PNG nebo WebP. Aplikace před uložením fotku ořízne a zmenší; původní soubor ani jeho metadata se neposílají. Bio a fotku vidíš jen ty a profil nemá veřejný odkaz.

Před nasazením aplikuj `supabase/migrations/202612210004_private_profile.sql`. Lokální demo nepotřebuje ani nezobrazuje soukromý profil.

## Pořadí sérií v Discoveru

Když katalog označí titul jako pokračování, Discover nabídne nejdřív chybějící starší řadu, pokud jde podle katalogu ověřit a odpovídá filtrům. Přeskočení ji nepočítá jako přidanou. Už uloženou řadu neopakuje; po jejím přidání může nabídnout pokračování. Přímé hledání v knihovně se nemění.

## Rychlé akce

V Discoveru lze vrátit poslední přeskočení nebo právě uložený titul. Vrácení uložení neodebere záznam, který mezitím změnil stav, poznámku, hodnocení nebo postup. Akce platí pro aktuální relaci a výběr, nikoli pro starší swipy.

Ve výchozím přehledu **My anime** jsou nahoře až tři rozkoukané tituly s tlačítkem **+1**. Tituly zůstávají dostupné také ve filtru **Watching**.

## Velikost sestavení bez účtů

Když při `npm run build` nejsou vyplněné ani `VITE_SUPABASE_URL`, ani `VITE_SUPABASE_PUBLISHABLE_KEY`, výsledné demo neobsahuje knihovnu klienta Supabase. Zapnutí účtů vyžaduje nové sestavení s oběma nastaveními. Konfigurovaná verze ani vývojový server nemění načítání klienta a částečné či neplatné nastavení zachovává původní kontrolu konfigurace.

## Souběžné úpravy knihovny

Po předchozích migracích aplikuj `supabase/migrations/202612220005_concurrent_watchlist.sql` ještě před nasazením nového webu. Migrace nemění přístup k cizím záznamům. Pro nasazení nebo návrat verze webu může starý klient po této migraci stále používat původní počítadlo. Nové bezpečné zápisy účtu nepoužívej před migrací. Staré otevřené záložky po aktualizaci obnov.

Rozdílné změny z více záložek se spojí. Pokud se liší dvě verze stejného údaje, editor ponechá rozepsaný formulář a nabídne výběr. Úprava neobnoví odebraný titul bez výslovného přidání. Místní demo ukládá knihovnu v jedné transakci IndexedDB; při prvním spuštění importuje dřívější místní záznamy. Původní JSON v localStorage zůstává jako starší záloha, ne jako zdroj pro další zápisy. Před aktualizací zavři staré záložky nebo je poté obnov; stará verze neumí číst novější úpravy. Pokud prohlížeč nepovolí IndexedDB, nové změny se nezapisují nechráněnou cestou.

Po nejasné odpovědi při přičtení dílu aplikace ověří serverové potvrzení a uložený počet. Opakování v téže záložce používá stejný identifikátor; vytvoří-li aplikace potvrzení už při prvním pokusu, další pokus tentýž díl znovu nepřičte. Identifikátor zůstává při obnovení záložky díky `sessionStorage`; zavření záložky nebo zakázané úložiště tuto obnovu nemusí zachovat. Server nepřijme příkaz starší než sedm dní a při dalším přičtení uklidí potvrzení stejného účtu mimo toto okno. Na jiném zařízení po nejisté odpovědi nejdřív zkontroluj uložený počet; nový stisk na jiném zařízení je nová operace.

Vývojové ověření migrace používá jen paměťovou databázi: `node scripts/verify-concurrent-watchlist.mjs` s dočasně dostupným balíčkem `@electric-sql/pglite` (nebo nastav `ANIBEST_PGLITE_MODULE` na cestu jeho modulu). Skript nečte konfiguraci Supabase a nemůže měnit živou databázi.

### Regrese vykreslení a přístupnosti

S místním Playwrightem a Chromium (bez přístupu k účtu nebo externímu katalogu):

- `node scripts/verify-cross-tab-conflict-views.mjs` ověří pozdní souběžné změny v IndexedDB, duplicitní uložení, konflikt při Undo a zavřený editor. Kontrola zachovává novější údaje jiné záložky a ověří i jejich vykreslení.
- `node scripts/verify-long-feedback.mjs` ověří dlouhý název a žánr v editoru, stavové oznámení, jeho akci a vodorovné přetékání při 100 % a 200 % písma v češtině i angličtině.

Pokud Playwright není nainstalovaný v projektu, nastav `ANIBEST_PLAYWRIGHT_MODULE` na cestu k dostupnému modulu a případně `ANIBEST_BROWSER_EXECUTABLE` na spustitelný soubor Chromia. Oba skripty vytvoří vlastní izolované sestavení a používají výhradně testovací data.
