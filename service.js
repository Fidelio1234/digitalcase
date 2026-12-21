/**
 * DigitalCase — Service Locale
 * - Porta 3002: stampante comande (ESC/POS)
 * - Gestisce anche registratore telematico (Ditron/3i via TCP, RCH via HTTP)
 */
const http = require('http')
const net = require('net')
const fs = require('fs')

// Silenzio dalla cassa EDIT che fa considerare conclusa una risposta (ms).
const QUIETE_EDIT = 300

// ─── CONFIGURAZIONE (.env.local) ──────────────────────────────────────────────
let env = {}
try {
  fs.readFileSync('.env.local', 'utf8').split('\n').forEach(line => {
    const [k, ...rest] = line.split('=')
    const v = rest.join('=')
    if (k && v) env[k.trim()] = v.trim()
  })
} catch (e) {}

const SHUTDOWN_TOKEN = env.SHUTDOWN_TOKEN || null

const ORIGIN_REGEX = /^https?:\/\/([a-z0-9-]+\.)?digitalcase\.it$|^https?:\/\/localhost(:\d+)?$|^https?:\/\/(\d{1,3}\.){3}\d{1,3}(:\d+)?$/i

function originConsentito(origin) {
  if (!origin) return true
  return ORIGIN_REGEX.test(origin)
}

let keepAliveInterval = null

function avviaKeepAlive(ip, porta) {
  if (keepAliveInterval) return
  keepAliveInterval = setInterval(async () => {
    try {
      await inviaTCPRT(ip, porta, 'K', '3i')
      console.log('Keep-alive 3i OK')
    } catch(e) {
      console.log('Keep-alive 3i fallito:', e.message)
    }
  }, 60000)
  console.log(`Keep-alive avviato per ${ip}:${porta}`)
}

const PORT = 3002

// Contatore comande giornaliero — si resetta a mezzanotte
let numeroComanda = 0
let dataCorrente = new Date().toDateString()

function getNumeroComanda() {
  const oggi = new Date().toDateString()
  if (oggi !== dataCorrente) {
    numeroComanda = 0
    dataCorrente = oggi
  }
  return ++numeroComanda
}




const ESC = '\x1B'
const GS = '\x1D'
const RESET = ESC + '@'
const BOLD_ON = ESC + '\x45\x01'
const BOLD_OFF = ESC + '\x45\x00'
const CENTER = ESC + '\x61\x01'
const LEFT = ESC + '\x61\x00'
const RIGHT = ESC + '\x61\x02'
const BIG = GS + '\x21\x11'
const TALL = GS + '\x21\x01'
const NORMAL = GS + '\x21\x00'
const CUT = GS + '\x56\x00'
const FEED = '\n'

