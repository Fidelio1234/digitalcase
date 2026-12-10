// Apre una sessione Supabase per il negozio di chi ha gia' un cookie valido.
// Serve perche' il cassiere digita il PIN una volta per turno: nelle ore
// successive la pagina si riapre da cookie, e senza questa route il
// dispositivo tornerebbe a parlare al database senza dire chi e'.
// Il browser la chiama SOLO quando non ha gia' una sessione in corso.
import { utenteDaSessione, sessioneNegozio, supabaseAdmin } from '@/lib/serverAuth'

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  try {
    const u = await utenteDaSessione(req)
    if (!u) return res.status(401).json({ ok: false })

    const { data: negozio } = await supabaseAdmin()
      .from('negozi').select('slug').eq('id', u.negozio_id).maybeSingle()

    if (!negozio?.slug) return res.status(200).json({ ok: true, sessione: null })

    const sessione = await sessioneNegozio(u.negozio_id, negozio.slug)
    return res.status(200).json({ ok: true, sessione })
  } catch (e) {
    console.error('api/sessione-negozio:', e.message)
    return res.status(500).json({ ok: false })
  }
}
