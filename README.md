# Valutatore Carte

App web privata per valutare carte collezionabili dal telefono: ricerca per nome e numero, valutazione dal minimo Cardmarket (contanti e scambio), prezzo reale di mercato per la vendita, lotto e storico.

Si installa sulla schermata Home del telefono e si apre come un'app. I prezzi si aggiornano da soli ogni giorno.

## Come funziona

- Ogni notte GitHub esegue `builder/build.mjs`: scarica il catalogo delle carte da CardTrader (con il vostro token) e il listino pubblico giornaliero di Cardmarket.
- I dati vengono compressi e **cifrati con il codice dell'app**, poi pubblicati insieme alla pagina. Chi non ha il codice non può leggerli.
- L'app sul telefono scarica i dati, li salva sul dispositivo e funziona anche senza rete con l'ultima copia.
- Storico, lotto e impostazioni restano sul dispositivo.

## Impostazione (una volta sola)

1. **Segreti** — nel repository: *Settings → Secrets and variables → Actions → New repository secret*
   - `CARDTRADER_TOKEN`: il token del vostro account CardTrader.
   - `APP_CODE`: il codice che chiederà l'app al primo accesso (almeno 6 caratteri).
2. **Pubblicazione** — *Settings → Pages → Build and deployment → Source*: scegliere **GitHub Actions**.
3. **Primo avvio** — scheda *Actions → Aggiorna prezzi e pubblica l'app → Run workflow*. Il primo giro scarica tutto il catalogo e dura alcuni minuti.
4. **Sul telefono** — aprire l'indirizzo del sito (lo mostra la scheda *Actions* a fine lavoro, oppure *Settings → Pages*), inserire il codice, poi dal menu del browser **Aggiungi alla schermata Home**.

## Giochi

Di base: Pokémon, One Piece, Dragon Ball, Yu-Gi-Oh!, Lorcana. Per cambiarli: *Settings → Secrets and variables → Actions → Variables → New repository variable*, nome `GAMES`, valore per esempio `pokemon, one piece, magic`.

I giochi con più di 160.000 carte vengono saltati: sarebbero troppo pesanti per il telefono.

## Scanner

Il pulsante **Scansiona** apre la fotocamera. La carta va fotografata dritta, da vicino, ben illuminata e senza riflessi. Il riconoscimento del testo usa [Tesseract.js](https://github.com/naptha/tesseract.js) (licenza Apache 2.0), i cui file stanno nella cartella `app/ocr`.

## Limiti

- Niente offerte CardTrader in tempo reale: ci sono solo nella versione dentro Claude.
- Lo scanner legge numero e nome della carta sul telefono, senza inviare la foto a nessuno. È meno preciso di quello della versione dentro Claude e non legge i nomi in giapponese, coreano o cinese (il numero sì).
- Il minimo e i prezzi di vendita vengono dal listino Cardmarket del giorno: valgono per tutta Europa e non distinguono lingua, paese o condizione.
- L'indirizzo del sito è pubblico, ma senza codice mostra solo la richiesta del codice.
