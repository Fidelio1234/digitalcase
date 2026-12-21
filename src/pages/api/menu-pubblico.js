// Menù pubblico del negozio. Nessun login: la pagina /menu chiede qui, e qui
// si legge lato server con la chiave segreta. Esce solo quello che serve a un
// menù (categorie, nomi, prezzi, aggiunte): nessun altro dato del negozio.
import { supabaseAdmin, negozioDaSlug } from '@/lib/serverAuth'

export default async function handler(req, res) {
  const slug = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : ''
  const negozio = await negozioDaSlug(slug)
  if (!negozio) return res.status(404).json({ errore: 'Negozio non trovato' })

  try {
    const db = supabaseAdmin()

    const { data: anagrafica } = await db
      .from('negozi')
      .select('ragione_sociale')
      .eq('id', negozio.id)
      .maybeSingle()

    const { data: reparti, error } = await db
      .from('reparti')
      .select('nome, ordine, abilitato, prodotti(nome, prezzo_fisso, ordine, abilitato)')
      .eq('negozio_id', negozio.id)
      .eq('abilitato', true)
      .order('ordine')
    if (error) throw new Error(error.message)

    const { data: impostazioni } = await db
      .from('impostazioni_negozio')
      .select('aggiunte_rapide')
      .eq('negozio_id', negozio.id)
      .maybeSingle()

    // Prezzi in centesimi, come in tutto il resto dell'applicazione.
    // Senza prezzo il prodotto non compare: deciso con Ivan il 21/12/2026.
    const categorie = (reparti || [])
      .map(r => ({
        nome: r.nome,
        prodotti: (r.prodotti || [])
          .filter(p => p.abilitato === true && Number(p.prezzo_fisso) > 0)
          .sort((a, b) => (a.ordine ?? 0) - (b.ordine ?? 0))
          .map(p => ({ nome: p.nome, prezzo: Number(p.prezzo_fisso) })),
      }))
      .filter(c => c.prodotti.length > 0)

    const aggiunte = Array.isArray(impostazioni?.aggiunte_rapide)
      ? impostazioni.aggiunte_rapide
          .filter(a => a && a.nome && Number(a.costo) > 0)
          .map(a => ({ nome: String(a.nome), prezzo: Number(a.costo) }))
      : []

    // Niente cache: il menu' deve cambiare appena il titolare tocca il listino.
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json({
      negozio: anagrafica?.ragione_sociale || '',
      categorie,
      aggiunte,
    })
  } catch (e) {
    console.error('api/menu-pubblico:', e.message)
    return res.status(500).json({ errore: 'Errore interno' })
  }
}
