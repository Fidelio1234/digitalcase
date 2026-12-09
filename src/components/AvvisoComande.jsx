import { useState } from 'react'
import { useComandeInAttesa } from '@/lib/comande-attesa'

/**
 * Barra di avviso quando ci sono comande non stampate.
 * Si puo' mettere a tacere per 5 minuti, non di piu': il problema resta.
 */
export default function AvvisoComande({ negozioId, conAsporti = false }) {
  const inRitardo = useComandeInAttesa(negozioId, conAsporti)
  const [zittoFino, setZittoFino] = useState(0)

  if (!inRitardo.length) return null
  if (Date.now() < zittoFino) return null

  const minuti = Math.floor((Date.now() - Math.min(...inRitardo.map(c => c.da))) / 60000)
  // Puo' esserci dentro un tavolo come un asporto: l'etichetta arriva gia' pronta.
  const elenco = inRitardo.map(c => c.etichetta || ('tavolo ' + c.numero)).join(', ')
  const plurale = inRitardo.length > 1

  return (
    <div style={{
      position: 'fixed', top: 0, left: 0, right: 0, zIndex: 99999,
      background: '#b00020', color: '#fff',
      padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 12,
      fontFamily: "'DM Sans', sans-serif", boxShadow: '0 2px 10px rgba(0,0,0,0.4)',
    }}>
      <span style={{ fontSize: '1.3rem' }}>🖨️</span>
      <div style={{ flex: 1, lineHeight: 1.3 }}>
        <div style={{ fontWeight: 800, fontSize: '0.98rem' }}>
          {plurale ? 'COMANDE NON STAMPATE' : 'COMANDA NON STAMPATA'}
          {' — '}{elenco}
        </div>
        <div style={{ fontSize: '0.84rem', opacity: 0.95 }}>
          In attesa da {minuti < 1 ? 'meno di un minuto' : minuti === 1 ? 'un minuto' : minuti + ' minuti'}.
          Controlla il computer delle comande: la finestra del servizio di stampa dev'essere aperta.
        </div>
      </div>
      <button
        onClick={() => setZittoFino(Date.now() + 300000)}
        style={{
          background: 'rgba(255,255,255,0.18)', border: '1px solid rgba(255,255,255,0.45)',
          color: '#fff', borderRadius: 8, padding: '6px 12px', cursor: 'pointer',
          fontSize: '0.82rem', whiteSpace: 'nowrap',
        }}
      >
        Nascondi 5 min
      </button>
    </div>
  )
}
