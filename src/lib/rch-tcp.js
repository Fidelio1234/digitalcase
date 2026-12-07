/**
 * DigitalCase — le casse RCH raggiunte dall'app Android.
 *
 * Sul PC ci pensa service.js: gira dentro la rete del negozio e chiama il web
 * service della cassa senza problemi. Dentro l'app Android no, per due motivi:
 * il programma gira su https e il web service sta su http in rete locale
 * (contenuto misto, bloccato dal browser), e l'API /api/rch gira su Vercel,
 * che la rete del negozio non la vede nemmeno.
 *
 * Il ponte dell'APK (versione 2) offre allora due strade, e qui dentro ci sono
 * le funzioni che le preparano e ne leggono le risposte. Sono funzioni pure:
 * niente window, niente rete. La comunicazione la fa pontert.js, e cosi'
 * queste si possono provare fuori dall'app.
 *
 *  ① il web service XML, per le casse che ce l'hanno in rete (PrintF,
 *    PRINT! 3.0 RT, RT Smart): identico a quello di /api/rch, solo che la
 *    richiesta la fa il Kotlin invece del browser;
 *
 *  ② il protocollo a pacchetti su una porta TCP, per le casse configurate
 *    cosi' (>C941/*3 porta ETHERNET) e per i moduli fiscali che stanno dietro
 *    un convertitore seriale-TCP, come quello dell'ASSO RT.
 *
 * Il protocollo del punto ② e' stato verificato su un ASSO RT il 3/12/2026
 * via RS-232 a 9600 bps, con i checksum ricalcolati a mano su ogni risposta.
 *
 * ATTENZIONE: la lettura della risposta XML qui sotto e' la stessa di
 * src/pages/api/rch.js. Se si corregge una, va corretta anche l'altra.
 */

// ═════════════════════════ Quale strada prendere ═════════════════════════

/**
 * Il web service RCH sta sulla porta 80 (o 443 in https): il manuale non
 * prevede altro. Il protocollo a pacchetti invece sta su una porta scelta dal
 * tecnico fra 20 e 32767. Quindi la porta configurata dice da sola quale
 * strada prendere, senza aggiungere un'impostazione in piu' da sbagliare.
 */
export function canaleRch(porta) {
  const p = parseInt(porta, 10) || 80
  return (p === 80 || p === 443) ? 'http' : 'tcp'
}

// ═══════════════════════ ① Il web service XML ═══════════════════════

/** I comandi di interrogazione contengono "<<": senza escape l'XML e' rotto. */
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function costruisciXml(comandi) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<Service>\n' +
    comandi.map(c => '  <cmd>' + esc(c) + '</cmd>').join('\n') +
    '\n</Service>'
}

/**
 * Legge la risposta del web service. Stesso ordine di controlli di
 * /api/rch.js, e stesse parole negli errori, cosi' il programma riconosce i
 * guasti allo stesso modo da qualunque strada arrivi la risposta.
 */
export function interpretaXml(testo) {
  if (!/<errorCode>/.test(testo)) {
    return { ok: false, error: 'Risposta non valida dalla cassa RCH' }
  }

  const campo = t => testo.match(new RegExp('<' + t + '>(\\d+)</' + t + '>'))?.[1] || '0'

  // Fine carta: la cassa completa la stampa da sola quando si rimette la
  // carta (manuale RCH, par. 4.3), quindi lo scontrino NON va ripetuto.
  if (campo('paperEnd') === '1') {
    return { ok: false, codice: 'carta_finita',
      error: 'Carta finita: inserire la carta. La cassa completa la stampa da sola, NON ripetere lo scontrino' }
  }
  if (campo('coverOpen') === '1') {
    return { ok: false, codice: 'coperchio_aperto',
      error: 'Coperchio della cassa aperto: chiuderlo e controllare lo scontrino' }
  }
  if (campo('busy') === '1') return { ok: false, error: 'Cassa occupata, riprovare' }
  if (campo('errorCode') !== '0') {
    return { ok: false, error: 'Errore cassa E' + campo('errorCode'), errorCode: campo('errorCode') }
  }
  if (campo('printerError') !== '0') return { ok: false, error: 'Errore stampante della cassa' }

  const enq = {}
  for (const blocco of testo.matchAll(/<ENQ>([\s\S]*?)<\/ENQ>/g)) {
    const nome = blocco[1].match(/<nome>([\s\S]*?)<\/nome>/)?.[1]?.trim()
    const valore = blocco[1].match(/<valore>([\s\S]*?)<\/valore>/)?.[1]?.trim()
    if (nome) enq[nome] = valore
  }

  return { ok: true, lastCmd: parseInt(campo('lastCmd'), 10), enq }
}