function buildComanda(tavolo, righe, tipo, uscita, totaleUscite, intestazione) {
  let doc = ''
  doc += RESET

  doc += CENTER + BOLD_ON + BIG
  if (tipo === 'comanda') {
    const numCmd = getNumeroComanda()
    doc += `COMANDA N. ${numCmd}\n`
    doc += BIG + BOLD_ON
    // Asporto: il cervellino manda l'intestazione gia' pronta (anche su piu'
    // righe: numero, cliente, ora di ritiro). Senza, resta come e' sempre stato.
    doc += (intestazione || `TAVOLO ${tavolo}`) + '\n'
    doc += NORMAL + BOLD_OFF
    if (uscita && totaleUscite > 1) {
      doc += BOLD_ON + `*** USCITA ${uscita} di ${totaleUscite} ***\n` + BOLD_OFF
    }
    const now = new Date()
    const dataOra = now.toLocaleDateString('it-IT') + ' ' + now.toLocaleTimeString('it-IT', {hour:'2-digit',minute:'2-digit'})
    doc += `${dataOra}\n`



    doc += LEFT + '-----------------------\n'
    doc += TALL + BOLD_ON
    for (const r of righe) {
      if (r.id === 'coperto') {
        doc += `  COPERTO x${r.quantita}\n`
      } else {
        doc += `${r.quantita > 1 ? r.quantita + 'x ' : '   '}${r.nome}\n`
      }
      if (r.nota) {
        const prefisso = r.nota.match(/^([+-])/)?.[1] || ''
        const corpo = r.nota.replace(/^([+-])\s*/, '')
        doc += NORMAL + BOLD_OFF
        for (const voce of corpo.split(', ')) {
          doc += `   >> ${prefisso} ${voce}\n`
        }
        doc += TALL + BOLD_ON
      }
    }

    doc += '--------------------------------\n'
  } else if (tipo === 'preconto') {
    doc += `PRECONTO\n`
    doc += NORMAL + BOLD_OFF
    doc += (intestazione || `Tavolo ${tavolo}`) + '\n'
    doc += LEFT + '-----------------------------------------------\n'
    for (const r of righe) {
      const prezzo = ((r.totaleRiga || 0) / 100).toFixed(2)
      const nome = `${r.quantita > 1 ? r.quantita + 'x ' : '   '}${r.nome}`
      const spazi = Math.max(1, 45 - nome.length - prezzo.length)
      doc += nome + ' '.repeat(spazi) + prezzo + '\n'
    }
    doc += '-----------------------------------------------\n'
    const totale = (righe.reduce((s, r) => s + (r.totaleRiga || 0), 0) / 100).toFixed(2)
    doc += BOLD_ON + RIGHT + `TOTALE: EUR ${totale}\n` + BOLD_OFF
    doc += LEFT + '-----------------------------------------------\n'
    doc += CENTER + '\n'
    doc += BOLD_ON + '*** RITIRARE LO SCONTRINO ALLA CASSA ***\n\n'
    doc += BOLD_OFF
  }
  doc += FEED + FEED + FEED + CUT
  return doc
}

async function inviaTCP(ip, porta, dati) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    client.setTimeout(5000)
    client.connect(parseInt(porta || 9100), ip, () => {
      client.write(dati)
      setTimeout(() => { client.destroy(); resolve('OK') }, 500)
    })
    client.on('error', reject)
    client.on('timeout', () => { client.destroy(); reject(new Error('Timeout')) })
  })
}

// Decide che fare quando il collegamento si chiude.
// Una cassa che non risponde NON e' una cassa che ha stampato: prima qui
// c'era `risposta || 'OK'`, e il silenzio diventava una conferma.
// Le 3i pero' chiudono spesso senza rispondere, ed e' il loro modo normale
// di funzionare: per quelle si tiene il vecchio comportamento.
function concludi(resolve, reject, risposta, marca) {
  if (risposta) return resolve(risposta)
  if (marca === '3i') return resolve('OK')
  console.warn('Ditron: la cassa ha chiuso senza rispondere al comando')
  reject(new Error('La cassa non risponde: comando inviato, nessuna risposta'))
}

async function inviaTCPRTRaw(ip, porta, comando, marca) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let risposta = ''
    let connesso = false
    // 3i: se la connessione non si apre entro 3 s il comando NON e' arrivato alla cassa: errore subito
    const attesaConnessione = marca === '3i'
      ? setTimeout(() => { if (!connesso) { client.destroy(); reject(new Error('Cassa non raggiungibile')) } }, 3000)
      : null
    client.setTimeout(8000)
    client.connect(parseInt(porta), ip, () => {
      connesso = true
      if (attesaConnessione) clearTimeout(attesaConnessione)
      const terminatore = marca === '3i' ? '\r' : '\r\n'
      client.write(comando + terminatore)
    })
    client.on('data', d => risposta += d.toString())
    client.on('end', () => { client.destroy(); concludi(resolve, reject, risposta, marca) })
    client.on('close', () => { client.destroy(); concludi(resolve, reject, risposta, marca) })
    client.on('timeout', () => { client.destroy(); reject(new Error('Timeout cassa')) })
    client.on('error', err => {
      client.destroy()
      if (attesaConnessione) clearTimeout(attesaConnessione)
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') concludi(resolve, reject, risposta, marca)
      else if (marca === '3i' && !connesso && ['EHOSTDOWN', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ETIMEDOUT'].includes(err.code)) reject(new Error('Cassa non raggiungibile'))
      else reject(err)
    })
    setTimeout(() => { if (risposta) { client.destroy(); resolve(risposta) } }, 2000)
  })
}

