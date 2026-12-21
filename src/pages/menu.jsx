// Menù pubblico, aperto senza login: è la pagina che si apre inquadrando il QR
// del tavolo o della vetrina. Legge solo dall'API /api/menu-pubblico.
// L'indirizzo accetta già ?tavolo=N, per quando si aggiungerà l'ordinazione.
import { useEffect, useState } from 'react'
import Head from 'next/head'

function slugCorrente() {
  if (typeof window === 'undefined') return ''
  const hn = window.location.hostname
  if (hn === 'localhost' || hn === '127.0.0.1') return process.env.NEXT_PUBLIC_NEGOZIO_SLUG || 'dmi'
  return hn.replace('.digitalcase.it', '')
}

function prezzo(cents) {
  return '€ ' + (Number(cents) / 100).toFixed(2).replace('.', ',')
}

export default function MenuPubblico() {
  const [dati, setDati] = useState(null)
  const [errore, setErrore] = useState('')

  useEffect(() => {
    const slug = slugCorrente()
    if (!slug) return

    function carica() {
      fetch('/api/menu-pubblico?slug=' + encodeURIComponent(slug))
        .then(r => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
        .then(d => { setDati(d); setErrore('') })
        .catch(() => setErrore('Menù non disponibile in questo momento.'))
    }

    carica()

    // Rilegge quando la pagina torna in primo piano: così chi la tiene aperta
    // mentre il listino cambia non resta con i prezzi vecchi.
    function alRitorno() { if (!document.hidden) carica() }
    document.addEventListener('visibilitychange', alRitorno)
    return () => document.removeEventListener('visibilitychange', alRitorno)
  }, [])

  const titolo = dati?.negozio ? dati.negozio + ' — Menù' : 'Menù'

  return (
    <>
      <Head>
        <title>{titolo}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>

      <div style={{
        minHeight: '100vh', background: 'var(--dc-bg)', color: 'var(--dc-text)',
        fontFamily: "'DM Mono',monospace", padding: '28px 18px 48px',
      }}>
        <div style={{ maxWidth: 560, margin: '0 auto' }}>

          {dati?.negozio && (
            <div style={{ textAlign: 'center', marginBottom: 32 }}>
              <div style={{ fontSize: '1.45rem', fontWeight: 700, lineHeight: 1.25 }}>
                {dati.negozio}
              </div>
              <div style={{
                fontSize: '0.78rem', color: 'var(--dc-muted)', letterSpacing: 3,
                marginTop: 6, textTransform: 'uppercase',
              }}>
                Menù
              </div>
            </div>
          )}

          {errore && (
            <div style={{ textAlign: 'center', color: 'var(--dc-muted)', marginTop: 60 }}>
              {errore}
            </div>
          )}

          {!dati && !errore && (
            <div style={{ textAlign: 'center', color: 'var(--dc-muted)', marginTop: 60 }}>
              Caricamento…
            </div>
          )}

          {dati && dati.categorie.length === 0 && (
            <div style={{ textAlign: 'center', color: 'var(--dc-muted)', marginTop: 40 }}>
              Il menù non è ancora stato compilato.
            </div>
          )}

          {dati?.categorie.map(cat => (
            <div key={cat.nome} style={{ marginBottom: 30 }}>
              <div style={{
                fontSize: '0.82rem', letterSpacing: 2, textTransform: 'uppercase',
                color: 'var(--dc-verde)', borderBottom: '1px solid var(--dc-border)',
                paddingBottom: 6, marginBottom: 12,
              }}>
                {cat.nome}
              </div>
              {cat.prodotti.map((p, i) => (
                <div key={cat.nome + i} style={{
                  display: 'flex', alignItems: 'baseline', gap: 8, padding: '7px 0',
                }}>
                  <span style={{ flex: '0 1 auto' }}>{p.nome}</span>
                  <span style={{
                    flex: '1 1 auto', borderBottom: '1px dotted var(--dc-border)',
                    transform: 'translateY(-4px)', minWidth: 12,
                  }} />
                  <span style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>{prezzo(p.prezzo)}</span>
                </div>
              ))}
            </div>
          ))}

          {dati?.aggiunte.length > 0 && (
            <div style={{ marginTop: 36 }}>
              <div style={{
                fontSize: '0.82rem', letterSpacing: 2, textTransform: 'uppercase',
                color: 'var(--dc-ambra)', borderBottom: '1px solid var(--dc-border)',
                paddingBottom: 6, marginBottom: 12,
              }}>
                Aggiunte
              </div>
              {dati.aggiunte.map((a, i) => (
                <div key={'agg' + i} style={{
                  display: 'flex', alignItems: 'baseline', gap: 8, padding: '7px 0',
                }}>
                  <span style={{ flex: '0 1 auto' }}>{a.nome}</span>
                  <span style={{
                    flex: '1 1 auto', borderBottom: '1px dotted var(--dc-border)',
                    transform: 'translateY(-4px)', minWidth: 12,
                  }} />
                  <span style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>+ {prezzo(a.prezzo)}</span>
                </div>
              ))}
            </div>
          )}

          {dati && (
            <div style={{
              marginTop: 44, paddingTop: 16, borderTop: '1px solid var(--dc-border)',
              fontSize: '0.72rem', color: 'var(--dc-muted)', lineHeight: 1.6, textAlign: 'center',
            }}>
              Per informazioni su allergeni e ingredienti rivolgersi al personale.
            </div>
          )}

        </div>
      </div>
    </>
  )
}
