# Solana-walletmeldingen in Discord

Deze Node.js-bot volgt een door jou opgegeven wallet op Solana mainnet. Elke herkende swap kan een melding krijgen in het ingestelde Discord-kanaal en per DM. De embed toont de netto SOL-beweging, de betaalde netwerkfee, beschikbare tokenbewegingen en een link naar Solscan. Bij een berekenbaar resultaat staan het bedrag in SOL en de omgerekende waarde in euro erbij. Per uitkomst wisselt de tekst.

> 🚀 **GROENE CANDLE. RODE LOPER.**  
> BEL NASA. Deze trade is door het dak, door de dampkring en onderweg naar Jupiter.

> 🧯 **ROOD OP DE BON**  
> Je kwam voor de spread. De spread kwam voor jou.

## Starten in Replit

1. Maak een project met Node.js 22 of hoger. Pak de zip uit en upload de bestanden naar de hoofdmap van dat project. Houd de map `src` intact. Het verborgen bestand `.replit` stelt **Run** in op `npm start`. Je kunt `npm start` ook rechtstreeks in de Shell uitvoeren.
2. Maak in het [Discord Developer Portal](https://discord.com/developers/applications) een application met een bot. Kopieer het token via **Bot**. Gebruik **Installation → Guild Install** met de scopes `bot` en `applications.commands` en installeer de bot op je server. Voor het aankondigingskanaal heeft de bot **Kanaal bekijken**, **Berichten verzenden** en **Links insluiten** nodig. Laat **Interactions Endpoint URL** leeg zodat Discord slash commands via de Gateway levert. Er zijn geen privileged intents nodig.
3. Vul in Replit onder **Tools → Secrets** het bottoken en je eigen Solana-walletadres in. Mensen kunnen zich zelf inschrijven voor DM’s met `/subscribe`. Je kunt ook alvast ontvangers instellen met `DISCORD_USER_IDS`. Voor een gebruikers-ID klik je in Discord met rechts op de ontvanger en kies je **Copy User ID** nadat je **Developer Mode** hebt aangezet.
4. Start de bot via **Run** of `npm start`. De bot volgt nieuwe, gefinaliseerde transacties vanaf het eerste startpunt. Voer optioneel `npm run test-dm` uit in de Replit Shell. De bot en iedere DM-ontvanger moeten een server delen waarop de ontvanger DM’s toestaat.
5. Typ in Discord `/markt kanaal` en kies een tekst- of aankondigingskanaal. Hiervoor heb je **Server beheren** nodig. Als `/markt` direct na de eerste start nog ontbreekt, herlaad Discord en geef de registratie even tijd.

| Replit Secret | Waarde |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Token van je Discord-bot |
| `SOLANA_WALLET_ADDRESS` | Het openbare adres van de Solana-wallet die jij wilt volgen |
| `DISCORD_USER_IDS` | Optioneel. Bijvoorbeeld `123456789012345678,234567890123456789` |
| `SOLANA_RPC_URL` | Optioneel. Standaard `https://api.mainnet-beta.solana.com`. Gebruik een eigen mainnet-RPC als de publieke endpoint vaak limieten oplegt of de vereiste historie mist. |
| `POLL_INTERVAL_MS` | Optioneel. Standaard `12000` milliseconden. |
| `STATE_FILE` | Optioneel. Standaard `.data/wallet.json`. Zet dit op een blijvend beschrijfbaar pad als je hosting dat aanbiedt. |

Voor lokaal gebruik kun je `.env.example` kopiëren naar `.env` en invullen. Zet je eigen waarden in Secrets of in die lokale `.env`. De repository bevat geen vooraf ingesteld walletadres of token. Er zijn geen npm-pakketten nodig.

Voor 24/7 draaien kun je in Replit een **Reserved VM** met **Background worker** gebruiken. Stel de run-opdracht in op `npm start` en voeg dezelfde Secrets toe aan de publicatie. Laat één instantie actief om dubbele meldingen te voorkomen. Bewaar het statusbestand en de bijbehorende `.market.json`- en `.dm.json`-bestanden op blijvende opslag voor behoud van de voortgang, grafiekhistorie, totalen, kanaalkeuze en DM-voorkeuren. Kies bij een andere wallet een nieuw `STATE_FILE` en stel daarna het kanaal opnieuw in. [Replit-documentatie](https://docs.replit.com/features/publishing/deployment-types)

## Markt in Discord

- **`/markt kanaal`** plaatst een overzichtsbericht in het gekozen kanaal en stuurt nieuwe trademeldingen naar dat kanaal. Zolang de bot draait, werkt hij het vaste overzicht ongeveer iedere minuut bij, ook zonder nieuwe trades. De embed toont wanneer dit voor het laatst is gebeurd. Als het bericht is verwijderd, maakt de bot het opnieuw aan in hetzelfde kanaal.
- **`/markt overzicht`** geeft je in het ingestelde kanaal een persoonlijke momentopname met grafiek en een link naar het vaste overzicht. Het commando probeert het vaste bericht ook meteen bij te werken.
- **`/markt grafiek`** geeft je alleen de grafiek van het cumulatieve SOL-resultaat, over maximaal de laatste 30 dagen. De tijdas gebruikt UTC. De bot groepeert resultaten per kwartier en gebruikt het laatst gemeten saldo van dat kwartier. Bij een upgrade begint de grafiek met het al bekende totaal, omdat de vorige versie alleen totalen bewaarde.
- De totalen beginnen bij de eerste start van de versie met **Markt**. De bot telt alleen trades met een berekenbaar gerealiseerd SOL-resultaat mee. De eurobedragen zijn een actuele waardering van die SOL-totalen. De bot haalt de SOL/EUR-spotkoers op bij Coinbase, met maximaal één aanvraag per minuut. Het overzicht toont wanneer de koers is opgehaald. Bij een storing toont de bot maximaal tien minuten de laatst bekende koers en blijft hij SOL-bedragen tonen. [Coinbase-spotkoers](https://docs.cdp.coinbase.com/coinbase-business/track-apis/prices#get-spot-price)

## DM-meldingen

- **`/subscribe`** zet meldingen aan voor je eigen Discord-account. Gebruik dit in een server die je met de bot deelt.
- **`/unsubscribe`** stopt je DM-meldingen, ook als jouw ID in `DISCORD_USER_IDS` staat. De bot bewaart je keuze na een herstart. Kanaalmeldingen lopen door.

## Wanneer verschijnt er winst of verlies?

- **Groen of rood.** De bot heeft een SOL-aankoop en de bijbehorende verkoop op dezelfde tokenrekening herkend, of heeft in één transactie een heen-en-terugswap met wrapped SOL gezien. Bij een deelverkoop rekent hij met het evenredige deel van de gemiddelde kostprijs. De SOL-berekening neemt de netwerkfee en de SOL-bewegingen op de betrokken eigen tokenrekeningen mee.
- **Geel.** Er is een SOL-aankoop gezien. Een aankoop opent een positie en heeft nog geen gerealiseerd resultaat.
- **Blauw.** Er is een swap gezien met onvoldoende gegevens om een SOL-resultaat toe te kennen, bijvoorbeeld een verkoop van eerder aangeschafte tokens, een token-tegen-tokenruil of een ingewikkelde route. Een nulresultaat is grijs.
- **Oranje.** Een herkenbare swappoging is mislukt. De embed toont de eventueel betaalde netwerkfee.

De bot volgt transacties waarin het opgegeven walletadres voorkomt. Detectie is gebaseerd op herkenbare swaplogs en de gerapporteerde saldobewegingen. Een protocol zonder herkenbaar swaplog, een transactie via een andere wallet of een swap die alleen in de historie van een tokenrekening staat kan buiten beeld blijven. Een resultaat is een schatting op basis van de netto SOL-bewegingen in de gekoppelde transacties. Meegeboekte tips of andere SOL-betalingen kunnen het bedrag beïnvloeden. De bot gebruikt alleen openbare RPC-gegevens.

Officiële API-referenties zijn beschikbaar voor [Solana-transacties](https://solana.com/developers/docs/rpc/http/gettransaction), [Discord-DM’s](https://docs.discord.com/developers/resources/user#create-dm) en [Discord-slashcommands](https://docs.discord.com/developers/interactions/application-commands).