async function inviaTCP3iRaw(ip, porta, comandi) {
  let rispostaFinale = ''
  for (const cmd of comandi) {
    const risposta = await new Promise((resolve, reject) => {
      const client = new net.Socket()
      let risposta = ''
      client.setTimeout(3000)
      client.connect(parseInt(porta), ip, () => client.write(cmd + '\r'))
      client.on('data', d => risposta += d.toString())
      client.on('end', () => { client.destroy(); resolve(risposta || 'OK') })
      client.on('close', () => { client.destroy(); resolve(risposta || 'OK') })
      client.on('error', err => {
        client.destroy()
        if (err.code === 'ECONNRESET' || err.code === 'EPIPE') resolve(risposta || 'OK')
        else reject(err)
      })
      client.on('timeout', () => { client.destroy(); resolve(risposta || 'OK') })
    })
    rispostaFinale = risposta
    await new Promise(r => setTimeout(r, 200))
  }
  return rispostaFinale
}

async function inviaRCH(ip, porta, comandi) {
  // I comandi di interrogazione contengono "<<": senza escape l'XML e' rotto
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<Service>\n${comandi.map(c => `  <cmd>${esc(c)}</cmd>`).join('\n')}\n</Service>`
  const res = await fetch(`http://${ip}:${porta}/service.cgi`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/xml' },
    body: xml,
    signal: AbortSignal.timeout(10000)
  })
  const testo = await res.text()
  const errorCode = testo.match(/<errorCode>(\d+)<\/errorCode>/)?.[1] || '0'
  const busy = testo.match(/<busy>(\d+)<\/busy>/)?.[1] || '0'
  const lastCmd = testo.match(/<lastCmd>(\d+)<\/lastCmd>/)?.[1] || '0'
  const campo = t => testo.match(new RegExp('<' + t + '>(\\d+)</' + t + '>'))?.[1] || '0'
  const erroreRCH = (msg, codice) => { const e = new Error(msg); e.codice = codice; return e }
  if (!/<errorCode>/.test(testo)) throw new Error('Risposta non valida dalla cassa RCH')
  // Fine carta: la cassa completa la stampa da sola quando si rimette la carta (manuale RCH, par. 4.3)
  if (campo('paperEnd') === '1') throw erroreRCH('Carta finita: inserire la carta. La cassa completa la stampa da sola, NON ripetere lo scontrino', 'carta_finita')
  if (campo('coverOpen') === '1') throw erroreRCH('Coperchio della cassa aperto: chiuderlo e controllare lo scontrino', 'coperchio_aperto')
  if (busy === '1') throw new Error('Cassa occupata')
  if (errorCode !== '0') throw new Error(`Errore cassa E${errorCode}`)
  if (campo('printerError') !== '0') throw new Error('Errore stampante della cassa')
  return { ok: true, lastCmd: parseInt(lastCmd) }
}

// ─── Log comandi cassa (service-rt.log, solo per assistenza) ──────────────────
const fsLog = require('fs')
const pathLog = require('path')
const LOG_RT = pathLog.join(__dirname, 'service-rt.log')
// ───────────────── EDIT (E.D.It) ─────────────────
// Protocollo Xon/Xoff su TCP, porta 8000. Tre differenze dalle 3i, tutte
// verificate su una Zero Top vera il 17/12/2026:
//   1. nessun terminatore: il comando si manda nudo ("41F", non "41F\r")
//   2. la risposta arriva DENTRO al canale aperto, non alla chiusura
//   3. mentre stampa la cassa non risponde e i comandi inviati si PERDONO
//      senza errore: dopo ogni stampa si ritenta finche' torna a rispondere.
async function inviaEDITRaw(ip, porta, comando, attesa, quiete) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let risposta = ''
    let chiuso = false
    const fine = () => {
      if (chiuso) return
      chiuso = true
      client.destroy()
      resolve(risposta)
    }
    client.setTimeout(12000)
    // La cassa EDIT risponde in pochi millisecondi, ma il protocollo non ha
    // terminatore: non si sa quando la risposta e finita. Con "quiete" si
    // chiude dopo un attimo di silenzio dall ultimo byte, invece di aspettare
    // sempre il tempo pieno. Senza "quiete" (comando di vendita) nulla cambia:
    // il tempo pieno resta, perche a quel comando la cassa non risponde.
    let timerFine = null
    const programmaFine = (ms) => {
      if (timerFine) clearTimeout(timerFine)
      timerFine = setTimeout(fine, ms)
    }
    client.connect(parseInt(porta || 8000), ip, () => {
      client.write(comando)
      programmaFine(attesa || 2500)
    })
    client.on('data', d => { risposta += d.toString(); if (quiete) programmaFine(quiete) })
    client.on('close', fine)
    client.on('timeout', () => { chiuso = true; client.destroy(); reject(new Error('Timeout cassa EDIT')) })
    client.on('error', err => {
      if (chiuso) return
      chiuso = true
      client.destroy()
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') resolve(risposta)
      else reject(new Error('Cassa EDIT non raggiungibile (' + err.code + ')'))
    })
  })
}

