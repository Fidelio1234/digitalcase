/*const net = require('net')

async function inviaTCP3i(ip, porta, comandi) {
  // Per 3i mandiamo comandi separati con pausa
  let rispostaFinale = ''
  for (const cmd of comandi) {
    const risposta = await new Promise((resolve, reject) => {
      const client = new net.Socket()
      let risposta = ''
      client.setTimeout(3000)
      client.connect(parseInt(porta), ip, () => {
        client.write(cmd + '\r')
      })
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

async function inviaTCP(ip, porta, comando, marca = 'ditron') {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let risposta = ''

    client.setTimeout(8000)

    client.connect(parseInt(porta), ip, () => {
      const terminatore = marca === '3i' ? '\r' : '\r\n'
      client.write(comando + terminatore)
    })

    client.on('data', (data) => {
      risposta += data.toString()
    })

    client.on('end', () => {
      client.destroy()
      resolve(risposta || 'OK')
    })

    client.on('close', () => {
      client.destroy()
      resolve(risposta || 'OK')
    })

    client.on('timeout', () => {
      client.destroy()
      reject(new Error('Timeout cassa'))
    })

    client.on('error', (err) => {
      client.destroy()
      // ECONNRESET è normale per casse 3i che chiudono dopo la risposta
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') {
        resolve(risposta || 'OK')
      } else {
        reject(err)
      }
    })

    // Chiudi dopo 2 secondi se non arriva end
    setTimeout(() => {
      if (risposta) {
        client.destroy()
        resolve(risposta)
      }
    }, 2000)
  })
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Metodo non consentito' })

  const { ip, porta = 1471, azione, dati, marca = 'ditron', modalita = 'MF' } = req.body
  if (!ip) return res.status(400).json({ error: 'IP mancante' })

  try {
    let comando = ''

    switch (azione) {
      case 'ping':
        comando = marca === '3i' ? 'K' : 'report num=2'
        break
      case 'lettura_x':
        comando = marca === '3i' ? '1F' : 'report num=2'
        break
      case 'chiusura_fiscale':
        comando = marca === '3i' ? '9F' : `azzgio tipo=${dati?.tipo || 1}`
        break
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
      case 'annullo':
  if (marca === '3i') {
    const nazz = String(dati.numeroAzzeramento).padStart(4, '0')
    const ndoc = String(dati.numeroDocumento).padStart(4, '0')
    comando = `"${nazz}-${ndoc}"52F`
  } else {
    comando = `docannullo mat='${dati.matricola}', nazz=${dati.numeroAzzeramento}, ndoc=${dati.numeroDocumento}, data=${dati.data}`
  }
  break
      case 'ristampa':
        if (marca === '3i') {
          // Formato 3i: "aammggNNNNNNNNNN"15F
          // dataInizio/dataFine formato gg/mm/aaaa -> aammgg
          const fmtData3i = (d) => {
            if (!d) return '000000'
            // Arriva già come DDMMYY (6 chars) dal pannello
            if (d.length === 6) return d.slice(4,6) + d.slice(2,4) + d.slice(0,2) // DDMMYY -> YYMMDD
            const parts = d.split('/')
            if (parts.length === 3) return parts[2].slice(2) + parts[1] + parts[0]
            return d.replace(/-/g, '').slice(2)
          }
          const d1 = fmtData3i(dati.dataInizio)
          const d2 = fmtData3i(dati.dataFine)
          const n1 = String(dati.dalNumero || 1).padStart(5, '0')
          const n2 = String(dati.alNumero || 1).padStart(5, '0')
          comando = `"${d1}${n1}${n2}"15F`
          console.log('3i ristampa comando:', comando, 'lunghezza descrittore:', (d1+n1+n2).length)
        } else {
          comando = `dgfe tipo=160, datada=${dati.dataInizio}, dataa=${dati.dataFine}, nda=${dati.dalNumero}, na=${dati.alNumero}`
        }
        break
      default:
      case 'raw': {
        // Comando grezzo per 3i XON/XOFF
        const cmd = dati?.cmd || ''
        if (!cmd) return res.status(400).json({ error: 'Comando raw mancante' })
        const risposta = await inviaTCP(ip, porta, cmd, marca)
        return res.json({ ok: true, risposta })
      }
        return res.status(400).json({ error: `Azione non riconosciuta: ${azione}` })
    }

    // Per 3i RT chiusura usa comandi separati
    let risposta
    if (marca === '3i' && (azione === 'chiusura_fiscale' || azione === 'lettura_x')) {
      const cmds = azione === 'chiusura_fiscale' 
        ? (modalita === 'RT' ? ['z', '1F', 'c'] : ['z', '1F', 'c'])
        : ['x', '1F', 'c']
      risposta = await inviaTCP3i(ip, porta, cmds)
    } else {
      console.log('Ditron comando inviato:', JSON.stringify(comando))
      risposta = await inviaTCP(ip, porta, comando, marca)
    }
    return res.json({ ok: true, risposta, comando })

  } catch (err) {
    console.error('Errore Ditron:', err.message)
    let msg = err.message
    if (err.message.includes('ECONNREFUSED')) msg = 'Cassa non raggiungibile'
    else if (err.message.includes('ETIMEDOUT') || err.message.includes('Timeout')) msg = 'Timeout — la cassa non risponde'
    return res.status(200).json({ ok: false, error: msg })
  }
}
*/


