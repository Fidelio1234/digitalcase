import { supabase } from '@/lib/supabase'
import { NEGOZIO_ID as NEGOZIO_ID_DEFAULT } from '@/lib/config'
import { ponteDisponibile } from '@/lib/pontert'
import { stampaComandaDalTablet } from '@/lib/comanda-escpos'

export async function stampaComanda(tavolo, righe, tipo = 'comanda', reparti = [], negozioId = null) {
  const NEGOZIO_ID = negozioId || NEGOZIO_ID_DEFAULT

  // Nessuna stampante comande attiva per questo negozio: niente da accodare
  const { data: imp } = await supabase
    .from('impostazioni_negozio')
    .select('stampanti')
    .eq('negozio_id', NEGOZIO_ID)
    .maybeSingle()
  const haStampanti = (imp?.stampanti || []).some(s => s.attiva && s.ip)
  if (!haStampanti) return null
  let righeFinali = righe
  

  // Se c'è già una comanda in attesa di stampa, la nuova va ACCODATA, non sostituita
  const { data: esistente } = await supabase
    .from('tavoli')
    .select('comanda_pending')
    .eq('negozio_id', NEGOZIO_ID)
    .eq('numero', tavolo)
    .maybeSingle()
  const pendente = esistente?.comanda_pending

  if (pendente?.tipo === 'comanda') {
    if (tipo === 'comanda') {
      righeFinali = [...(pendente.righe || []), ...righe]
    } else {
      // Una comanda non ancora stampata non si sovrascrive con un preconto
      // (il preconto si può rilanciare, la comanda no)
      console.warn('stampaComanda: comanda in attesa, preconto non accodato')
      return null
    }
  }

  // ── Dentro l'app Android: il tablet stampa da solo ──
  // Il ponte nativo apre socket TCP, quindi si puo' parlare direttamente
  // con la stampante di cucina. Su browser e PC ponteDisponibile() e' falso
  // e qui sotto non entra nessuno: il comportamento resta quello di sempre.
  if (ponteDisponibile()) {
    const esito = await stampaComandaDalTablet({
      stampanti: imp?.stampanti, tavolo, righe: righeFinali, tipo, reparti,
    })
    if (esito.ok) {
      // Se c'era una comanda in attesa, e' appena stata stampata insieme a
      // questa: va tolta, altrimenti il servizio sul PC la stamperebbe di nuovo.
      if (pendente) {
        await supabase
          .from('tavoli')
          .update({ comanda_pending: null })
          .eq('negozio_id', NEGOZIO_ID)
          .eq('numero', tavolo)
      }
      // Niente da attendere: la carta e' gia' uscita.
      return { id: null, stampataDalTablet: true }
    }
    // Stampa non riuscita: si prosegue come sempre e il servizio locale
    // ritentera'. Meglio una comanda in ritardo che una comanda persa.
    console.warn('Comanda non stampata dal tablet (' + esito.motivo + '): passo da Supabase')
  }

  // Salva comanda_pending su Supabase
  // Il service-polling.js locale la leggerà e stamperà
  const idComanda = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  await supabase
    .from('tavoli')
    .update({ comanda_pending: { id: idComanda, ts: Date.now(), righe: righeFinali, tipo, reparti: reparti.map(r => ({ id: r.id, uscita: r.uscita || 1 })) } })
    .eq('negozio_id', NEGOZIO_ID)
    .eq('numero', tavolo)

  // Chi ha mandato la comanda deve poter aspettare la stampa vera
  return { id: idComanda }
}

/**
 * Comanda di cucina per un ASPORTO.
 *
 * Stesso meccanismo dei tavoli, altra casella: qui si scrive
 * asporti.comanda_pending, e il cervellino in negozio (service-polling.js) la
 * prende e la stampa mettendoci sopra numero, cliente e ora di ritiro.
 *
 * Due differenze volute rispetto ai tavoli:
 * - non passa dal ponte del tablet, cosi' c'e' un percorso solo da mantenere.
 *   Su Android la comanda esce dal cervellino: qualche secondo in piu', nulla di piu'.
 * - `righe` sono solo quelle DA MANDARE, non tutta la comanda: chi chiama
 *   decide cosa e' gia' uscito.
 *
 * Ritorna { id } se la comanda e' stata messa in coda, null se non c'e'
 * nessuna stampante di cucina configurata per questo negozio.
 */
export async function stampaComandaAsporto(asportoId, righe, reparti = [], negozioId = null) {
  const NEGOZIO_ID = negozioId || NEGOZIO_ID_DEFAULT
  if (!asportoId || !righe?.length) return null

  const { data: imp } = await supabase
    .from('impostazioni_negozio')
    .select('stampanti')
    .eq('negozio_id', NEGOZIO_ID)
    .maybeSingle()
  const haStampanti = (imp?.stampanti || []).some(s => s.attiva && s.ip)
  if (!haStampanti) return null

  // Se una comanda e' ancora in attesa di stampa, la nuova si ACCODA: in cucina
  // devono arrivare tutti i prodotti, non solo gli ultimi battuti.
  const { data: esistente } = await supabase
    .from('asporti')
    .select('comanda_pending')
    .eq('negozio_id', NEGOZIO_ID)
    .eq('id', asportoId)
    .maybeSingle()
  const pendente = esistente?.comanda_pending
  const righeFinali = Array.isArray(pendente?.righe) ? [...pendente.righe, ...righe] : righe

  const idComanda = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const { error } = await supabase
    .from('asporti')
    .update({
      comanda_pending: {
        id: idComanda,
        ts: Date.now(),
        righe: righeFinali,
        tipo: 'comanda',
        reparti: reparti.map(r => ({ id: r.id, uscita: r.uscita || 1 })),
      },
    })
    .eq('negozio_id', NEGOZIO_ID)
    .eq('id', asportoId)

  if (error) {
    console.error('Comanda asporto non messa in coda:', error.message)
    return null
  }
  return { id: idComanda }
}
