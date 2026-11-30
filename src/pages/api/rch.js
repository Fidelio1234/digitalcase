export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Metodo non consentito' })

  const { ip, porta = 80, comandi } = req.body

  if (!ip) return res.status(400).json({ error: 'IP cassa mancante' })
  if (!comandi?.length) return res.status(400).json({ error: 'Nessun comando' })

  // I comandi di interrogazione contengono "<<": senza escape l'XML e' rotto
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<Service>\n${comandi.map(c => `  <cmd>${esc(c)}</cmd>`).join('\n')}\n</Service>`

  try {
    const response = await fetch(`http://${ip}:${porta}/service.cgi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml', 'Content-Length': Buffer.byteLength(xml) },
      body: xml,
      signal: AbortSignal.timeout(10000)
    })

    const testo = await response.text()

    // Parsa risposta XML
    const errorCode = testo.match(/<errorCode>(\d+)<\/errorCode>/)?.[1] || '0'
    const busy = testo.match(/<busy>(\d+)<\/busy>/)?.[1] || '0'
    const lastCmd = testo.match(/<lastCmd>(\d+)<\/lastCmd>/)?.[1] || '0'

    const campo = t => testo.match(new RegExp('<' + t + '>(\\d+)</' + t + '>'))?.[1] || '0'
    if (!/<errorCode>/.test(testo)) return res.json({ ok: false, error: 'Risposta non valida dalla cassa RCH' })
    // Fine carta: la cassa completa la stampa da sola quando si rimette la carta (manuale RCH, par. 4.3)
    if (campo('paperEnd') === '1') return res.json({ ok: false, codice: 'carta_finita', error: 'Carta finita: inserire la carta. La cassa completa la stampa da sola, NON ripetere lo scontrino' })
    if (campo('coverOpen') === '1') return res.json({ ok: false, codice: 'coperchio_aperto', error: 'Coperchio della cassa aperto: chiuderlo e controllare lo scontrino' })
    if (busy === '1') return res.json({ ok: false, error: 'Cassa occupata, riprovare' })
    if (errorCode !== '0') return res.json({ ok: false, error: `Errore cassa E${errorCode}`, errorCode })
    if (campo('printerError') !== '0') return res.json({ ok: false, error: 'Errore stampante della cassa' })

    // Risposte alle interrogazioni: <ENQ><nome>?7</nome><valore>12</valore></ENQ>
    const enq = {}
    for (const blocco of testo.matchAll(/<ENQ>([\s\S]*?)<\/ENQ>/g)) {
      const nome = blocco[1].match(/<nome>([\s\S]*?)<\/nome>/)?.[1]?.trim()
      const valore = blocco[1].match(/<valore>([\s\S]*?)<\/valore>/)?.[1]?.trim()
      if (nome) enq[nome] = valore
    }

    return res.json({ ok: true, lastCmd: parseInt(lastCmd), enq })
  } catch (err) {
    console.error('Errore RCH:', err.message)
    return res.status(200).json({ ok: false, error: err.message })
  }
}