const net = require('net')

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

async function inviaTCP3i(ip, porta, comandi) {
  let rispostaFinale = ''
  for (const cmd of comandi) {
    const risposta = await new Promise((resolve, reject) => {
      const client = new net.Socket()
      let risposta = ''
      client.setTimeout(3000)
      client.connect(parseInt(porta), ip, () => {
        client.write(cmd + '\r')
      })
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

async function inviaTCPDitron(ip, porta, righe) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let risposta = ''
    client.setTimeout(10000)
    client.connect(parseInt(porta), ip, async () => {
      for (const cmd of righe) {
        client.write(cmd + '\r\n')
        await new Promise(r => setTimeout(r, 200))
      }
    })
    client.on('data', d => risposta += d.toString())
    client.on('end', () => { client.destroy(); concludi(resolve, reject, risposta, 'ditron') })
    client.on('close', () => { client.destroy(); concludi(resolve, reject, risposta, 'ditron') })
    client.on('timeout', () => { client.destroy(); reject(new Error('Timeout cassa')) })
    client.on('error', err => {
      client.destroy()
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') concludi(resolve, reject, risposta, 'ditron')
      else reject(err)
    })
    setTimeout(() => { if (risposta) { client.destroy(); resolve(risposta) } }, 5000)
  })
}

async function inviaTCP(ip, porta, comando, marca = 'ditron') {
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
    client.on('data', (data) => { risposta += data.toString() })
    client.on('end', () => { client.destroy(); concludi(resolve, reject, risposta, marca) })
    client.on('close', () => { client.destroy(); concludi(resolve, reject, risposta, marca) })
    client.on('timeout', () => { client.destroy(); reject(new Error('Timeout cassa')) })
    client.on('error', (err) => {
      client.destroy()
      if (attesaConnessione) clearTimeout(attesaConnessione)
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') {
        concludi(resolve, reject, risposta, marca)
      } else if (marca === '3i' && !connesso && ['EHOSTDOWN', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ETIMEDOUT'].includes(err.code)) {
        reject(new Error('Cassa non raggiungibile'))
      } else {
        reject(err)
      }
    })
    setTimeout(() => {
      if (risposta) { client.destroy(); resolve(risposta) }
    }, 2000)
  })
}

// ───────── E.D.It: stesso driver del service.js ─────────
// Canale Xon/Xoff su TCP (porta 8000), comando SENZA terminatore, risposta
// dentro al canale aperto. Durante la stampa la cassa tace e i comandi si
// perdono: dopo ogni stampa si ritenta finche' il contatore cambia.
// Silenzio dalla cassa EDIT che fa considerare conclusa una risposta (ms).
const QUIETE_EDIT = 300

