// Letture di stato dei registratori: quali comandi mandare e come leggere
// le risposte. Sta qui, in un posto solo, perche le stesse letture servono a
// due strade diverse:
//   - dal computer in cui gira il programma, via TCP diretto  (api/rt-stato.js)
//   - dal PC del negozio, passando da Supabase                (pages/keyboard.jsx)
// Nessuno di questi comandi stampa, azzera o tocca la memoria fiscale.
//
// Quanto e affidabile l'interpretazione, marca per marca:
//   edit   provata su una Zero Top vera il 17 e 18/12/2026
//   3i     formato documentato campo per campo, mai visto su una cassa vera
//   ditron comandi documentati, risposte mai viste: si mostra il grezzo
//   rch    come ditron

export const MARCHE = {
  edit:   { nome: 'E.D.It', porta: '8000', provata: true },
  '3i':   { nome: '3i',     porta: '1723', provata: false },
  ditron: { nome: 'Ditron', porta: '1471', provata: false },
  rch:    { nome: 'RCH',    porta: '80',   provata: false },
}

// I comandi da mandare, in ordine. Per RCH vanno in richieste separate.
export const COMANDI = {
  edit:   ['41F', '47F', '48F', '42F', '43F', '45F', '44F', '46F'],
  '3i':   ['89F', '88F', '84F'],
  ditron: [
    "DIRECTIO CMD=498, DATA='DATAITEMINTERNAL=92;'",
    "DIRECTIO CMD=498, DATA='DATAITEMINTERNAL=46;'",
    'INFO CODICE=19',
    'INFO CODICE=10',
    'INFO CODICE=20',
    "DIRECTIO CMD=498, DATA='DATAITEMINTERNAL=670;'",
  ],
  rch:    ['<</?m', '<</?f', '<</?s', '<</?7', '<</?p', '<</?1', '<</?g'],
}

export const leggibile = (s) => String(s == null ? '' : s).replace(/[\x00-\x1f]/g, '.').trim()

