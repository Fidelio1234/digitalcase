import { useState, useEffect } from 'react'
import Head from 'next/head'
import { supabase } from '@/lib/supabase'
import { useFidelitySlug } from '@/lib/useFidelitySlug'

export default function CardClienteFidelity() {
  const { slug, pronto } = useFidelitySlug()
  const [negozioId, setNegozioId] = useState(null)
  const [negozioNome, setNegozioNome] = useState('')
  const [cliente, setCliente] = useState(null)
  const [loadingNegozio, setLoadingNegozio] = useState(true)
  const [form, setForm] = useState({ codice: '', password: '' })
  const [errore, setErrore] = useState('')
  const [loadingLogin, setLoadingLogin] = useState(false)
 
  const [puntiMancanti, setPuntiMancanti] = useState(0)

  // 1. Risolvi il negozio dallo slug del sottodominio
  useEffect(() => {
    if (!pronto) return
    if (!slug) { setLoadingNegozio(false); return }
    supabase.from('negozi').select('id, ragione_sociale').eq('slug', slug).single()
      .then(({ data }) => {
        if (data) { setNegozioId(data.id); setNegozioNome(data.ragione_sociale || slug) }
        setLoadingNegozio(false)
      })
  }, [pronto, slug])






  // 2. Se c'è un cookie di tessera valido, è il server a dirci di chi è e quanti punti ha.
  //    Il browser non legge più quella tabella: non ha modo di vedere altri clienti.
  useEffect(() => {
    if (!negozioId) return
    let vivo = true
    fetch('/api/card-dati', { credentials: 'same-origin' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (vivo && d && d.cliente) setCliente(d.cliente) })
      .catch(() => {})
    return () => { vivo = false }
  }, [negozioId])

  // 3. Controlla avviso soglia dopo che cliente e negozio sono caricati
  useEffect(() => {
    if (!cliente || !negozioId) return
    supabase.from('impostazioni_negozio')
      .select('fidelity_soglia_punti, fidelity_avviso_punti')
      .eq('negozio_id', negozioId)
      .single()
      .then(({ data }) => {
        if (!data) return
        const soglia = data.fidelity_soglia_punti || 100
        const avviso = data.fidelity_avviso_punti || 0
        if (avviso <= 0) return
        const mancanti = soglia - cliente.punti
        if (mancanti > 0 && mancanti <= avviso) setPuntiMancanti(mancanti)
        else setPuntiMancanti(0)
      })
  }, [cliente, negozioId])














  async function login() {
    setErrore('')
    if (!form.codice.trim() || !form.password.trim()) { setErrore('Inserisci codice e password'); return }
    setLoadingLogin(true)
    try {
      const r = await fetch('/api/card-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          slug,
          codice: form.codice.trim(),
          password: form.password.trim(),
        }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok || !d || !d.cliente) {
        setErrore((d && d.errore) || 'Codice o password non corretti')
        return
      }
      setCliente(d.cliente)
      setForm({ codice: '', password: '' })
    } catch (e) {
      setErrore('Connessione non riuscita, riprova')
    } finally {
      setLoadingLogin(false)
    }
  }

  async function logout() {
    try {
      await fetch('/api/card-logout', { method: 'POST', credentials: 'same-origin' })
    } catch (e) {}
    setCliente(null)
    setForm({ codice: '', password: '' })
  }

  const pageStyle = {
    minHeight: '100vh', background: 'var(--dc-bg)', color: 'var(--dc-text)',
    fontFamily: "'DM Mono',monospace", display: 'flex', alignItems: 'center',
    justifyContent: 'center', padding: 20
  }
  const inputStyle = {
    background: 'var(--dc-surface)', border: '1px solid var(--dc-border)', borderRadius: 8,
    padding: '12px 14px', color: 'var(--dc-text)', fontSize: '1rem',
    fontFamily: "'DM Mono',monospace", width: '100%', boxSizing: 'border-box',
    textAlign: 'center', letterSpacing: 1
  }

  if (loadingNegozio) return (
    <>
      <Head><link rel="manifest" href="/manifest-card.json" /></Head>
      <div style={pageStyle}>⏳ Caricamento...</div>
    </>
  )

