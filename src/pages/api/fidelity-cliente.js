// Creazione cliente fidelity e rigenerazione della password: entrambe qui, perche'
// l'impronta della password si calcola solo sul server e la password in chiaro
// non viene mai salvata.
import crypto from 'crypto'
import { supabaseAdmin, utenteDaSessione, hashPin, limiteIp } from '@/lib/serverAuth'

// Stessi alfabeti della pagina: niente I, L, O, 0, 1 (si confondono a voce e a mano)
const CHARSET_CODICE = '23456789'
const CHARSET_PASSWORD = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

// Sorteggio senza sbilanciamenti: i byte oltre il limite si scartano, cosi' ogni
// carattere dell'alfabeto ha la stessa probabilita'.
function generaStringa(charset, lunghezza) {
  const n = charset.length
  const limite = Math.floor(256 / n) * n
  let out = ''
  while (out.length < lunghezza) {
    for (const b of crypto.randomBytes(lunghezza * 4)) {
      if (b >= limite) continue
      out += charset[b % n]
      if (out.length === lunghezza) break
    }
  }
  return out
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ errore: 'Metodo non ammesso' })
  if (!limiteIp(req, 60)) return res.status(429).json({ errore: 'Troppe richieste, riprova fra qualche minuto' })

  let operatore
  try {
    operatore = await utenteDaSessione(req)
  } catch (e) {
    return res.status(500).json({ errore: 'Database non raggiungibile' })
  }
  if (!operatore) return res.status(401).json({ errore: 'Sessione assente o scaduta' })

  const db = supabaseAdmin()
  const { azione } = req.body || {}

  try {
    const { data: negozio } = await db
      .from('negozi').select('slug').eq('id', operatore.negozio_id).maybeSingle()
    const indirizzo = negozio && negozio.slug
      ? negozio.slug + '.fidelity.digitalcase.it/card'
      : 'fidelity.digitalcase.it'

    if (azione === 'crea') {
      const { nome, cognome, data_nascita } = req.body || {}
      if (typeof nome !== 'string' || typeof cognome !== 'string' || !nome.trim() || !cognome.trim()) {
        return res.status(400).json({ errore: 'Inserisci nome e cognome' })
      }

      // Codice libero, controllato sul database
      let codice = null
      for (let i = 0; i < 20; i++) {
        const candidato = generaStringa(CHARSET_CODICE, 4)
        const { data: gia } = await db
          .from('fidelity_clienti')
          .select('id')
          .eq('negozio_id', operatore.negozio_id)
          .eq('codice_cliente', candidato)
          .maybeSingle()
        if (!gia) { codice = candidato; break }
      }
      if (!codice) return res.status(500).json({ errore: 'Non riesco a trovare un codice libero' })

      const password = generaStringa(CHARSET_PASSWORD, 6)
      const password_hash = await hashPin(password)

      const { data, error } = await db
        .from('fidelity_clienti')
        .insert({
          negozio_id: operatore.negozio_id,
          codice_cliente: codice,
          nome: nome.trim(),
          cognome: cognome.trim(),
          data_nascita: data_nascita || null,
          password_hash,
        })
        .select('id, codice_cliente, nome, cognome, punti, attivo, qr_token')
        .single()

      if (error) return res.status(500).json({ errore: 'Non salvato: ' + error.message })
      return res.status(200).json({ cliente: data, password, indirizzo })
    }

    if (azione === 'rigenera') {
      const { clienteId } = req.body || {}
      if (typeof clienteId !== 'string' || !clienteId) {
        return res.status(400).json({ errore: 'Cliente mancante' })
      }

      // Il filtro sul negozio impedisce di toccare i clienti di un altro negozio
      const { data: cliente } = await db
        .from('fidelity_clienti')
        .select('id, codice_cliente, nome, cognome')
        .eq('id', clienteId)
        .eq('negozio_id', operatore.negozio_id)
        .maybeSingle()
      if (!cliente) return res.status(404).json({ errore: 'Cliente non trovato' })

      const password = generaStringa(CHARSET_PASSWORD, 6)
      const password_hash = await hashPin(password)

      // password: null cancella anche la vecchia copia in chiaro, se c'era
      const { error } = await db
        .from('fidelity_clienti')
        .update({ password_hash, password: null })
        .eq('id', cliente.id)
        .eq('negozio_id', operatore.negozio_id)

      if (error) return res.status(500).json({ errore: 'Non aggiornata: ' + error.message })
      return res.status(200).json({ cliente, password, indirizzo })
    }

    return res.status(400).json({ errore: 'Azione non riconosciuta' })
  } catch (e) {
    console.error('api/fidelity-cliente:', e.message)
    return res.status(500).json({ errore: 'Errore interno' })
  }
}
