// Crea (o aggiorna) un utente Supabase per ogni negozio attivo.
// La password non viene conservata da nessuna parte: si ricalcola ogni volta
// da AUTH_SEED e dall'id del negozio, quindi non esiste ne' nel database ne'
// in un file. Rigenerare AUTH_SEED significa dover rilanciare questo script.
import { createClient } from '@supabase/supabase-js'
import crypto from 'node:crypto'
import fs from 'node:fs'

const env = {}
fs.readFileSync('.env.local', 'utf8').split('\n').forEach(riga => {
  const i = riga.indexOf('=')
  if (i > 0) env[riga.slice(0, i).trim()] = riga.slice(i + 1).trim()
})

const URL = env.NEXT_PUBLIC_SUPABASE_URL
const SECRET = env.SUPABASE_SECRET_KEY
const SEED = env.AUTH_SEED

if (!URL || !SECRET || !SEED) {
  console.error('Mancano NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY o AUTH_SEED in .env.local')
  process.exit(1)
}

// Negozi da non toccare (chiusi come attivita').
const ESCLUSI = ['drinkzone']

const admin = createClient(URL, SECRET, { auth: { persistSession: false } })

const passwordPer = id => crypto.createHmac('sha256', SEED).update(id).digest('hex')
const emailPer = slug => slug + '@negozi.digitalcase.it'

const { data: negozi, error } = await admin
  .from('negozi').select('id, slug, attivo').eq('attivo', true).order('slug')

if (error) { console.error('Negozi non letti:', error.message); process.exit(1) }

// Una sola lettura dell'elenco utenti, non una per negozio.
const { data: lista, error: erroreLista } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
if (erroreLista) { console.error('Utenti non letti:', erroreLista.message); process.exit(1) }
const perEmail = new Map((lista?.users || []).map(u => [u.email, u]))

for (const n of negozi) {
  if (ESCLUSI.includes(n.slug)) { console.log('   saltato   ' + n.slug); continue }
  const email = emailPer(n.slug)
  const dati = { negozio_id: n.id, slug: n.slug }
  const esistente = perEmail.get(email)
  if (esistente) {
    const { error: e } = await admin.auth.admin.updateUserById(esistente.id, {
      password: passwordPer(n.id),
      app_metadata: dati,
    })
    console.log((e ? '   ERRORE    ' : '   aggiornato ') + n.slug + (e ? ': ' + e.message : ''))
  } else {
    const { error: e } = await admin.auth.admin.createUser({
      email,
      password: passwordPer(n.id),
      email_confirm: true,
      app_metadata: dati,
    })
    console.log((e ? '   ERRORE    ' : '   creato     ') + n.slug + (e ? ': ' + e.message : ''))
  }
}

console.log('')
console.log('Fatto. Le policy non sono state toccate: per i negozi non cambia nulla.')