if (!negozioId) return (
    <>
      <Head><link rel="manifest" href="/manifest-card.json" /></Head>
      <div style={pageStyle}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: '2rem', marginBottom: 10 }}>⚠️</div>
          <div>Negozio non trovato</div>
        </div>
      </div>
    </>
  )

  // ── SCHERMATA: DASHBOARD CLIENTE (loggato) ──
  if (cliente) {
    return (
      <>
      <Head><link rel="manifest" href="/manifest-card.json" /></Head>
      <div style={pageStyle}>
        <div style={{ width: '100%', maxWidth: 380, textAlign: 'center' }}>
          <div style={{ fontSize: '0.95rem', color: 'var(--dc-verde)', marginBottom: 4 }}>{negozioNome}</div>
          <div style={{ fontSize: '1.3rem', fontWeight: 700, marginBottom: 24 }}>
            Ciao, {cliente.nome}! 👋
          </div>

          <div style={{ background: 'var(--dc-surface)', borderRadius: 20, padding: 28, border: '1px solid var(--dc-border)' }}>
            <img
              src={`https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${cliente.qr_token}&bgcolor=17-19-24&color=0-229-160`}
              alt="QR Code fidelity"
              style={{ width: 200, height: 200, borderRadius: 12, background: 'white', padding: 8 }}
            />
            <div style={{ marginTop: 20, fontSize: '0.75rem', color:'var(--dc-forte)', letterSpacing: 1 }}>
              I TUOI PUNTI
            </div>
            <div style={{ fontSize: '2.4rem', fontWeight: 700, color: 'var(--dc-verde)', marginTop: 4 }}>
              {cliente.punti}
            </div>
          </div>

          <div style={{ fontSize: '0.78rem', color:'var(--dc-forte)', marginTop: 20, lineHeight: 1.5 }}>
            Mostra questo QR alla cassa ad ogni acquisto per accumulare punti.
          </div>





          {puntiMancanti > 0 && (
            <div style={{ marginTop: 20, background: 'rgba(var(--dc-ambra-rgb), 0.13)', border: '2px solid var(--dc-ambra)', borderRadius: 14, padding: '18px 16px', textAlign: 'center' }}>
              <div style={{ fontSize: '1.6rem', marginBottom: 6 }}>🎯</div>
              <div style={{ fontWeight: 700, color: 'var(--dc-ambra)', fontSize: '0.95rem', marginBottom: 6 }}>Ci sei quasi!</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--dc-text)', lineHeight: 1.6 }}>
                Ti mancano solo <strong style={{ color: 'var(--dc-ambra)' }}>{puntiMancanti} {puntiMancanti === 1 ? 'punto' : 'punti'}</strong><br/>per ottenere il tuo omaggio 🎁
              </div>
            </div>
          )}

          <button onClick={logout} style={{
            marginTop: 24, padding: '10px 20px', borderRadius: 10, border: '1px solid var(--dc-border)',
            background: 'transparent', color: 'var(--dc-rosso-vivo)', cursor: 'pointer', fontSize: '0.8rem'
          }}>
            Esci
          </button>




        </div>
      </div>
      </>
    )
  }

  // ── SCHERMATA: LOGIN ──
  return (
    <>
    <Head><link rel="manifest" href="/manifest-card.json" /></Head>
    <div style={pageStyle}>
      <div style={{ width: '100%', maxWidth: 340 }}>
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <div style={{ fontSize: '0.8rem', color: 'var(--dc-muted)', marginBottom: 4 }}>{negozioNome}</div>
          <div style={{ fontSize: '1.4rem', fontWeight: 700 }}>💳 Fidelity</div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={{ fontSize: '0.72rem', color: 'var(--dc-verde)', letterSpacing: 1, display: 'block', marginBottom: 6 }}>CODICE CLIENTE</label>
          <input
            type="text" autoFocus value={form.codice}
            onChange={e => setForm(f => ({ ...f, codice: e.target.value }))}
            onKeyDown={e => e.key === 'Enter' && login()}
            style={inputStyle} placeholder="es. 4821"
          />
        </div>
        <div style={{ marginBottom: 20 }}>
          <label style={{ fontSize: '0.72rem', color: 'var(--dc-verde)', letterSpacing: 1, display: 'block', marginBottom: 6 }}>PASSWORD</label>
          <input
            type="text" value={form.password}
            onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
            onKeyDown={e => e.key === 'Enter' && login()}
            style={inputStyle}
          />
        </div>

        {errore && <div style={{ color: 'var(--dc-rosso)', fontSize: '0.8rem', marginBottom: 14, textAlign: 'center' }}>{errore}</div>}

        <button onClick={login} disabled={loadingLogin} style={{
          width: '100%', padding: '12px', borderRadius: 10, border: 'none', cursor: 'pointer',
          background: 'var(--dc-verde)', color: 'var(--dc-bg)', fontWeight: 700, fontSize: '0.9rem'
        }}>
          {loadingLogin ? '...' : 'Accedi'}
        </button>

        <div style={{ fontSize: '0.72rem', color: 'var(--dc-muted)', textAlign: 'center', marginTop: 16 }}>
          Codice e password ti sono stati dati dal negozio.
        </div>
      </div>
    </div>
    </>
  )
}