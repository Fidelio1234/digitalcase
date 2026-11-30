/**
 * Builder comandi RCH Print!F
 * Protocollo Web Service XML over HTTP porta 80
 */

// Mappa IVA RCH: indice → codice reparto
// 0=ES(N4), 1=IVA A(1), 2=IVA B(2), 3=IVA C(3), 4=IVA D(4)
// 5=IVA F(5), 6=IVA G(6), 7=IVA H(7), 8=EE(N1), 9=NS(N2), 10=NI(N3), 11=RM(N5), 12=AL(N6)
const MAPPA_IVA_RCH = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11, 12: 12 }

export function buildScontrino(righe, metodo, rtConfig) {
  const comandi = []
  const mappatura = rtConfig?.mappatura || {}

  for (const riga of righe) {
    const importoCentesimi = Math.round(riga.importo) // importo già in centesimi
    const quantita = riga.quantita || 1
    const descrizione = (riga.nome || '').replace(/[()\/]/g, ' ').substring(0, 36)

    // Trova indice reparto dalla mappatura
    const ivaIndice = mappatura[riga.repartoId]?.ivaIndice || 1

    if (quantita > 1) {
      comandi.push(`=R${ivaIndice}/$${importoCentesimi}/*${quantita}/(${descrizione})`)
    } else {
      comandi.push(`=R${ivaIndice}/$${importoCentesimi}/(${descrizione})`)
    }
  }

  // Pagamento
  if (metodo === 'carta') {
    comandi.push('=T4')  // EFT POS
  } else if (metodo === 'assegno') {
    comandi.push('=T3')
  } else {
    comandi.push('=T1')  // Contanti default
  }

  return comandi
}

// Comandi di interrogazione (manuale PrintF, cap. 8.4). Cominciano con "<<":
// chi costruisce l'XML deve proteggerli, altrimenti il documento e' malformato.
export const ENQ_AZZERAMENTI = '<</?7'   // numero di chiusure Z eseguite
export const ENQ_DOCUMENTI   = '<</?p'   // numero di documenti commerciali
export const ENQ_CORRISPETTIVO = '<</?1' // corrispettivo del giorno
export const ENQ_MATRICOLA   = '<</?m'
export const ENQ_FIRMWARE    = '<</?f'

/**
 * Estrae un numero dalla risposta a un'interrogazione.
 * Restituisce null se la cassa non ha risposto: i firmware piu' vecchi non
 * conoscono questi comandi, e in quel caso si torna al vecchio comportamento
 * invece di dichiarare un guasto che non c'e'.
 */
export function numeroEnq(risposta, nome) {
  const v = risposta?.enq?.[nome]
  if (v === undefined || v === null) return null
  const n = parseInt(String(v).replace(/[^0-9-]/g, ''), 10)
  return Number.isFinite(n) ? n : null
}

export function buildChiusuraZ() {
  return ['=C3', '=C10']
}

export function buildLetturaX() {
  return ['=C2', '=C10']
}

export async function inviaRCH(ip, porta = 80, comandi) {
  const res = await fetch('/api/rch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip, porta, comandi })
  })
  return res.json()
}
