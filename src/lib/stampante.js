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