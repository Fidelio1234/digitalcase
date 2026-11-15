import { useEffect, useState } from 'react'
import { applicaTema, temaAttuale } from '@/lib/tema'
import { tastieraAttiva, impostaTastiera } from '@/components/TastieraTouch'

/*
  Due interruttori rapidi nella barra della cassa, accanto ad "Apri Cassetto":
  tema chiaro/scuro e tastiera a schermo. Stanno qui perche' Configurazione e'
  riservata al titolare, mentre queste due servono anche al cassiere.
  Valgono solo per il dispositivo su cui si premono.
  Le icone sono disegnate: le emoji cambiano aspetto da un PC all'altro.
*/

const IconaTema = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" style={{ display: 'block' }}>
    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" />
  </svg>
)

const IconaTastiera = () => (
  <svg viewBox="0 0 24 17" width="26" height="19" fill="none" stroke="currentColor"
       strokeWidth="1.6" strokeLinecap="round" style={{ display: 'block' }}>
    <rect x="1" y="1" width="22" height="15" rx="2.5" />
    <path d="M5 6h.01M9 6h.01M13 6h.01M17 6h.01M5 9.5h.01M9 9.5h.01M13 9.5h.01M17 9.5h.01M7.5 12.8h9" />
  </svg>
)

// Stesso vestito del pulsante "Apri Cassetto" che gli sta accanto.
const base = {
  padding: '8px 12px', cursor: 'pointer',
  background: 'var(--dc-surface2)', borderRadius: 10,
  border: '1px solid var(--dc-border)',
  color: 'var(--dc-muted)',
  fontSize: '0.78rem', fontWeight: 700,
  fontFamily: "'DM Mono',monospace",
  display: 'flex', alignItems: 'center', gap: 7,
}
const acceso = { ...base, borderColor: 'var(--dc-verde)', color: 'var(--dc-verde)' }

export default function InterruttoriRapidi() {
  const [chiaro, setChiaro] = useState(false)
  const [tastiera, setTastiera] = useState(false)

  useEffect(() => {
    setChiaro(temaAttuale() === 'light')
    setTastiera(tastieraAttiva())
  }, [])

  return (
    <>
      <button
        title={chiaro ? 'Passa al tema scuro' : 'Passa al tema chiaro'}
        style={chiaro ? acceso : base}
        onClick={() => { const v = !chiaro; setChiaro(v); applicaTema(v ? 'light' : 'dark') }}
      ><IconaTema /> Chiaro / Scuro</button>
      <button
        title={tastiera ? 'Spegni la tastiera a schermo' : 'Accendi la tastiera a schermo'}
        style={tastiera ? acceso : base}
        onClick={() => { const v = !tastiera; setTastiera(v); impostaTastiera(v) }}
      ><IconaTastiera /> Tastierino</button>
    </>
  )
}
