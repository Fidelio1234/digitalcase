import { useEffect, useRef } from 'react'

// Katakana a mezza larghezza e cifre: l'alfabeto della pioggia
const ALFABETO = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789'
const aCaso = () => ALFABETO[(Math.random() * ALFABETO.length) | 0]

// Verde di DigitalCase (--dc-verde), non il verde del film: l'effetto e' quello
// di Matrix ma il colore resta quello del programma.
const VERDE = '0, 229, 160'

function nomeNegozio() {
  if (typeof window === 'undefined') return ''
  const h = window.location.hostname
  if (h === 'localhost' || h === '127.0.0.1') {
    return (process.env.NEXT_PUBLIC_NEGOZIO_SLUG || 'dmi').toUpperCase()
  }
  return h.replace('.digitalcase.it', '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
}

/**
 * Sfondo della schermata d'ingresso: caratteri che cadono e, una colonna ogni
 * tanto, compongono una parola scendendo. Le colonne che scrivono vanno a meta'
 * velocita', cosi' la parola si legge mentre scende.
 *
 * Gira a 18 fotogrammi al secondo invece di 60: su un PC cassa acceso tutto il
 * giorno la differenza di carico si sente, all'occhio no.
 */
export default function PioggiaMatrix() {
  const riferimento = useRef(null)

  useEffect(() => {
    const canvas = riferimento.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return

    const nome = nomeNegozio()
    const parole = nome ? ['DIGITALCASE', nome] : ['DIGITALCASE']
    const fermo = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let passo = 14, colonne = 0, righe = 0, larghezza = 0, altezza = 0
    let riga = [], parola = [], indice = [], lento = [], inizio = []
    let animazione = null

    // Una colonna che riparte dall'alto ha una probabilita' di portare una
    // parola invece dei soliti caratteri, a un'altezza qualunque della colonna.
    function riparti(c) {
      riga[c] = 0
      lento[c] = 0
      indice[c] = 0
      if (Math.random() < 0.09) {
        const p = parole[(Math.random() * parole.length) | 0]
        parola[c] = p
        inizio[c] = (Math.random() * Math.max(1, righe - p.length)) | 0
      } else {
        parola[c] = null
        inizio[c] = 0
      }
    }

    function misura() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      // clientWidth esclude la barra di scorrimento, innerWidth no: con
      // innerWidth il canvas sporge di qualche pixel e fa comparire lo
      // scorrimento laterale
      larghezza = document.documentElement.clientWidth
      altezza = document.documentElement.clientHeight
      canvas.width = larghezza * dpr
      canvas.height = altezza * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      passo = Math.max(10, Math.min(16, larghezza / 62))
      colonne = Math.ceil(larghezza / passo)
      righe = Math.ceil(altezza / passo)

      riga = new Array(colonne)
      parola = new Array(colonne)
      indice = new Array(colonne)
      lento = new Array(colonne)
      inizio = new Array(colonne)
      for (let c = 0; c < colonne; c++) {
        riparti(c)
        riga[c] = (Math.random() * righe) | 0
      }

      ctx.fillStyle = '#08090c'
      ctx.fillRect(0, 0, larghezza, altezza)
      if (fermo) unFotogramma()
    }

    function scrivi(c, x, y, p, scrivendo) {
      if (scrivendo) {
        ctx.shadowColor = 'rgba(' + VERDE + ', 0.95)'
        ctx.shadowBlur = 10
        ctx.fillStyle = '#eafff6'
        ctx.fillText(p[indice[c]], x, y)
        ctx.shadowBlur = 0
      } else {
        ctx.fillStyle = 'rgba(' + VERDE + ', 0.8)'
        ctx.fillText(aCaso(), x, y)
      }
    }

    // Con "riduci animazioni" attivo si disegna una schermata sola, immobile
    function unFotogramma() {
      ctx.font = passo + 'px monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      for (let c = 0; c < colonne; c++) {
        const p = parola[c]
        for (let r = 0; r < righe; r++) {
          if (Math.random() > 0.28) continue
          const dentro = p && r >= inizio[c] && r - inizio[c] < p.length
          const x = c * passo + passo / 2
          if (dentro) {
            ctx.shadowColor = 'rgba(' + VERDE + ', 0.95)'
            ctx.shadowBlur = 10
            ctx.fillStyle = '#eafff6'
            ctx.fillText(p[r - inizio[c]], x, r * passo)
            ctx.shadowBlur = 0
          } else {
            ctx.fillStyle = 'rgba(' + VERDE + ', 0.35)'
            ctx.fillText(aCaso(), x, r * passo)
          }
        }
      }
    }

    let ultimo = 0
    function disegna(ora) {
      animazione = requestAnimationFrame(disegna)
      if (ora - ultimo < 55) return
      ultimo = ora

      // Scia: il nero semitrasparente sbiadisce i caratteri invece di
      // cancellarli, cosi' una parola resta leggibile dopo essere caduta
      ctx.fillStyle = 'rgba(8, 9, 12, 0.055)'
      ctx.fillRect(0, 0, larghezza, altezza)

      ctx.font = passo + 'px monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'

      for (let c = 0; c < colonne; c++) {
        const x = c * passo + passo / 2
        const y = riga[c] * passo
        const p = parola[c]
        const scrivendo = p && riga[c] >= inizio[c] && indice[c] < p.length

        scrivi(c, x, y, p, scrivendo)

        if (scrivendo) {
          lento[c] = (lento[c] + 1) % 2
          if (lento[c] !== 0) continue
          indice[c]++
        }

        riga[c]++
        if (riga[c] > righe + (Math.random() * 25)) riparti(c)
      }
    }

    misura()
    window.addEventListener('resize', misura)
    if (!fermo) animazione = requestAnimationFrame(disegna)

    // Uscendo dall'ingresso l'animazione si ferma: non deve restare accesa
    // mentre il cassiere lavora
    return () => {
      window.removeEventListener('resize', misura)
      if (animazione) cancelAnimationFrame(animazione)
    }
  }, [])

  return (
    <canvas
      ref={riferimento}
      aria-hidden="true"
      style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', zIndex: 0, display: 'block' }}
    />
  )
}