function inEuro(grezzo) {
  const n = parseInt(String(grezzo).replace(/\D/g, ''), 10)
  if (!isFinite(n)) return null
  return (n / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' \u20ac'
}

// ─── E.D.It ────────────────────────────────────────────────────────────────
const NOMI_EDIT = {
  '41F': 'Matricola', '47F': 'Matricola MF ; RT', '48F': 'Stato telematico',
  '42F': 'Ultimo documento', '43F': 'Ultima chiusura',
  '45F': 'Corrispettivo del giorno', '44F': 'Corrispettivo complessivo',
  '46F': 'Data della cassa',
}

const STATI_EDIT = {
  '0': 'Non serializzato', '1': 'Serializzato', '2': 'Censito',
  '3': 'Fiscalizzato', '4': 'Attivato', '5': 'Attesa in servizio',
  '6': 'In servizio', '7': 'Dismesso',
}

// La cassa risponde con l'eco del comando seguito dal valore. Il 46F fa
// eccezione: arriva senza eco, preceduto da byte nulli.
export function valoreEdit(comando, grezzo) {
  const r = String(grezzo == null ? '' : grezzo)
  const i = r.indexOf(comando)
  return (i >= 0 ? r.slice(i + comando.length) : r).replace(/\0/g, '').trim()
}

function interpretaEdit(comando, grezzo) {
  const v = valoreEdit(comando, grezzo)
  let valore = v
  if (comando === '48F') valore = (STATI_EDIT[v] || 'sconosciuto') + ' (' + v + ')'
  if (comando === '44F' || comando === '45F') valore = inEuro(v) || v
  if (comando === '42F' || comando === '43F') valore = String(parseInt(v, 10) || 0)
  if (v === '') valore = 'nessuna risposta'
  return [{ comando, nome: NOMI_EDIT[comando] || comando, valore, grezzo: leggibile(v) }]
}

// ─── 3i ────────────────────────────────────────────────────────────────────
const XOFF = '\u0013'
const MODELLI_3I = { AM: 'RT-30', CE: 'RT-40', BN: 'RT-52', PF: 'FP-18', SA: 'FAST-RT' }
const STAMPANTE_3I = { O: 'ok', E: 'errore', T: 'testa alzata' }
const CARTA_3I = { O: 'ok', E: 'ESAURITA', I: 'in esaurimento' }

function interpreta3i(comando, grezzo) {
  const r = String(grezzo == null ? '' : grezzo)
  const righe = []
  const agg = (nome, valore, g) => righe.push({ comando, nome, valore, grezzo: leggibile(g) })

  if (comando === '89F') {
    if (r.includes(XOFF)) {
      agg('Stato registratore', 'la cassa risponde XOFF: e in errore (carta, DGFE, testa alzata o stampante)', r)
      return righe
    }
    if (r.replace(/[\x00-\x20]/g, '') === '') {
      agg('Stato registratore', 'nessuna risposta', r)
      return righe
    }
    // 39 caratteri a posizioni fisse: i byte nulli fanno parte degli offset,
    // non vanno tolti prima di tagliare.
    const p = (i, n) => r.slice(i, i + n).replace(/\0/g, '').trim()
    const modello = p(0, 2)
    agg('Modello', (MODELLI_3I[modello] || 'sconosciuto') + ' (' + modello + ')', r)
    agg('Numero matricola', p(6, 6), '')
    agg('Stato fiscale', p(13, 1) === 'F' ? 'fiscale' : 'NON fiscale', '')
    agg('Scontrino in corso', p(14, 1) === 'A' ? 'SI, scontrino aperto' : 'no, chiuso', '')
    agg('Ultimo scontrino fiscale', String(parseInt(p(16, 6), 10) || 0), '')
    agg('Riempimento DGFE', p(28, 3) === '-1' ? 'non presente' : p(28, 3) + ' %', '')
    agg('Riempimento memoria fiscale', p(32, 3) === '-1' ? 'non presente' : p(32, 3) + ' %', '')
    agg('Stampante', STAMPANTE_3I[p(36, 1)] || p(36, 1), '')
    agg('Carta', CARTA_3I[p(37, 1)] || p(37, 1), '')
    return righe
  }

  if (comando === '88F') {
    const c = r.replace(/@@[\s\S]*$/, '').split('#')
    if (c.length >= 6) {
      agg('Matricola RT', c[0].trim(), r)
      agg('Versione database', c[1].trim(), '')
      agg('Tipo registratore', c[3].trim() === '1' ? 'RT (telematico)' : 'MF (misuratore fiscale)', '')
      agg('Numero azzeramento', String(parseInt(c[4], 10) || 0), '')
      const pending = parseInt(c[5], 10) || 0
      agg('Corrispettivi non trasmessi', pending === 0 ? 'nessuno' : pending + ' da inviare', '')
    } else {
      agg('Stato RT', r.trim() === '' ? 'nessuna risposta' : 'risposta non interpretabile', r)
    }
    return righe
  }

  // 84F
  const n = r.replace(/[^0-9]/g, '')
  if (n.length >= 8) {
    agg('Azzeramento / scontrino', String(parseInt(n.slice(0, 4), 10)) + ' / ' + String(parseInt(n.slice(4, 8), 10)), r)
  } else {
    agg('Azzeramento / scontrino', r.trim() === '' ? 'nessuna risposta' : 'risposta non interpretabile', r)
  }
  return righe
}

// ─── Ditron ────────────────────────────────────────────────────────────────
const STATI_DITRON = {
  '1': 'Immatricolato', '2': 'Censito', '3': 'Attivato',
  '4': 'In servizio', '5': 'Dismessa', '6': 'Fuori servizio',
}

const NOMI_DITRON = {
  '92': 'Matricola', '46': 'Versione firmware', '670': 'Serve la chiusura',
  'INFO CODICE=19': 'Stato telematico',
  'INFO CODICE=10': 'Ultimo documento',
  'INFO CODICE=20': 'Corrispettivi non trasmessi',
}

function interpretaDitron(comando, grezzo) {
  const r = String(grezzo == null ? '' : grezzo).trim()
  const cifre = r.replace(/[^0-9]/g, '')
  const dataitem = (comando.match(/DATAITEMINTERNAL=(\d+)/) || [])[1]
  const nome = NOMI_DITRON[dataitem] || NOMI_DITRON[comando] || comando
  const etichetta = dataitem ? 'DATAITEM ' + dataitem : comando

  let valore = r === '' ? 'nessuna risposta' : r
  if (comando === 'INFO CODICE=19' && STATI_DITRON[cifre.slice(-1)]) {
    valore = STATI_DITRON[cifre.slice(-1)] + ' (' + cifre.slice(-1) + ')'
  }
  if (comando === 'INFO CODICE=20' && cifre !== '') {
    valore = parseInt(cifre, 10) === 0 ? 'nessuno' : parseInt(cifre, 10) + ' da inviare'
  }
  if (dataitem === '670' && cifre !== '') {
    valore = cifre.slice(-1) === '1' ? 'SI, chiusura da fare' : 'no'
  }
  return [{ comando: etichetta, nome, valore, grezzo: leggibile(r) }]
}

// ─── RCH ───────────────────────────────────────────────────────────────────
const NOMI_RCH = {
  '<</?m': 'Matricola', '<</?f': 'Versione firmware',
  '<</?s': 'Stato chiave e documento', '<</?7': 'Numero di azzeramenti',
  '<</?p': 'Numero documenti commerciali', '<</?1': 'Corrispettivo fiscale del giorno',
  '<</?g': 'Spazio libero nel DGFE',
}

const tag = (testo, nome) => (String(testo).match(new RegExp('<' + nome + '[^>]*>([\\s\\S]*?)</' + nome + '>')) || [])[1]

function interpretaRch(comando, grezzo) {
  const r = String(grezzo == null ? '' : grezzo)
  const nome = NOMI_RCH[comando] || comando
  const corto = leggibile(r).slice(0, 160)

  if (r.trim() === '') return [{ comando, nome, valore: 'nessuna risposta', grezzo: '' }]
  // La carta finita arriva come campo di stato in OGNI risposta
  if (tag(r, 'paperEnd') === '1') return [{ comando, nome, valore: 'CARTA FINITA', grezzo: corto }]

  let valore
  if (comando === '<</?s') {
    const mode = tag(r, 'mode')
    const idle = tag(r, 'idleState')
    valore = (mode || '?') + (idle != null ? ' / stato documento ' + idle : '')
  } else {
    valore = tag(r, 'value') || tag(r, 'valore') || tag(r, 'EJ') || tag(r, 'ENQ') || ''
    if (String(valore).trim() === '') valore = '(vedi risposta grezza)'
  }
  return [{ comando, nome, valore: String(valore).trim(), grezzo: corto }]
}

// ─── ingresso ──────────────────────────────────────────────────────────────
// Da un comando e dalla risposta grezza restituisce una o piu righe da
// mostrare. Il 89F della 3i ne produce nove da una risposta sola.
export function interpreta(marca, comando, grezzo) {
  if (marca === 'edit') return interpretaEdit(comando, grezzo)
  if (marca === '3i') return interpreta3i(comando, grezzo)
  if (marca === 'ditron') return interpretaDitron(comando, grezzo)
  if (marca === 'rch') return interpretaRch(comando, grezzo)
  return [{ comando, nome: comando, valore: String(grezzo || ''), grezzo: leggibile(grezzo) }]
}
