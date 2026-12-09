import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'

// Oltre questo tempo una comanda ancora in attesa non e' lenta: non sta uscendo.
// Il servizio di stampa gira ogni 5 secondi, quindi 90 secondi sono gia' molti.
const ATTESA_MAX = 90000
const OGNI = 30000

/**
 * Sorveglia le comande rimaste in attesa di stampa.
 *
 * Il programma scrive la comanda nel tavolo e il servizio sul PC la stampa e la
 * cancella. Se quel servizio si ferma — finestra chiusa, PC riavviato, stampante
 * guasta — la comanda resta li' e **nessuno se ne accorge**: per il cassiere e'
 * partita. E' successo da Cabiria il 22/11/2026, scoperto solo perche' ha telefonato.
 *
 * Si legge solo l'identificativo e l'ora, non le righe: poche decine di byte.
 */
export function useComandeInAttesa(negozioId, conAsporti = false) {
  const [inRitardo, setInRitardo] = useState([])
  const primoAvvistamento = useRef(new Map())

  useEffect(() => {
    if (!negozioId) return
    let vivo = true

    async function controlla() {
      if (typeof document !== 'undefined' && document.hidden) return
      const CAMPI = 'numero, idComanda:comanda_pending->>id, ts:comanda_pending->>ts, tipo:comanda_pending->>tipo'

      const daTavoli = supabase
        .from('tavoli')
        .select(CAMPI)
        .eq('negozio_id', negozioId)
        .not('comanda_pending', 'is', null)

      // Gli asporti si guardano solo dove il modulo e' acceso: altrimenti sarebbe
      // una richiesta a Supabase ogni 30 secondi, per ogni cassa accesa, a vuoto.
      const daAsporti = conAsporti
        ? supabase
            .from('asporti')
            .select(CAMPI)
            .eq('negozio_id', negozioId)
            .not('comanda_pending', 'is', null)
        : Promise.resolve({ data: [], error: null })

      const [tav, asp] = await Promise.all([daTavoli, daAsporti])
      if (!vivo) return
      if (tav.error) {
        console.warn('comande in attesa: lettura tavoli fallita —', tav.error.message)
        return
      }
      // Un errore sugli asporti non deve nascondere i tavoli: si segnala e si prosegue.
      if (asp.error) console.warn('comande in attesa: lettura asporti fallita —', asp.error.message)

      const data = [
        ...(tav.data || []).map(r => ({ ...r, origine: 'tavolo' })),
        ...(asp.data || []).map(r => ({ ...r, origine: 'asporto' })),
      ]

      const ora = Date.now()
      const ancoraPresenti = new Map()
      const tardi = []

      for (const t of data || []) {
        if (!t.idComanda) continue
        // Ora di scrittura, se c'e'. Per le comande scritte prima di questa versione
        // si usa il primo momento in cui le abbiamo viste: l'avviso arriva piu' tardi
        // ma arriva.
        const scritta = t.ts ? parseInt(t.ts, 10) : (primoAvvistamento.current.get(t.idComanda) || ora)
        ancoraPresenti.set(t.idComanda, scritta)
        if (ora - scritta >= ATTESA_MAX) {
          tardi.push({
            numero: t.numero,
            tipo: t.tipo || 'comanda',
            da: scritta,
            origine: t.origine,
            etichetta: t.origine === 'asporto' ? `asporto #${t.numero}` : `tavolo ${t.numero}`,
          })
        }
      }

      primoAvvistamento.current = ancoraPresenti
      // Prima gli asporti, poi i tavoli, e dentro ogni gruppo per numero.
      setInRitardo(tardi.sort((a, b) => String(a.origine).localeCompare(String(b.origine)) || a.numero - b.numero))
    }

    controlla()
    const timer = setInterval(controlla, OGNI)
    const alRitorno = () => controlla()
    document.addEventListener('visibilitychange', alRitorno)
    return () => {
      vivo = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', alRitorno)
    }
  }, [negozioId, conAsporti])

  return inRitardo
}

// Quanto si aspetta la stampa prima di dichiararla fallita.
// Il servizio sul PC legge ogni 5 secondi e stampa in 1-2: in condizioni normali
// la comanda sparisce entro 7 secondi. 14 lascia margine a una rete lenta o a una
// comanda lunga, senza far aspettare il cameriere all'infinito.
const ATTESA_STAMPA = 14000
const RICONTROLLA = 1000

/**
 * Aspetta che il servizio di stampa prenda la comanda e la cancelli.
 *
 * E' l'unica prova che la comanda e' uscita davvero: il servizio stampa PRIMA e
 * cancella DOPO (service-polling.js), quindi un comanda_pending sparito significa
 * carta uscita dalla stampante. Finche' resta, non e' stampata.
 *
 * @returns true se e' stata stampata, false se e' ancora in attesa allo scadere
 */
export async function attendiStampa(negozioId, numeroTavolo, idComanda) {
  const scadenza = Date.now() + ATTESA_STAMPA

  while (Date.now() < scadenza) {
    await new Promise(r => setTimeout(r, RICONTROLLA))

    const { data, error } = await supabase
      .from('tavoli')
      .select('idComanda:comanda_pending->>id')
      .eq('negozio_id', negozioId)
      .eq('numero', numeroTavolo)
      .maybeSingle()

    // Senza risposta non si puo' dire che sia fallita: si riprova al giro dopo
    if (error) continue

    // Sparita, oppure sostituita da una comanda piu' recente (altro dispositivo):
    // in entrambi i casi la nostra e' stata presa in carico
    if (!data?.idComanda || data.idComanda !== idComanda) return true
  }

  return false
}
