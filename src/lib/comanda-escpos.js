/**
 * DigitalCase — la comanda di cucina, generata dal programma.
 *
 * Finora la comanda la costruiva `service.js` sul PC: il programma scriveva
 * `comanda_pending` su Supabase, il servizio locale lo leggeva, componeva il
 * documento ESC/POS e lo mandava alla stampante.
 *
 * Dentro l'app Android esiste pero' un ponte che apre socket TCP, e quindi il
 * tablet puo' parlare direttamente con la stampante di cucina: niente Supabase,
 * niente PC, e soprattutto la conferma e' immediata invece dei 14 secondi di
 * attesa.
 *
 * Qui dentro c'e' la stessa logica di `service.js` e `service-polling.js`,
 * tradotta per girare nel programma. I due devono restare uguali: se si cambia
 * il formato di una comanda, va cambiato in tutti e due i posti.
 *
 * Verificato il 3/12/2026 su una stampante vera: il ponte scrive in
 * ISO-8859-1, quindi i byte di controllo passano interi e le lettere accentate
 * escono giuste.
 */

import { ponteDisponibile, stampaConPonte } from '@/lib/pontert'

// ───────── I comandi della stampante (identici a service.js) ─────────

const ESC = '\x1B'
const GS = '\x1D'
const RESET = ESC + '@'
const BOLD_ON = ESC + '\x45\x01'
const BOLD_OFF = ESC + '\x45\x00'
const CENTER = ESC + '\x61\x01'
const LEFT = ESC + '\x61\x00'
const RIGHT = ESC + '\x61\x02'
const BIG = GS + '\x21\x11'
const TALL = GS + '\x21\x01'
const NORMAL = GS + '\x21\x00'
const CUT = GS + '\x56\x00'
const FEED = '\n'

// ───────── Il numero della comanda ─────────

/**
 * Sul PC il contatore vive nel processo del servizio e si azzera a mezzanotte.
 * Qui si tiene lo stesso comportamento nel dispositivo. Non e' un dato fiscale:
 * serve alla cucina per riferirsi a una comanda a voce.
 * Se la memoria del browser non e' disponibile si riparte da 1: meglio un
 * numero ripetuto che una comanda non stampata.
 */
function prossimoNumero() {
  const CHIAVE = 'dc_numero_comanda'
  const oggi = new Date().toDateString()
  try {
    const salvato = JSON.parse(localStorage.getItem(CHIAVE) || '{}')
    const numero = salvato.data === oggi ? (salvato.numero || 0) + 1 : 1
    localStorage.setItem(CHIAVE, JSON.stringify({ data: oggi, numero }))
    return numero
  } catch (e) {
    return 1
  }
}

// ───────── Il documento, riga per riga (identico a service.js) ─────────

export function buildComanda(tavolo, righe, tipo, uscita, totaleUscite, numero) {
  let doc = RESET

  doc += CENTER + BOLD_ON + BIG
  if (tipo === 'comanda') {
    doc += `COMANDA N. ${numero}\n`
    doc += BIG + BOLD_ON
    doc += `TAVOLO ${tavolo}\n`
    doc += NORMAL + BOLD_OFF
    if (uscita && totaleUscite > 1) {
      doc += BOLD_ON + `*** USCITA ${uscita} di ${totaleUscite} ***\n` + BOLD_OFF
    }
    const now = new Date()
    const dataOra = now.toLocaleDateString('it-IT') + ' ' +
      now.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
    doc += `${dataOra}\n`

    doc += LEFT + '-----------------------\n'
    doc += TALL + BOLD_ON
    for (const r of righe) {
      if (r.id === 'coperto') {
        doc += `  COPERTO x${r.quantita}\n`
      } else {
        doc += `${r.quantita > 1 ? r.quantita + 'x ' : '   '}${r.nome}\n`
      }
      if (r.nota) {
        const prefisso = r.nota.match(/^([+-])/)?.[1] || ''
        const corpo = r.nota.replace(/^([+-])\s*/, '')
        doc += NORMAL + BOLD_OFF
        for (const voce of corpo.split(', ')) {
          doc += `   >> ${prefisso} ${voce}\n`
        }
        doc += TALL + BOLD_ON
      }
    }

    doc += '--------------------------------\n'
  } else if (tipo === 'preconto') {
    doc += `PRECONTO\n`
    doc += NORMAL + BOLD_OFF
    doc += `Tavolo ${tavolo}\n`
    doc += LEFT + '-----------------------------------------------\n'
    for (const r of righe) {
      const prezzo = ((r.totaleRiga || 0) / 100).toFixed(2)
      const nome = `${r.quantita > 1 ? r.quantita + 'x ' : '   '}${r.nome}`
      const spazi = Math.max(1, 45 - nome.length - prezzo.length)
      doc += nome + ' '.repeat(spazi) + prezzo + '\n'
    }
    doc += '-----------------------------------------------\n'
    const totale = (righe.reduce((s, r) => s + (r.totaleRiga || 0), 0) / 100).toFixed(2)
    doc += BOLD_ON + RIGHT + `TOTALE: EUR ${totale}\n` + BOLD_OFF
    doc += LEFT + '-----------------------------------------------\n'
    doc += CENTER + '\n'
    doc += BOLD_ON + '*** RITIRARE LO SCONTRINO ALLA CASSA ***\n\n'
    doc += BOLD_OFF
  }
  return doc + FEED + FEED + FEED + CUT
}

