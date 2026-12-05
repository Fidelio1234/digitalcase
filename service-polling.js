/**
 * DigitalCase — Service Polling Comande
 * Controlla Supabase ogni 5 secondi per nuove comande da stampare
 */
const https = require('https')

// ── CONFIGURAZIONE ──────────────────────────────────────────────────────────
// Leggi da .env.local se presente
const fs = require('fs')
// Evita il doppio avvio: una sola copia per PC (altrimenti le comande escono doppie)
require('net').createServer().listen(3003, '127.0.0.1').on('error', () => {
  console.log('Polling già attivo su questo PC: esco.')
  process.exit(0)
})
let env = {}
try {
  fs.readFileSync('.env.local', 'utf8').split('\n').forEach(line => {
    const [k, v] = line.split('=')
    if (k && v) env[k.trim()] = v.trim()
  })
} catch(e) {}

const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL
const SUPABASE_KEY = env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const NEGOZIO_ID = env.NEXT_PUBLIC_NEGOZIO_ID
const STAMPANTE_SERVICE = 'http://127.0.0.1:3002'
// Ogni quanto si chiede a Supabase se c'e' una comanda da stampare.
// A 2 secondi erano 43.200 interrogazioni al giorno per ogni installazione,
// il 66% del traffico dell'intero progetto (controllo dell'1/12/2026).
// A 5 secondi sono 17.280. In cucina la differenza non si vede: nel caso
// peggiore la comanda esce 3 secondi dopo, e la cassa aspetta comunque 14
// secondi prima di dichiarare la stampa fallita.
// Regolabile da .env.local con POLL_INTERVAL (millisecondi), mai sotto 2000.
const POLL_INTERVAL = Math.max(2000, parseInt(env.POLL_INTERVAL, 10) || 5000)

// Per quanto tempo si insiste su una comanda che non si riesce a stampare.
// Due minuti sono il tempo di rimettere la carta o riaccendere la stampante.
// Oltre, insistere non serve: la cassa ha gia' avvisato chi ha mandato la
// comanda, e una comanda che uscisse mezz'ora dopo confonderebbe la cucina,
// che nel frattempo si e' organizzata altrimenti. Si conta il TEMPO e non i
// tentativi, cosi' il comportamento non cambia se si cambia POLL_INTERVAL.
const ABBANDONA_DOPO = Math.max(30000, parseInt(env.ABBANDONA_DOPO, 10) || 120000)

// Da quando ogni comanda sta fallendo. La chiave e' l'id della comanda,
// cosi' una comanda nuova riparte da zero anche sullo stesso tavolo.
const fallisceDa = new Map()
// Oltre questo tempo una richiesta non e' lenta: e' morta (connessione aperta su un
// router impallato). Meglio fallire e ritentare al giro dopo che restare appesi.
const TIMEOUT_RETE = 15000
// Rete di sicurezza: se un ciclo non finisce entro questo tempo lo si considera
// perso e si riparte, qualunque sia il punto in cui si e' bloccato.
const CICLO_PERSO = 90000

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('❌ Variabili .env.local mancanti!')
  process.exit(1)
}

