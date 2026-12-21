// Tastiera remota RT — primo gradino: la pagina legge e basta.
// Due strade per arrivare alla cassa:
//   da qui      TCP diretto, solo per le casse nella rete di questo computer
//   dal negozio passando da Supabase e dal servizio sul PC del cliente
// Protetta dallo stesso cookie dell'area tecnica: senza, si torna al login.
import { useState } from 'react'
import { COOKIE_TECH, tokenValido } from '@/lib/techSession'
import { supabaseAdmin } from '@/lib/serverAuth'
import { MARCHE, COMANDI, interpreta } from '@/lib/rt-letture'
import { viaSupabase, impostaNegozioRT } from '@/lib/rt-supabase'

const VERDE  = '#00e5a0'
const ROSSO  = '#ff4d6a'
const AMBRA  = '#ffb830'
const FONDO  = '#0f1117'
const PANNO  = '#1a1c24'
const BORDO  = '#252830'
const CHIARO = '#eef0f6'
const MUTO   = '#5a5d6e'
const MONO   = "'DM Mono', ui-monospace, Menlo, monospace"

const ELENCO = Object.keys(MARCHE).map(id => ({ id, ...MARCHE[id] }))

function allarme(r) {
  const v = String(r.valore).toLowerCase()
  if (v.includes('esaurita') || v.includes('carta finita') || v.includes('errore') || v.includes('xoff')) return ROSSO
  if (v.includes('da inviare') || v.includes('scontrino aperto') || v.includes('esaurimento') || v.includes('chiusura da fare')) return AMBRA
  if (v.includes('nessuna risposta') || v.includes('non interpretabile') || v.includes('grezza')) return MUTO
  if (r.nome.includes('Riempimento')) {
    const n = parseInt(v, 10)
    if (isFinite(n) && n >= 90) return ROSSO
    if (isFinite(n) && n >= 75) return AMBRA
  }
  return VERDE
}

// I messaggi di rt-supabase.js parlano di scontrini stampati e documenti
// fiscali usciti, perche quella libreria nasce per la cassa. Qui non si
// stampa niente: lasciarli cosi farebbe pensare a un documento che non
// c'entra, proprio nel momento in cui si sta cercando un guasto.
function messaggioLettura(testo) {
  const t = String(testo || '')
  if (/servizio locale non attivo/i.test(t)) return 'Il servizio sul PC del negozio non e attivo: la lettura non e stata eseguita.'
  if (/mai presa in carico/i.test(t))        return 'Richiesta mai presa in carico: in negozio non c\'e nessun servizio acceso.'
  if (/nessuna risposta entro/i.test(t))     return 'Il PC del negozio non ha risposto entro 90 secondi.'
  if (/esito sconosciuto/i.test(t))          return 'Esito sconosciuto: il servizio non ha riportato la risposta della cassa.'
  if (/non arrivata al negozio/i.test(t))    return t
  return t || 'Lettura non riuscita'
}

