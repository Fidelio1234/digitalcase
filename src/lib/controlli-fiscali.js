// Controlli sui dati del cliente di una fattura: trovano gli errori di battitura prima dello SdI

// Partita IVA (e codice fiscale numerico delle societa'): 11 cifre, l'ultima e' di controllo
export function pivaValida(p) {
  if (!/^\d{11}$/.test(p)) return false
  let somma = 0
  for (let i = 0; i < 11; i++) {
    let n = Number(p[i])
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9 }
    somma += n
  }
  return somma % 10 === 0
}

// Codice fiscale delle persone: 16 caratteri, l'ultimo e' di controllo
const DISPARI = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23]
export function cfValido(c) {
  if (/^\d{11}$/.test(c)) return pivaValida(c)
  if (!/^[A-Z]{6}[0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/.test(c)) return false
  let somma = 0
  for (let i = 0; i < 15; i++) {
    const v = /\d/.test(c[i]) ? Number(c[i]) : c.charCodeAt(i) - 65
    somma += i % 2 === 0 ? DISPARI[v] : v
  }
  return c[15] === String.fromCharCode(65 + (somma % 26))
}

// Ritorna il primo errore da mostrare, oppure '' se va tutto bene
export function erroreCliente(c) {
  const t = k => String(c[k] || '').trim()
  if ((c.nazione || 'IT') !== 'IT') return ''   // le regole qui sotto sono solo italiane
  if (t('partitaIva') && !pivaValida(t('partitaIva'))) return 'Partita IVA errata: ricontrolla le cifre'
  if (t('codiceFiscale') && !cfValido(t('codiceFiscale').toUpperCase())) return 'Codice fiscale errato: ricontrollalo'
  if (!/^\d{5}$/.test(t('cap'))) return 'Il CAP è di 5 cifre'
  if (!/^[A-Za-z]{2}$/.test(t('provincia'))) return 'Provincia: due lettere, es. LE'
  if (t('codiceDestinatario') && !/^[A-Za-z0-9]{7}$/.test(t('codiceDestinatario'))) return 'Il codice destinatario è di 7 caratteri (o lascialo vuoto)'
  if (t('pec') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t('pec'))) return 'La PEC non è un indirizzo valido'
  return ''
}
