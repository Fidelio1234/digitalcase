// Suoni della cassa.
//
// I due suoni principali sono file in public/suoni, scelti da Ivan. Non si
// usano con un tag <audio>, che al primo colpo dopo una pausa arriva in
// ritardo: si caricano una volta sola all'apertura della cassa, si tengono
// decodificati in memoria e suonano dal primo millesimo.
//
// Il bip grave dell'errore e' invece generato qui: per quello non c'e' un file.
// Se i file non si caricano (rete giu', cartella mancante) la cassa non resta
// muta: si ripiega sui suoni generati.
//
// L'interruttore sta nel browser della postazione, non nelle impostazioni del
// negozio: ogni PC decide per se'.

const CHIAVE = 'dc_suoni'

const FILE = {
  tocco: '/suoni/tocco.wav',
  chiusura: '/suoni/chiusura.mp3',
}

let ctx = null
const suonoPronto = {}      // nome -> AudioBuffer gia' decodificato
const inCaricamento = {}
let toccoInCorso = null     // per zittire il tocco quando subito dopo arriva un errore

export function suoniAttivi() {
  try { return localStorage.getItem(CHIAVE) !== 'no' } catch (e) { return true }
}

export function impostaSuoni(attivi) {
  try { localStorage.setItem(CHIAVE, attivi ? 'si' : 'no') } catch (e) {}
}

function contesto() {
  if (typeof window === 'undefined') return null
  const AC = window.AudioContext || window.webkitAudioContext
  if (!AC) return null
  if (!ctx) {
    try { ctx = new AC() } catch (e) { return null }
  }
  // Il browser tiene l'audio sospeso finche' non si tocca lo schermo: il primo
  // tocco e' gia' un'interazione, quindi qui basta risvegliarlo.
  if (ctx.state === 'suspended') { try { ctx.resume() } catch (e) {} }
  return ctx
}

function carica(nome) {
  if (suonoPronto[nome] || inCaricamento[nome]) return
  const c = contesto()
  if (!c) return
  inCaricamento[nome] = true
  fetch(FILE[nome])
    .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer() })
    .then(function (dati) {
      return new Promise(function (ok, no) {
        // La forma con le due funzioni vale anche sui browser piu' vecchi.
        c.decodeAudioData(dati, ok, no)
      })
    })
    .then(function (buf) { suonoPronto[nome] = buf; inCaricamento[nome] = false })
    .catch(function (e) {
      inCaricamento[nome] = false
      console.warn('Suono non caricato (' + nome + '):', e && e.message ? e.message : e)
    })
}

// Da chiamare all'apertura della cassa: scarica e decodifica i file una volta.
export function precaricaSuoni() {
  for (const nome in FILE) carica(nome)
}

function suonaFile(nome) {
  const c = contesto()
  if (!c) return null
  const buf = suonoPronto[nome]
  if (!buf) { carica(nome); return null }   // non ancora pronto: lo sara' al prossimo
  try {
    const src = c.createBufferSource()
    const vol = c.createGain()
    src.buffer = buf
    src.connect(vol)
    vol.connect(c.destination)
    src.start()
    return { vol: vol }
  } catch (e) { return null }
}

// Nota generata: serve per l'errore e come ripiego se un file non c'e'.
function nota(freq, durata, opzioni) {
  const o = opzioni || {}
  const amp = o.amp != null ? o.amp : 0.3
  const c = contesto()
  if (!c) return null
  try {
    const t0 = c.currentTime + (o.ritardo || 0)
    const vol = c.createGain()
    vol.gain.setValueAtTime(0, t0)
    vol.gain.linearRampToValueAtTime(amp, t0 + 0.004)
    vol.gain.exponentialRampToValueAtTime(0.0001, t0 + durata)
    vol.connect(c.destination)
    const voci = [[1, 1]].concat(o.armoniche || [])
    for (let i = 0; i < voci.length; i++) {
      const g = c.createGain()
      g.gain.value = voci[i][1]
      g.connect(vol)
      const x = c.createOscillator()
      x.type = 'sine'
      x.frequency.setValueAtTime(freq * voci[i][0], t0)
      // verso: la nota scende (o sale) fino a questa frequenza nell'arco della durata
      if (o.verso) x.frequency.linearRampToValueAtTime(o.verso * voci[i][0], t0 + durata)
      x.connect(g)
      x.start(t0)
      x.stop(t0 + durata + 0.03)
    }
    return { vol: vol }
  } catch (e) { return null }
}

function zittisci(suono) {
  if (!suono || !ctx) return
  try {
    const t = ctx.currentTime
    suono.vol.gain.cancelScheduledValues(t)
    suono.vol.gain.setValueAtTime(suono.vol.gain.value || 0.0001, t)
    suono.vol.gain.exponentialRampToValueAtTime(0.0001, t + 0.012)
  } catch (e) {}
}

// Tocco su qualunque tasto.
export function bipTocco() {
  if (!suoniAttivi()) return
  // scivolata che sale, la stessa dello storico scontrini
  toccoInCorso = [nota(500, 0.22, { amp: 0.32, verso: 1500, armoniche: [[2, 0.20]] })]
}

// Scontrino emesso.
export function bipChiusura() {
  if (!suoniAttivi()) return
  toccoInCorso = null
  if (!suonaFile('chiusura')) {
    nota(880, 0.52, { amp: 0.26, armoniche: [[2, 0.30], [3, 0.14], [4.2, 0.07]] })
  }
}

