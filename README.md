# Solana-walletmeldingen in Discord

Deze Node.js-bot volgt een door jou opgegeven wallet op Solana mainnet. Discord krijgt aparte kanalen voor live transacties, tradingresultaten met grafiek en samenvattingen per halfuur. Herkende swaps kunnen ook per DM worden verstuurd. Bij een berekenbaar resultaat toont de bot het bedrag in SOL en de omgerekende waarde in euro.

> 🚀 **GROENE CANDLE. RODE LOPER.**  
> BEL NASA. Deze trade is door het dak, door de dampkring en onderweg naar Jupiter.

> 🧯 **ROOD OP DE BON**  
> Je kwam voor de spread. De spread kwam voor jou.

## Starten in Replit

1. Maak een project met Node.js 22 of hoger. Pak de zip uit en upload de bestanden naar de hoofdmap van dat project. Houd de map `src` intact. Het verborgen bestand `.replit` stelt **Run** in op `npm start`. Je kunt `npm start` ook rechtstreeks in de Shell uitvoeren.
2. Maak in het [Discord Developer Portal](https://discord.com/developers/applications) een application met een bot. Kopieer het token via **Bot**. Gebruik **Installation → Guild Install** met de scopes `bot` en `applications.commands`. Geef de bot **Kanalen beheren**, **Kanaal bekijken**, **Berichten verzenden**, **Links insluiten** en **Bestanden bijvoegen** en installeer hem op je server. Laat **Interactions Endpoint URL** leeg zodat Discord slashcommando’s via de Gateway levert.
3. Vul in Replit onder **Tools → Secrets** het bottoken en je eigen Solana-walletadres in. Mensen kunnen zich zelf inschrijven voor DM’s met `/dm-aan`. Je kunt ook ontvangers instellen met `DISCORD_USER_IDS`. Voor een gebruikers-ID klik je in Discord met rechts op de ontvanger en kies je **Copy User ID** nadat je **Developer Mode** hebt aangezet.
4. Start de bot via **Run** of `npm start`. De bot volgt nieuwe, gefinaliseerde transacties vanaf het eerste startpunt. Voer optioneel `npm run test-dm` uit in de Replit Shell. De bot en iedere DM-ontvanger moeten een server delen waarop de ontvanger DM’s toestaat.
5. Typ in Discord `/setup` met een account dat **Server beheren** heeft. De bot maakt de drie kanalen aan en plaatst het live overzicht met grafiek. Bij een tweede `/setup` hergebruikt hij de bestaande kanalen. Als het commando nog ontbreekt, herlaad Discord en geef de registratie even tijd.

| Replit Secret | Waarde |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Token van je Discord-bot |
| `SOLANA_WALLET_ADDRESS` | Het openbare adres van de Solana-wallet die jij wilt volgen |
| `DISCORD_USER_IDS` | Optioneel. Bijvoorbeeld `123456789012345678,234567890123456789` |
| `SOLANA_RPC_URL` | Optioneel. Standaard `https://api.mainnet-beta.solana.com`. Gebruik een eigen mainnet-RPC als de publieke endpoint vaak limieten oplegt of de vereiste historie mist. |
| `POLL_INTERVAL_MS` | Optioneel. Standaard `12000` milliseconden. |
| `STATE_FILE` | Optioneel. Standaard `.data/wallet.json`. Zet dit op een blijvend beschrijfbaar pad als je hosting dat aanbiedt. |

Voor lokaal gebruik kun je `.env.example` kopiëren naar `.env` en invullen. Zet je eigen waarden in Secrets of in die lokale `.env`. De repository bevat geen vooraf ingesteld walletadres of token. Er zijn geen npm-pakketten nodig.

Voor 24/7 draaien kun je in Replit een **Reserved VM** met **Background worker** gebruiken. Stel de run-opdracht in op `npm start` en voeg dezelfde Secrets toe aan de publicatie. Laat één instantie actief om dubbele meldingen te voorkomen. Bewaar het statusbestand en de bijbehorende `.market.json`, `.dm.json` en `.recap-dm.json` op blijvende opslag. Kies bij een andere wallet een nieuw `STATE_FILE` en voer daarna opnieuw `/setup` uit. [Replit-documentatie](https://docs.replit.com/features/publishing/deployment-types)

## Kanalen en commando’s

- **`#live-transacties`** ontvangt alle gefinaliseerde transacties die de RPC voor het ingestelde walletadres teruggeeft. Herkende swaps krijgen een trade-embed. Andere wallettransacties krijgen een neutrale melding met een link naar Solscan.
- **`#tradingresultaten`** bevat één vast overzicht met winst, verlies, netto in SOL en euro en de cumulatieve grafiek in SOL. De bot controleert ongeveer elke vijf seconden op nieuwe resultaten en ververst het vaste bericht ook ongeveer elke minuut zonder nieuwe trades. De grafiek toont maximaal 30 dagen op een UTC-tijdas. **`/resultaten`** opent het vaste bericht. **`/grafiek`** geeft in dit kanaal alleen de grafiek.
- **`#halfuur-recaps`** krijgt elk afgerond halfuur een eigen overzicht. Je ziet alle herkende uitgevoerde swaps, aantallen winstgevend, verliesgevend, quitte en zonder vastgesteld resultaat, mislukte pogingen en de winst-, verlies- en nettobedragen. De bot wacht ongeveer anderhalve minuut na het einde van het blok op Solana-finalisatie. Later ontvangen trades kunnen een bestaand recapbericht bijwerken. **`/recaps`** verwijst naar het kanaal.
- **`/status`** toont wanneer Solana voor het laatst succesvol is gecontroleerd, welke transactie verwerkt is, wanneer Discord voor het laatst een melding of update kreeg en hoeveel meldingen wachten. Transactielinks verschijnen in het resultaatkanaal.
- **`/dagresultaat`** toont in het resultaatkanaal de dagtotalen, het winstpercentage en de beste en slechtste afgesloten trade met Solscan-link. Gebruik optioneel `datum:JJJJ-MM-DD` voor een dag uit de laatste 30 dagen. De daggrens volgt Europe/Amsterdam. Dagresultaten worden vanaf deze versie opgebouwd.
- Gerealiseerde winst en verlies tellen alleen mee als de bot het SOL-resultaat kan berekenen. Tijdblokken worden ingedeeld op de tijd van de transactie. Eerdere trades van vóór deze versie worden niet achteraf in recaps geplaatst. De eurobedragen gebruiken de SOL/EUR-spotkoers van Coinbase. [Coinbase-spotkoers](https://docs.cdp.coinbase.com/coinbase-business/track-apis/prices#get-spot-price)

## DM-meldingen

- **`/dm-aan`** zet meldingen aan voor je eigen Discord-account. Gebruik dit in een server die je met de bot deelt.
- **`/dm-uit`** stopt je DM-meldingen, ook als jouw ID in `DISCORD_USER_IDS` staat. De bot bewaart je keuze na een herstart. Kanaalmeldingen lopen door.
- **`/dm-filter`** zet je DM’s aan en kiest tussen **alle** herkende swaps, **afgesloten** trades, **drempel** vanaf een bedrag in euro aan winst of verlies, of alleen halfuur-**recaps**. Vul `bedrag` alleen in bij **drempel**. Het drempelfilter gebruikt een verse SOL/EUR-koers. Recap-DM’s hervatten bij het nieuwste afgeronde halfuur na uitval.

## Wanneer verschijnt er winst of verlies?

- **Groen of rood.** De bot heeft een SOL-aankoop en de bijbehorende verkoop op dezelfde tokenrekening herkend, of heeft in één transactie een heen-en-terugswap met wrapped SOL gezien. Bij een deelverkoop rekent hij met het evenredige deel van de gemiddelde kostprijs. De SOL-berekening neemt de netwerkfee en de SOL-bewegingen op de betrokken eigen tokenrekeningen mee.
- **Geel.** Er is een SOL-aankoop gezien. Een aankoop opent een positie en heeft nog geen gerealiseerd resultaat.
- **Blauw.** Er is een swap gezien met onvoldoende gegevens om een SOL-resultaat toe te kennen, bijvoorbeeld een verkoop van eerder aangeschafte tokens, een token-tegen-tokenruil of een ingewikkelde route. Een nulresultaat is grijs.
- **Oranje.** Een herkenbare swappoging is mislukt. De embed toont de eventueel betaalde netwerkfee.

De embed geeft een reden wanneer het resultaat open of onbekend is. De recap groepeert de meest voorkomende redenen per halfuur. Voor een afgesloten resultaat bewaart de bot de eurowaarde in de dagtotalen als er een verse koersmeting binnen vijf minuten van de transactietijd beschikbaar was. Het dag- en totaaloverzicht vermelden hoeveel resultaten zo zijn gewaardeerd. De tegenwaarde tegen de actuele koers staat er apart bij.

De bot volgt transacties waarin het opgegeven walletadres voorkomt. Detectie is gebaseerd op herkenbare swaplogs en de gerapporteerde saldobewegingen. Een protocol zonder herkenbaar swaplog, een transactie via een andere wallet of een swap die alleen in de historie van een tokenrekening staat kan buiten beeld blijven. Een resultaat is een schatting op basis van de netto SOL-bewegingen in de gekoppelde transacties. Meegeboekte tips of andere SOL-betalingen kunnen het bedrag beïnvloeden. De bot gebruikt alleen openbare RPC-gegevens.

Officiële API-referenties zijn beschikbaar voor [Solana-transacties](https://solana.com/developers/docs/rpc/http/gettransaction), [Discord-DM’s](https://docs.discord.com/developers/resources/user#create-dm) en [Discord-slashcommands](https://docs.discord.com/developers/interactions/application-commands).