// ───────── Quali righe vanno su quale stampante (identico a service-polling.js) ─────────

export function righePerStampante(righe, stampante, reparti) {
  const copertoRiga = righe.find(r => r.id === 'coperto')

  // Un reparto cancellato dalle impostazioni non deve far sparire le righe:
  // se nessuno dei gruppi configurati esiste piu', si stampa tutto.
  const gruppiValidi = (stampante.gruppi || []).filter(g => reparti.some(rep => rep.id === g))

  let righeFiltrate = gruppiValidi.length > 0
    ? righe.filter(r => r.id !== 'coperto' && gruppiValidi.includes(r.repartoId))
    : righe.filter(r => r.id !== 'coperto')

  if (copertoRiga) righeFiltrate = [copertoRiga, ...righeFiltrate]
  return righeFiltrate
}

/** Raggruppa le righe per uscita, nell'ordine in cui vanno mandate in cucina. */
export function perUscita(righe, reparti) {
  const mappa = {}
  for (const riga of righe) {
    const reparto = reparti.find(r => r.id === riga.repartoId)
    const uscita = reparto?.uscita || 1
    if (!mappa[uscita]) mappa[uscita] = []
    mappa[uscita].push(riga)
  }
  const ordinate = Object.keys(mappa).sort((a, b) => parseInt(a) - parseInt(b))
  return ordinate.map(u => ({ uscita: parseInt(u), righe: mappa[u], totale: ordinate.length }))
}

// ───────── La stampa vera e propria ─────────

/**
 * Stampa la comanda dal dispositivo, attraverso il ponte dell'app.
 *
 * Restituisce { ok: true } solo se OGNI stampante ha accettato il suo
 * documento. Basta un fallimento perche' il risultato sia false: in quel caso
 * chi ha chiamato deve tornare alla strada di sempre (scrivere su Supabase e
 * lasciare che il servizio locale ritenti), altrimenti si perderebbero delle
 * righe senza che nessuno se ne accorga.
 */
export async function stampaComandaDalTablet({ stampanti, tavolo, righe, tipo, reparti }) {
  if (!ponteDisponibile()) return { ok: false, motivo: 'ponte non disponibile' }

  const attive = (stampanti || []).filter(s => s.attiva && s.ip)
  if (!attive.length) return { ok: false, motivo: 'nessuna stampante attiva' }

  const numero = tipo === 'comanda' ? prossimoNumero() : 0
  let inviati = 0

  for (const stampante of attive) {
    const righeFiltrate = righePerStampante(righe, stampante, reparti || [])
    if (!righeFiltrate.length) continue   // questa stampante non c'entra con queste righe

    // Il preconto non si divide per uscite: e' un conto, non una portata
    const blocchi = tipo === 'preconto'
      ? [{ uscita: 0, righe: righeFiltrate, totale: 1 }]
      : perUscita(righeFiltrate, reparti || [])

    for (const blocco of blocchi) {
      const documento = buildComanda(tavolo, blocco.righe, tipo, blocco.uscita, blocco.totale, numero)
      const esito = await stampaConPonte({ ip: stampante.ip, porta: stampante.porta || 9100, documento })
      if (!esito.ok) {
        console.warn('Comanda dal tablet: stampante ' + (stampante.nome || stampante.ip) +
          ' non ha accettato il documento —', esito.error)
        return { ok: false, motivo: esito.error, inviati }
      }
      inviati++
    }
  }

  if (!inviati) return { ok: false, motivo: 'nessuna riga da stampare' }
  return { ok: true, inviati }
}