// Qualcosa non e' andato: grave e secco, si sente senza guardare lo schermo.
// Spegne il tocco appena partito, cosi' dell'errore si sente solo lui.
export function bipErrore() {
  if (!suoniAttivi()) return
  if (toccoInCorso) {
    for (let i = 0; i < toccoInCorso.length; i++) zittisci(toccoInCorso[i])
    toccoInCorso = null
  }
  nota(880, 0.60, { amp: 0.34, verso: 180, armoniche: [[2, 0.15]] })
}

// Un solo ascoltatore per tutta la pagina: qualunque cosa cliccabile si tocchi
// suona, senza mettere il bip su ogni pulsante uno per uno. Si usa pointerdown
// e non click: il suono parte quando il dito tocca, non quando lo si stacca.
// Restituisce la funzione per spegnerlo (serve a useEffect).
const CLICCABILI = 'button, [role="button"], a, input, select, textarea, label, summary'

// suonoPagina: le pagine che hanno un loro suono lo passano qui
export function ascoltaTocchi(suonoPagina) {
  if (typeof document === 'undefined') return function () {}
  precaricaSuoni()
  function alTocco(e) {
    try {
      const el = e.target && e.target.closest ? e.target.closest(CLICCABILI) : null
      if (!el) return
      if (el.disabled) return
      if (el.closest('[data-bip="no"]')) return
      // i tasti che eliminano hanno il loro suono
      if (el.getAttribute('data-bip') === 'elimina') bipAnnulla()
      else (suonoPagina || bipTocco)()
    } catch (err) {}
  }
  document.addEventListener('pointerdown', alTocco, true)
  return function () { document.removeEventListener('pointerdown', alTocco, true) }
}

// Comanda inviata: campanello din-don (mi, do).
export function bipComanda() {
  if (!suoniAttivi()) return
  nota(1319, 0.45, { amp: 0.34, armoniche: [[2, 0.20]] })
  nota(1047, 0.70, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.22 })
}

// Tavolo annullato: tre note che scendono (sol, mi, do).
export function bipAnnulla() {
  if (!suoniAttivi()) return
  nota(784, 0.14, { amp: 0.32, armoniche: [[2, 0.20]] })
  nota(659, 0.14, { amp: 0.32, armoniche: [[2, 0.20]], ritardo: 0.13 })
  nota(523, 0.40, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.26 })
}

// Asporto mandato in cucina: campana da banco.
export function bipCucina() {
  if (!suoniAttivi()) return
  nota(2093, 0.90, { amp: 0.30, armoniche: [[2, 0.20]] })
  nota(2093, 0.90, { amp: 0.24, armoniche: [[2, 0.20]], ritardo: 0.20 })
}

// Apertura del menu RT: blip doppio.
export function bipMenuRT() {
  if (!suoniAttivi()) return
  nota(1480, 0.06, { amp: 0.32, armoniche: [[2, 0.20]] })
  nota(1976, 0.10, { amp: 0.32, armoniche: [[2, 0.20]], ritardo: 0.07 })
}

// Storico scontrini: vetro, acuto e leggero.
export function bipStorico() {
  if (!suoniAttivi()) return
  toccoInCorso = [nota(2637, 0.20, { amp: 0.26, armoniche: [[2, 0.20]] })]
}

// Configurazione: due note che salgono.
export function bipConfig() {
  if (!suoniAttivi()) return
  toccoInCorso = [nota(587, 0.12, { amp: 0.34, armoniche: [[2, 0.20]] }),
                  nota(880, 0.24, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.10 })]
}

// Tavoli: due note vicine (la, si).
export function bipTavoli() {
  if (!suoniAttivi()) return
  toccoInCorso = [nota(880, 0.11, { amp: 0.34, armoniche: [[2, 0.20]] }),
                  nota(988, 0.22, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.09 })]
}

// Giacenze: salto, grave poi acuto.
export function bipGiacenze() {
  if (!suoniAttivi()) return
  toccoInCorso = [nota(523, 0.09, { amp: 0.36, armoniche: [[2, 0.20]] }),
                  nota(1047, 0.18, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.08 })]
}

// Agenda: tre gradini che salgono.
export function bipAgenda() {
  if (!suoniAttivi()) return
  toccoInCorso = [
                  nota(523, 0.07, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.00 }),
                  nota(659, 0.07, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.07 }),
                  nota(784, 0.18, { amp: 0.34, armoniche: [[2, 0.20]], ritardo: 0.14 })]
}

// Fidelity: cristallo.
export function bipFidelity() {
  if (!suoniAttivi()) return
  toccoInCorso = [
                  nota(1760, 0.55, { amp: 0.24, armoniche: [[2, 0.20]], ritardo: 0.00 }),
                  nota(2637, 0.40, { amp: 0.10, armoniche: [[2, 0.20]], ritardo: 0.00 })]
}

// Asporto: moneta.
export function bipAsporto() {
  if (!suoniAttivi()) return
  toccoInCorso = [
                  nota(988, 0.07, { amp: 0.30, armoniche: [[2, 0.20]], ritardo: 0.00 }),
                  nota(1319, 0.35, { amp: 0.30, armoniche: [[2, 0.20]], ritardo: 0.07 })]
}

// Fatture: arpa, quattro note.
export function bipFatture() {
  if (!suoniAttivi()) return
  toccoInCorso = [
                  nota(523, 0.30, { amp: 0.22, armoniche: [[2, 0.20]], ritardo: 0.00 }),
                  nota(659, 0.30, { amp: 0.22, armoniche: [[2, 0.20]], ritardo: 0.05 }),
                  nota(784, 0.30, { amp: 0.22, armoniche: [[2, 0.20]], ritardo: 0.10 }),
                  nota(1047, 0.45, { amp: 0.22, armoniche: [[2, 0.20]], ritardo: 0.15 })]
}
