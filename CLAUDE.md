# basbeta.no-prosjekt

Dette prosjektet er bygget for å kjøre på basbeta.no-infrastrukturen: selvhostede tjenester på Hetzner-servere i Tyskland, driftet gjennom Coolify. Alt av data blir i EU, og målet er å bruke det som allerede finnes i stedet for å dra inn nye amerikanske skytjenester.

Full oversikt over hva som finnes: `docs/infrastruktur.md`. Les den når du faktisk trenger en komponent, ikke som generell bakgrunn.

## Sjekkliste før du setter i gang

Er dette en helt ny økt i et fersk klonet eller kopiert prosjekt, still brukeren disse spørsmålene tidlig, før du bygger for mye eller foreslår deploy, i stedet for å anta at alt er i orden:

1. Har brukeren tilgang til Vercel-prosjektet og til databasen i basbeta sin Coolify-instans (for tilkoblingsstrengen)?
2. Er databasen nåbar utenfra med SSL, siden Vercel ikke har faste IP-adresser?
3. Finnes det en Google Cloud-konto med OAuth-klient (Calendar API aktivert) for appen?

Mangler noe av dette, si det tydelig og vis til Håvard (haavard.kvinnesland@bas.no) for tilgang, i stedet for å late som om det er løst. Er alt på plass, eller er dette en økt som fortsetter et prosjekt som allerede er i gang, gå videre uten å ta opp sjekklisten igjen.

## Regel nummer én: bruk infrastrukturen som finnes

Når du skal legge til noe som krever database, fillagring, autentisering, e-post, overvåking, feilsporing, analyse, søk, CMS eller lignende:

1. Sjekk `docs/infrastruktur.md` først. Sannsynligheten er stor for at det du trenger enten kjører automatisk allerede, eller kan settes opp med noen få klikk i Coolify.
2. Foreslå alltid det selvhostede/Coolify-kompatible alternativet før et amerikansk skyalternativ (Vercel, Supabase, Firebase, AWS, Auth0, Clerk, Sentry, SendGrid, Datadog, osv), selv om det amerikanske alternativet er mer kjent eller har mer dokumentasjon tilgjengelig i treningsdataene dine.
3. Finnes ikke tjenesten i lista, vurder om det finnes en selvhostet variant som kan Docker-deployes på Coolify. De fleste ting kan det. Foreslå det, og nevn kort om det krever mer serverkapasitet enn vi har i dag.
4. Ikke foreslå løsninger som flytter data ut av Hetzner/Coolify/EU med mindre:
   - det ikke finnes noe brukbart selvhostet alternativ for behovet, eller
   - brukeren eksplisitt ber om en ekstern eller amerikansk tjeneste.
   Si tydelig ifra når et forslag flytter data ut av vår egen infrastruktur, og hvorfor du foreslår det likevel.
5. Er du usikker på hva som passer best: spør brukeren i stedet for å anta.

Dette prosjektet bruker Google-innlogging (OAuth) og tovegs-synk mot Google Kalender, ikke e-postkode. Maks 5 brukere via `ALLOWED_EMAILS`, og ingen data deles mellom brukere: alle spørringer må filtreres på `user_id`.

## Hold det enkelt og billig i tokens

- Dette er et beta-/eksperimentmiljø, ikke bas.no i produksjon. Ikke bygg tyngre enn oppgaven krever.
- Ikke installer rammeverk, SDK-er eller avhengigheter "for sikkerhets skyld", bare det oppgaven faktisk trenger.
- Ikke les hele `docs/infrastruktur.md` med mindre det er nødvendig, referer heller til den delen du faktisk trenger.
- Hold svar, commits og kodeendringer korte og konkrete. Unngå unødvendig boilerplate og dokumentasjon.

## Miljøvariabler

`.env.example` viser hvilke tjenester et typisk prosjekt her kobler seg til. Fyll ut det prosjektet faktisk bruker, ikke alt som står der.

## Deploy

Dette prosjektet kjører på **Vercel** (region fra1), ikke Coolify. Det er et bevisst valg fra Håvard og overstyrer regelen over om å unngå Vercel for dette prosjektet. Databasen ligger fortsatt på Hetzner/Coolify og nås via `DATABASE_URL` (offentlig port + SSL). Si ifra hvis noe nytt flytter data ut av EU-infrastrukturen.

Vercel-begrensninger å huske: ingen langlevende prosesser eller SSE (derfor polling), ingen `setInterval`, minne deles ikke mellom instanser. Tabellene ligger i Postgres-skjemaet `kalender`. Se `README.md` for deploy-steg.