// ═══════════════════ ② Il protocollo a pacchetti ═══════════════════

const STX = '\x02'
const ETX = '\x03'
const NACK_BYTE = 0x15

/** Il checksum: XOR di tutto il pacchetto, STX compreso, ETX escluso. */
function checksum(testo) {
  let c = 0
  for (let i = 0; i < testo.length; i++) c ^= testo.charCodeAt(i)
  return c.toString(16).toUpperCase().padStart(2, '0')
}

/**
 * <STX> <ADDS> <LUNGH> <PROT-ID> <DATI> <PACK-ID> <CHK> <ETX>
 *
 * ADDS non e' usato e vale '00'. PROT-ID e' sempre 'N'. LUNGH e' la lunghezza
 * del campo dati in tre cifre. Il PACK-ID serve ad appaiare comando e
 * risposta, ma l'ASSO non lo ripropone: risponde sempre '8'. Qui si manda
 * comunque, perche' il manuale lo prevede e non costa niente.
 */
export function pacchetto(dati, pid = '0', adds = '00') {
  const corpo = adds + String(dati.length).padStart(3, '0') + 'N' + dati + pid
  return STX + corpo + checksum(STX + corpo) + ETX
}

/**
 * Smonta una risposta usando la lunghezza dichiarata, non cercando l'ETX:
 * il campo dati potrebbe contenere un byte 03 e cercarlo porterebbe fuori strada.
 */
export function scartaPacchetto(grezzo) {
  if (!grezzo) return { vuoto: true }
  if (grezzo.length === 1 && grezzo.charCodeAt(0) === NACK_BYTE) return { nack: true }

  const i = grezzo.indexOf(STX)
  if (i < 0) return { illeggibile: true, grezzo }

  const corpo = grezzo.slice(i + 1)
  const lungh = parseInt(corpo.slice(2, 5), 10)
  if (!Number.isFinite(lungh)) return { illeggibile: true, grezzo }

  const dati = corpo.slice(6, 6 + lungh)
  const chk = corpo.slice(7 + lungh, 9 + lungh)
  const atteso = checksum(STX + corpo.slice(0, 7 + lungh))

  if (dati.length < lungh) return { incompleta: true, dati, grezzo }
  return { dati, chk, atteso, valido: chk === atteso }
}

/**
 * L'esito di un comando di tipo '=', dieci caratteri:
 *   1     O eseguito · E errore
 *   2     N nessuno · G generico · S bloccante · P fine carta
 *   3-6   codice di errore
 *   7-8   codice di stato documento
 *   9     flag segue messaggio
 *   10    libero
 */
export function interpretaEsito(dati) {
  const tipo = dati[0]
  const famiglia = dati[1]
  const codice = dati.slice(2, 6)

  if (tipo === 'O') return { ok: true }

  if (famiglia === 'P') {
    return { ok: false, codice: 'carta_finita',
      error: 'Carta finita: inserire la carta. La cassa completa la stampa da sola, NON ripetere lo scontrino' }
  }
  if (famiglia === 'S') {
    return { ok: false, error: 'Errore bloccante della cassa (E' + codice + ')' }
  }
  // Il protocollo a pacchetti non ha un campo "occupata" come il web service:
  // una cassa che rifiuta senza dare un codice si presenta cosi'. Dire
  // "errore E0000" sarebbe peggio che dire che un codice non c'e'.
  if (codice === '0000') {
    return { ok: false, error: 'La cassa ha rifiutato il comando senza dare un codice di errore' }
  }
  return { ok: false, error: 'Errore cassa E' + codice, errorCode: codice }
}

