import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { pivaValida, cfValido } from '@/lib/controlli-fiscali'

// Chi emette le fatture: un record per negozio (tabella dati_fiscali_negozio)
const VUOTO = { denominazione: '', partita_iva: '', codice_fiscale: '', regime: 'RF01', indirizzo: '', cap: '', comune: '', provincia: '', sezionale: '' }

export default function DatiFiscali({ negozioId, showToast }) {
  const [form, setForm] = useState(VUOTO)
  const [pronto, setPronto] = useState(false)
  const [salvando, setSalvando] = useState(false)

  useEffect(() => {
    if (!negozioId) return
    let vivo = true
    ;(async () => {
      const { data, error } = await supabase.from('dati_fiscali_negozio').select('*').eq('negozio_id', negozioId).maybeSingle()
      if (!vivo) return
      if (error) { showToast('⚠ Dati azienda non letti'); return }   // resta bloccato: non si sovrascrive alla cieca
      if (data) {
        setForm(Object.fromEntries(Object.keys(VUOTO).map(k => [k, data[k] || VUOTO[k]])))
      } else {
        // prima volta: si parte da quello che il negozio ha gia'
        const { data: n } = await supabase.from('negozi').select('ragione_sociale, partita_iva, indirizzo').eq('id', negozioId).maybeSingle()
        if (vivo && n) setForm(f => ({ ...f, denominazione: n.ragione_sociale || '', partita_iva: (n.partita_iva || '').replace(/^IT/i, '').replace(/\s/g, ''), indirizzo: n.indirizzo || '' }))
      }
      if (vivo) setPronto(true)
    })()
    return () => { vivo = false }
  }, [negozioId])

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  async function salva() {
    const d = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, String(v).trim()]))
    if (!d.denominazione || !d.indirizzo || !d.comune) return showToast('⚠ Ragione sociale, indirizzo e comune sono obbligatori')
    if (!pivaValida(d.partita_iva)) return showToast('⚠ Partita IVA errata: ricontrolla le cifre')
    if (d.codice_fiscale && !cfValido(d.codice_fiscale)) return showToast('⚠ Codice fiscale errato: ricontrollalo')
    if (!/^\d{5}$/.test(d.cap)) return showToast('⚠ Il CAP è di 5 cifre')
    if (!/^[A-Z]{2}$/.test(d.provincia)) return showToast('⚠ Provincia: due lettere, es. LE')
    setSalvando(true)
    const { data, error } = await supabase.from('dati_fiscali_negozio')
      .upsert({ negozio_id: negozioId, ...d }, { onConflict: 'negozio_id' }).select()
    setSalvando(false)
    showToast(!error && data?.length ? '✓ Dati azienda salvati' : '⚠ Dati NON salvati, riprova')
  }

  const inp = { width: '100%', background: '#1a1c24', border: '1px solid #252830', borderRadius: 10, padding: 10, color: '#eef0f6', fontSize: '0.9rem', boxSizing: 'border-box', marginTop: 4 }
  const campo = (k, etichetta, filtro = v => v, stile = { flex: 1 }) => (
    <label style={{ ...stile, fontSize: '0.75rem' }}>{etichetta}
      <input style={inp} name={k} value={form[k]} onChange={e => set(k, filtro(e.target.value))} />
    </label>
  )
  if (!pronto) return <div style={{ textAlign: 'center', color: '#5a5d6e', padding: 40 }}>Carico i dati…</div>

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: '0.8rem', color: '#ffd06b' }}>Sono i dati di chi emette la fattura. Controllali con il commercialista.</div>
      {campo('denominazione', 'Ragione sociale *')}
      <div style={{ display: 'flex', gap: 10 }}>
        {campo('partita_iva', 'Partita IVA *', v => v.replace(/\D/g, '').slice(0, 11))}
        {campo('codice_fiscale', 'Codice fiscale', v => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16))}
      </div>
      <label style={{ fontSize: '0.75rem' }}>Regime fiscale *
        <select style={inp} name="regime" value={form.regime} onChange={e => set('regime', e.target.value)}>
          <option value="RF01">RF01 — Ordinario</option>
          <option value="RF19">RF19 — Forfettario</option>
        </select>
      </label>
      {campo('indirizzo', 'Indirizzo (via e numero) *')}
      <div style={{ display: 'flex', gap: 10 }}>
        {campo('cap', 'CAP *', v => v.replace(/\D/g, '').slice(0, 5), { width: 100 })}
        {campo('comune', 'Comune *')}
        {campo('provincia', 'Prov. *', v => v.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2), { width: 70 })}
      </div>
      {campo('sezionale', 'Sezionale (facoltativo). Es. DC: le fatture saranno 1/DC, 2/DC…', v => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
      <button onClick={salva} disabled={salvando} style={{ padding: 12, borderRadius: 10, border: 'none', background: '#00e5a0', color: '#08090c', fontWeight: 700, cursor: 'pointer' }}>✓ Salva dati azienda</button>
    </div>
  )
}
