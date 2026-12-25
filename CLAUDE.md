# Kalender

Privat prosjekt (ikke basbeta.no-infrastruktur). Reglene om selvhosting og EU-data gjelder ikke her. Hosting er Vercel, database er Neon Postgres, innlogging og kalender går via Google.

## Arkitektur
- Express som Vercel-funksjon: `api/index.js` re-eksporterer `lib/app.js`. `vercel.json` rewriter `/api/*` dit. Frontend er vanilla JS PWA i `public/`, ingen byggesteg.
- Lokalt: `npm run dev` (`dev.js`, leser `.env`).
- Google OAuth-innlogging, tovegs-synk mot primærkalenderen. Maks 5 brukere via `ALLOWED_EMAILS`.
- Ingen data deles mellom brukere: alle spørringer må filtreres på `user_id`.
- Tabellene ligger i Postgres-skjemaet `kalender` og opprettes automatisk ved første kall.
- Refresh-token lagres kryptert med `TOKEN_ENC_KEY`.

## Vercel-begrensninger
Ingen langlevende prosesser eller SSE (derfor polling), ingen `setInterval`, og minne deles ikke mellom instanser.

## Hold det enkelt
- Ikke installer avhengigheter eller rammeverk uten at oppgaven krever det.
- Hold svar, commits og kodeendringer korte og konkrete.

## Miljøvariabler
Se `.env.example`. På Vercel settes `DATABASE_URL` av Neon-integrasjonen. Aldri commit en ekte `.env`.
