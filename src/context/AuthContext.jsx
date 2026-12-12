import { createContext, useContext, useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'

const AuthContext = createContext(null)

export function AuthProvider({ children, negozioSlug }) {
  const slug = negozioSlug || 'dmi'
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const [utenti, setUtenti] = useState([])

  useEffect(() => {
    let salvato = null
    try {
      salvato = sessionStorage.getItem('sd_user')
      if (salvato) setUser(JSON.parse(salvato))
    } catch {}
    caricaUtenti()
    if (salvato) verificaSessione()
  }, [slug])

  // Se il server non riconosce più la sessione (scaduta o utente disabilitato) si esce.
  // Un errore di rete NON disconnette: la cassa deve continuare a funzionare.
  async function verificaSessione() {
    try {
      const res = await fetch('/api/sessione', { credentials: 'same-origin' })
      if (res.status === 401) {
        setUser(null)
        try { sessionStorage.removeItem('sd_user') } catch {}
      } else if (res.ok) {
        // Il PIN si digita una volta per turno: nelle ore successive si rientra
        // da cookie e la sessione del negozio non verrebbe mai aperta. Si chiede
        // solo quando manca davvero, non a ogni caricamento della pagina.
        try {
          const { data } = await supabase.auth.getSession()
          if (!data?.session) {
            const r = await fetch('/api/sessione-negozio', { credentials: 'same-origin' })
            const d = await r.json().catch(() => ({}))
            if (d?.sessione?.access_token) await supabase.auth.setSession(d.sessione)
          }
        } catch (e) { console.warn('Sessione del negozio non ripristinata:', e?.message || e) }
      }
    } catch {}
  }

  async function caricaUtenti() {
    setLoading(true)
    try {
      const res = await fetch(`/api/utenti?slug=${encodeURIComponent(slug)}`)
      const data = await res.json()
      if (Array.isArray(data)) setUtenti(data)
    } catch (e) {
      console.error('Errore caricamento utenti:', e)
    } finally {
      setLoading(false)
    }
  }

  // Il PIN viene verificato dal server: nel browser non arriva mai nessun PIN.
  async function login(userId, pinInput) {
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, userId, pin: pinInput }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.ok) return { ok: false, reason: data.reason || 'PIN errato' }
      setUser(data.user)
      sessionStorage.setItem('sd_user', JSON.stringify(data.user))

      // Da qui in poi ogni richiesta al database porta con se' quale negozio
      // sta chiedendo. Se non riesce non si blocca niente: le policy di oggi
      // sono aperte e la cassa continua a lavorare esattamente come prima.
      if (data.sessione?.access_token) {
        try { await supabase.auth.setSession(data.sessione) }
        catch (e) { console.warn('Sessione Supabase non impostata:', e?.message || e) }
      }

      return { ok: true }
    } catch {
      return { ok: false, reason: 'Errore di rete' }
    }
  }

  function logout() {
    setUser(null)
    try { sessionStorage.removeItem('sd_user') } catch {}
    // Chiude anche la sessione del negozio, altrimenti resterebbe valida
    // su questo dispositivo dopo l'uscita del cassiere.
    supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {})
  }

  function can(permission) {
    if (!user) return false
    if (user.role === 'owner') return true
    if (permission === 'cassa') return true
    return false
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, can, utenti, loadUtenti: caricaUtenti }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth deve essere dentro <AuthProvider>')
  return ctx
}
