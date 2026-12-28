import { bipFidelity, ascoltaTocchi } from '@/lib/suoni'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/router'
import { supabase } from '@/lib/supabase'
import { useNegozioId } from '@/hooks/useNegozioId'
import { useAuth } from '@/context/AuthContext'
import { getImpostazioniDb } from '@/lib/supabase-db'
import { cercaClienteFidelity, accreditaPunti } from '@/lib/fidelity'
import FidelityScanner from '@/components/FidelityScanner'

// Caratteri leggibili, senza ambiguità (niente 0/O, 1/I/l)
const CHARSET_CODICE = '23456789'
const CHARSET_PASSWORD = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

function generaStringa(charset, lunghezza) {
  let s = ''
  for (let i = 0; i < lunghezza; i++) s += charset[Math.floor(Math.random() * charset.length)]
  return s
}

function getSlug() {
  if (typeof window === 'undefined') return 'dmi'
  const hn = window.location.hostname
  if (hn === 'localhost' || hn === '127.0.0.1') return process.env.NEXT_PUBLIC_NEGOZIO_SLUG || 'dmi'
  return hn.replace('.digitalcase.it', '')
}



export default function FidelityPage() {
  useEffect(() => ascoltaTocchi(bipFidelity), []) // bip su ogni tasto
  const NEGOZIO_ID = useNegozioId()
  const { user } = useAuth()
  const router = useRouter()
  const [clienti, setClienti] = useState([])
  const [loading, setLoading] = useState(true)
  const [modal, setModal] = useState(null) // null | 'add' | { ...clienteAppenaCreato }
  const [form, setForm] = useState({ nome: '', cognome: '', data_nascita: '' })
  const [errore, setErrore] = useState('')
  const [showPwd, setShowPwd] = useState({}) // { [clienteId]: bool }
  const [toast, setToast] = useState('')
  const [ricerca, setRicerca] = useState('')
  const [confirmElimina, setConfirmElimina] = useState(null)
  const [showQrNegozio, setShowQrNegozio] = useState(false)

  // ── Stato scanner / accredito punti ──
  const [impostazioniFidelity, setImpostazioniFidelity] = useState(null)
  const [showScanner, setShowScanner] = useState(false)
  const [clienteScannerizzato, setClienteScannerizzato] = useState(null)
  const [importoInput, setImportoInput] = useState('')
  const [erroreScanner, setErroreScanner] = useState('')
  const [risultatoAccredito, setRisultatoAccredito] = useState(null)
  const [scontrinoInAttesa, setScontrinoInAttesa] = useState(null) 

  useEffect(() => {
    if (!user) { router.replace('/login'); return }
    if (user?.role !== 'owner') { router.replace('/cassa'); return }
    caricaClienti()
    getImpostazioniDb(NEGOZIO_ID).then(setImpostazioniFidelity)

    const pending = sessionStorage.getItem('fidelity_ritorno_scontrino')
    if (pending) {
      try {
        const parsed = JSON.parse(pending)
        setScontrinoInAttesa(parsed)
        setShowScanner(true) // apro subito lo scanner, l'operatore arriva qui apposta per scansionare
      } catch (e) { console.error(e) }
    }
  }, [user])

  async function caricaClienti() {
    setLoading(true)
    const { data } = await supabase
      .from('fidelity_clienti')
      .select('*')
      .eq('negozio_id', NEGOZIO_ID)
      .order('punti', { ascending: false })
    setClienti(data || [])
    setLoading(false)
  }

  function showToast(msg) {
    setToast(msg)
    setTimeout(() => setToast(''), 2500)
  }

  function openAdd() {
    setForm({ nome: '', cognome: '', data_nascita: '' })
    setErrore('')
    setModal('add')
  }

  function closeModal() { setModal(null); setErrore('') }

  async function salvaCliente() {
    if (!form.nome?.trim() || !form.cognome?.trim()) {
      setErrore('Inserisci nome e cognome')
      return
    }

    // Codice e password li genera il server: il codice e' controllato contro il
    // database (non contro la lista gia' caricata nel browser, che puo' essere
    // vecchia) e la password non viene mai salvata in chiaro.
    let d
    try {
      const r = await fetch('/api/fidelity-cliente', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          azione: 'crea',
          nome: form.nome.trim(),
          cognome: form.cognome.trim(),
          data_nascita: form.data_nascita || null,
        }),
      })
      d = await r.json().catch(() => ({}))
      if (!r.ok || !d || !d.cliente) { setErrore((d && d.errore) || 'Errore salvataggio'); return }
    } catch (e) {
      setErrore('Connessione non riuscita, riprova')
      return
    }

    await caricaClienti()
    // La password in chiaro esiste solo in questo istante: il riquadro la mostra
    // una volta sola, poi non e' piu' recuperabile da nessuno.
    setModal({ ...d.cliente, password: d.password, indirizzo: d.indirizzo })
  }

  // Il cliente ha dimenticato la password: non si puo' rileggere, se ne fa una nuova.
  async function rigeneraPassword(cliente) {
    try {
      const r = await fetch('/api/fidelity-cliente', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ azione: 'rigenera', clienteId: cliente.id }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok || !d || !d.password) { showToast((d && d.errore) || 'Password non rigenerata'); return }
      await caricaClienti()
      setModal({ ...cliente, password: d.password, indirizzo: d.indirizzo, rigenerata: true })
    } catch (e) {
      showToast('Connessione non riuscita, riprova')
    }
  }

  async function toggleAttivo(cliente) {
    await supabase.from('fidelity_clienti').update({ attivo: !cliente.attivo }).eq('id', cliente.id)
    setClienti(prev => prev.map(c => c.id === cliente.id ? { ...c, attivo: !c.attivo } : c))
  }

  async function confermaElimina() {
    // Leggiamo l'esito: senza questo controllo la card spariva dalla schermata
    // anche quando il database non la cancellava (policy mancante o vincolo),
    // e ricaricando la pagina tornava al suo posto.
    const { data, error } = await supabase
      .from('fidelity_clienti')
      .delete()
      .eq('id', confirmElimina.id)
      .select('id')
    if (error || !data || data.length === 0) {
      showToast(error ? 'Non eliminato: ' + error.message : 'Non eliminato, riprova')
      setConfirmElimina(null)
      return
    }
    setClienti(prev => prev.filter(c => c.id !== confirmElimina.id))
    showToast('Cliente eliminato')
    setConfirmElimina(null)
  }

  // ── Scanner USB ──
  async function handleScan(token) {
    setErroreScanner('')
    const cliente = await cercaClienteFidelity(NEGOZIO_ID, token)
    if (!cliente) {
      setErroreScanner('QR non riconosciuto o cliente disabilitato')
      return
    }
    setShowScanner(false)

    if (scontrinoInAttesa) {
      // Arrivo da uno scontrino aperto in cassa: l'importo è già noto, niente da chiedere
      const importoEuro = scontrinoInAttesa.totale / 100
      const risultato = await accreditaPunti(cliente, importoEuro, impostazioniFidelity, user?.id || null)
      setRisultatoAccredito(risultato)
      await caricaClienti()
    } else {
      // Scan "libero" dalla pagina fidelity, senza scontrino in corso: chiedo l'importo come prima
      setClienteScannerizzato(cliente)
      setImportoInput('')
    }
  }

  async function confermaAccredito() {
    const importo = parseFloat((importoInput || '').replace(',', '.'))
    if (isNaN(importo) || importo <= 0) { setErroreScanner('Inserisci un importo valido'); return }

    const risultato = await accreditaPunti(clienteScannerizzato, importo, impostazioniFidelity, user?.id || null)
    setRisultatoAccredito(risultato)
    setClienteScannerizzato(null)
    await caricaClienti() // ricarica per aggiornare il saldo punti in lista
  }

  const clientiFiltrati = clienti.filter(c => {
    const q = ricerca.trim().toLowerCase()
    if (!q) return true
    return c.nome.toLowerCase().includes(q) || c.cognome.toLowerCase().includes(q) || c.codice_cliente.includes(q.toUpperCase())
  })

  const inputStyle = {
    background: 'var(--dc-surface)', border: '1px solid var(--dc-border)', borderRadius: 8,
    padding: '10px 12px', color: 'var(--dc-text)', fontSize: '0.9rem',
    fontFamily: "'DM Mono',monospace", width: '100%', boxSizing: 'border-box'
  }

  if (loading) return (
    <div style={{ minHeight: '100vh', background: 'var(--dc-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--dc-verde)', fontFamily: 'monospace' }}>
      ⏳ Caricamento...
    </div>
  )

  return (
    <div style={{ minHeight: '100vh', background: 'var(--dc-bg)', color: 'var(--dc-text)', fontFamily: "'DM Mono',monospace", padding: 24 }}>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
        <button onClick={() => router.replace('/cassa')} style={{ background: 'transparent', border: '1px solid rgba(var(--dc-forte-rgb), 0.267)', borderRadius: 10, color: 'var(--dc-verde)', padding: '8px 16px', cursor: 'pointer', fontSize: '0.85rem' }}>
          ← Cassa
        </button>
        <div>
          <div style={{ fontSize: '1.3rem', fontWeight: 700 }}>💳 Fidelity</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--dc-muted)', marginTop: 2 }}>{clienti.length} clienti registrati</div>
        </div>




        <div style={{ display: 'flex', gap: 10 }}>
          <button onClick={() => setShowQrNegozio(true)} style={{
            padding: '10px 20px', borderRadius: 12, border: '1px solid var(--dc-ambra)', cursor: 'pointer',
            background: 'transparent', color: 'var(--dc-ambra)', fontSize: '0.85rem', fontWeight: 700
          }}>
            📲 QR Registrazione
          </button>
          <button onClick={() => setShowScanner(true)} style={{
            padding: '10px 20px', borderRadius: 12, border: '1px solid var(--dc-verde)', cursor: 'pointer',
            background: 'transparent', color: 'var(--dc-verde)', fontSize: '0.85rem', fontWeight: 700
          }}>
            🔌 Scansiona cliente
          </button>
          <button onClick={openAdd} style={{
            padding: '10px 20px', borderRadius: 12, border: 'none', cursor: 'pointer',
            background: 'var(--dc-verde)', color: 'var(--dc-bg)', fontSize: '0.85rem', fontWeight: 700
          }}>
            + Nuovo cliente
          </button>
        </div>
        </div>






        <input
        type="text" placeholder="Cerca per nome, cognome o codice..."
        value={ricerca} onChange={e => setRicerca(e.target.value)}
        style={{ ...inputStyle, marginBottom: 12, maxWidth: 400 }}
      />

      {/* Configurazione avviso punti */}
      {impostazioniFidelity && (
        <div style={{ maxWidth: 400, marginBottom: 20, background: 'var(--dc-surface)', borderRadius: 12, padding: '12px 16px', border: '1px solid var(--dc-border)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '0.72rem', color: 'var(--dc-verde)', letterSpacing: 1, marginBottom: 4 }}>AVVISA CLIENTE QUANDO MANCANO (PUNTI)</div>
            <input
              type="number" min="0"
              defaultValue={impostazioniFidelity.fidelityAvvisoPunti ?? 0}
              onBlur={async e => {
                const val = parseInt(e.target.value) || 0
                await supabase.from('impostazioni_negozio').update({ fidelity_avviso_punti: val }).eq('negozio_id', NEGOZIO_ID)
                setImpostazioniFidelity(prev => ({ ...prev, fidelityAvvisoPunti: val }))
                showToast('✓ Avviso aggiornato')
              }}
              style={{ ...inputStyle, width: 80 }}
            />
          </div>
          <div style={{ fontSize: '0.72rem', color:'var(--dc-forte)', lineHeight: 1.5 }}>
            Es. 10 = avvisa<br/>quando mancano<br/>10 punti all'omaggio<br/><span style={{ color: 'var(--dc-giallo)' }}>(0 = disabilitato)</span>
          </div>
        </div>
      )}









      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {clientiFiltrati.length === 0 && (
          <div style={{ color: 'var(--dc-muted)', textAlign: 'center', padding: 40 }}>Nessun cliente trovato</div>
        )}
        {clientiFiltrati.map(c => (
          <div key={c.id} style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
            padding: '14px 18px', background: 'var(--dc-surface)', borderRadius: 12,
            border: `1px solid ${c.attivo ? 'var(--dc-border)' : 'rgba(var(--dc-rosso-rgb), 0.27)'}`, opacity: c.attivo ? 1 : 0.6, flexWrap: 'wrap'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <div style={{
                width: 44, height: 44, borderRadius: '50%', background: 'rgba(var(--dc-verde-rgb), 0.13)', border: '1px solid var(--dc-verde)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, color: 'var(--dc-verde)', flexShrink: 0
              }}>
                {c.nome.charAt(0).toUpperCase()}
              </div>
              <div>
                <div style={{ fontWeight: 600 }}>{c.nome} {c.cognome}</div>





                <div style={{ fontSize: '0.80rem', color:'var(--dc-forte)', marginTop: 2, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span>Codice: <strong style={{ color: 'var(--dc-verde)' }}>{c.codice_cliente}</strong></span>
                  <span>·</span>
                  <span
                    onClick={() => rigeneraPassword(c)}
                    title="Genera una password nuova e la mostra una volta sola"
                    style={{ cursor: 'pointer', color: 'var(--dc-verde)' }}
                  >
                    🔑 Nuova password
                  </span>
                  <span>·</span>
                  <span>🎯 {c.punti} punti</span>
                  {impostazioniFidelity?.fidelityAvvisoPunti > 0 &&
                    impostazioniFidelity?.fidelitySogliaPunti > 0 &&
                    (impostazioniFidelity.fidelitySogliaPunti - c.punti) > 0 &&
                    (impostazioniFidelity.fidelitySogliaPunti - c.punti) <= impostazioniFidelity.fidelityAvvisoPunti && (
                    <span style={{ background: 'rgba(var(--dc-ambra-rgb), 0.2)', color: 'var(--dc-ambra)', border: '1px solid rgba(var(--dc-ambra-rgb), 0.53)', borderRadius: 6, padding: '2px 8px', fontSize: '0.7rem', fontWeight: 700 }}>
                      🎯 mancano {impostazioniFidelity.fidelitySogliaPunti - c.punti} punti
                    </span>
                  )}
                </div>




              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button onClick={() => toggleAttivo(c)} style={{
                padding: '6px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 700,
                background: c.attivo ? 'rgba(var(--dc-verde-rgb), 0.15)' : 'rgba(var(--dc-rosso-rgb), 0.15)',
                color: c.attivo ? 'var(--dc-verde)' : 'var(--dc-rosso)'
              }}>
                {c.attivo ? 'ATTIVO' : 'DISABILITATO'}
              </button>
              <button onClick={() => setConfirmElimina(c)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--dc-rosso)', padding: 4, display: 'flex', alignItems: 'center' }}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6"/>
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                  <path d="M10 11v6"/>
                  <path d="M14 11v6"/>
                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
                </svg>
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* MODAL: form nuovo cliente */}
      {modal === 'add' && (
        <div onClick={closeModal} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 100 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--dc-surface)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 400, border: '1px solid var(--dc-border)' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: 18 }}>+ Nuovo cliente fidelity</div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: '0.72rem', color: 'var(--dc-verde)', letterSpacing: 1, display: 'block', marginBottom: 4 }}>NOME</label>
              <input type="text" autoFocus value={form.nome} onChange={e => setForm(f => ({ ...f, nome: e.target.value }))} style={inputStyle} />
            </div>
            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: '0.72rem', color: 'var(--dc-verde)', letterSpacing: 1, display: 'block', marginBottom: 4 }}>COGNOME</label>
              <input type="text" value={form.cognome} onChange={e => setForm(f => ({ ...f, cognome: e.target.value }))} style={inputStyle} />
            </div>
            <div style={{ marginBottom: 18 }}>
              <label style={{ fontSize: '0.72rem', color:'var(--dc-forte)', letterSpacing: 1, display: 'block', marginBottom: 4 }}>INSERISCI LA DATA DI NASCITA</label>
              <input type="date" value={form.data_nascita} onChange={e => setForm(f => ({ ...f, data_nascita: e.target.value }))} style={inputStyle} />
            </div>

            {errore && <div style={{ color: 'var(--dc-rosso)', fontSize: '0.8rem', marginBottom: 14 }}>{errore}</div>}

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={closeModal} style={{ padding: '10px 18px', borderRadius: 10, border: '1px solid var(--dc-border)', background: 'transparent', color: 'var(--dc-text)', cursor: 'pointer' }}>Annulla</button>
              <button onClick={salvaCliente} style={{ padding: '10px 18px', borderRadius: 10, border: 'none', background: 'var(--dc-verde)', color: 'var(--dc-bg)', fontWeight: 700, cursor: 'pointer' }}>Crea card</button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: cliente appena creato, mostro codice+password */}
      {modal && modal !== 'add' && (
        <div onClick={() => setModal(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 100 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--dc-surface)', borderRadius: 16, padding: 28, width: '100%', maxWidth: 380, border: '1px solid var(--dc-verde)', textAlign: 'center' }}>
            <div style={{ fontSize: '2rem', marginBottom: 10 }}>✓</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: 4 }}>{modal.nome} {modal.cognome}</div>
            <div style={{ fontSize: '0.78rem', color: 'var(--dc-muted)', marginBottom: 20 }}>{modal.rigenerata ? 'Password rigenerata' : 'Card fidelity creata'}</div>

            <div style={{ background: 'var(--dc-bg)', borderRadius: 12, padding: 16, marginBottom: 20 }}>
              <div style={{ fontSize: '0.7rem', color: 'var(--dc-muted)', letterSpacing: 1, marginBottom: 4 }}>CODICE CLIENTE</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--dc-verde)', letterSpacing: 2 }}>{modal.codice_cliente}</div>
              <div style={{ fontSize: '0.7rem', color: 'var(--dc-muted)', letterSpacing: 1, marginTop: 14, marginBottom: 4 }}>PASSWORD</div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--dc-verde)', letterSpacing: 2 }}>{modal.password}</div>
            </div>

            <div style={{ fontSize: '0.75rem', color: 'var(--dc-ambra)', marginBottom: 10, lineHeight: 1.5, fontWeight: 700 }}>
              ⚠️ Annota la password adesso: non sarà più visibile a nessuno, nemmeno a te.
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--dc-muted)', marginBottom: 20, lineHeight: 1.5 }}>
              Comunica questi dati al cliente: dovrà accedere su <strong style={{ color: 'var(--dc-text)' }}>{modal.indirizzo || 'fidelity.digitalcase.it'}</strong> per generare il suo QR code.
            </div>

            <button onClick={() => setModal(null)} style={{ padding: '10px 24px', borderRadius: 10, border: 'none', background: 'var(--dc-verde)', color: 'var(--dc-bg)', fontWeight: 700, cursor: 'pointer', width: '100%' }}>
              Fatto
            </button>
          </div>
        </div>
      )}




  {/* MODAL: QR registrazione negozio */}
  {showQrNegozio && (
        <div onClick={() => setShowQrNegozio(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 100 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--dc-surface)', borderRadius: 16, padding: 28, width: '100%', maxWidth: 380, border: '1px solid var(--dc-ambra)', textAlign: 'center' }}>
            <div style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: 4 }}>📲 Registrazione clienti</div>
            <div style={{ fontSize: '0.78rem', color:'var(--dc-forte)', marginBottom: 20 }}>
              Mostra questo QR ai clienti per farli accedere direttamente alla pagina fidelity
            </div>
            <div style={{ background: 'white', borderRadius: 12, padding: 16, display: 'inline-block' }}>
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(`https://${getSlug()}.fidelity.digitalcase.it/card`)}`}
                alt="QR registrazione fidelity"
                style={{ width: 220, height: 220, display: 'block' }}
              />
            </div>
            
            <div style={{ fontSize: '0.75rem', color: 'var(--dc-muted)', marginTop: 16, fontFamily: "'DM Mono',monospace" }}>
              {getSlug()}.fidelity.digitalcase.it/card
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 20, width: '100%', boxSizing: 'border-box' }}>
              <button onClick={async () => {
                 const url = `https://api.qrserver.com/v1/create-qr-code/?size=591x591&data=${encodeURIComponent(`https://${getSlug()}.fidelity.digitalcase.it/card`)}&margin=10`
                  const res = await fetch(url)
                  const blob = await res.blob()
                  const blobUrl = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = blobUrl
                  a.download = `qr-fidelity-${getSlug()}.png`
                  document.body.appendChild(a)
                  a.click()
                  document.body.removeChild(a)
                  URL.revokeObjectURL(blobUrl)
                }}
                style={{ flex: 1, padding: '10px 24px', borderRadius: 10, border: '1px solid var(--dc-ambra)', background: 'transparent', color: 'var(--dc-ambra)', fontWeight: 700, cursor: 'pointer', boxSizing: 'border-box' }}>
                ⬇ Scarica
              </button>
              <button onClick={() => setShowQrNegozio(false)} style={{ flex: 1, padding: '10px 24px', borderRadius: 10, border: 'none', background: 'var(--dc-ambra)', color: 'var(--dc-bg)', fontWeight: 700, cursor: 'pointer', boxSizing: 'border-box' }}>Chiudi</button>
            </div>
         </div>
        </div>
      )}








      {/* MODAL: confirm elimina */}
      {confirmElimina && (
        <div onClick={() => setConfirmElimina(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 100 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--dc-surface)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 360, border: '1px solid rgba(var(--dc-rosso-rgb), 0.27)', textAlign: 'center' }}>
            <div style={{ fontSize: '2rem', marginBottom: 10 }}>🗑️</div>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>Eliminare la card?</div>
            <div style={{ fontSize: '0.85rem', color: 'var(--dc-rosso-vivo)', marginBottom: 20 }}>
              {confirmElimina.nome} {confirmElimina.cognome} perderà i {confirmElimina.punti} punti accumulati. Operazione non reversibile.
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setConfirmElimina(null)} style={{ flex: 1, padding: '10px', borderRadius: 10, border: '1px solid var(--dc-border)', background: 'transparent', color: 'var(--dc-text)', cursor: 'pointer' }}>Annulla</button>
              <button data-bip="elimina" onClick={confermaElimina} style={{ flex: 1, padding: '10px', borderRadius: 10, border: 'none', background: 'var(--dc-rosso)', color: 'var(--dc-bg)', fontWeight: 700, cursor: 'pointer' }}>Elimina</button>
            </div>
          </div>
        </div>
      )}

      {/* SCANNER USB */}
      {showScanner && (
        <FidelityScanner onScan={handleScan} onClose={() => setShowScanner(false)} />
      )}

      {/* CLIENTE TROVATO -> chiedo importo */}
      {clienteScannerizzato && (
        <div onClick={() => setClienteScannerizzato(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 200 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--dc-surface)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 360, border: '1px solid var(--dc-verde)' }}>
            <div style={{ textAlign: 'center', marginBottom: 16 }}>
              <div style={{ fontWeight: 700, fontSize: '1.1rem' }}>{clienteScannerizzato.nome} {clienteScannerizzato.cognome}</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--dc-muted)', marginTop: 4 }}>Saldo attuale: {clienteScannerizzato.punti} punti</div>
            </div>
            <label style={{ fontSize: '0.72rem', color: 'var(--dc-verde)', letterSpacing: 1, display: 'block', marginBottom: 6 }}>IMPORTO SPESO (€)</label>
            <input
              type="text" autoFocus value={importoInput}
              onChange={e => setImportoInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && confermaAccredito()}
              placeholder="es. 10.00"
              style={{ width: '100%', boxSizing: 'border-box', background: 'var(--dc-bg)', border: '1px solid var(--dc-border)', borderRadius: 10, padding: '12px', color: 'var(--dc-text)', fontSize: '1rem', textAlign: 'center', marginBottom: 14 }}
            />
            {erroreScanner && <div style={{ color: 'var(--dc-rosso)', fontSize: '0.8rem', textAlign: 'center', marginBottom: 14 }}>{erroreScanner}</div>}
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setClienteScannerizzato(null)} style={{ flex: 1, padding: '10px', borderRadius: 10, border: '1px solid var(--dc-border)', background: 'transparent', color: 'var(--dc-text)', cursor: 'pointer' }}>Annulla</button>
              <button onClick={confermaAccredito} style={{ flex: 1, padding: '10px', borderRadius: 10, border: 'none', background: 'var(--dc-verde)', color: 'var(--dc-bg)', fontWeight: 700, cursor: 'pointer' }}>Accredita</button>
            </div>
          </div>
        </div>
      )}







      {/* RISULTATO ACCREDITO */}
      {risultatoAccredito && (
        <div ref={el => {
            // Auto-chiusura SOLO se non c'è omaggio: in quel caso il cassiere deve leggere e confermare lui
            if (el && scontrinoInAttesa && !risultatoAccredito.omaggioRaggiunto) {
              setTimeout(() => { setRisultatoAccredito(null); setScontrinoInAttesa(null); router.push('/cassa') }, 1000)
            }
          }}
          onClick={() => { if (!scontrinoInAttesa && !risultatoAccredito.omaggioRaggiunto) setRisultatoAccredito(null) }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 200 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--dc-surface)', borderRadius: 16, padding: 28, width: '100%', maxWidth: 360, border: `1px solid ${risultatoAccredito.omaggioRaggiunto ? 'var(--dc-ambra)' : 'var(--dc-verde)'}`, textAlign: 'center' }}>
            {risultatoAccredito.omaggioRaggiunto ? (
              <>
                <div style={{ fontSize: '2.2rem', marginBottom: 10 }}>🎉</div>
                <div style={{ fontWeight: 700, fontSize: '1.1rem', color: 'var(--dc-ambra)', marginBottom: 8 }}>Soglia raggiunta!</div>
                <div style={{ fontSize: '0.85rem', color: 'var(--dc-text)', lineHeight: 1.6 }}>
                  Applica <strong>€ {(risultatoAccredito.valoreOmaggio / 100).toFixed(2)}</strong> di sconto/omaggio.<br/>
                  I punti del cliente sono stati azzerati.
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: '2.2rem', marginBottom: 10 }}>✓</div>
                <div style={{ fontWeight: 700, fontSize: '1.1rem', marginBottom: 8 }}>+{risultatoAccredito.puntiGuadagnati} punti</div>
                <div style={{ fontSize: '0.85rem', color: 'var(--dc-muted)' }}>
                  Nuovo saldo: <strong style={{ color: 'var(--dc-verde)' }}>{risultatoAccredito.puntiFinali} punti</strong>
                </div>
              </>
            )}
            {(!scontrinoInAttesa || risultatoAccredito.omaggioRaggiunto) && (
              <button onClick={() => {
                  setRisultatoAccredito(null)
                  if (scontrinoInAttesa) { setScontrinoInAttesa(null); router.push('/cassa') }
                }} style={{ marginTop: 20, padding: '10px 24px', borderRadius: 10, border: 'none', background: 'var(--dc-verde)', color: 'var(--dc-bg)', fontWeight: 700, cursor: 'pointer', width: '100%' }}>
                {scontrinoInAttesa ? 'Torna alla cassa' : 'Fatto'}
              </button>
            )}
          </div>
        </div>
      )}






      {toast && (
        <div style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: 'var(--dc-verde)', color: 'var(--dc-bg)', padding: '10px 20px', borderRadius: 10, fontWeight: 700, fontSize: '0.85rem' }}>
          {toast}
        </div>
      )}
    </div>
  )
}