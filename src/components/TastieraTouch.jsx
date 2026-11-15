import { useEffect, useRef, useState, useCallback } from 'react'

/*
  Tastiera a schermo di DigitalCase.
  Serve sulle casse touch, dove Windows non apre la sua toccando i campi.

  - Si accende per dispositivo: tasto "Tastierino" nella barra della cassa (localStorage 'dc_tastiera').
  - Si apre toccando un campo e anche quando il fuoco arriva dal codice
    (modal con autoFocus): cosi' il tastierino e' gia' pronto.
  - Quando si apre, il modal viene accorciato allo spazio libero sopra la
    tastiera e reso scorrevole: cosi' si raggiungono anche i campi in basso.
  - Invio passa al campo successivo senza chiudere la tastiera.
  - Toccando dentro il modal non si chiude (si puo' scorrere); si chiude
    toccando fuori, con la X o con Esc.
  - Non si apre sui campi con data-no-tastiera (lettori QR e codice a barre),
    ne' su date, colori, file e caselle. Con data-no-autotastiera si apre
    solo al tocco.
  - Non intercetta la tastiera fisica.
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

// Trova la finestra che contiene il campo: lo sfondo a tutto schermo del
// modal e, dentro di esso, il riquadro vero.
function trovaFinestra(el) {
  let n = el.parentElement
  while (n && n !== document.body) {
    if (getComputedStyle(n).position === 'fixed') {
      const r = n.getBoundingClientRect()
      if (r.top <= 4 && r.height >= window.innerHeight - 4) {
        let riquadro = el
        while (riquadro.parentElement && riquadro.parentElement !== n) riquadro = riquadro.parentElement
        return { sfondo: n, riquadro: riquadro === el ? n : riquadro }
      }
      return { sfondo: null, riquadro: n }
    }
    n = n.parentElement
  }
  return { sfondo: null, riquadro: null }
}

export default function TastieraTouch() {
  const [aperta, setAperta] = useState(false)
  const [modo, setModo] = useState('testo')       // 'testo' | 'numerico'
  const [pagina, setPagina] = useState('lettere') // 'lettere' | 'simboli'
  const [maiusc, setMaiusc] = useState(true)
  // La maiuscola di inizio campo si spegne da sola dopo la prima lettera.
  // Quella premuta dall'operatore resta accesa finche' non la ripreme.
  const [maiuscAuto, setMaiuscAuto] = useState(true)
  const [attiva, setAttiva] = useState(false)
  const campoRef = useRef(null)
  const adattatoRef = useRef(null)
  const altezzaRef = useRef(0)
  const apertaRef = useRef(false)
  apertaRef.current = aperta

  useEffect(() => {
    setAttiva(tastieraAttiva())
    const f = () => setAttiva(tastieraAttiva())
    window.addEventListener('dc-tastiera-cambiata', f)
    return () => window.removeEventListener('dc-tastiera-cambiata', f)
  }, [])

  // Rimette la finestra come l'abbiamo trovata.
  const ripristina = useCallback(() => {
    const a = adattatoRef.current
    if (!a) return
    if (a.riquadro) {
      a.riquadro.style.maxHeight = a.maxH
      a.riquadro.style.overflowY = a.ov
    }
    if (a.sfondo) {
      a.sfondo.style.alignItems = a.align
      a.sfondo.style.paddingTop = a.pad
    }
    if (a.body) document.body.style.paddingBottom = a.bodyPad
    adattatoRef.current = null
  }, [])

  const chiudi = useCallback(() => {
    ripristina()
    setAperta(false)
    campoRef.current = null
  }, [ripristina])

  // Accorcia la finestra allo spazio sopra la tastiera e la rende scorrevole.
  const adatta = useCallback((el) => {
    if (!el) return
    ripristina()
    const h = altezzaRef.current || 300
    const spazio = Math.max(220, window.innerHeight - h - 16)
    const { sfondo, riquadro } = trovaFinestra(el)
    if (riquadro) {
      adattatoRef.current = {
        riquadro, maxH: riquadro.style.maxHeight, ov: riquadro.style.overflowY,
        sfondo, align: sfondo?.style.alignItems, pad: sfondo?.style.paddingTop,
      }
      if (sfondo) {
        sfondo.style.alignItems = 'flex-start'
        sfondo.style.paddingTop = '8px'
      }
      riquadro.style.maxHeight = spazio + 'px'
      riquadro.style.overflowY = 'auto'
    } else {
      // Campo dentro la pagina: lascio spazio in fondo per poter scorrere.
      adattatoRef.current = { body: true, bodyPad: document.body.style.paddingBottom }
      document.body.style.paddingBottom = h + 16 + 'px'
    }
    setTimeout(() => { try { el.scrollIntoView({ block: 'nearest' }) } catch {} }, 0)
  }, [ripristina])

  const apri = useCallback((el, tipo) => {
    // Gia' aperta su questo campo: non rifare niente. Altrimenti ogni
    // ritorno del fuoco mentre si scrive rimetterebbe maiuscolo e lettere,
    // e le maiuscole comparirebbero in mezzo alle parole.
    if (apertaRef.current && campoRef.current === el) return
    campoRef.current = el
    setModo(tipo)
    setPagina('lettere')
    setMaiusc(true)
    setMaiuscAuto(true)
    setAperta(true)
    setTimeout(() => adatta(el), 60)
  }, [adatta])

  useEffect(() => {
    if (!attiva) { chiudi(); return }

    // Due strade per aprirla: il tocco su un campo (pointerdown, che funziona
    // anche sui campi gia' a fuoco) e il fuoco che arriva da solo, come nei
    // modal che montano un campo con autoFocus.
    function suPointerDown(e) {
      const tipo = tipoCampo(e.target)
      if (tipo) { apri(e.target, tipo); return }
      if (!apertaRef.current) return
      if (e.target?.closest?.('[data-dc-tastiera]')) return
      const r = adattatoRef.current?.riquadro
      if (r && r.contains(e.target)) return   // dentro la finestra: si puo' scorrere
      chiudi()
    }

    function suEsc(e) { if (e.key === 'Escape') chiudi() }

    function suFocusIn(e) {
      // Qualche campo prende il fuoco da solo ma non deve aprire niente
      // (la nota delle aggiunte): la', il tocco resta l'unico modo.
      if (e.target?.hasAttribute?.('data-no-autotastiera')) return
      const tipo = tipoCampo(e.target)
      if (tipo) apri(e.target, tipo)
    }

    document.addEventListener('pointerdown', suPointerDown, true)
    document.addEventListener('focusin', suFocusIn)
    document.addEventListener('keydown', suEsc)
    return () => {
      document.removeEventListener('pointerdown', suPointerDown, true)
      document.removeEventListener('focusin', suFocusIn)
      document.removeEventListener('keydown', suEsc)
    }
  }, [attiva, chiudi, apri])

  function premi(car) {
    const el = campoRef.current
    if (!el) return
    const v = el.value ?? ''
    let p = v.length, f = v.length
    try { p = el.selectionStart ?? v.length; f = el.selectionEnd ?? p } catch {}
    scriviNelCampo(el, v.slice(0, p) + car + v.slice(f), p + car.length)
    if (maiusc && maiuscAuto && modo === 'testo') { setMaiusc(false); setMaiuscAuto(false) }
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

  // Invio: passa al campo successivo della stessa finestra, senza chiudere.
  function invio() {
    const el = campoRef.current
    if (!el) { chiudi(); return }
    const radice = el.closest('form') || adattatoRef.current?.riquadro || document.body
    const campi = Array.from(radice.querySelectorAll('input, textarea')).filter(x => tipoCampo(x))
    const i = campi.indexOf(el)
    const prossimo = i >= 0 ? campi[i + 1] : null
    if (prossimo) {
      try { prossimo.focus() } catch {}
      apri(prossimo, tipoCampo(prossimo))
      return
    }
    const form = el.closest('form')
    if (form) form.requestSubmit?.()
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
        position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 2000000,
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
            <Tasto etichetta="Avanti" largo={3} speciale azione={invio} />
          </div>
        </div>
      ) : (
        <div style={{ maxWidth: 1000, margin: '0 auto' }}>
          {pagina === 'lettere' ? (
            <>
              <div style={riga}>{SIMBOLI[0].map(c => <Tasto key={c} car={c} />)}</div>
              {LETTERE.map((r, i) => (
                <div key={i} style={riga}>
                  {i === 2 && <Tasto etichetta={maiusc ? '⇪' : '⇧'} largo={1.6} speciale azione={() => { setMaiusc(m => !m); setMaiuscAuto(false) }} />}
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
            <Tasto etichetta="Avanti" largo={2} speciale azione={invio} />
          </div>
        </div>
      )}
    </div>
  )
}
