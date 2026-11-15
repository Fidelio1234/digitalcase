import { useEffect, useRef, useState, useCallback } from 'react'

/*
  Tastiera a schermo di DigitalCase.
  Si apre da sola quando si tocca un campo di testo o un campo numerico,
  e serve sulle casse touch dove Windows non apre la sua.

  - Si accende per dispositivo: Configurazione > Tastiera a schermo (localStorage 'dc_tastiera').
  - Non intercetta la tastiera fisica: si puo' continuare a scrivere normalmente.
  - Non si apre sui campi con l'attributo data-no-tastiera, ne' su date, colori, file e caselle.
  - Si chiude con la X, con Esc, o toccando fuori dai campi.

  Nota tecnica: i tasti agiscono su pointerdown con preventDefault.
  Serve a non far perdere il fuoco al campo mentre si preme; usare onClick
  insieme a preventDefault non funzionerebbe sugli schermi touch.
*/

const CHIAVE = 'dc_tastiera'

export function tastieraAttiva() {
  if (typeof window === 'undefined') return false
  try { return localStorage.getItem(CHIAVE) === '1' } catch { return false }
}
export function impostaTastiera(attiva) {
  try { localStorage.setItem(CHIAVE, attiva ? '1' : '0') } catch {}
  window.dispatchEvent(new Event('dc-tastiera-cambiata'))
}

const LETTERE = [
  ['q','w','e','r','t','y','u','i','o','p'],
  ['a','s','d','f','g','h','j','k','l'],
  ['z','x','c','v','b','n','m'],
]
const ACCENTI = ['à','è','é','ì','ò','ù']
const SIMBOLI = [
  ['1','2','3','4','5','6','7','8','9','0'],
  ['@','.','-','_','/','€','%','&','+','='],
  ['(',')',"'",'"',':',';','!','?',',','#'],
]
const NUMERICO = [['7','8','9'],['4','5','6'],['1','2','3']]

// Scrive nel campo in modo che React se ne accorga.
function scriviNelCampo(el, nuovoValore, nuovaPos) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) setter.call(el, nuovoValore)
  else el.value = nuovoValore
  el.dispatchEvent(new Event('input', { bubbles: true }))
  try { el.setSelectionRange(nuovaPos, nuovaPos) } catch {}
}

function tipoCampo(el) {
  if (!el || !el.tagName) return null
  const tag = el.tagName
  if (tag === 'TEXTAREA') return 'testo'
  if (tag !== 'INPUT') return null
  if (el.readOnly || el.disabled) return null
  if (el.hasAttribute('data-no-tastiera')) return null
  const t = (el.getAttribute('type') || 'text').toLowerCase()
  if (['date','time','datetime-local','month','week','color','file','checkbox','radio','range','submit','button','image','hidden'].includes(t)) return null
  const im = (el.getAttribute('inputmode') || '').toLowerCase()
  if (t === 'number' || t === 'tel' || im === 'numeric' || im === 'decimal' || im === 'tel') return 'numerico'
  if (t === 'password') return im === 'numeric' ? 'numerico' : 'testo'
  return 'testo'
}

// I modal sono position:fixed, quindi scorrere la pagina non basta:
// per non coprire il campo si alza il contenitore fisso che lo ospita.
function contenitoreFisso(el) {
  let n = el.parentElement
  while (n && n !== document.body) {
    if (getComputedStyle(n).position === 'fixed') {
      const r = n.getBoundingClientRect()
      // Se e' lo sfondo a tutto schermo del modal non posso alzarlo:
      // prendo il riquadro interno che contiene il campo.
      if (r.top <= 4 && r.height >= window.innerHeight - 4) {
        let figlio = el
        while (figlio.parentElement && figlio.parentElement !== n) figlio = figlio.parentElement
        return figlio === el ? n : figlio
      }
      return n
    }
    n = n.parentElement
  }
  return null
}

