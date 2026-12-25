# Kalender

Personlig, rullerende kalender (PWA) med handleliste og sjekklister. Vinduet går fra 3 dager tilbake til 60 dager fram og flytter seg med datoen. Maks 5 brukere, hver med sin egen kalender og egne lister (ingenting deles).

- **Stack:** Express som Vercel-funksjon (`api/index.js` → `lib/app.js`), PostgreSQL på Hetzner (eget skjema `kalender`), vanilla JS PWA i `public/`. Ingen byggesteg.
- **Hosting:** Vercel, region `fra1` (Frankfurt). Databasen er selvhostet.
- **Innlogging:** Google (OAuth), kun adresser i `ALLOWED_EMAILS`. Refresh-token lagres kryptert (AES-256-GCM, `TOKEN_ENC_KEY`).
- **Google Kalender:** tovegssynk mot primærkalenderen. Endringer i appen skrives til Google med en gang. Endringer i Google hentes når appen åpnes og deretter hvert 30. sekund (Google vinner ved konflikt). «Ferdig»-markering finnes bare i appen. Flerdagers hendelser vises bare på startdagen.
- **Lister:** én handleliste per bruker pluss egne sjekklister.

## Oppsett
1. **Google Cloud Console:** lag et prosjekt, aktiver *Google Calendar API*, sett opp OAuth consent screen (legg inn brukerne som testbrukere, holder opp til 100 uten verifisering), og lag en *OAuth client ID* av typen Web application. Redirect URI: `https://<domene>/api/auth/google/callback`.
2. **Vercel:** importer repoet (framework: Other, ingen build command) og sett variablene fra `.env.example`.
3. **Database:** må være nåbar fra internett med SSL (Vercel har ikke faste IP-adresser).

Merk: i «Testing»-modus utløper Googles refresh-token etter 7 dager, og brukerne må logge inn på nytt. Publiser consent screen (egen verifisering kan kreves for kalender-tilgang) for å unngå det.

## Lokalt
Lag `.env` (se `.env.example`), kjør `npm install && npm run dev`.

Kontakt: Håvard (haavard.kvinnesland@bas.no).