export default function Keyboard({ negozi }) {
  const [negozio, setNegozio] = useState('')
  const [daNegozio, setDaNegozio] = useState(false)
  const [marca, setMarca] = useState('edit')
  const [ip, setIp] = useState('')
  const [porta, setPorta] = useState('8000')
  const [righe, setRighe] = useState(null)
  const [errore, setErrore] = useState(null)
  const [avviso, setAvviso] = useState(null)
  const [passo, setPasso] = useState(null)
  const [attesa, setAttesa] = useState(false)
  const [durata, setDurata] = useState(null)

  const scelta = MARCHE[marca] || MARCHE.edit

  function pulisci() { setRighe(null); setErrore(null); setDurata(null); setPasso(null) }

  function cambiaNegozio(id) {
    setNegozio(id)
    pulisci(); setAvviso(null)
    if (!id) { setDaNegozio(false); return }
    const n = negozi.find(x => x.id === id)
    if (!n) return
    setIp(n.ip || '')
    setDaNegozio(true)   // un negozio sta quasi sempre in un'altra rete
    if (MARCHE[n.marca]) {
      setMarca(n.marca)
      setPorta(n.porta || MARCHE[n.marca].porta || '')
    } else {
      setAvviso('Questo negozio ha una cassa di marca "' + (n.marca || 'non impostata') +
                '", che questa pagina non sa ancora leggere.')
    }
  }

  function cambiaMarca(nuova) {
    setMarca(nuova)
    setPorta((MARCHE[nuova] || {}).porta || '')
    pulisci()
  }

  // ── strada 1: dal computer in cui gira il programma
  async function leggiDaQui() {
    const r = await fetch('/api/rt-stato', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: ip.trim(), porta, marca }),
    })
    if (r.status === 401) return { errore: 'Sessione scaduta: rientra dall\'area tecnica' }
    const d = await r.json()
    return { righe: d.righe, errore: d.ok ? null : (d.error || 'Lettura non riuscita'), durata: d.durataMs }
  }

  // ── strada 2: dal PC del negozio, attraverso Supabase
  // Le richieste partono tutte insieme: il cervellino ne prende fino a venti
  // di fila senza riaspettare il giro di polling, quindi l'attesa si paga una
  // volta sola invece che per ogni comando.
  async function leggiDalNegozio() {
    impostaNegozioRT(negozio)
    const cmds = COMANDI[marca] || []
    const t0 = Date.now()
    setPasso('Richieste inviate al negozio, attendo il servizio sul PC...')

    const esiti = await Promise.all(cmds.map(cmd =>
      viaSupabase({ marca, ip: ip.trim(), porta: parseInt(porta, 10) || undefined, azione: 'raw', dati: { cmd } })
        .then(e => ({ cmd, e }))
        .catch(err => ({ cmd, e: { ok: false, error: err.message } }))
    ))

    const righe = []
    let primoErrore = null
    for (const { cmd, e } of esiti) {
      if (e && e.ok === false && !e.risposta) {
        const msg = messaggioLettura(e.error)
        if (!primoErrore) primoErrore = msg
        righe.push({ comando: cmd, nome: cmd, valore: e.incerto ? 'esito incerto' : 'non riuscita', grezzo: msg.slice(0, 120) })
        continue
      }
      // service.js risponde { ok, risposta } con dentro il testo della cassa
      const grezzo = (e && (e.risposta != null ? e.risposta : e.dati)) || ''
      for (const r of interpreta(marca, cmd, typeof grezzo === 'string' ? grezzo : JSON.stringify(grezzo))) righe.push(r)
    }
    return { righe, errore: primoErrore, durata: Date.now() - t0 }
  }

  async function leggiStato() {
    if (!ip.trim()) { setErrore('Scrivi l\'indirizzo IP della cassa'); return }
    if (daNegozio && !negozio) { setErrore('Per leggere dal negozio devi sceglierne uno'); return }
    setAttesa(true); pulisci()
    try {
      const out = daNegozio ? await leggiDalNegozio() : await leggiDaQui()
      if (out.righe && out.righe.length) setRighe(out.righe)
      if (out.errore) setErrore(out.errore)
      if (out.durata) setDurata(out.durata)
    } catch (e) {
      setErrore('Lettura non riuscita: ' + e.message)
    }
    setPasso(null)
    setAttesa(false)
  }

  const campo = {
    background: FONDO, border: '1px solid ' + BORDO, borderRadius: 8,
    padding: '10px 12px', color: VERDE, fontFamily: MONO, fontSize: '1rem',
    width: '100%', boxSizing: 'border-box',
  }

  return (
    <div style={{ minHeight: '100vh', background: FONDO, color: CHIARO, fontFamily: MONO, padding: '32px 20px' }}>
      <div style={{ maxWidth: 860, margin: '0 auto' }}>

        <div style={{ color: VERDE, fontSize: '1.1rem', letterSpacing: 1 }}>TASTIERA REMOTA RT</div>
        <div style={{ color: MUTO, fontSize: '0.8rem', marginTop: 6 }}>
          Primo gradino: la pagina interroga la cassa e basta. Nessun comando stampa,
          azzera o tocca la memoria fiscale.
        </div>

        <div style={{ background: PANNO, border: '1px solid ' + BORDO, borderRadius: 12, padding: 20, marginTop: 24 }}>

          <div style={{ marginBottom: 14 }}>
            <label style={{ fontSize: '0.72rem', color: MUTO }}>NEGOZIO</label>
            <select value={negozio} onChange={e => cambiaNegozio(e.target.value)} style={campo}>
              <option value="">— scrivo i dati a mano —</option>
              {negozi.map(n => (
                <option key={n.id} value={n.id}>
                  {n.nome}{n.marca ? '  (' + n.marca + (n.ip ? ' ' + n.ip : '') + ')' : ''}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr 1fr', gap: 12 }}>
            <div>
              <label style={{ fontSize: '0.72rem', color: MUTO }}>MARCA</label>
              <select value={marca} onChange={e => cambiaMarca(e.target.value)} style={campo}>
                {ELENCO.map(m => <option key={m.id} value={m.id}>{m.nome}</option>)}
              </select>
            </div>
            <div>
              <label style={{ fontSize: '0.72rem', color: MUTO }}>INDIRIZZO IP DELLA CASSA</label>
              <input value={ip} onChange={e => { setIp(e.target.value); pulisci() }} placeholder="172.20.10.5" style={campo} />
            </div>
            <div>
              <label style={{ fontSize: '0.72rem', color: MUTO }}>PORTA</label>
              <input value={porta} onChange={e => setPorta(e.target.value)} style={campo} />
            </div>
          </div>

          <div style={{ marginTop: 16, display: 'flex', gap: 18, flexWrap: 'wrap' }}>
            {[
              { v: false, t: 'Da questo computer' },
              { v: true,  t: 'Dal PC del negozio' },
            ].map(o => (
              <label key={String(o.v)} style={{
                display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer',
                fontSize: '0.82rem', color: daNegozio === o.v ? VERDE : MUTO,
              }}>
                <input type="radio" checked={daNegozio === o.v}
                  onChange={() => { setDaNegozio(o.v); pulisci() }} style={{ accentColor: VERDE }} />
                {o.t}
              </label>
            ))}
          </div>

          <div style={{ marginTop: 10, fontSize: '0.72rem', color: MUTO, lineHeight: 1.5 }}>
            {daNegozio
              ? 'I comandi passano da Supabase e li esegue il servizio sul PC del negozio. Quel PC deve essere acceso.'
              : 'I comandi partono da questo computer: funziona solo per le casse della sua stessa rete.'}
          </div>

          {avviso && <div style={{ marginTop: 14, fontSize: '0.74rem', color: AMBRA, lineHeight: 1.5 }}>{avviso}</div>}

          {!scelta.provata && (
            <div style={{ marginTop: 14, fontSize: '0.74rem', color: AMBRA, lineHeight: 1.5 }}>
              I comandi di {scelta.nome} sono documentati, le loro risposte no: non sono
              ancora state viste su una cassa vera. Guarda la riga grigia sotto ogni valore.
            </div>
          )}

          <button
            onClick={leggiStato}
            disabled={attesa}
            style={{
              marginTop: 18, padding: '12px 20px', borderRadius: 10,
              border: '1px solid ' + VERDE + '44', background: VERDE + '22', color: VERDE,
              fontFamily: MONO, fontSize: '0.9rem', cursor: attesa ? 'not-allowed' : 'pointer',
              opacity: attesa ? 0.6 : 1,
            }}>
            {attesa ? 'Interrogazione in corso...' : 'Leggi stato della cassa'}
          </button>

          {passo && <div style={{ marginTop: 12, fontSize: '0.75rem', color: MUTO }}>{passo}</div>}
        </div>

        {errore && (
          <div style={{
            marginTop: 18, padding: '12px 14px', borderRadius: 10,
            border: '1px solid ' + ROSSO + '40', background: ROSSO + '14', color: ROSSO, fontSize: '0.85rem',
          }}>
            {errore}
          </div>
        )}

        {righe && (
          <div style={{ background: PANNO, border: '1px solid ' + BORDO, borderRadius: 12, marginTop: 18, overflow: 'hidden' }}>
            {righe.map((r, i) => (
              <div key={i} style={{
                display: 'grid', gridTemplateColumns: '1fr auto',
                gap: 12, padding: '13px 18px',
                borderTop: i === 0 ? 'none' : '1px solid ' + BORDO,
              }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '0.9rem' }}>{r.nome}</div>
                  <div style={{ fontSize: '0.68rem', color: MUTO, marginTop: 3, wordBreak: 'break-all' }}>
                    {r.comando}{r.grezzo ? ' \u2192 ' + r.grezzo : ''}
                  </div>
                </div>
                <div style={{ color: allarme(r), fontSize: '1rem', alignSelf: 'center', textAlign: 'right' }}>
                  {r.valore === '' ? '\u2014' : r.valore}
                </div>
              </div>
            ))}
            {durata != null && (
              <div style={{ padding: '10px 18px', borderTop: '1px solid ' + BORDO, color: MUTO, fontSize: '0.72rem' }}>
                {righe.length} righe in {durata} ms{daNegozio ? ', passando dal negozio' : ''}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export async function getServerSideProps({ req }) {
  if (!tokenValido(req.cookies?.[COOKIE_TECH])) {
    return { redirect: { destination: '/login', permanent: false } }
  }

  // La tabella negozi contiene anche dati riservati (password della dashboard,
  // email): si legge tutto qui sul server ma alla pagina arrivano SOLO nome,
  // marca, IP e porta.
  let negozi = []
  try {
    const db = supabaseAdmin()
    const { data, error } = await db.from('negozi').select('*')
    if (error) throw error
    negozi = (data || [])
      .map(n => {
        const c = (n.rt_config && n.rt_config.config) || {}
        return {
          id: String(n.id),
          nome: String(n.ragione_sociale || n.nome || n.slug || n.id),
          marca: String(c.marca || ''),
          ip: String(c.ip || ''),
          porta: String(c.porta || ''),
        }
      })
      .filter(n => n.ip || n.marca)
      .sort((a, b) => a.nome.localeCompare(b.nome))
  } catch (e) {
    console.log('[keyboard] lettura negozi non riuscita: ' + (e && e.message))
    negozi = []
  }

  return { props: { negozi } }
}