// Legge un valore di stato (41F matricola, 42F ultimo doc, 43F ultima
// chiusura, 45F corrispettivo giornaliero, 48F stato macchina).
// La risposta ha forma <eco comando><valore>, es. 41F6B004568.
async function statoEDIT(ip, porta, comando) {
  const r = await inviaEDITRaw(ip, porta, comando, 2500, QUIETE_EDIT)
  const i = r.indexOf(comando)
  const grezzo = i >= 0 ? r.slice(i + comando.length) : r
  return grezzo.replace(/\0/g, '').trim()
}

// Dopo una stampa aspetta che il contatore indicato cambi valore.
// Serve perche' la cassa tace per tutta la durata della stampa: una
// chiusura puo' superare i 12 secondi.
async function attendiCambioEDIT(ip, porta, comando, valorePrima, secondiMax) {
  const scadenza = Date.now() + (secondiMax || 45) * 1000
  while (Date.now() < scadenza) {
    await new Promise(r => setTimeout(r, 2000))
    try {
      const ora = await statoEDIT(ip, porta, comando)
      if (ora && ora !== valorePrima) return ora
    } catch (e) { /* sta ancora stampando: si riprova */ }
  }
  return null
}

function logRT(riga) {
  try {
    if (fsLog.existsSync(LOG_RT) && fsLog.statSync(LOG_RT).size > 1000000) fsLog.renameSync(LOG_RT, LOG_RT + '.old')
    fsLog.appendFileSync(LOG_RT, new Date().toLocaleString('sv-SE') + ' ' + riga + '\n')
  } catch (e) {}
}
function pulisciCmd(c) {
  return String(c).replace(/"[^"]*"/g, '"…"').replace(/cf='[^']*'/g, "cf='…'").replace(/\n/g, ' | ').slice(0, 60)
}
async function inviaTCPRT(ip, porta, comando, marca) {
  const t0 = Date.now()
  try {
    const r = await inviaTCPRTRaw(ip, porta, comando, marca)
    if (comando !== 'K') logRT(marca + ' ' + ip + ':' + porta + ' cmd=' + pulisciCmd(comando) + ' OK ' + (Date.now() - t0) + 'ms risposta=' + JSON.stringify(r).slice(0, 160))
    return r
  } catch (e) {
    logRT(marca + ' ' + ip + ':' + porta + ' cmd=' + pulisciCmd(comando) + ' ERRORE ' + (Date.now() - t0) + 'ms ' + e.message)
    throw e
  }
}
async function inviaTCP3i(ip, porta, comandi) {
  const t0 = Date.now()
  const cmds = comandi.map(pulisciCmd).join(',')
  try {
    const r = await inviaTCP3iRaw(ip, porta, comandi)
    logRT('3i ' + ip + ':' + porta + ' cmds=' + cmds + ' OK ' + (Date.now() - t0) + 'ms risposta=' + JSON.stringify(r).slice(0, 160))
    return r
  } catch (e) {
    logRT('3i ' + ip + ':' + porta + ' cmds=' + cmds + ' ERRORE ' + (Date.now() - t0) + 'ms ' + e.message)
    throw e
  }
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers['origin']

  if (!originConsentito(origin)) {
    console.warn(`⚠️  Richiesta bloccata da Origin non autorizzata: ${origin}`)
    res.writeHead(403, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'Origin non autorizzata' }))
    return
  }

  if (origin) res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-shutdown-token')

  if (req.method === 'OPTIONS') { res.writeHead(200); res.end(); return }
  if (req.method !== 'POST') { res.writeHead(405); res.end(); return }

  if (req.url === '/shutdown') {
    if (!SHUTDOWN_TOKEN) {
      console.warn('⚠️  /shutdown richiamato ma SHUTDOWN_TOKEN non configurato: rifiutato.')
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'Shutdown non configurato' }))
      return
    }
    const tokenRicevuto = req.headers['x-shutdown-token']
    if (tokenRicevuto !== SHUTDOWN_TOKEN) {
      console.warn('⚠️  Tentativo di shutdown con token errato o assente.')
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'Non autorizzato' }))
      return
    }

    const { exec } = require('child_process')
    const os = require('os')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    setTimeout(() => {
      const platform = os.platform()
      let cmd
      if (platform === 'win32') {
        cmd = 'C:\\Windows\\System32\\shutdown.exe /s /t 3'
      } else if (platform === 'darwin') {
        cmd = 'osascript -e \'tell app "System Events" to shut down\''
      } else {
        cmd = 'shutdown -h now'
      }
      exec(cmd, (err) => { if (err) console.error('Shutdown error:', err.message) })
    }, 500)
    return
  }

  let body = ''
  req.on('data', chunk => body += chunk)
  req.on('end', async () => {
    try {
      const payload = JSON.parse(body)

      if (payload.tipo === 'rt') {
        const { marca, ip, porta, azione, dati, comandi } = payload
        if (!ip) throw new Error('IP mancante')
        if (marca === '3i') avviaKeepAlive(ip, porta || 1723)

        let risultato

        if (marca === 'rch') {
          risultato = await inviaRCH(ip, porta || 80, comandi || [])
        } else if (marca === '3i' && (azione === 'chiusura_fiscale' || azione === 'lettura_x')) {
          const cmds = azione === 'chiusura_fiscale' ? ['z', '1F', 'c'] : ['x', '1F', 'c']
          const risposta = await inviaTCP3i(ip, porta || 1723, cmds)
          risultato = { ok: true, risposta }
        } else if (marca === 'edit') {
          // ATTENZIONE: su EDIT 1F e' la CHIUSURA FISCALE e 1f (minuscola) la
          // lettura giornaliera. Mai riusare la sequenza 3i ['x','1F','c']:
          // z, x e c qui vengono ignorati e resterebbe solo 1F, cioe' una Z vera.
          const pEdit = porta || 8000
          if (azione === 'ping') {
            const matricola = await statoEDIT(ip, pEdit, '41F')
            if (!matricola) throw new Error('La cassa EDIT non risponde')
            risultato = { ok: true, risposta: matricola }
          } else if (azione === 'lettura_x') {
            await inviaEDITRaw(ip, pEdit, '1f', 1500)
            const vivo = await attendiCambioEDIT(ip, pEdit, '48F', '', 45)
            risultato = { ok: true, risposta: vivo ? 'LETTURA OK' : 'LETTURA INVIATA' }
          } else if (azione === 'chiusura_fiscale') {
            const chiusuraPrima = await statoEDIT(ip, pEdit, '43F')
            await inviaEDITRaw(ip, pEdit, '1F', 1500)
            const chiusuraDopo = await attendiCambioEDIT(ip, pEdit, '43F', chiusuraPrima, 90)
            if (!chiusuraDopo) throw new Error('Chiusura EDIT non confermata: controllare la cassa')
            risultato = { ok: true, risposta: 'CHIUSURA ' + chiusuraDopo }
          } else {
            const comandoEdit = dati?.cmd || ''
            if (!comandoEdit) throw new Error('Comando RT mancante')
            // Comandi EDIT di sola lettura o ristampa: NON emettono un documento
            // commerciale, quindi il progressivo 42F resta fermo. La conferma si
            // cerca sul ritorno in vita della cassa (48F), come per la lettura X.
            // Letture MF/GE: manuale Xon-Xoff EDIT par. 3.7. Ristampa 199F: XML7 par. 15.
            const SOLO_LETTURA_EDIT = ['1f', '2f', '3f', '2F', '3F',
  // comandi di stato: domande alla cassa, non emettono nessun documento
  '41F', '42F', '43F', '44F', '45F', '46F', '47F', '48F',
  '181F', '182F', '183F', '184F', '191F', '192F', '199F']
            const codaEdit = (comandoEdit.match(/\d+[Ff]$/) || [''])[0]
            const soloLettura = SOLO_LETTURA_EDIT.indexOf(codaEdit) !== -1
            if (soloLettura) {
              // Per i comandi di stato la risposta della cassa E il dato richiesto:
              // va riportata tale e quale. Con la quiete si chiude appena la cassa
              // ha finito di parlare, invece di aspettare il tempo pieno.
              // Le domande di stato EDIT: il 46F risponde senza eco e con byte nulli
              // davanti, che trim() non toglie. Vanno tolti prima di giudicare.
              const STATO_EDIT = ['41F', '42F', '43F', '44F', '45F', '46F', '47F', '48F']
              const grezzoEdit = await inviaEDITRaw(ip, pEdit, comandoEdit, 1500, QUIETE_EDIT)
              const rispEdit = (grezzoEdit || '').replace(/\u0000/g, '')
              if (rispEdit.trim() !== '') {
                logRT('edit ' + ip + ':' + pEdit + ' lettura ' + comandoEdit + ' ok')
                risultato = { ok: true, risposta: rispEdit }
              } else if (STATO_EDIT.indexOf(codaEdit) !== -1) {
                // Una domanda di stato che tace non parlera aspettando: si risponde
                // subito, invece di tenere occupato il ponte per minuti.
                logRT('edit ' + ip + ':' + pEdit + ' lettura ' + comandoEdit + ' muta')
                risultato = { ok: true, risposta: 'NESSUNA RISPOSTA' }
              } else {
                // Comando che stampa (1f, 199F...): si controlla solo che la cassa torni
                // viva. 35 tentativi da 2 s stanno dentro i 90 s di attesa del ponte.
                const vivo = await attendiCambioEDIT(ip, pEdit, '48F', '', 35)
                logRT('edit ' + ip + ':' + pEdit + ' lettura ' + comandoEdit + (vivo ? ' eseguita' : ' senza risposta'))
                risultato = { ok: true, risposta: vivo ? 'ESEGUITO' : 'INVIATO' }
              }
            } else {
              const docPrima = await statoEDIT(ip, pEdit, '42F')
              await inviaEDITRaw(ip, pEdit, comandoEdit, 1500)
              const docDopo = await attendiCambioEDIT(ip, pEdit, '42F', docPrima, 45)
              if (!docDopo) throw new Error('La cassa EDIT non conferma il documento: verificare lo scontrino')
              const totale = await statoEDIT(ip, pEdit, '45F')
              logRT('edit ' + ip + ':' + pEdit + ' doc ' + docPrima + '->' + docDopo + ' giornaliero=' + totale)
              risultato = { ok: true, risposta: 'DOC ' + docDopo }
            }
          }
        } else {
          let comando = dati?.cmd || ''
          if (!comando && azione) {
            switch (azione) {
              case 'ping': comando = marca === '3i' ? 'K' : 'report num=0'; break
              case 'lettura_x': comando = marca === '3i' ? '1F' : 'report num=2'; break
              case 'chiusura_fiscale': comando = `azzgio tipo=${dati?.tipo || 1}`; break
              case 'annullo': {
                if (marca === '3i') {
                  const nazz = String(dati.numeroAzzeramento).padStart(4, '0')
                  const ndoc = String(dati.numeroDocumento).padStart(4, '0')
                  const ref = `"${nazz}-${ndoc}"`
                  const verifica = await inviaTCPRT(ip, porta || 1723, `${ref}50F`, '3i')
                  const esito = verifica.trim()[0]
                  if (esito !== '0') {
                    const errori = {'1':'Scontrino non trovato','2':'Non è documento di vendita','3':'Già annullato/reso','4':'Aliquote IVA diverse','5':'Aliquota non associata a reparto'}
                    throw new Error(errori[esito] || `Errore 3i: ${verifica}`)
                  }
                  const risposta = await inviaTCPRT(ip, porta || 1723, `${ref}52F`, '3i')
                  res.writeHead(200, { 'Content-Type': 'application/json' })
                  res.end(JSON.stringify({ ok: true, risposta }))
                  return
                } else {
                  comando = `docannullo numsco=${String(dati.numeroDocumento).padStart(4, '0')}, znumber=${String(dati.numeroAzzeramento).padStart(4, '0')}, datasco=${dati.data}, matr='${dati.matricola}', automatico`
                }
                break
              }
              case 'ristampa': {
                if (marca === '3i') {
                  const fmtData3i = (d) => {
                    if (!d) return '000000'
                    if (d.length === 6) return d.slice(4,6) + d.slice(2,4) + d.slice(0,2)
                    const parts = d.split('/')
                    if (parts.length === 3) return parts[2].slice(2) + parts[1] + parts[0]
                    return d.replace(/-/g, '').slice(2)
                  }
                  const d1 = fmtData3i(dati.dataInizio)
                  const n1 = String(dati.dalNumero || 1).padStart(5, '0')
                  const n2 = String(dati.alNumero || 1).padStart(5, '0')
                  comando = `"${d1}${n1}${n2}"15F`
                } else {
                  comando = `dgfe tipo=160, datada=${dati.dataInizio}, dataa=${dati.dataFine}, nda=${dati.dalNumero}, na=${dati.alNumero}`
                }
                break
              }
              case 'scontrino': {
                const lines = []
                if (dati.contatto) lines.push(`cfis cf='${dati.contatto}'`)
                for (const riga of (dati.righe || [])) {
                  const rep = riga.numeroRepartoRt || 1
                  const prezzo = (riga.importo / 100).toFixed(2)
                  const qty = riga.quantita || 1
                  const des = (riga.nome || '').substring(0, 24).replace(/'/g, ' ')
                  if (qty > 1) lines.push(`vend rep=${rep}, pre=${prezzo}, qty=${qty}, des='${des}'`)
                  else lines.push(`vend rep=${rep}, pre=${prezzo}, des='${des}'`)
                }
                const tot = (dati.totale / 100).toFixed(2)
                lines.push(dati.metodo === 'contanti' ? `chius t=1, imp=${tot}` : `chius t=5, imp=${tot}`)
                comando = lines.join('\n')
                break
              }
              default: break
            }
          }
          if (!comando) throw new Error('Comando RT mancante')
          const risposta = await inviaTCPRT(ip, porta || 1471, comando, marca)
          if (marca !== '3i') console.log('📟 Risposta ' + marca + ' a ' + JSON.stringify(comando).slice(0, 120) + ' →', JSON.stringify(risposta))
          if (marca !== '3i' && /\b(err|errore|error|ko|nak)\b/i.test(risposta)) throw new Error('Risposta della cassa: ' + risposta.trim())
          risultato = { ok: true, risposta }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(risultato))
        return
      }

      const { ip, porta, tavolo, righe, tipo, uscita, totaleUscite, intestazione } = payload
      const doc = buildComanda(tavolo, righe, tipo || 'comanda', uscita, totaleUscite, intestazione)
      await inviaTCP(ip, porta || 9100, doc)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      console.log(`✓ Stampato: Tavolo ${tavolo} - ${righe.length} righe - tipo: ${tipo}`)

    } catch (err) {
      console.error('Errore service:', err.message)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err.message, codice: err.codice }))
    }
  })
})

server.listen(PORT, () => {
  console.log(`DigitalCase Service attivo su http://localhost:${PORT}`)
  console.log(`  → Stampante comande: POST { ip, porta, tavolo, righe, tipo }`)
  console.log(`  → Registratore RT:  POST { tipo: 'rt', marca, ip, porta, azione, dati }`)
  console.log(SHUTDOWN_TOKEN ? '  → Shutdown remoto: ABILITATO (token configurato)' : '  → Shutdown remoto: DISABILITATO (nessun SHUTDOWN_TOKEN in .env.local)')
})