/**
 * DigitalCase — il lettore di codici a barre, ascoltato da tutta la pagina.
 *
 * Un lettore di codici a barre e' una tastiera: scrive dove c'e' il fuoco.
 * Finora il programma pretendeva che il fuoco stesse nel campo apposito, e da
 * li' nascevano due guai, visti da Tiffany il 3/12/2026:
 *
 *  - su un touch, dare il fuoco a un campo apre la tastiera di sistema, che
 *    si prende mezzo schermo e puo' portarsi via il fuoco;
 *  - appena il fuoco se ne va, il LF che il lettore manda dopo il codice
 *    finisce al browser, che lo legge come Ctrl+J e apre i download.
 *
 * Qui il lettore si riconosce da solo, senza bisogno di un campo: i suoi
 * caratteri arrivano a meno di 50 millisecondi l'uno dall'altro, una velocita'
 * che un dito umano non raggiunge, e la sequenza si chiude con un Invio.
 *
 * REGOLA CHE TIENE AL SICURO QUELLO CHE GIA' FUNZIONA: se il cursore e' dentro
 * un campo, qui non si tocca niente e il codice ci finisce dentro come sempre.
 * L'ascoltatore lavora solo quando il fuoco e' altrove, cioe' nel caso che
 * oggi si perde.
 */

/** Oltre questa pausa fra due tasti non e' piu' un lettore, e' una persona. */
const PAUSA_MAX = 50

/**
 * Lunghezza minima per accettare un codice.
 *
 * Era 6, "perche' un EAN8 ne ha gia' otto": sbagliato. I codici interni che i
 * negozi stampano da soli sono spesso corti — Tiffany ne ha da quattro cifre,
 * tipo 0001 — e venivano buttati via in silenzio, senza nemmeno un avviso.
 *
 * Abbassarla non toglie sicurezza: a tenere lontani i falsi allarmi non e'
 * questa soglia ma la VELOCITA', meno di 50 ms fra un tasto e l'altro, che un
 * dito umano non raggiunge. Al massimo, un codice inesistente non viene
 * trovato e l'operatore se ne accorge subito.
 */
const MIN_CARATTERI = 3

/**
 * Da quanti caratteri in fila si e' certi che sia un lettore e non un dito.
 * Tre caratteri a meno di 50 ms l'uno dall'altro nessuno li batte a mano.
 */
const CERTEZZA = 3

/** Il cursore e' dentro un campo dove si scrive? */
function dentroUnCampo() {
  const dove = typeof document !== 'undefined' && document.activeElement
  if (!dove || dove === document.body) return false
  const tag = dove.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || dove.isContentEditable === true
}

/**
 * Mette in ascolto il lettore. Restituisce la funzione per smettere, da
 * ridare a React nel ritorno dell'effetto.
 *
 * @param onCodice  chiamata col codice letto
 */
export function ascoltaLettore(onCodice) {
  let accumulato = ''
  let ultimoTasto = 0

  function tasto(e) {
    // Il LF che il lettore manda dopo il codice arriva come Ctrl+J, e Chrome
    // lo intende come "apri la cronologia dei download". In una cassa quella
    // scorciatoia non serve a nessuno, quindi si ferma sempre, anche mentre
    // il cursore sta dentro un campo: e' li' che nasceva il problema.
    if ((e.ctrlKey || e.metaKey) && (e.key === 'j' || e.key === 'J')) {
      e.preventDefault()
      return
    }

    // I tasti premuti da soli non fanno parte di nessun codice e non devono
    // interrompere una sequenza in corso.
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return

    // Un tasto TENUTO PREMUTO fa partire la ripetizione automatica, che batte
    // ogni 30 ms circa: piu' veloce del limite qui sotto, e quindi sarebbe
    // scambiata per un lettore. E' invece un modo normale di usare il
    // tastierino, e non deve essere ostacolato: si lascia passare tutto e si
    // butta la sequenza in corso. Un lettore non ripete mai: manda eventi
    // distinti, uno per carattere.
    if (e.repeat) { accumulato = ''; return }

    // Cursore dentro un campo: comportamento di sempre, qui non si fa niente.
    if (dentroUnCampo()) { accumulato = ''; return }

    const ora = Date.now()
    if (ora - ultimoTasto > PAUSA_MAX) accumulato = ''
    ultimoTasto = ora

    if (e.key === 'Enter') {
      const codice = accumulato
      accumulato = ''
      if (codice.length >= MIN_CARATTERI) {
        e.preventDefault()
        e.stopPropagation()
        onCodice(codice)
      }
      return
    }

    // Un carattere stampabile allunga il codice; qualunque altro tasto
    // (frecce, Esc, F5...) vuol dire che non era un lettore.
    if (e.key && e.key.length === 1) {
      accumulato += e.key
      // Il display dell'importo ascolta la tastiera anche lui, e senza questo
      // le cifre del codice finirebbero li' dentro. Dal terzo carattere in poi
      // la sequenza e' troppo veloce per venire da un dito, quindi si ferma
      // qui. I primi due passano comunque, e chi riceve il codice ripulisce
      // il display prima di usarlo.
      if (accumulato.length >= CERTEZZA) e.stopPropagation()
    }
    else accumulato = ''
  }

  // In fase di cattura: cosi' nessuno puo' fermare l'evento prima.
  window.addEventListener('keydown', tasto, true)
  return () => window.removeEventListener('keydown', tasto, true)
}
