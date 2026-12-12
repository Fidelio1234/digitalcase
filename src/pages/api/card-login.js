// Login della tessera Fidelity: la password si verifica QUI, sul server.
// Il browser del cliente non legge mai la tabella fidelity_clienti.
import { supabaseAdmin, verificaPin, creaTokenCard, cookieCard, limiteIp } from '@/lib/serverAuth'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ errore: 'Metodo non ammesso' })
  if (!limiteIp(req, 20)) return res.status(429).json({ errore: 'Troppi tentativi, riprova fra qualche minuto' })

  const { slug, codice, password } = req.body || {}
  if (typeof slug !== 'string' || typeof codice !== 'string' || typeof password !== 'string' ||
      !slug.trim() || !codice.trim() || !password.trim()) {
    return res.status(400).json({ errore: 'Inserisci codice e password' })
  }

  try {
    const db = supabaseAdmin()

    const { data: negozio } = await db
      .from('negozi').select('id').eq('slug', slug.trim()).maybeSingle()
    if (!negozio) return res.status(401).json({ errore: 'Codice o password non corretti' })

    const { data: cliente } = await db
      .from('fidelity_clienti')
      .select('id, nome, punti, qr_token, password_hash, attivo')
      .eq('negozio_id', negozio.id)
      .eq('codice_cliente', codice.trim().toUpperCase())
      .maybeSingle()

    // Stesso messaggio per codice inesistente e password sbagliata: non si dice
    // a un estraneo quali codici cliente esistono.
    const ok = !!cliente && cliente.attivo === true && !!cliente.password_hash &&
      await verificaPin(password.trim(), cliente.password_hash)
    if (!ok) return res.status(401).json({ errore: 'Codice o password non corretti' })

    res.setHeader('Set-Cookie', cookieCard(creaTokenCard({ cid: cliente.id, nid: negozio.id })))
    return res.status(200).json({
      ok: true,
      cliente: {
        id: cliente.id,
        nome: cliente.nome,
        punti: cliente.punti,
        qr_token: cliente.qr_token,
      },
    })
  } catch (e) {
    console.error('api/card-login:', e.message)
    return res.status(500).json({ errore: 'Errore interno' })
  }
}