/**
 * Lo stato del documento dalla risposta a <</?s.
 * Formato osservato: s + errore(4) + stato documento(2) + modalita'(2) + 4 cifre
 *   s000000RE0000  documento chiuso, modo REG
 *   s000004RE0001  documento in attesa di chiusura
 */
export function statoDocumento(dati) {
  if (!dati || dati[0] !== 's' || dati.length < 7) return null
  return dati.slice(5, 7)
}

/** Il valore di un'interrogazione: 'm 96RCH1234567' -> '96RCH1234567' */
function valoreEnq(dati) {
  return dati.slice(1).trim()
}

/**
 * Legge le risposte di un giro di comandi sul canale TCP.
 *
 * Si ferma al primo comando fallito, come fa la cassa: il resto della lista
 * non e' stato eseguito, e dire che e' andata bene sarebbe peggio che dire
 * niente. lastCmd conta quanti comandi sono andati a buon fine, nella stessa
 * accezione del web service.
 */
export function interpretaRisposteTcp(comandi, risposte) {
  const enq = {}
  let stato = null
  let fatti = 0

  for (let i = 0; i < comandi.length; i++) {
    const cmd = comandi[i]
    const letto = scartaPacchetto(risposte[i])

    if (letto.nack) {
      return { ok: false, lastCmd: fatti, enq,
        error: 'La cassa ha rifiutato il comando ' + cmd + ' (checksum)' }
    }
    if (letto.vuoto) {
      // <</?p non esiste nel protocollo PRINT! 3.0 e la cassa resta muta:
      // non e' un guasto, e' un comando che quella cassa non conosce.
      if (cmd.startsWith('<<')) { fatti++; continue }
      return { ok: false, lastCmd: fatti, enq,
        error: 'La cassa non ha risposto al comando ' + cmd }
    }
    if (letto.illeggibile || letto.incompleta) {
      return { ok: false, lastCmd: fatti, enq,
        error: 'Risposta incomprensibile dalla cassa al comando ' + cmd }
    }
    if (!letto.valido) {
      return { ok: false, lastCmd: fatti, enq,
        error: 'Risposta corrotta dalla cassa (checksum ' + letto.chk + ', atteso ' + letto.atteso + ')' }
    }

    if (cmd.startsWith('<<')) {
      const nome = cmd.replace(/^<<\//, '')
      enq[nome] = valoreEnq(letto.dati)
      if (nome === '?s') stato = statoDocumento(letto.dati)
    } else if (cmd.startsWith('=')) {
      const esito = interpretaEsito(letto.dati)
      if (!esito.ok) return Object.assign({ lastCmd: fatti, enq, stato }, esito)
    }
    fatti++
  }

  return { ok: true, lastCmd: fatti, enq, stato }
}

/**
 * I comandi da mandare sul canale TCP, con la coda per sapere com'e' finita.
 *
 * Dopo il pagamento si accoda sempre <</?s: con l'opzione fidelity accesa
 * (PRG/933) il documento resta in stato 04 e serve un =c per chiuderlo,
 * altrimenti lo scontrino resta a meta' e la cassa ha comunque risposto
 * 'eseguito'. Lo stato lo si legge quindi SEMPRE, invece di mandare un =c a
 * caso: un =c su un documento gia' chiuso darebbe un errore, e il programma
 * finirebbe per dichiarare non emesso uno scontrino che invece e' uscito.
 */
export function comandiConVerifica(comandi) {
  const chiude = comandi.some(c => /^=T/.test(c))
  return chiude ? [...comandi, '<</?s'] : comandi
}

/** Serve il =c? Lo dice lo stato letto subito dopo il pagamento. */
export function serveChiusura(stato) {
  return stato === '04'
}
