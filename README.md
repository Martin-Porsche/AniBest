# AniBest

První verze osobní anime knihovny pro mobil i počítač. Ukázkový katalog je součástí aplikace, nejde o živý katalog.

- **Moje anime:** najdi titul, zapiš ho jako dokoukaný, nebo změň stav, hodnocení a poznámku.
- **Objevovat:** swipe doprava nebo Uložit přidá titul do Chci vidět. Doleva nebo Přeskočit přejde na další titul. Uložené tituly se znovu nenabídnou.

## Rozběhnutí na počítači

Vyžaduje Node.js 20.19+ nebo 22.12+ (doporučeno Node.js 24).

1. `npm ci`
2. `npm run dev`
3. Otevři adresu vypsanou v terminálu.

Bez konfigurace se spustí **místní demo**. Záznamy se ukládají jen do aktuálního prohlížeče, nejsou sdílené s účtem a automaticky se do něj nepřenášejí. Demo neodesílá e-maily.

Ověření: `npm test` a `npm run build`.

## Zapnutí účtu a synchronizace

1. Připrav pro AniBest samostatný Supabase projekt a aplikuj soubor `supabase/migrations/202612200001_watchlist.sql`. Identifikátor anime je stabilní slug z testovacího katalogu; každý přihlášený má přístup jen ke svým řádkům.
2. Zkopíruj `.env.example` do `.env.local` a nastav `VITE_SUPABASE_URL` a `VITE_SUPABASE_PUBLISHABLE_KEY` (veřejný klíč určený do prohlížeče). Nikdy nepoužívej tajný nebo service-role klíč. V hostingu nastav tyto hodnoty při sestavení.
3. V Supabase Auth zapni přihlášení e-mailem a nastav adresu webu a přesné povolené návratové adresy, například `http://localhost:5173/` pro vývoj. Na druhém zařízení otevři stejnou veřejně dostupnou adresu, ne localhost. Viz [přihlašovací odkazy](https://supabase.com/docs/reference/javascript/auth-signinwithotp) a [návratové adresy](https://supabase.com/docs/guides/auth/redirect-urls).
4. Na mobilu se přihlas odkazem z e-mailu a ulož anime. Na PC se přihlas stejným e-mailem, ověř stejný záznam, pak změň jeho stav a po přepnutí zpět nebo obnovení ho zkontroluj na mobilu.

`npm run build` připraví statický web v `dist/`. Živý katalog, doporučovací algoritmus a import existujících seznamů zatím nejsou součástí.
