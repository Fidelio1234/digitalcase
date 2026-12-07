// DigitalCase - canale verso il registratore quando il programma gira dentro l'app Android.
//
// Sul PC ci pensa service.js sulla porta 3002. Dentro l'app Android quel servizio non
// esiste: c'e' invece window.DigitalCaseRT, che fa solo da postino verso la cassa.
// I comandi li costruisce questo file, cosi' restano qui e si aggiornano da soli a ogni
// pubblicazione, senza dover reinstallare l'app sui tablet.

import {
  canaleRch, costruisciXml, interpretaXml, pacchetto,
  interpretaRisposteTcp, comandiConVerifica, serveChiusura,
} from '@/lib/rch-tcp'

export function ponteDisponibile() {
  return typeof window !== 'undefined' && !!window.DigitalCaseRT
}

const attese = new Map()
let contatore = 0

// L'app risponde chiamando questa funzione: una sola volta la si mette a disposizione.
function preparaRicevitore() {
  if (typeof window === 'undefined' || window.__digitalcaseRTesito) return
  window.__digitalcaseRTesito = testo => {
    let dato = null
    try { dato = JSON.parse(testo) } catch (e) { return }
    const chiudi = attese.get(dato?.id)
    if (!chiudi) return
    attese.delete(dato.id)
    chiudi(dato.ok
      ? { ok: true, risposta: dato.risposta, risposte: dato.risposte, stato: dato.stato }
      // Stesso linguaggio del servizio sul PC, cosi' il programma riconosce il guasto.
      : { ok: false, error: 'Cassa non raggiungibile: ' + (dato.errore || 'nessuna risposta') })
  }
}

// Da azione a comandi della 3i: le stesse che manda service.js sul PC.
export function comandiPerAzione(azione, dati) {
  if (azione === 'raw') return dati?.cmd ? [dati.cmd] : null
  if (azione === 'chiusura_fiscale') return ['z', '1F', 'c']
  if (azione === 'lettura_x') return ['x', '1F', 'c']
  if (azione === 'ping') return ['K']
  return null
}

/**
 * Manda un documento gia' pronto a una stampante di rete (ESC/POS sulla 9100).
 *
 * Diverso dalle casse per due motivi:
 *  - non c'e' nessun comando da tradurre: il documento arriva gia' fatto;
 *  - la stampante NON risponde, quindi si passa attendi=false. Aspettando si
 *    prenderebbe un timeout di 3 secondi su ogni stampa, e una stampa
 *    riuscita verrebbe segnalata come fallita.
 *
 * Il ponte scrive i byte in ISO-8859-1: un byte per carattere, quindi gli
 * ESC passano interi e le accentate restano singole.
 */
// ═══════════════════════ Le casse Ditron ═══════════════════════

// Che cosa sa fare l'app installata su questo tablet. 1 = le prime versioni,
// 2 = sa parlare con le RCH, 3 = sa fare invii TCP generici (serve per le Ditron).
// L'app sui tablet si aggiorna di rado, il programma a ogni pubblicazione:
// e' il programma che deve adattarsi, non il contrario.
export function versionePonte() {
  try { return Number(window.DigitalCaseRT?.versione?.() || 1) } catch (e) { return 1 }
}

