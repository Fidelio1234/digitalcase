import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
// Supabase ritira le chiavi legacy anon e service_role entro la fine del 2026.
// Si usa la publishable quando c'e', altrimenti la vecchia: cosi' il browser e i
// servizi sui PC dei negozi possono passare alla nuova in momenti diversi, senza
// che nessuno resti fermo durante la transizione.
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

export const supabase = createClient(supabaseUrl, supabaseAnonKey)
