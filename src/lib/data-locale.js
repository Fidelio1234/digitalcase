/**
 * DigitalCase — la giornata del negozio.
 *
 * I timestamp degli scontrini su Supabase sono in UTC. La giornata di un
 * negozio invece va da mezzanotte a mezzanotte secondo l'orologio del
 * negozio: in Italia le due cose non coincidono mai (UTC+1 d'inverno, +2
 * d'estate), e uno scontrino battuto all'una di notte da una pizzeria
 * finirebbe nel giorno sbagliato.
 *
 * Qui la conversione sta in un posto solo, cosi' tutte le pagine contano
 * la stessa giornata.
 */

/** 'AAAA-MM-GG' di una data, secondo l'orologio locale (mai UTC). */
export function dataLocale(d = new Date()) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0')
}

/** 'AAAA-MM-GG' di oggi. Sostituisce new Date().toISOString().split('T')[0],
 *  che restituisce la data UTC e fra mezzanotte e l'una da' ieri. */
export function oggiLocale() {
  return dataLocale(new Date())
}

/**
 * Primo istante della giornata locale, in UTC, pronto per il confronto con
 * timestamp_emissione.
 *
 * new Date('2026-11-29T00:00:00') — senza la Z — e' interpretata come ora
 * locale: e' esattamente quello che serve. Con la Z sarebbe UTC, ed e' da li'
 * che nasceva lo sfasamento.
 */
export function inizioGiorno(giorno) {
  const d = new Date(giorno + 'T00:00:00')
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Ultimo istante della giornata locale, in UTC. */
export function fineGiorno(giorno) {
  const d = new Date(giorno + 'T23:59:59.999')
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Una data 'AAAA-MM-GG' come oggetto Date alla mezzanotte LOCALE.
 *  new Date('2026-11-29') da solo sarebbe mezzanotte UTC. */
export function giornoLocale(giorno) {
  return new Date(giorno + 'T00:00:00')
}
