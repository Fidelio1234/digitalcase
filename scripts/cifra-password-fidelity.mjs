import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { promisify } from 'util'
import { createClient } from '@supabase/supabase-js'

const scrypt = promisify(crypto.scrypt)

// Legge .env.local dalla cartella da cui parte lo script
const envPath = path.join(process.cwd(), '.env.local')
if (!fs.existsSync(envPath)) {
  console.error('ERRORE: .env.local non trovato in', process.cwd())
  process.exit(1)
}
const env = {}
for (const riga of fs.readFileSync(envPath, 'utf8').split('\n')) {
  const m = riga.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
}

const URL = env.NEXT_PUBLIC_SUPABASE_URL
const KEY = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
if (!URL) { console.error('ERRORE: manca NEXT_PUBLIC_SUPABASE_URL nel .env.local'); process.exit(1) }
if (!KEY) { console.error('ERRORE: manca SUPABASE_SECRET_KEY nel .env.local'); process.exit(1) }

const db = createClient(URL, KEY, { auth: { persistSession: false } })

// Stessa forma usata per i PIN degli operatori: s1$salt$impronta
async function impronta(testo) {
  const salt = crypto.randomBytes(16)
  const key = await scrypt(testo, salt, 64)
  return `s1$${salt.toString('hex')}$${key.toString('hex')}`
}

const { data: clienti, error } = await db
  .from('fidelity_clienti')
  .select('id, codice_cliente, password, password_hash')

if (error) {
  console.error('ERRORE in lettura:', error.message)
  if (/password_hash/.test(error.message || '')) {
    console.error('La colonna password_hash non esiste ancora: lancia prima la alter table.')
  }
  process.exit(1)
}

console.log('Clienti fidelity trovati:', clienti.length)
console.log('')

let cifrate = 0, gia = 0, vuote = 0, errori = 0

for (const c of clienti) {
  const etichetta = c.codice_cliente || c.id
  if (c.password_hash) { console.log('  gia cifrata:', etichetta); gia++; continue }
  if (!c.password) { console.log('  SENZA password:', etichetta); vuote++; continue }
  const h = await impronta(String(c.password))
  const { error: e2 } = await db
    .from('fidelity_clienti')
    .update({ password_hash: h })
    .eq('id', c.id)
  if (e2) { console.error('  ERRORE su', etichetta + ':', e2.message); errori++; continue }
  console.log('  cifrata:', etichetta)
  cifrate++
}

console.log('')
console.log('Cifrate ora:', cifrate, '| gia fatte:', gia, '| senza password:', vuote, '| errori:', errori)
if (errori > 0) process.exit(1)