function inviaEDITApi(ip, porta, comando, attesa, quiete) {
  const net = require('net')
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let risposta = ''
    let chiuso = false
    const fine = () => { if (chiuso) return; chiuso = true; client.destroy(); resolve(risposta) }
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
    client.connect(parseInt(porta) || 8000, ip, () => {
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

async function statoEDITApi(ip, porta, comando) {
  const r = await inviaEDITApi(ip, porta, comando, 2500, QUIETE_EDIT)
  const i = r.indexOf(comando)
  return (i >= 0 ? r.slice(i + comando.length) : r).replace(/\0/g, '').trim()
}

async function attendiEDITApi(ip, porta, comando, prima, secondiMax) {
  const scadenza = Date.now() + (secondiMax || 45) * 1000
  while (Date.now() < scadenza) {
    await new Promise(r => setTimeout(r, 2000))
    try {
      const ora = await statoEDITApi(ip, porta, comando)
      if (ora && ora !== prima) return ora
    } catch (e) { /* sta ancora stampando */ }
  }
  return null
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Metodo non consentito' })

  const { ip, porta = 1471, azione, dati, marca = 'ditron', modalita = 'MF' } = req.body
  if (!ip) return res.status(400).json({ error: 'IP mancante' })
  // E.D.It: percorso dedicato, prima dello switch delle altre marche.
  if (marca === 'edit') {
    const pEdit = parseInt(porta) || 8000
    try {
      if (azione === 'ping') {
        const matricola = await statoEDITApi(ip, pEdit, '41F')
        if (!matricola) throw new Error('La cassa EDIT non risponde')
        return res.status(200).json({ ok: true, risposta: matricola })
      }
      if (azione === 'lettura_x') {
        await inviaEDITApi(ip, pEdit, '1f', 1500)
        return res.status(200).json({ ok: true, risposta: 'LETTURA INVIATA' })
      }
      if (azione === 'chiusura_fiscale') {
        const chiusuraPrima = await statoEDITApi(ip, pEdit, '43F')
        await inviaEDITApi(ip, pEdit, '1F', 1500)
        const chiusuraDopo = await attendiEDITApi(ip, pEdit, '43F', chiusuraPrima, 90)
        if (!chiusuraDopo) throw new Error('Chiusura EDIT non confermata: controllare la cassa')
        return res.status(200).json({ ok: true, risposta: 'CHIUSURA ' + chiusuraDopo })
      }
      const cmdEdit = dati?.cmd || ''
      if (!cmdEdit) throw new Error('Comando RT mancante')
      // Comandi EDIT di sola lettura o ristampa: NON emettono un documento
      // commerciale, quindi il progressivo 42F resta fermo. La conferma si
      // cerca sul ritorno in vita della cassa (48F), come per la lettura X.
      // Letture MF/GE: manuale Xon-Xoff EDIT par. 3.7. Ristampa 199F: XML7 par. 15.
      const SOLO_LETTURA_EDIT = ['1f', '2f', '3f', '2F', '3F',
  // comandi di stato: domande alla cassa, non emettono nessun documento
  '41F', '42F', '43F', '44F', '45F', '46F', '47F', '48F',
  '181F', '182F', '183F', '184F', '191F', '192F', '199F']
      const codaEdit = (cmdEdit.match(/\d+[Ff]$/) || [''])[0]
      const soloLettura = SOLO_LETTURA_EDIT.indexOf(codaEdit) !== -1
      if (soloLettura) {
        // Per i comandi di stato la risposta della cassa E il dato richiesto.
        // Il 46F risponde senza eco e con byte nulli davanti, che trim() non toglie.
        const STATO_EDIT = ['41F', '42F', '43F', '44F', '45F', '46F', '47F', '48F']
        const grezzoEdit = await inviaEDITApi(ip, pEdit, cmdEdit, 1500, QUIETE_EDIT)
        const rispEdit = (grezzoEdit || '').replace(/\u0000/g, '')
        if (rispEdit.trim() !== '') {
          console.log('EDIT ' + ip + ':' + pEdit + ' lettura ' + cmdEdit + ' ok')
          return res.status(200).json({ ok: true, risposta: rispEdit })
        }
        if (STATO_EDIT.indexOf(codaEdit) !== -1) {
          // Una domanda di stato che tace non parlera aspettando.
          console.log('EDIT ' + ip + ':' + pEdit + ' lettura ' + cmdEdit + ' muta')
          return res.status(200).json({ ok: true, risposta: 'NESSUNA RISPOSTA' })
        }
        const vivo = await attendiEDITApi(ip, pEdit, '48F', '', 35)
        console.log('EDIT ' + ip + ':' + pEdit + ' lettura ' + cmdEdit + (vivo ? ' eseguita' : ' senza risposta'))
        return res.status(200).json({ ok: true, risposta: vivo ? 'ESEGUITO' : 'INVIATO' })
      }
      const docPrima = await statoEDITApi(ip, pEdit, '42F')
      await inviaEDITApi(ip, pEdit, cmdEdit, 1500)
      const docDopo = await attendiEDITApi(ip, pEdit, '42F', docPrima, 45)
      if (!docDopo) throw new Error('La cassa EDIT non conferma il documento: verificare lo scontrino')
      console.log('EDIT ' + ip + ':' + pEdit + ' doc ' + docPrima + ' -> ' + docDopo)
      return res.status(200).json({ ok: true, risposta: 'DOC ' + docDopo })
    } catch (e) {
      return res.status(200).json({ ok: false, error: e.message })
    }
  }


  try {
    let comando = ''
    let comandoArray = null

    switch (azione) {
      case 'ping':
        comando = marca === '3i' ? 'K' : 'report num=0'
        break
      case 'lettura_x':
        comando = marca === '3i' ? '1F' : 'report num=2'
        break
      case 'chiusura_fiscale':
        comando = marca === '3i' ? '9F' : `azzgio tipo=${dati?.tipo || 1}`
        break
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
        if (marca === 'ditron') {
          comandoArray = lines
        } else {
          comando = lines.join('\r\n')
        }
        break
      }
      case 'annullo':
        if (marca === '3i') {
          const nazz = String(dati.numeroAzzeramento).padStart(4, '0')
          const ndoc = String(dati.numeroDocumento).padStart(4, '0')
          comando = `"${nazz}-${ndoc}"52F`
        } else {
          // Operandi dal manuale Ditron pag. 20; AUTOMATICO chiude il
          // documento da solo leggendo il DGFE
          comando = `docannullo numsco=${String(dati.numeroDocumento).padStart(4, '0')}, znumber=${String(dati.numeroAzzeramento).padStart(4, '0')}, datasco=${dati.data}, matr='${dati.matricola}', automatico`
        }
        break
      case 'ristampa':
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
      case 'raw': {
        const cmd = dati?.cmd || ''
        if (!cmd) return res.status(400).json({ error: 'Comando raw mancante' })
        const risposta = await inviaTCP(ip, porta, cmd, marca)
        return res.json({ ok: true, risposta })
      }
      default:
        return res.status(400).json({ error: `Azione non riconosciuta: ${azione}` })
    }

    let risposta
    if (marca === '3i' && (azione === 'chiusura_fiscale' || azione === 'lettura_x')) {
      const cmds = azione === 'chiusura_fiscale' 
      ? (modalita === 'RT' ? ['z', '1F', 'c'] : ['z', '1F', 'c'])
      : ['x', '1F', 'c']
      risposta = await inviaTCP3i(ip, porta, cmds)
    } else if (comandoArray) {
      console.log('Ditron scontrino righe:', JSON.stringify(comandoArray))
      risposta = await inviaTCPDitron(ip, porta, comandoArray)
    } else {
      console.log('Ditron comando:', JSON.stringify(comando))
      risposta = await inviaTCP(ip, porta, comando, marca)
    }

    return res.json({ ok: true, risposta, comando: comandoArray || comando })

  } catch (err) {
    console.error('Errore Ditron:', err.message)
    let msg = err.message
    if (err.message.includes('ECONNREFUSED')) msg = 'Cassa non raggiungibile'
    else if (err.message.includes('ETIMEDOUT') || err.message.includes('Timeout')) msg = 'Timeout — la cassa non risponde'
    return res.status(200).json({ ok: false, error: msg })
  }
}