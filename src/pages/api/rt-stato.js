// Lettura dello stato di un registratore dal computer in cui gira il
// programma: TCP diretto. Per le casse dei clienti, che stanno in un'altra
// rete, la pagina usa invece il passaggio da Supabase.
// Protetta dallo stesso cookie dell'area tecnica.
import net from 'net'
import { COOKIE_TECH, tokenValido } from '@/lib/techSession'
import { COMANDI, MARCHE, interpreta } from '@/lib/rt-letture'

// ─── E.D.It: nessun terminatore, si chiude dopo un attimo di silenzio ──────
function inviaEDIT(ip, porta, comando) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let risposta = ''
    let chiuso = false
    let timer = null
    const fine = () => {
      if (chiuso) return
      chiuso = true
      if (timer) clearTimeout(timer)
      client.destroy()
      resolve(risposta)
    }
    const programma = (ms) => { if (timer) clearTimeout(timer); timer = setTimeout(fine, ms) }
    client.setTimeout(8000)
    client.connect(parseInt(porta) || 8000, ip, () => { client.write(comando); programma(2500) })
    client.on('data', d => { risposta += d.toString(); programma(300) })
    client.on('close', fine)
    client.on('timeout', () => { chiuso = true; client.destroy(); reject(new Error('La cassa non risponde (timeout)')) })
    client.on('error', err => {
      if (chiuso) return
      chiuso = true
      client.destroy()
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') resolve(risposta)
      else reject(new Error('Cassa non raggiungibile (' + err.code + ')'))
    })
  })
}

// ─── 3i e Ditron: terminatore, e la risposta finisce quando la cassa chiude ─
function inviaTCP(ip, porta, comando, terminatore, attesa) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let risposta = ''
    let chiuso = false
    const fine = () => { if (chiuso) return; chiuso = true; client.destroy(); resolve(risposta) }
    client.setTimeout(attesa || 5000)
    client.connect(parseInt(porta), ip, () => client.write(comando + terminatore))
    client.on('data', d => { risposta += d.toString() })
    client.on('end', fine)
    client.on('close', fine)
    client.on('timeout', fine)
    client.on('error', err => {
      if (chiuso) return
      chiuso = true
      client.destroy()
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') resolve(risposta)
      else reject(new Error('Cassa non raggiungibile (' + err.code + ')'))
    })
    setTimeout(() => { if (risposta) fine() }, 2000)
  })
}

// ─── RCH: HTTP POST, un comando per richiesta ──────────────────────────────
async function inviaRCH(ip, porta, comando) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<Service>\n  <cmd>' + esc(comando) + '</cmd>\n</Service>'
  const res = await fetch('http://' + ip + ':' + (porta || 80) + '/service.cgi', {
    method: 'POST',
    headers: { 'Content-Type': 'application/xml' },
    body: xml,
    signal: AbortSignal.timeout(10000),
  })
  return await res.text()
}

async function manda(marca, ip, porta, comando) {
  if (marca === 'edit') return inviaEDIT(ip, porta, comando)
  if (marca === '3i') return inviaTCP(ip, porta || 1723, comando, '\r', 5000)
  if (marca === 'ditron') return inviaTCP(ip, porta || 1471, comando, '\r\n', 8000)
  if (marca === 'rch') return inviaRCH(ip, porta, comando)
  throw new Error('Marca non gestita: ' + marca)
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Metodo non consentito' })
  if (!tokenValido(req.cookies?.[COOKIE_TECH])) return res.status(401).json({ error: 'Non autorizzato' })

  const { ip, porta, marca = 'edit' } = req.body || {}
  if (!ip) return res.status(400).json({ error: 'Indirizzo IP mancante' })
  if (!MARCHE[marca]) return res.status(400).json({ error: 'Marca non gestita da questa pagina: ' + marca })

  const p = porta || MARCHE[marca].porta
  const inizio = Date.now()
  const righe = []
  try {
    for (const cmd of COMANDI[marca]) {
      const grezzo = await manda(marca, ip, p, cmd)
      for (const r of interpreta(marca, cmd, grezzo)) righe.push(r)
    }
  } catch (e) {
    console.log('[rt-stato] ' + marca + ' ' + ip + ':' + p + ' INTERROTTA: ' + e.message)
    return res.status(200).json({ ok: false, error: e.message, righe })
  }

  const durataMs = Date.now() - inizio
  console.log('[rt-stato] ' + marca + ' ' + ip + ':' + p + ' ' + righe.length + ' righe in ' + durataMs + 'ms')
  return res.status(200).json({ ok: true, righe, durataMs })
}
