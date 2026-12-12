// Dati aggiornati della tessera: li ottiene solo chi presenta il cookie firmato.
import { supabaseAdmin, leggiSessioneCard } from '@/lib/serverAuth'

export default async function handler(req, res) {
  const s = leggiSessioneCard(req)
  if (!s) return res.status(401).json({ errore: 'Sessione assente o scaduta' })

  try {
    const { data: cliente, error } = await supabaseAdmin()
      .from('fidelity_clienti')
      .select('id, nome, punti, qr_token, attivo')
      .eq('id', s.cid)
      .eq('negozio_id', s.nid)
      .maybeSingle()

    if (error) throw new Error(error.message)
    if (!cliente || cliente.attivo !== true) return res.status(401).json({ errore: 'Tessera non valida' })

    return res.status(200).json({
      cliente: {
        id: cliente.id,
        nome: cliente.nome,
        punti: cliente.punti,
        qr_token: cliente.qr_token,
      },
    })
  } catch (e) {
    console.error('api/card-dati:', e.message)
    return res.status(500).json({ errore: 'Errore interno' })
  }
}