// Da azione a comando della Ditron: gli stessi che compone service.js sul PC.
// Lo scontrino e' UN comando solo con le righe separate da a capo, come fa
// service.js con lines.join('\n'): la cassa lo vuole in un pezzo solo.
export function comandiPerDitron(azione, dati = {}) {
  if (dati?.cmd) return dati.cmd
  switch (azione) {
    case 'ping': return 'report num=0'
    case 'lettura_x': return 'report num=2'
    case 'chiusura_fiscale': return `azzgio tipo=${dati.tipo || 1}`
    case 'annullo':
      return `docannullo numsco=${String(dati.numeroDocumento).padStart(4, '0')}, ` +
             `znumber=${String(dati.numeroAzzeramento).padStart(4, '0')}, ` +
             `datasco=${dati.data}, matr='${dati.matricola}', automatico`
    case 'ristampa':
      return `dgfe tipo=160, datada=${dati.dataInizio}, dataa=${dati.dataFine}, ` +
             `nda=${dati.dalNumero}, na=${dati.alNumero}`
    case 'scontrino': {
      const righe = []
      // Solo codice fiscale o partita IVA: chi chiama ha gia' filtrato.
      if (dati.contatto) righe.push(`cfis cf='${dati.contatto}'`)
      for (const r of (dati.righe || [])) {
        const rep = r.numeroRepartoRt || 1
        const prezzo = (r.importo / 100).toFixed(2)
        const qty = r.quantita || 1
        const des = (r.nome || '').substring(0, 24).replace(/'/g, ' ')
        righe.push(qty > 1
          ? `vend rep=${rep}, pre=${prezzo}, qty=${qty}, des='${des}'`
          : `vend rep=${rep}, pre=${prezzo}, des='${des}'`)
      }
      const tot = (dati.totale / 100).toFixed(2)
      righe.push(dati.metodo === 'contanti' ? `chius t=1, imp=${tot}` : `chius t=5, imp=${tot}`)
      return righe.join('\n')
    }
    default: return null
  }
}

/**
 * Manda un comando a una cassa Ditron attraverso il canale dell'app.
 *
 * Differenze dalle 3i, tutte decise qui e non dentro l'app:
 * - il comando finisce con CR+LF invece del solo CR;
 * - la Ditron non manda "@@" a fine risposta, quindi non c'e' niente da
 *   aspettare: si legge finche' parla e si chiude mezzo secondo dopo l'ultima
 *   parola (altrimenti si starebbe fermi fino al timeout a ogni scontrino);
 * - la porta di base e' la 1471.
 *
 * Se la risposta contiene una parola d'errore se ne accorge gia' chi chiama
 * (esitoStampaGenerico in cassa.jsx): qui non si giudica.
 */
export function inviaDitronConPonte({ ip, porta, azione, dati, timeout = 20000 }) {
  preparaRicevitore()

  if (!ip) return Promise.resolve({ ok: false, error: 'Indirizzo della cassa non configurato' })
  if (versionePonte() < 3) {
    return Promise.resolve({ ok: false, error: 'Per le casse Ditron serve una versione piu’ recente dell’app' })
  }
  const comando = comandiPerDitron(azione, dati)
  if (!comando) return Promise.resolve({ ok: false, error: 'Comando non gestito nell’app: ' + azione })

  return new Promise(risolvi => {
    const id = 'dt' + (++contatore) + '-' + Date.now()
    const scadenza = setTimeout(() => {
      if (attese.has(id)) { attese.delete(id); risolvi({ ok: false, error: 'La cassa non ha risposto' }) }
    }, timeout)
    attese.set(id, esito => { clearTimeout(scadenza); risolvi(esito) })
    try {
      window.DigitalCaseRT.inviaTcp(
        id,
        ip,
        parseInt(porta, 10) || 1471,
        JSON.stringify([comando]),
        JSON.stringify({
          terminatore: '\r\n',
          fineRisposta: '',
          attendi: true,
          timeout: 8000,
          attesaDopoRisposta: 500,
        })
      )
    } catch (e) {
      clearTimeout(scadenza)
      attese.delete(id)
      risolvi({ ok: false, error: e.message || 'Canale verso la cassa non disponibile' })
    }
  })
}

export function stampaConPonte({ ip, porta = 9100, documento, timeout = 8000 }) {
  preparaRicevitore()
  if (!ponteDisponibile()) {
    return Promise.resolve({ ok: false, error: 'Il ponte di stampa esiste solo dentro l\u2019app' })
  }
  if (!ip) return Promise.resolve({ ok: false, error: 'Indirizzo della stampante non configurato' })
  if (!documento) return Promise.resolve({ ok: false, error: 'Niente da stampare' })

  return new Promise(risolvi => {
    const id = 'st' + (++contatore) + '-' + Date.now()
    const scadenza = setTimeout(() => {
      if (attese.has(id)) { attese.delete(id); risolvi({ ok: false, error: 'La stampante non ha confermato' }) }
    }, timeout)
    attese.set(id, esito => { clearTimeout(scadenza); risolvi(esito) })
    try {
      window.DigitalCaseRT.invia(id, ip, parseInt(porta, 10) || 9100, JSON.stringify([documento]), false)
    } catch (e) {
      clearTimeout(scadenza)
      attese.delete(id)
      risolvi({ ok: false, error: e.message || 'Canale di stampa non disponibile' })
    }
  })
}

export function inviaConPonte({ marca, ip, porta, azione, dati, comandi: comandiRch, attendi = true, timeout = 20000 }) {
  preparaRicevitore()

  if (marca === 'rch') {
    return inviaRchConPonte({ ip, porta, comandi: comandiRch, timeout })
  }
  if (marca === 'ditron') {
    return inviaDitronConPonte({ ip, porta, azione, dati, timeout })
  }
  if (marca !== '3i') {
    return Promise.resolve({ ok: false, error: 'Nell’app questa marca di cassa non è ancora gestita' })
  }
  const comandi = comandiPerAzione(azione, dati)
  if (!comandi) {
    return Promise.resolve({ ok: false, error: 'Comando non gestito nell’app: ' + azione })
  }
  if (!ip) {
    return Promise.resolve({ ok: false, error: 'Indirizzo della cassa non configurato' })
  }

  return new Promise(risolvi => {
    const id = 'rt' + (++contatore) + '-' + Date.now()
    // Rete di sicurezza: se l'app non richiama, non si resta appesi per sempre.
    const scadenza = setTimeout(() => {
      if (attese.has(id)) { attese.delete(id); risolvi({ ok: false, error: 'La cassa non ha risposto' }) }
    }, timeout)
    attese.set(id, esito => { clearTimeout(scadenza); risolvi(esito) })
    try {
      window.DigitalCaseRT.invia(id, ip, parseInt(porta, 10) || 1723, JSON.stringify(comandi), !!attendi)
    } catch (e) {
      clearTimeout(scadenza)
      attese.delete(id)
      risolvi({ ok: false, error: e.message || 'Canale verso la cassa non disponibile' })
    }
  })
}


// ═══════════════════════ Le casse RCH ═══════════════════════
//
// Due strade, scelte dalla porta configurata (vedi canaleRch in rch-tcp.js):
// il web service XML sulla 80, il protocollo a pacchetti su qualsiasi altra.
// In entrambi i casi la richiesta la fa il Kotlin, perche' una pagina https
// non puo' chiamare un http in rete locale.

/** Il ponte dell'APK sa parlare con le RCH solo dalla versione 2. */
function ponteSaRch() {
  try {
    return (window.DigitalCaseRT.versione ? window.DigitalCaseRT.versione() : 1) >= 2
  } catch (e) {
    return false
  }
}

const APP_VECCHIA = 'L\u2019app installata e\u0300 troppo vecchia per le casse RCH: ' +
  'aggiornala dalle release e riprova.'

/** Un giro di ponte: prepara l'attesa, chiama il postino, aspetta l'esito. */
function unGiro(chiama, timeout) {
  return new Promise(risolvi => {
    const id = 'rt' + (++contatore) + '-' + Date.now()
    const scadenza = setTimeout(() => {
      if (attese.has(id)) {
        attese.delete(id)
        risolvi({ ok: false, error: 'La cassa non ha risposto' })
      }
    }, timeout)
    attese.set(id, esito => { clearTimeout(scadenza); risolvi(esito) })
    try {
      chiama(id)
    } catch (e) {
      clearTimeout(scadenza)
      attese.delete(id)
      risolvi({ ok: false, error: e.message || 'Canale verso la cassa non disponibile' })
    }
  })
}

export function inviaRchConPonte({ ip, porta, comandi, timeout = 20000 }) {
  preparaRicevitore()

  if (!ponteDisponibile() || !ponteSaRch()) {
    return Promise.resolve({ ok: false, error: APP_VECCHIA })
  }
  if (!ip) {
    return Promise.resolve({ ok: false, error: 'Indirizzo della cassa non configurato' })
  }
  if (!comandi || !comandi.length) {
    return Promise.resolve({ ok: false, error: 'Nessun comando per la cassa' })
  }

  return canaleRch(porta) === 'http'
    ? viaWebService({ ip, porta, comandi, timeout })
    : viaProtocollo({ ip, porta, comandi, timeout })
}

/** Web service XML: una richiesta sola, risposta letta come fa /api/rch. */
async function viaWebService({ ip, porta, comandi, timeout }) {
  const url = 'http://' + ip + ':' + (parseInt(porta, 10) || 80) + '/service.cgi'
  const xml = costruisciXml(comandi)

  const r = await unGiro(id => window.DigitalCaseRT.http(id, url, xml, 'text/xml'), timeout)
  if (!r.ok) return r
  return interpretaXml(r.risposta || '')
}

/**
 * Protocollo a pacchetti.
 *
 * Due giri quando serve: il primo con i comandi piu' la lettura dello stato,
 * il secondo col =c se il documento e' rimasto in attesa di chiusura
 * (opzione fidelity accesa, PRG/933). Si legge lo stato invece di mandare
 * sempre un =c, perche' un =c su un documento gia' chiuso darebbe errore e
 * il programma dichiarerebbe non emesso uno scontrino che invece e' uscito.
 */
async function viaProtocollo({ ip, porta, comandi, timeout }) {
  const lista = comandiConVerifica(comandi)
  const p = parseInt(porta, 10)

  const r = await unGiro(
    id => window.DigitalCaseRT.inviaRch(id, ip, p, JSON.stringify(lista.map(c => pacchetto(c)))),
    timeout)
  if (!r.ok) return r

  const esito = interpretaRisposteTcp(lista, r.risposte || [])
  if (!esito.ok || !serveChiusura(esito.stato)) return esito

  // Il documento e' aperto: va chiuso, altrimenti lo scontrino resta a meta'
  // e la cassa ha comunque risposto 'eseguito'.
  const c = await unGiro(
    id => window.DigitalCaseRT.inviaRch(id, ip, p, JSON.stringify([pacchetto('=c')])),
    timeout)
  if (!c.ok) {
    return { ok: false, lastCmd: esito.lastCmd, enq: esito.enq,
      error: 'Documento non chiuso: ' + (c.error || 'la cassa non ha risposto al comando di chiusura') }
  }

  const chiusura = interpretaRisposteTcp(['=c'], c.risposte || [])
  if (!chiusura.ok) {
    return { ok: false, lastCmd: esito.lastCmd, enq: esito.enq,
      error: 'Documento non chiuso: ' + chiusura.error }
  }
  return { ok: true, lastCmd: esito.lastCmd, enq: esito.enq }
}