export default function TastieraTouch() {
  const [aperta, setAperta] = useState(false)
  const [modo, setModo] = useState('testo')       // 'testo' | 'numerico'
  const [pagina, setPagina] = useState('lettere') // 'lettere' | 'simboli'
  const [maiusc, setMaiusc] = useState(true)
  const [attiva, setAttiva] = useState(false)
  const campoRef = useRef(null)
  const alzatoRef = useRef(null)
  const altezzaRef = useRef(0)
  const apertaRef = useRef(false)
  apertaRef.current = aperta

  useEffect(() => {
    setAttiva(tastieraAttiva())
    const f = () => setAttiva(tastieraAttiva())
    window.addEventListener('dc-tastiera-cambiata', f)
    return () => window.removeEventListener('dc-tastiera-cambiata', f)
  }, [])

  const abbassa = useCallback(() => {
    const n = alzatoRef.current
    if (n) {
      n.style.transform = n.dataset.dcTrasfPrec || ''
      delete n.dataset.dcTrasfPrec
      alzatoRef.current = null
    }
  }, [])

  const chiudi = useCallback(() => {
    abbassa()
    setAperta(false)
    campoRef.current = null
  }, [abbassa])

  const sistemaVista = useCallback((el) => {
    if (!el) return
    const h = altezzaRef.current || 300
    const limite = window.innerHeight - h - 12
    const r = el.getBoundingClientRect()
    if (r.bottom <= limite) return
    const fisso = contenitoreFisso(el)
    if (fisso) {
      if (alzatoRef.current && alzatoRef.current !== fisso) abbassa()
      if (!alzatoRef.current) {
        alzatoRef.current = fisso
        fisso.dataset.dcTrasfPrec = fisso.style.transform || ''
      }
      const rf = fisso.getBoundingClientRect()
      const sposta = Math.min(r.bottom - limite + 8, Math.max(0, rf.top - 8))
      const prec = fisso.dataset.dcTrasfPrec || ''
      fisso.style.transform = `${prec} translateY(-${sposta}px)`.trim()
      // Se non basta, faccio scorrere il contenuto interno del modal.
      if (el.getBoundingClientRect().bottom > limite) el.scrollIntoView({ block: 'nearest' })
    } else {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [abbassa])

  useEffect(() => {
    if (!attiva) { chiudi(); return }

    function suFocus(e) {
      const t = tipoCampo(e.target)
      if (!t) return
      campoRef.current = e.target
      setModo(t)
      setPagina('lettere')
      setMaiusc(true)
      setAperta(true)
      setTimeout(() => sistemaVista(e.target), 60)
    }

    // Chiusura toccando fuori: non sulla tastiera e non su un campo.
    function suPointerDown(e) {
      if (!apertaRef.current) return
      const t = e.target
      if (t?.closest?.('[data-dc-tastiera]')) return
      if (tipoCampo(t)) return
      chiudi()
    }

    function suEsc(e) { if (e.key === 'Escape') chiudi() }

    document.addEventListener('focusin', suFocus)
    document.addEventListener('pointerdown', suPointerDown, true)
    document.addEventListener('keydown', suEsc)
    return () => {
      document.removeEventListener('focusin', suFocus)
      document.removeEventListener('pointerdown', suPointerDown, true)
      document.removeEventListener('keydown', suEsc)
    }
  }, [attiva, chiudi, sistemaVista])

  function premi(car) {
    const el = campoRef.current
    if (!el) return
    const v = el.value ?? ''
    let p = v.length, f = v.length
    try { p = el.selectionStart ?? v.length; f = el.selectionEnd ?? p } catch {}
    scriviNelCampo(el, v.slice(0, p) + car + v.slice(f), p + car.length)
    if (maiusc && modo === 'testo') setMaiusc(false)
  }

  function cancella() {
    const el = campoRef.current
    if (!el) return
    const v = el.value ?? ''
    let p = v.length, f = v.length
    try { p = el.selectionStart ?? v.length; f = el.selectionEnd ?? p } catch {}
    if (p === f) {
      if (p === 0) return
      scriviNelCampo(el, v.slice(0, p - 1) + v.slice(p), p - 1)
    } else {
      scriviNelCampo(el, v.slice(0, p) + v.slice(f), p)
    }
  }

  function invio() {
    const el = campoRef.current
    if (el) {
      const form = el.closest('form')
      if (form) form.requestSubmit?.()
    }
    chiudi()
  }

  if (!attiva || !aperta) return null

  const stileTasto = (largo = 1, speciale = false) => ({
    flex: largo, minWidth: 0, height: 62, margin: 3, borderRadius: 10,
    border: '1px solid rgba(var(--dc-text-rgb), 0.22)',
    background: speciale ? 'rgba(var(--dc-text-rgb), 0.06)' : 'rgba(var(--dc-text-rgb), 0.14)',
    color: 'var(--dc-text)', fontSize: '1.15rem', fontFamily: "'DM Sans',sans-serif",
    cursor: 'pointer', userSelect: 'none', touchAction: 'manipulation',
  })
  const riga = { display: 'flex', justifyContent: 'center' }

  // L'azione sta su pointerdown: cosi' il campo non perde il fuoco
  // e il tasto funziona sia col dito sia col mouse.
  const Tasto = ({ car, etichetta, largo = 1, speciale, azione }) => (
    <button
      type="button"
      onPointerDown={e => { e.preventDefault(); (azione || (() => premi(car)))() }}
      style={stileTasto(largo, speciale)}
    >{etichetta ?? car}</button>
  )

  return (
    <div
      data-dc-tastiera=""
      ref={n => { if (n) altezzaRef.current = n.getBoundingClientRect().height }}
      style={{
        position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 9000,
        background: 'var(--dc-bg)', borderTop: '2px solid rgba(var(--dc-text-rgb), 0.18)',
        padding: '8px 10px 12px', boxShadow: '0 -8px 30px rgba(0,0,0,0.35)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 4px 6px' }}>
        <span style={{ fontSize: '0.72rem', color: 'var(--dc-muted)', letterSpacing: 1 }}>
          {modo === 'numerico' ? 'TASTIERINO' : 'TASTIERA'}
        </span>
        <button
          type="button"
          onPointerDown={e => { e.preventDefault(); chiudi() }}
          style={{ background: 'transparent', border: 'none', color: 'var(--dc-rosso)', fontSize: '1.4rem', cursor: 'pointer', padding: '0 10px' }}
        >✕</button>
      </div>

      {modo === 'numerico' ? (
        <div style={{ maxWidth: 420, margin: '0 auto' }}>
          {NUMERICO.map((r, i) => (
            <div key={i} style={riga}>{r.map(c => <Tasto key={c} car={c} />)}</div>
          ))}
          <div style={riga}>
            <Tasto car="," />
            <Tasto car="0" />
            <Tasto etichetta="⌫" speciale azione={cancella} />
          </div>
          <div style={riga}>
            <Tasto etichetta="OK" largo={3} speciale azione={invio} />
          </div>
        </div>
      ) : (
        <div style={{ maxWidth: 1000, margin: '0 auto' }}>
          {pagina === 'lettere' ? (
            <>
              <div style={riga}>{SIMBOLI[0].map(c => <Tasto key={c} car={c} />)}</div>
              {LETTERE.map((r, i) => (
                <div key={i} style={riga}>
                  {i === 2 && <Tasto etichetta={maiusc ? '⇪' : '⇧'} largo={1.6} speciale azione={() => setMaiusc(m => !m)} />}
                  {r.map(c => <Tasto key={c} car={maiusc ? c.toUpperCase() : c} />)}
                  {i === 2 && <Tasto etichetta="⌫" largo={1.6} speciale azione={cancella} />}
                </div>
              ))}
              <div style={riga}>
                {ACCENTI.map(c => <Tasto key={c} car={maiusc ? c.toUpperCase() : c} />)}
              </div>
            </>
          ) : (
            SIMBOLI.map((r, i) => (
              <div key={i} style={riga}>
                {r.map(c => <Tasto key={c} car={c} />)}
                {i === 2 && <Tasto etichetta="⌫" largo={1.6} speciale azione={cancella} />}
              </div>
            ))
          )}
          <div style={riga}>
            <Tasto etichetta={pagina === 'lettere' ? '?123' : 'ABC'} largo={1.6} speciale azione={() => setPagina(p => p === 'lettere' ? 'simboli' : 'lettere')} />
            <Tasto car="," />
            <Tasto car=" " etichetta="spazio" largo={5} />
            <Tasto car="." />
            <Tasto etichetta="Invio" largo={2} speciale azione={invio} />
          </div>
        </div>
      )}
    </div>
  )
}