// ── HELPER HTTP ──────────────────────────────────────────────────────────────
function httpGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const opts = new URL(url)
    const req = https.request({
      hostname: opts.hostname,
      path: opts.pathname + opts.search,
      method: 'GET',
      headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}`, ...headers }
    }, res => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => {
        try { resolve(JSON.parse(data)) } catch (e) { reject(new Error('Risposta Supabase non valida (GET): ' + data.slice(0, 200))) }
      })
    })
    req.on('error', reject)
    // Senza questo, un router impallato lascia la richiesta appesa per sempre
    req.setTimeout(TIMEOUT_RETE, () => req.destroy(new Error('Supabase non risponde entro ' + (TIMEOUT_RETE/1000) + 's (GET)')))
    req.end()
  })
}

function httpPatch(url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const opts = new URL(url)
    const data = JSON.stringify(body)
    const req = https.request({
      hostname: opts.hostname,
      path: opts.pathname + opts.search,
      method: 'PATCH',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...headers
      }
    }, res => {
      let d = ''
      res.on('data', c => d += c)
      res.on('end', () => resolve(d))
    })
    req.on('error', reject)
    req.setTimeout(TIMEOUT_RETE, () => req.destroy(new Error('Supabase non risponde entro ' + (TIMEOUT_RETE/1000) + 's (PATCH)')))
    req.write(data)
    req.end()
  })
}

// httpPost ora controlla anche l'esito applicativo ({ ok: false }) oltre a quello di rete,
// perché service.js risponde sempre con HTTP 200 anche quando la stampa fallisce.
function httpPost(url, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = require('http').request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    }, res => {
      let d = ''
      res.on('data', c => d += c)
      res.on('end', () => {
        let parsed
        try { parsed = JSON.parse(d) } catch (e) {
          reject(new Error('Risposta service.js non valida: ' + d.slice(0, 200)))
          return
        }
        if (parsed.ok === false) {
          reject(new Error(parsed.error || 'Errore stampa sconosciuto'))
          return
        }
        resolve(parsed)
      })
    })
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

// ── LEGGI STAMPANTI DA SUPABASE ──────────────────────────────────────────────
async function getStampanti() {
  const data = await httpGet(
    `${SUPABASE_URL}/rest/v1/impostazioni_negozio?negozio_id=eq.${NEGOZIO_ID}&select=stampanti`
  )
  return data?.[0]?.stampanti || []
}

// ── LEGGI REPARTI ────────────────────────────────────────────────────────────
async function getReparti() {
  const data = await httpGet(
    `${SUPABASE_URL}/rest/v1/reparti?negozio_id=eq.${NEGOZIO_ID}&select=id,nome,uscita`
  )
  return data || []
}

// ── STAMPA DI UN SINGOLO TAVOLO SU TUTTE LE STAMPANTI ATTIVE ─────────────────
// Ritorna true se TUTTE le stampe sono andate a buon fine, false altrimenti.
// In caso di fallimento parziale, il comanda_pending NON viene cancellato:
// verrà ritentato al prossimo ciclo di polling.
async function stampaTavolo(tavolo, pending, attive, reparti) {
  const { righe, tipo = 'comanda' } = pending
  console.log(`📋 Nuova comanda: Tavolo ${tavolo.numero} - ${righe?.length} prodotti - tipo: ${tipo}`)

  for (const stampante of attive) {
    // Filtra righe per reparti
    // Coperto sempre incluso + filtra per reparti
    const copertoRiga = righe.find(r => r.id === 'coperto')


    const gruppiValidi = (stampante.gruppi || []).filter(g => reparti.some(rep => rep.id === g))
    if (stampante.gruppi?.length > 0 && gruppiValidi.length === 0) {
      console.log(`⚠️ Stampante ${stampante.nome || stampante.ip}: i reparti configurati non esistono più, stampo tutto`)
    }
    let righeFiltrate = gruppiValidi.length > 0
      ? righe.filter(r => r.id !== 'coperto' && gruppiValidi.includes(r.repartoId))
      : righe.filter(r => r.id !== 'coperto')

    if (copertoRiga) righeFiltrate = [copertoRiga, ...righeFiltrate]

    if (!righeFiltrate.length) {
      console.log(`⚠️ Nessuna riga da stampare per ${stampante.nome || stampante.ip} (gruppi: ${JSON.stringify(stampante.gruppi)})`)
      continue
    }

    if (tipo === 'preconto') {
      await httpPost(STAMPANTE_SERVICE, {
        ip: stampante.ip, porta: stampante.porta || 9100,
        tavolo: tavolo.numero, righe: righeFiltrate, tipo: 'preconto'
      })
      continue
    }

    // Raggruppa per uscita
    const usciteMap = {}
    for (const riga of righeFiltrate) {
      const reparto = reparti.find(r => r.id === riga.repartoId)
      const uscita = reparto?.uscita || 1
      if (!usciteMap[uscita]) usciteMap[uscita] = []
      usciteMap[uscita].push(riga)
    }

    const usciteOrdinate = Object.keys(usciteMap).sort((a, b) => parseInt(a) - parseInt(b))
    for (const uscita of usciteOrdinate) {
      await httpPost(STAMPANTE_SERVICE, {
        ip: stampante.ip, porta: stampante.porta || 9100,
        tavolo: tavolo.numero, righe: usciteMap[uscita],
        tipo: 'comanda', uscita: parseInt(uscita),
        totaleUscite: usciteOrdinate.length
      })
      if (usciteOrdinate.indexOf(uscita) < usciteOrdinate.length - 1) {
        await new Promise(r => setTimeout(r, 800))
      }
    }
  }
}

// ── POLLING ──────────────────────────────────────────────────────────────────
let pollingDalle = 0  // quando e' partito il ciclo in corso, per accorgersi se si blocca
let isPolling = false // evita cicli sovrapposti: senza cancellazione anticipata,
                       // due poll() in parallelo potrebbero stampare la stessa comanda due volte

async function poll() {
  if (isPolling) {
    // Un ciclo che dura piu' di CICLO_PERSO non sta lavorando: e' bloccato.
    // Senza questa uscita il servizio resterebbe muto fino al riavvio a mano.
    if (Date.now() - pollingDalle < CICLO_PERSO) return
    console.error(`⚠ Ciclo bloccato da oltre ${CICLO_PERSO/1000}s: riparto comunque`)
  }
  isPolling = true
  pollingDalle = Date.now()

  try {
    // Cerca tavoli con comanda_pending
    const tavoli = await httpGet(
      `${SUPABASE_URL}/rest/v1/tavoli?negozio_id=eq.${NEGOZIO_ID}&comanda_pending=not.is.null&select=numero,comanda_pending`
    )

    if (!tavoli?.length) return

    const stampanti = await getStampanti()
    const reparti = await getReparti()
    const attive = stampanti.filter(s => s.attiva && s.ip)

    if (!attive.length) {
      console.log('⚠️  Nessuna stampante configurata')
      return
    }

    for (const tavolo of tavoli) {
      const pending = tavolo.comanda_pending
      if (!pending) continue

      try {
        // Stampa PRIMA di cancellare: se fallisce, comanda_pending resta
        // intatto e viene ritentato al prossimo ciclo (niente comande perse).
        await stampaTavolo(tavolo, pending, attive, reparti)

               // Cancella solo la comanda appena stampata: se nel frattempo ne è arrivata
        // una nuova (id diverso), resta in coda e va in stampa al prossimo giro.
        const filtroId = pending.id ? `&comanda_pending->>id=eq.${pending.id}` : ''
        await httpPatch(
          `${SUPABASE_URL}/rest/v1/tavoli?negozio_id=eq.${NEGOZIO_ID}&numero=eq.${tavolo.numero}${filtroId}`,
          { comanda_pending: null }
        )

        fallisceDa.delete(pending.id || `tavolo-${tavolo.numero}`)
        console.log(`✓ Comanda Tavolo ${tavolo.numero} stampata e rimossa`)
      } catch (errTavolo) {
        // Errore isolato: non blocca gli altri tavoli in questo ciclo.
        const chiave = pending.id || `tavolo-${tavolo.numero}`
        const da = fallisceDa.get(chiave) || Date.now()
        fallisceDa.set(chiave, da)
        const insisteDa = Date.now() - da
        const motivo = `${errTavolo.message || '(nessun messaggio)'} | ${errTavolo.name} ${errTavolo.code || ''}`

        if (insisteDa >= ABBANDONA_DOPO) {
          // Si rinuncia: la comanda esce dalla coda, altrimenti il servizio
          // resterebbe a ritentarla finche' qualcuno non se ne accorge.
          console.error(`✗✗ Comanda Tavolo ${tavolo.numero} ABBANDONATA dopo ${Math.round(insisteDa/1000)}s di tentativi falliti.`)
          console.error(`   Ultimo errore: ${motivo}`)
          console.error(`   La stampante non risponde: controllare che sia accesa, collegata e con la carta.`)
          try {
            const filtroAbb = pending.id ? `&comanda_pending->>id=eq.${pending.id}` : ''
            await httpPatch(
              `${SUPABASE_URL}/rest/v1/tavoli?negozio_id=eq.${NEGOZIO_ID}&numero=eq.${tavolo.numero}${filtroAbb}`,
              { comanda_pending: null }
            )
            fallisceDa.delete(chiave)
          } catch (errPulizia) {
            // Se nemmeno la pulizia riesce, si riproverà al giro dopo: meglio
            // ritentare ancora un po' che lasciare la coda in uno stato incerto.
            console.error(`   (non sono riuscito a toglierla dalla coda: ${errPulizia.message})`)
          }
        } else {
          // comanda_pending NON viene toccato → ritentativo automatico al prossimo poll.
          const restano = Math.round((ABBANDONA_DOPO - insisteDa) / 1000)
          console.error(`✗ Stampa Tavolo ${tavolo.numero} fallita, riprovo ancora per ${restano}s: ${motivo}`)
          if (errTavolo.errors) errTavolo.errors.forEach(e => console.error('   ↳', e.code, e.message))
        }
      }
    }
  } catch(e) {
    console.error('Errore polling:', e.message)
  } finally {
    isPolling = false
  }
}

console.log(`🔄 Polling attivo ogni ${POLL_INTERVAL/1000} secondi...`)
setInterval(poll, POLL_INTERVAL)
poll() // Prima esecuzione immediata