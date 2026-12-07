// Terza strada per parlare con il registratore di cassa: passando da Supabase.
//
// Serve ai dispositivi che la cassa non la possono raggiungere: iPad, telefoni,
// qualunque browser aperto su https fuori dal PC dove gira service.js (una
// pagina https non puo' chiamare un indirizzo http in rete locale: lo blocca
// il browser, non la rete).
//
// Il percorso e':  qui -> tabella rt_richieste -> cervellino in negozio -> cassa
// e l'esito torna indietro scritto nella stessa riga.
//
// Questa strada si imbocca SOLO quando le altre hanno gia' fallito: chi lavora
// sul PC della cassa non ci passa mai.
import { supabase } from './supabase'
import { nuovoIdScontrino } from './coda-scontrini'

// callRT sta fuori dal componente e non vede l'hook del negozio: glielo diciamo noi.
let negozio = null
export function impostaNegozioRT(id) { negozio = id }

// Oltre questo tempo non sappiamo com'e' andata. Non e' un errore: e' un dubbio,
// e su un documento fiscale la differenza conta.
const ATTESA_MAX = 90000
// Se il websocket non si aggancia, si guarda lo stesso la riga ogni tanto.
const RISERVA = 2000
// Se entro questo tempo nessuno ha nemmeno PRESO IN CARICO la richiesta, in negozio
// non c'e' nessun cervellino acceso: inutile restare ad aspettare fino alla fine.
// Il cervellino guarda ogni 2 secondi, quindi qui si e' larghi apposta.
const NESSUNO_LA_PRENDE = 15000
// Un cervellino che ha preso in carico qualcosa di recente e' vivo, solo occupato
// (una chiusura fiscale puo' durare parecchio e le richieste si lavorano in fila).
const SEGNO_DI_VITA = 60000

// Qualcuno ha preso in carico una richiesta di questo negozio negli ultimi minuti?
async function cervellinoVivo() {
  try {
    const da = new Date(Date.now() - SEGNO_DI_VITA).toISOString()
    const { data } = await supabase
      .from('rt_richieste').select('id')
      .eq('negozio_id', negozio).gt('presa_il', da).limit(1)
    return !!(data && data.length)
  } catch (e) {
    // Nel dubbio si presume vivo: meglio aspettare che rinunciare per sbaglio.
    return true
  }
}

function attendiEsito(id) {
  return new Promise(resolve => {
    let finito = false
    let canale = null
    let timerRiserva = null
    let timerFine = null

    function chiudi(risultato) {
      if (finito) return
      finito = true
      clearInterval(timerRiserva)
      clearTimeout(timerFine)
      if (canale) { try { supabase.removeChannel(canale) } catch (e) {} }
      resolve(risultato)
    }

    function valuta(riga) {
      if (!riga) return
      if (riga.stato === 'fatto' || riga.stato === 'errore') {
        chiudi(riga.risposta || { ok: riga.stato === 'fatto' })
      } else if (riga.stato === 'dubbio') {
        chiudi({
          ok: false,
          incerto: true,
          error: (riga.risposta && riga.risposta.error) || 'Esito sconosciuto: CONTROLLARE sulla cassa.'
        })
      }
    }

    canale = supabase
      .channel(`rt-${id}`)
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'rt_richieste', filter: `id=eq.${id}` },
        p => valuta(p.new))
      .subscribe()

    timerRiserva = setInterval(async () => {
      try {
        const { data } = await supabase
          .from('rt_richieste').select('stato,risposta').eq('id', id).maybeSingle()
        valuta(data)
      } catch (e) {}
    }, RISERVA)

    timerFine = setTimeout(() => chiudi({
      ok: false,
      incerto: true,
      error: `Nessuna risposta entro ${ATTESA_MAX / 1000} secondi. CONTROLLARE sulla cassa se il documento e' uscito prima di rifarlo.`
    }), ATTESA_MAX)

    // Nessuno l'ha presa in carico: quasi sempre vuol dire che in negozio il
    // servizio non e' acceso. Si risponde subito, invece di far aspettare un minuto
    // e mezzo per poi dire "non so".
    setTimeout(async () => {
      if (finito) return
      if (await cervellinoVivo()) return  // c'e', ma sta lavorando altro: si aspetta
      // Spegnere la riga e' obbligatorio: senza questo, un cervellino acceso mezz'ora
      // dopo troverebbe la richiesta ancora in attesa e stamperebbe uno scontrino che
      // nessuno aspetta piu'. Il filtro su stato='attesa' fa da arbitro.
      let spenta = false
      try {
        const { data } = await supabase
          .from('rt_richieste')
          .update({
            stato: 'errore',
            risposta: { ok: false, error: 'Nessun servizio attivo in negozio: richiesta mai presa in carico.' },
            chiusa_il: new Date().toISOString()
          })
          .eq('id', id).eq('stato', 'attesa').select('id')
        spenta = !!(data && data.length === 1)
      } catch (e) {}
      // Se non l'abbiamo spenta, il cervellino se l'e' presa proprio adesso: la
      // stampa sta partendo davvero e si continua ad aspettare.
      if (!spenta) return
      chiudi({
        ok: false,
        error: "Servizio locale non attivo in negozio: lo scontrino NON e' stato stampato."
      })
    }, NESSUNO_LA_PRENDE)
  })
}

export async function viaSupabase({ marca, ip, porta, azione, dati, comandi }) {
  if (!negozio) return { ok: false, error: 'Negozio non ancora caricato: riprovare fra un attimo.' }

  const id = nuovoIdScontrino()
  // Il cervellino rimette dati e comandi al loro posto nel corpo per service.js.
  const resto = {}
  if (dati !== undefined) resto.dati = dati
  if (comandi !== undefined) resto.comandi = comandi

  const { error } = await supabase.from('rt_richieste').insert({
    id,
    negozio_id: negozio,
    marca,
    azione: azione || 'comandi',
    ip: ip || null,
    porta: porta || null,
    dati: resto,
    dispositivo: (typeof navigator !== 'undefined' ? navigator.userAgent : '').slice(0, 120)
  })
  if (error) return { ok: false, error: 'Richiesta non arrivata al negozio: ' + error.message }

  return attendiEsito(id)
}
