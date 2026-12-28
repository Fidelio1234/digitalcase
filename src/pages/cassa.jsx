import { createPortal } from 'react-dom'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/router'
import { useAuth } from '@/context/AuthContext'
import { useNegozio } from '@/context/NegozioContext'
import PannelloRT from '@/components/PannelloRT'
import { totaliPerIva } from '@/lib/iva'
import { bipChiusura, ascoltaTocchi, bipStorico, bipConfig, bipTavoli, bipGiacenze, bipAgenda, bipFidelity, bipAsporto, bipFatture } from '@/lib/suoni'
import { ascoltaLettore } from '@/lib/lettore-barcode'
import { nuovoIdScontrino, accodaScontrino, contaCoda, esitoInCoda, togliDallaCoda, sincronizzaCoda, attendiMax } from '@/lib/coda-scontrini'
import { soloAscii } from '@/lib/preconto-rt'
import { salvaScontrinoDb, chiudiTavoloDb, scalaRigheTavoloDb, registraQuotaRomanaDb, salvaStoricoTavolo, getImpostazioniDb, aggiornaGiacenza, salvaAnnulloDb } from '@/lib/supabase-db'
import { getRepartiDb } from '@/lib/supabase-db'
import { useNegozioId } from '@/hooks/useNegozioId'
import { sincronizzaNegozioLocale } from '@/lib/supabase-db'
import { supabase } from '@/lib/supabase'
import { useCassa, euroInCentesimi } from '@/hooks/useCassa'
import styles from '@/styles/Cassa.module.css'
import { incrementaScontrino, incrementaChiusura, getContatori, resetScontrini } from '@/lib/storage'
import { aggiornaStatoRtScontrinoDb, salvaMotivoRtDb } from '@/lib/supabase-db'
import { sincronizzaBase, verificaScontrino, registraInvio, annullaInvio, segnalaProblemaStampa, EVENTO_RIFAI_SCONTRINO, CHIAVE_DA_RIFARE, versioneSupporta84F, escludiVerifica } from '@/lib/scontrino3i'
import { parse88F } from '@/lib/chiusura3i'
import { ponteDisponibile, inviaConPonte } from '@/lib/pontert'
import { viaSupabase, impostaNegozioRT } from '@/lib/rt-supabase'
import AvvisoComande from '@/components/AvvisoComande'
import Head from 'next/head'


// Helper: chiama il registratore via service locale (produzione) o API (sviluppo)
async function callRT(marca, body, serviceIp) {
  // Dentro l'app Android non esiste il servizio sulla 3002: si passa dal canale
  // nativo dell'app, che parla direttamente con la cassa.
  if (ponteDisponibile()) return inviaConPonte({ marca, ...body })
  const isLocalhost = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  console.log('callRT:', marca, 'isLocalhost:', isLocalhost, 'porta:', body.porta)
  if (isLocalhost) {
    const endpoint = marca === 'rch' ? '/api/rch' : '/api/ditron'
    const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ marca, ...body }) })
    return res.json()
  } else {
    const payload = JSON.stringify({ tipo: 'rt', marca, ...body })
    // Prova prima l'IP configurato (serve per tablet/altri dispositivi).
    // Se fallisce (es. il PC stesso non riesce a contattare il proprio IP
    // di rete — comune su Windows), ricade su 'localhost', che funziona
    // sempre quando chi chiama è lo stesso PC dove gira service.js.
    if (serviceIp) {
      let resIp
      try {
        resIp = await fetch(`http://${serviceIp}:3002`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })
      } catch (e) {
        console.log('callRT: serviceIp non raggiungibile, ricado su localhost:', e.message)
      }
      if (resIp) return resIp.json()
    }
    // Solo il fetch sta dentro il try: se la connessione riesce, la richiesta
    // e' arrivata al servizio e la cassa puo' aver gia' stampato. Da li' in poi
    // non si riprova per nessun motivo, o si rischia lo scontrino doppio.
    let res
    try {
      res = await fetch('http://localhost:3002', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })
    } catch (e) {
      // Nessuna strada diretta verso la cassa (tipico di iPad e telefoni: una
      // pagina https non puo' chiamare un http in rete locale). Ultimo tentativo
      // passando da Supabase e dal cervellino acceso in negozio.
      console.log('callRT: nessun servizio locale, passo da Supabase:', e.message)
      return viaSupabase({ marca, ...body })
    }
    return res.json()
  }
}

const ICONE = {
  // Bevande
  coffee:'☕', beer:'🍺', wine:'🍷', drink:'🥤', cocktail:'🍹',
  tea:'🍵', juice:'🧃', water:'💧', champagne:'🥂', whiskey:'🥃',
  // Cibo base
  pizza:'🍕', sandwich:'🥪', bread:'🥐', food:'🍽️', salad:'🥗',
  // Carne e pesce
  meat:'🥩', fish:'🐟', chicken:'🍗', bacon:'🥓', shrimp:'🦐',
  // Snack e fritti
  fries:'🍟', popcorn:'🍿', chips:'🥨', hotdog:'🌭', burger:'🍔',
  // Dolci
  cake:'🍰', ice_cream:'🍦', candy:'🍬', donut:'🍩', cookie:'🍪',
  chocolate:'🍫', gelato:'🧁', waffle:'🧇',
  // Frutta e verdura
  fruit:'🍎', lemon:'🍋', tomato:'🍅', pepper:'🌶️', mushroom:'🍄',
  corn:'🌽', avocado:'🥑', olive:'🫒', garlic:'🧄', onion:'🧅',
  // Formaggio e latticini
  cheese:'🧀', egg:'🥚', butter:'🧈',
  // Pasta e riso
  pasta:'🍝', rice:'🍚', soup:'🍜', taco:'🌮', burrito:'🌯',
  // Altro
  shopping:'🛍️', gift:'🎁', star:'⭐', tag:'🏷️', box:'📦',
  fire:'🔥', heart:'❤️', leaf:'🌿',
}
function fmt(cents) {
  return (cents / 100).toFixed(2).replace('.', ',')
}

export default function CassaPage() {
  //console.log('🔴 CASSA MONTATA - stack:', new Error().stack.split('\n')[2])
  const NEGOZIO_ID = useNegozioId()
  // Copia i dati del negozio dal database al browser (usati da mail e report)
  useEffect(() => { if (NEGOZIO_ID) { sincronizzaNegozioLocale(NEGOZIO_ID); impostaNegozioRT(NEGOZIO_ID) } }, [NEGOZIO_ID])
  const { negozio } = useNegozio() || {}
  const { user, logout, loading } = useAuth()
  const router = useRouter()
  const [reparti, setReparti] = useState([])
  const [benvenuto, setBenvenuto] = useState(false)
  const [rtConfig, setRtConfig] = useState(null)
  const tavoloDaChiudereRef = useRef(null)
  const ultimoScontrinoElaborato = useRef(null) // protezione doppio tocco
  const agendaDaChiudereRef = useRef(null) // id prenotazione Agenda da chiudere a pagamento confermato

  const [rtMappatura, setRtMappatura] = useState({})
  const [repartoAttivo, setRepartoAttivo] = useState(null)
  const [pannelloProdotti, setPannelloProdotti] = useState(false)
  const [showChiusura, setShowChiusura] = useState(false)
  const [showConfirmAnnulla, setShowConfirmAnnulla] = useState(false)
  const [showSuccesso, setShowSuccesso] = useState(null)
  const [showAvvisoMezzanotte, setShowAvvisoMezzanotte] = useState(false)
  const [scontrinoCorrente, setScontrinoCorrente] = useState(null)
  const [righeBackup, setRigheBackup] = useState([])
  const [barcodeVal, setBarcodeVal] = useState('')
  const [avvisoMagazzino, setAvvisoMagazzino] = useState([])
  const [giacenzaInsuff, setGiacenzaInsuff] = useState([])
  const [notaModal, setNotaModal] = useState(null)
  const [notaTesto, setNotaTesto] = useState('')
  const [notaTipo, setNotaTipo] = useState('rimozione') // rimozione | aggiunta
  const [showSconto, setShowSconto] = useState(false)
  const [tipoSconto, setTipoSconto] = useState('euro') // euro | percentuale
  const [valoreSconto, setValoreSconto] = useState('')
  const longPressTimer = useRef(null)
  const [impostazioni, setImpostazioni] = useState({ tavoliAbilitati: false, magazzinoAbilitato: false })
  const [contatori, setContatori] = useState({ scontrini: 0, chiusure: 0 })
  const [aggiunte, setAggiunte] = useState([]) // [{nome, costo}]

  const [tavoliOccupati, setTavoliOccupati] = useState(0)
  const [asportiAperti, setAsportiAperti] = useState(0)
  const [prenotazioniOggi, setPrenotazioniOggi] = useState(0)
  const [clientiFidelityInScadenza, setClientiFidelityInScadenza] = useState(0)

  const {
    inputCents, righe, ultimaChiusa, errore, totale, subtotalePerIva,
    pressDigit, pressDoubleZero, pressClear,
    aggiungiRiga, caricaRigheEsterne, annullaUltima, annullaTutto, chiudiScontrino,
    ripristinaRighe, eliminaRiga, applicaSconto, scontrinoAperto, resetScontrinoAperto, apriScontrino, salvaNota, aggiornaQuantita
  } = useCassa()





  function cercaProdottoBarcode(barcode) {
    for (const reparto of reparti) {
      const prodotto = reparto.sottoreparti?.find(p => p.barcode === barcode)
      if (prodotto) {
        aggiungiRiga(reparto, prodotto)
        return
      }
    }
    console.warn('Barcode non trovato:', barcode)
  }

  // ── Il lettore di codici a barre, ascoltato da tutta la pagina ────────
  // Cosi' non serve che il cursore stia nel campo: su un touch dare il
  // fuoco a un campo apre la tastiera di sistema, e appena il fuoco se ne
  // va il LF del lettore finisce al browser come Ctrl+J.
  // Il riferimento tiene sempre la versione aggiornata della ricerca,
  // cosi' l'ascoltatore si registra una volta sola e non lavora mai su
  // reparti vecchi.
  const cercaBarcodeRef = useRef(cercaProdottoBarcode)
  cercaBarcodeRef.current = cercaProdottoBarcode
  const pulisciImportoRef = useRef(pressClear)
  pulisciImportoRef.current = pressClear

  useEffect(() => ascoltaLettore(codice => {
    // Il display dell'importo ascolta la tastiera anche lui, e le prime
    // due cifre del codice ci sono finite dentro prima che la sequenza
    // fosse riconoscibile come lettore: si tolgono.
    pulisciImportoRef.current()
    cercaBarcodeRef.current(codice)
  }), [])

  useEffect(() => {
    if (!user && !loading) router.replace('/login')
  }, [user, loading, router])

  useEffect(() => {
    if (!user) return
    async function loadReparti() {
      const r = (await getRepartiDb(NEGOZIO_ID, { copiaLocale: true })).filter(r => r.abilitato)
      setReparti(r)
      if (r.length > 0) setRepartoAttivo(r[0].id)
    }
    loadReparti()
    getImpostazioniDb(NEGOZIO_ID).then(imp => setImpostazioni(imp))
    setContatori(getContatori())
    // Mostra benvenuto solo se arriva dal login
    if (sessionStorage.getItem('appena_loggato')) {
      sessionStorage.removeItem('appena_loggato')
      setBenvenuto(true)
      setTimeout(() => setBenvenuto(false), 2000)
    }
  }, [user, router])

  // Carica righe da tavolo quando la pagina si monta
  useEffect(() => {
    // Gestisci ritorno da asporto
    const asportoDaChiudere = sessionStorage.getItem('asporto_da_chiudere')
    if (asportoDaChiudere) {
      try {
        const { righe } = JSON.parse(asportoDaChiudere)
        setTimeout(() => {
          caricaRigheEsterne(righe)
          apriScontrino()
        }, 300)
      } catch(e) { console.error(e) }
    }

    const tavoloDaChiudere = sessionStorage.getItem('tavolo_da_chiudere')
    if (tavoloDaChiudere) {
      try {
        const parsed = JSON.parse(tavoloDaChiudere)
        tavoloDaChiudereRef.current = parsed
        sessionStorage.setItem('cassa_tavolo', tavoloDaChiudere)
        console.log('Righe tavolo trovate:', parsed.righe?.length)
        setTimeout(() => caricaRigheEsterne(parsed.righe), 300)
        sessionStorage.removeItem('tavolo_da_chiudere')
      } catch(e) { console.error(e) }
    } else {
      // Pagina ricaricata: ripristino solo il collegamento (le righe tornano da cassa_righe)
      try {
        const salvato = sessionStorage.getItem('cassa_tavolo')
        if (salvato) tavoloDaChiudereRef.current = JSON.parse(salvato)
      } catch {}
    }

    const fidelityRitorno = sessionStorage.getItem('fidelity_ritorno_scontrino')
    if (fidelityRitorno) {
      try {
        const { righe } = JSON.parse(fidelityRitorno)
        setTimeout(() => caricaRigheEsterne(righe), 300)
        sessionStorage.removeItem('fidelity_ritorno_scontrino')
      } catch(e) { console.error(e) }
    }

    const agendaDaChiudere = sessionStorage.getItem('agenda_da_chiudere')
    if (agendaDaChiudere) {
      try {
        const { righe, id: idPrenotazione } = JSON.parse(agendaDaChiudere)
        agendaDaChiudereRef.current = idPrenotazione ?? null
        setTimeout(() => {
          caricaRigheEsterne(righe)
          apriScontrino()
        }, 300)
        sessionStorage.removeItem('agenda_da_chiudere')
      } catch(e) { console.error(e) }
    }
  }, [])



  // ── Numeri sui pulsanti Tavoli, Asporto e Agenda ───────────────────────
  // Sono indicatori, non dati su cui si decide: bastano ogni 10 secondi, e solo
  // mentre qualcuno guarda la pagina. Prima erano tre cicli da 5 secondi che si
  // scaricavano anche le righe: 36 richieste al minuto per ogni cassa accesa,
  // per tutto il servizio. Ora si chiede solo quanti sono (head: true).
  useEffect(() => {
    if (!NEGOZIO_ID) return
    // Si chiede solo per i moduli che il negozio ha davvero attivi: le condizioni
    // sono le stesse che decidono se il pulsante si vede (vedi piu' sotto nel JSX).
    const vuoiTavoli = impostazioni.tavoliAbilitati !== false
    const vuoiAsporto = !!impostazioni.asportoAbilitato
    const vuoiAgenda = !!impostazioni.agendaAbilitato
    if (!vuoiTavoli && !vuoiAsporto && !vuoiAgenda) {
      setTavoliOccupati(0)
      setAsportiAperti(0)
      setPrenotazioniOggi(0)
      return
    }
    let vivo = true
    const nascosta = () => typeof document !== 'undefined' && document.hidden

    async function contaBadge() {
      if (nascosta()) return
      const oggi = new Date().toISOString().split('T')[0]
      const [tav, asp, pre] = await Promise.all([
        vuoiTavoli
          ? supabase.from('tavoli').select('numero', { count: 'exact', head: true })
              .eq('negozio_id', NEGOZIO_ID).eq('stato', 'occupato')
          : Promise.resolve(null),
        vuoiAsporto
          ? supabase.from('asporti').select('id', { count: 'exact', head: true })
              .eq('negozio_id', NEGOZIO_ID).eq('stato', 'aperto')
          : Promise.resolve(null),
        vuoiAgenda
          ? supabase.from('prenotazioni').select('id', { count: 'exact', head: true })
              .eq('negozio_id', NEGOZIO_ID).eq('data', oggi).eq('stato', 'prenotato')
          : Promise.resolve(null),
      ])
      if (!vivo) return
      setTavoliOccupati(tav?.count || 0)
      setAsportiAperti(asp?.count || 0)
      setPrenotazioniOggi(pre?.count || 0)
    }

    contaBadge()
    const interval = setInterval(contaBadge, 10000)
    const alRitorno = () => { if (!nascosta()) contaBadge() }
    document.addEventListener('visibilitychange', alRitorno)
    return () => {
      vivo = false
      clearInterval(interval)
      document.removeEventListener('visibilitychange', alRitorno)
    }
  }, [NEGOZIO_ID, impostazioni.tavoliAbilitati, impostazioni.asportoAbilitato, impostazioni.agendaAbilitato])













  useEffect(() => {
    if (!NEGOZIO_ID || !impostazioni.fidelityAbilitato) return
    const soglia = impostazioni.fidelitySogliaPunti || 0
    const avviso = impostazioni.fidelityAvvisoPunti || 0
    if (soglia <= 0 || avviso <= 0) return
    supabase
      .from('fidelity_clienti')
      .select('punti')
      .eq('negozio_id', NEGOZIO_ID)
      .eq('attivo', true)
      .then(({ data }) => {
        const count = (data || []).filter(c => {
          const mancanti = soglia - c.punti
          return mancanti > 0 && mancanti <= avviso
        }).length
        setClientiFidelityInScadenza(count)
      })
  }, [NEGOZIO_ID, impostazioni])




  // Scontrini ancora da salvare su Supabase (coda locale): conteggio per l'avviso e ripresa automatica ogni 20 s.
  const [inCoda, setInCoda] = useState(0)
  useEffect(() => {
    if (!NEGOZIO_ID) return
    let attivo = true
    const giro = async () => {
      try {
        await sincronizzaCoda(NEGOZIO_ID, {
          salva: dati => salvaScontrinoDb(NEGOZIO_ID, dati),
          applicaEsito: (id, e) => aggiornaStatoRtScontrinoDb(NEGOZIO_ID, id, e.stato, e.numero, e.azzeramento),
        })
      } catch (e) {}
      if (attivo) setInCoda(contaCoda(NEGOZIO_ID))
    }
    giro()
    const t = setInterval(giro, 20000)
    return () => { attivo = false; clearInterval(t) }
  }, [NEGOZIO_ID])

  // Id dello scontrino dubbio che il cassiere sta ribattendo: quando nasce il nuovo
  // viene marcato "sostituito", cosi' non resta un doppione nello storico e nei totali.
  // Chiusura da ripetere quando il cassiere sceglie "Rifai lo scontrino":
  // metodo, resto e contatto dell'originale, cosi' la stampa riparte da sola.
  const [rifacimentoAuto, setRifacimentoAuto] = useState(null)
  // Chiuso il modale, l'automatismo si spegne: senza, la chiusura successiva
  // partirebbe da sola senza che nessuno l'abbia chiesta.
  useEffect(() => { if (!showChiusura) setRifacimentoAuto(null) }, [showChiusura])

  const idDaSostituire = useRef(null)
  // Chiusura da ripetere, in attesa che le righe entrino davvero nello stato.
  const rifacimentoInSospeso = useRef(null)
  // Entrate le righe, si passa dalla strada normale (handleChiudi): crea uno
  // scontrino nuovo con un id suo. Riusare quello vecchio farebbe scattare la
  // protezione contro il doppio tocco, e la stampa non partirebbe mai.
  useEffect(() => {
    if (!rifacimentoInSospeso.current || righe.length === 0) return
    const chiusura = rifacimentoInSospeso.current
    rifacimentoInSospeso.current = null
    setRifacimentoAuto({ ...chiusura, quando: Date.now() })
    handleChiudi()
  }, [righe])

  // "Rifai lo scontrino": l'avviso di stampa non riuscita lascia qui le righe da ribattere.
  useEffect(() => {
    const caricaDaRifare = () => {
      try {
        const salvato = sessionStorage.getItem(CHIAVE_DA_RIFARE)
        if (!salvato) return
        sessionStorage.removeItem(CHIAVE_DA_RIFARE)
        const letto = JSON.parse(salvato)
        // Formato nuovo: { righe, idDb }. Formato vecchio (scheda gia' aperta): solo le righe.
        const righeVecchie = Array.isArray(letto) ? letto : letto?.righe
        if (!Array.isArray(letto) && letto?.idDb) idDaSostituire.current = letto.idDb
        if (Array.isArray(righeVecchie) && righeVecchie.length > 0) ripristinaRighe(righeVecchie)
        // Il clic su "Rifai lo scontrino" e' gia' la conferma del cassiere, che ha
        // appena letto l'avviso e controllato la cassa: non si richiede nulla.
        // Qui le righe sono appena state rimesse e lo stato non e' ancora
        // aggiornato: si segna l'intenzione, la esegue l'effetto piu' sopra.
        if (!Array.isArray(letto) && letto?.chiusura && Array.isArray(righeVecchie) && righeVecchie.length > 0) {
          rifacimentoInSospeso.current = letto.chiusura
        }
      } catch (e) { console.error('Righe da rifare non caricate:', e) }
    }
    caricaDaRifare()
    window.addEventListener(EVENTO_RIFAI_SCONTRINO, caricaDaRifare)
    return () => window.removeEventListener(EVENTO_RIFAI_SCONTRINO, caricaDaRifare)
  }, [ripristinaRighe])

  // Carica config RT: prima dal negozio gia' in memoria (anche da copia locale),
  // poi aggiorna da Supabase appena risponde. Cosi' rtConfig non resta mai vuota senza rete.
  useEffect(() => {
    const iniziale = negozio?.rt_config
    if (iniziale?.config) setRtConfig(iniziale.config)
    if (iniziale?.mappatura) setRtMappatura(iniziale.mappatura)
    if (!NEGOZIO_ID) return
    supabase.from('negozi').select('rt_config').eq('id', NEGOZIO_ID).single().then(({ data }) => {
      //console.log('RT config caricata:', JSON.stringify(data?.rt_config))
      if (data?.rt_config?.config) setRtConfig(data.rt_config.config)
      if (data?.rt_config?.mappatura) setRtMappatura(data.rt_config.mappatura)
    }).catch(() => {})
    // Le dipendenze NON possono restare vuote: su un dispositivo nuovo, al primo
    // disegno della pagina il negozio non e' ancora risolto e useNegozioId()
    // restituisce l'identificativo di ripiego. La query partirebbe con quello e
    // non tornerebbe mai piu' a cercare la configurazione vera: rtConfig resterebbe
    // vuota per sempre, il pannello RT non comparirebbe, e alla riga dell'invio
    // tutta la stampa verrebbe saltata lasciando lo scontrino "emesso" senza che
    // la cassa abbia stampato niente. Rigira quando l'identificativo arriva davvero.
  }, [NEGOZIO_ID])

  // ── 3i: verifica che la cassa emetta davvero gli scontrini (comando 84F) ───
  const chiediNumeri3i = useCallback(async () => {
    const r = await callRT('3i', { ip: rtConfig.ip, porta: rtConfig.porta || 9600, azione: 'raw', dati: { cmd: '84F' } }, rtConfig.serviceIp)
    const risposta = r?.risposta
    // I firmware precedenti alla 4.1 non conoscono 84F: rispondono XOFF e lasciano
    // "ERRORE XON/XOFF 12" sul display finche' non arriva un Clear (manuale 3i, par. 3).
    if (!r?.ok || typeof risposta !== 'string' || !risposta.includes('@@')) {
      try {
        callRT('3i', { ip: rtConfig.ip, porta: rtConfig.porta || 9600, azione: 'raw', dati: { cmd: 'K' } }, rtConfig.serviceIp)
          .catch(() => {})
      } catch (e) {}
    }
    if (!r?.ok) throw new Error(r?.error || 'Cassa non raggiungibile')
    return risposta
  }, [rtConfig])

  // Versione dichiarata dalla cassa. Il comando 88F lo conoscono tutte le casse dalla 1.7
  // e non lascia errori sul display: si puo' chiedere senza rischi a ogni avvio.
  const chiediVersione3i = useCallback(async () => {
    const r = await callRT('3i', { ip: rtConfig.ip, porta: rtConfig.porta || 9600, azione: 'raw', dati: { cmd: '88F' } }, rtConfig.serviceIp)
    if (!r?.ok) throw new Error(r?.error || 'Cassa non raggiungibile')
    return parse88F(r.risposta)
  }, [rtConfig])

  // All'accensione si chiede alla cassa chi e', e solo dalla versione 4.1 in su le si manda
  // 84F. Sulle casse piu' vecchie 84F non esiste: prima si tentava lo stesso, e l'operatore
  // vedeva tre volte "ERRORE XON/XOFF 12" lampeggiare sul display.
  useEffect(() => {
    if (!(rtConfig?.attivo && rtConfig?.ip && rtConfig.marca === '3i')) return
    let annullato = false
    chiediVersione3i()
      .then(stato => {
        if (annullato) return
        if (stato?.versione) console.log('Cassa 3i:', stato.matricola, '-', stato.versione)
        if (versioneSupporta84F(stato?.versione) === false) { escludiVerifica(); return }
        sincronizzaBase(chiediNumeri3i, { ip: rtConfig.ip })
      })
      .catch(() => { if (!annullato) escludiVerifica() })
    return () => { annullato = true }
  }, [rtConfig, chiediNumeri3i, chiediVersione3i])

  // Segna l'esito della stampa: se lo scontrino e' ancora in coda locale (non salvato) l'esito viene annotato in coda
  // e applicato al salvataggio; altrimenti aggiorna subito il database.
  function aggiornaStatoRtOCoda(idScontrino, stato, numero, azzeramento, motivo = null) {
    if (!idScontrino) return
    if (esitoInCoda(NEGOZIO_ID, idScontrino, { stato, numero, azzeramento })) return
    aggiornaStatoRtScontrinoDb(NEGOZIO_ID, idScontrino, stato, numero, azzeramento, motivo)
  }

  function esitoStampa3i(r, idScontrino, dati, avvisoGiaMostrato = false) {
    if (r.esito === 'non_verificabile') {
      console.log('Verifica scontrino 3i non possibile:', r.motivo)
      // Lo stato resta vuoto, perche' non e' un allarme: lo scontrino e' uscito,
      // e' la verifica che non si puo' fare. Il motivo pero' si salva, altrimenti
      // di una cassa che non risponde all'84F non resta traccia da nessuna parte.
      salvaMotivoRtDb(NEGOZIO_ID, idScontrino, 'non verificabile: ' + (r.motivo || 'senza motivo'))
      return
    }
    // Il dubbio nasce "in_attesa": lo storico non lo mostra finche' il cassiere non
    // decide (OK = da_verificare, Rifai = sostituito). Senza, comparirebbe nei totali
    // di chi guarda lo storico da un altro dispositivo mentre l'avviso e' ancora aperto.
    const stato = r.esito === 'emesso' ? 'emesso' : r.esito === 'non_emesso' ? 'non_emesso' : 'in_attesa'
    aggiornaStatoRtOCoda(idScontrino, stato, r.numero ?? null, r.azzeramento ?? null, r.motivo || null)
    if (r.esito !== 'emesso' && !(r.esito === 'cassa_non_risponde' && avvisoGiaMostrato)) segnalaProblemaStampa({ esito: r.esito, ...dati, idDb: idScontrino, negozioId: NEGOZIO_ID })
  }

  // ── RCH / Ditron: controlla che la cassa abbia accettato lo scontrino ───────
  // Non si puo' rileggere il numero scontrino come con la 3i: si giudica la risposta del comando.
  // Ritorna true se la cassa ha accettato; altrimenti segna lo scontrino e mostra l'avviso rosso.
  function esitoStampaGenerico(res, marca, idScontrino, dati) {
    let r = res
    if (r?.ok && marca !== 'rch' && typeof r.risposta === 'string' && /\b(err|errore|error|ko|nak)\b/i.test(r.risposta)) {
      r = { ok: false, error: 'Risposta della cassa: ' + r.risposta.trim() }
    }
    if (r?.ok) return true
    const msg = r?.error || 'nessuna risposta dalla cassa'
    // Dubbio: la cassa potrebbe aver stampato (carta finita = completa da sola; nessuna risposta; servizio spento)
    const incerto = r?.codice === 'carta_finita' || r?.codice === 'coperchio_aperto' ||
      /raggiungibile|timeout|non risponde|failed to fetch|networkerror|risposta non valida/i.test(msg)
    console.error('Scontrino ' + marca + ' NON confermato dalla cassa:', msg)
    aggiornaStatoRtOCoda(idScontrino, incerto ? 'in_attesa' : 'non_emesso', null, null, msg)
    const tipoRt = r?.codice === 'carta_finita' ? 'carta_finita'
      : r?.codice === 'coperchio_aperto' ? 'coperchio_aperto'
      : incerto ? 'non_risponde' : 'rifiutato'
    segnalaProblemaStampa({ esito: incerto ? 'cassa_non_risponde' : 'non_emesso', tipoRt, ...dati, dettaglio: msg, idDb: idScontrino, negozioId: NEGOZIO_ID })
    return false
  }

  // ── Suono a ogni tocco ────────────────────────────────────
  useEffect(() => ascoltaTocchi(), [])

  // ── Avviso mezzanotte ──────────────────────────────────────────────────
  useEffect(() => {
    const check = () => {
      const now = new Date()
      if (now.getHours() === 23 && now.getMinutes() === 50 && now.getSeconds() === 0) {
        setShowAvvisoMezzanotte(true)
        // suono beep
        try {
          const ctx = new (window.AudioContext || window.webkitAudioContext)()
          const osc = ctx.createOscillator()
          const gain = ctx.createGain()
          osc.connect(gain); gain.connect(ctx.destination)
          osc.frequency.value = 880
          gain.gain.setValueAtTime(0.3, ctx.currentTime)
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 1.5)
          osc.start(ctx.currentTime)
          osc.stop(ctx.currentTime + 1.5)
        } catch {}
      }
    }
    const interval = setInterval(check, 1000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    const handler = (e) => {
      if (showChiusura || showConfirmAnnulla || showSuccesso || showAvvisoMezzanotte) return
      // Ignora se si sta digitando in un input/select
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return
      if (e.key >= '0' && e.key <= '9') pressDigit(e.key)
      else if (e.key === 'Backspace') pressClear()
      else if (e.key === 'Escape') {
        if (righe.length > 0) setShowConfirmAnnulla(true)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [showChiusura, showConfirmAnnulla, showSuccesso, showAvvisoMezzanotte, pressDigit, pressClear, righe])

  function handleRepartoClick(reparto) {
    if (inputCents > 0) { aggiungiRiga(reparto); return }
    if (repartoAttivo === reparto.id && pannelloProdotti) { setPannelloProdotti(false); return }
    setRepartoAttivo(reparto.id)
    setPannelloProdotti(true)
  }

  function handleSottorepartoClick(reparto, sr) {
    aggiungiRiga(reparto, sr)
  }

  async function handleChiudi() {
    // Mai un documento con totale zero o negativo (es. prodotto tolto dopo uno sconto)
    if (righe.length > 0 && totale <= 0) return
    if (righe.length === 0) return

    // Controlla giacenze insufficienti leggendo dal DB
    if (impostazioni.magazzinoAbilitato) {
      const prodottiConGiacenza = righe.filter(r => r.sottoRepartoId)
      if (prodottiConGiacenza.length > 0) {
        const ids = [...new Set(prodottiConGiacenza.map(r => r.sottoRepartoId))]
        const { data: prodottiDb } = await supabase
          .from('prodotti')
          .select('id, giacenza, giacenza_minima')
          .in('id', ids)

        const giacenzeMap = {}
        for (const p of prodottiDb || []) giacenzeMap[p.id] = p

        // Aggrega quantità per prodotto
        const qtaPerProdotto = {}
        for (const r of righe) {
          if (r.sottoRepartoId) {
            qtaPerProdotto[r.sottoRepartoId] = (qtaPerProdotto[r.sottoRepartoId] || 0) + r.quantita
          }
        }

        const insufficienti = []
        for (const [id, qta] of Object.entries(qtaPerProdotto)) {
          const p = giacenzeMap[id]
          if (p && p.giacenza !== null && p.giacenza < qta) {
            const riga = righe.find(r => r.sottoRepartoId === id)
            insufficienti.push({ nome: riga?.nome || id, giacenza: p.giacenza, quantita: qta })
          }
        }

        if (insufficienti.length > 0) {
          setGiacenzaInsuff(insufficienti)
          return
        }
      }
    }

    setRigheBackup([...righe])
    const sc = chiudiScontrino()
    const c = incrementaScontrino()
    setContatori(getContatori())
    const scConNumeri = { ...sc, numeroScontrino: c.scontrini, numeroChiusure: c.chiusure }
    setScontrinoCorrente(scConNumeri)
    setShowChiusura(true)
  }

  function handleAnnullaChiusura() {
    ripristinaRighe(righeBackup)
    setRigheBackup([])
    setShowChiusura(false)
  }

  async function handleConfermAnnulla() {
    // Chiudi asporto pendente se presente
    const asportoDaChiudere = sessionStorage.getItem('asporto_da_chiudere')
    let righeAsporto = null
    let totaleAsporto = 0
    if (asportoDaChiudere) {
      try {
        const parsed = JSON.parse(asportoDaChiudere)
        righeAsporto = parsed.righe || []
        totaleAsporto = righeAsporto.reduce((s, r) => s + (r.totaleRiga || 0), 0)
        const { chiudiAsportoDb } = await import('@/lib/supabase-db')
        await chiudiAsportoDb(NEGOZIO_ID, parsed.id)
        sessionStorage.removeItem('asporto_da_chiudere')
       
      } catch(e) {}
    }

    // Salva annullo se scontrino è aperto (anche se vuoto)
    if (scontrinoAperto) {
      const righeEffettive = righe.length > 0 ? righe : (righeAsporto || [])
      const totaleEffettivo = righe.length > 0 ? totale : totaleAsporto
      salvaAnnulloDb(NEGOZIO_ID, {
        totale: totaleEffettivo,
        operatoreId: user?.id || null,
        operatoreNome: user?.name || null,
        righe: righeEffettive,
      })
    }
    tavoloDaChiudereRef.current = null
    agendaDaChiudereRef.current = null
    try { sessionStorage.removeItem('tavolo_da_chiudere'); sessionStorage.removeItem('cassa_tavolo') } catch {}
    annullaTutto()
    
    setShowConfirmAnnulla(false)
  }


  // Dopo uno scontrino da tavolo, torna ai tavoli
  useEffect(() => {
    if (!showSuccesso) return
    setTimeout(() => {
      try { if (sessionStorage.getItem('riapri_tavolo')) router.push('/tavoli') } catch {}
    }, 1200)
  }, [showSuccesso])



  // Copia di cortesia via email: va chiamata SOLO dopo che la cassa ha confermato lo scontrino.
  async function inviaEmailCliente(info) {
    const d = info?.emailDaInviare
    if (!d?.destinatario) return
    try {
      const res = await fetch('/api/invia-scontrino', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(d),
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
    } catch (e) {
      console.error('Email scontrino NON inviata:', e)
      window.alert('Lo scontrino è stato emesso, ma l\'email a ' + d.destinatario + ' NON è stata inviata. Controlla l\'indirizzo.')
    }
  }

  // Alla cassa (scontrino parlante) va solo un codice fiscale (16 caratteri) o una partita IVA (11 cifre).
  // Email, telefono o testo libero NON vanno mai inviati: la cassa li rifiuta o stampa un documento sbagliato.
  function cfPivaPerCassa(testo) {
    const t = String(testo || '').trim().toUpperCase()
    return (/^[A-Z0-9]{16}$/.test(t) || /^\d{11}$/.test(t)) ? t : null
  }

  async function handleSuccesso(info) {
    // Protezione doppio tocco: lo stesso scontrino (stesso id) non viene elaborato due volte.
    if (info?.id && ultimoScontrinoElaborato.current === info.id) {
      console.warn('Doppio tocco ignorato per lo scontrino', info.id)
      return
    }
    ultimoScontrinoElaborato.current = info?.id || null

    // Chiudi tavolo su Supabase se scontrino viene da un tavolo




    const tavoloInfo = tavoloDaChiudereRef.current
    if (tavoloInfo) {
      let tavoloAperto = false
      try {
        if (tavoloInfo.romana) {
          // Pagamento di una quota alla romana
          const righeQuota = (scontrinoCorrente?.righe || []).filter(r => r.quotaTavolo === tavoloInfo.numero)
          const importoQuota = righeQuota.reduce((s, r) => s + r.totaleRiga, 0)
          if (importoQuota > 0) {
            const esito = await registraQuotaRomanaDb(NEGOZIO_ID, tavoloInfo.numero, {
              persone: tavoloInfo.romana.persone,
              quote: tavoloInfo.romana.quote,
              importo: importoQuota,
            })
            if (esito.ok && !esito.chiuso) tavoloAperto = true
            if (!esito.ok) {
              console.error('Registrazione quota fallita:', tavoloInfo.numero)
              window.alert(`Pagamento confermato, ma la quota del tavolo ${tavoloInfo.numero} non è stata registrata. Controllalo.`)
            } else if (esito.chiuso) {
              await salvaStoricoTavolo(NEGOZIO_ID, {
                numero: tavoloInfo.numero,
                righe: esito.righe,
                coperti: tavoloInfo.coperti || 0,
                apertoAlle: tavoloInfo.apertoAlle || null,
              })
            }
          }
        } else {
          // Pagamento normale o per prodotti
          const incassate = (scontrinoCorrente?.righe || []).filter(r => r.importo > 0)
          const esito = await scalaRigheTavoloDb(
            NEGOZIO_ID, tavoloInfo.numero,
            incassate.map(r => ({ id: r.idOrigine ?? r.id, quantita: r.quantita }))
          )
          if (esito.ok && !esito.chiuso) tavoloAperto = true
          if (!esito.ok) {
            console.error('Aggiornamento tavolo fallito:', tavoloInfo.numero)
            window.alert(`Pagamento confermato, ma il tavolo ${tavoloInfo.numero} non è stato aggiornato. Controllalo.`)
          } else if (esito.tolte > 0) {
            await salvaStoricoTavolo(NEGOZIO_ID, {
              numero: tavoloInfo.numero,
              righe: incassate,
              coperti: esito.chiuso ? (tavoloInfo.coperti || 0) : 0,
              apertoAlle: tavoloInfo.apertoAlle || null,
            })
          }
        }
      } catch (e) { console.error('Chiusura tavolo fallita:', e) }
      try { if (tavoloAperto) sessionStorage.setItem('riapri_tavolo', JSON.stringify({ numero: tavoloInfo.numero, conto: !!tavoloInfo.romana, ts: Date.now() })) } catch {}
      tavoloDaChiudereRef.current = null
      try { sessionStorage.removeItem('cassa_tavolo') } catch {}
    }

    // Chiudi asporto se viene da asporto
    const asportoDaChiudere = sessionStorage.getItem('asporto_da_chiudere')
    if (asportoDaChiudere) {
      try {
        const { id } = JSON.parse(asportoDaChiudere)
        const { chiudiAsportoDb } = await import('@/lib/supabase-db')
        await chiudiAsportoDb(NEGOZIO_ID, id)
        sessionStorage.removeItem('asporto_da_chiudere')
      } catch(e) {}
    }

    
  // Chiudi prenotazione Agenda (solo a pagamento confermato)
  const agendaId = agendaDaChiudereRef.current
  if (agendaId) {
    try {
      const { chiudiPrenotazioneDb } = await import('@/lib/supabase-db')
      const okAgenda = await chiudiPrenotazioneDb(NEGOZIO_ID, agendaId)
      if (!okAgenda) console.error('Prenotazione Agenda non chiusa:', agendaId)
    } catch (e) { console.error('Chiusura prenotazione Agenda fallita:', e) }
    agendaDaChiudereRef.current = null
  }

  // Salva nello storico su Supabase.
  // Prima lo scontrino va nella coda locale con un id nostro (uguale a quello che avra' nel database):
  // se il salvataggio non riesce resta in coda e viene ripreso in automatico (vedi coda-scontrini.js).
  let idScontrinoDb = null
  let ticketScontrino = null
  // Tempo massimo condiviso (3 s) per salvataggio e giacenze: oltre, la stampa parte lo stesso e il resto continua in background.
  const scadenzaAttesa = Date.now() + 3000
  const restoAttesa = () => Math.max(0, scadenzaAttesa - Date.now())
  const idClient = nuovoIdScontrino()
  try {
    const datiSalvataggio = {
      id: idClient,
      timestamp: new Date().toISOString(),
      righe: (scontrinoCorrente?.righe || []).map(r => ({ ...r, idRiga: nuovoIdScontrino() })),
      totale: info.totale,
      metodo: info.metodo === 'cortesia' ? 'contanti' : info.metodo,
      resto: info.resto || 0,
      contatto: info.contatto || null,
      numeroScontrino: scontrinoCorrente?.numeroScontrino || 1,
      operatoreId: user?.id || null,
      operatoreNome: user?.name || null,
    }
    idScontrinoDb = idClient // l'id nel database sara' questo: serve subito per segnare l'esito della stampa
    // Il dubbio che il cassiere ha scelto di ribattere esce da storico e totali: da qui
    // in poi la riga nuova esiste, quindi la vecchia e' un doppione certo.
    if (idDaSostituire.current) {
      aggiornaStatoRtOCoda(idDaSostituire.current, 'sostituito', null, null, 'rifatto dal cassiere')
      idDaSostituire.current = null
    }
    if (!accodaScontrino(NEGOZIO_ID, { id: idClient, creato: Date.now(), dati: datiSalvataggio })) {
      console.error('⚠️ ATTENZIONE: coda locale non scrivibile: se il salvataggio fallisce lo scontrino non resta in coda')
    }
    // Il completamento (anche tardivo) toglie lo scontrino dalla coda e applica l'esito annotato nel frattempo.
    const salvataggio = salvaScontrinoDb(NEGOZIO_ID, datiSalvataggio).then(idSalvato => {
      if (idSalvato) {
        const tolto = togliDallaCoda(NEGOZIO_ID, idClient)
        if (tolto && tolto.esito) aggiornaStatoRtScontrinoDb(NEGOZIO_ID, idClient, tolto.esito.stato, tolto.esito.numero, tolto.esito.azzeramento)
        console.log('✓ Scontrino salvato su Supabase, id:', idSalvato)
      } else {
        console.error('⚠️ ATTENZIONE: scontrino NON ancora salvato su Supabase: resta nella coda locale e viene ripreso in automatico')
      }
      setInCoda(contaCoda(NEGOZIO_ID))
      return idSalvato
    }).catch(e => {
      console.error('⚠️ ATTENZIONE: errore nel salvataggio dello scontrino (resta nella coda locale):', e)
      setInCoda(contaCoda(NEGOZIO_ID))
      return null
    })
    const esitoAttesa = await attendiMax(salvataggio, restoAttesa())
    if (esitoAttesa === '__scaduto__') console.warn('Salvataggio scontrino lento: la stampa parte senza aspettare (resta in coda locale finche non e salvato)')
  } catch (e) {
    console.error('⚠️ ATTENZIONE: errore nel salvataggio dello scontrino (resta nella coda locale):', e)
  }
  setInCoda(contaCoda(NEGOZIO_ID))

    setContatori(getContatori())
    setShowChiusura(false)
    setShowSuccesso(info)
    setRigheBackup([])
    resetScontrinoAperto()
    bipChiusura()

    
      // Scala giacenze magazzino. Tempo massimo condiviso: senza rete la stampa non aspetta.
      // (Offline le giacenze NON vengono scalate: da gestire nel passo C con una coda.)
      if (impostazioni.magazzinoAbilitato) {
        const scalaGiacenze = async () => {
        const avvisi = []
        const righeConGiacenza = (scontrinoCorrente?.righe || []).filter(r => r.giacenza !== null && r.giacenza !== undefined)
        if (righeConGiacenza.length > 0) {
          // Rileggo la giacenza VERA dal database proprio ora, invece di fidarmi del
          // valore congelato nel carrello da quando la pagina cassa è stata aperta.
          // Prodotto vero: una riga staccata (aggiunta/rimozione su 1 unità) ha un id nuovo, l'originale è in idOrigine.
          const prodottoDi = r => r.sottoRepartoId ?? r.idOrigine ?? r.id
          // Più righe dello stesso prodotto (riga originale + riga staccata): quantità sommate, una sola scrittura.
          const perProdotto = new Map()
          for (const r of righeConGiacenza) {
            const pid = prodottoDi(r)
            if (!perProdotto.has(pid)) perProdotto.set(pid, { nome: r.nome, quantita: 0, giacenzaCarrello: r.giacenza, giacenzaMinima: r.giacenzaMinima })
            perProdotto.get(pid).quantita += r.quantita
          }
          const ids = [...perProdotto.keys()]
          const { data: prodottiFreschi } = await supabase
            .from('prodotti')
            .select('id, giacenza')
            .in('id', ids)
          const giacenzaAttuale = new Map()
          for (const p of prodottiFreschi || []) giacenzaAttuale.set(p.id, p.giacenza)

          for (const [pid, p] of perProdotto) {
            const giacenzaCorrente = giacenzaAttuale.get(pid) ?? p.giacenzaCarrello
            const nuovaGiacenza = Math.max(0, giacenzaCorrente - p.quantita)
            await aggiornaGiacenza(NEGOZIO_ID, pid, p.nome, 'vendita', p.quantita, nuovaGiacenza)
            if (p.giacenzaMinima != null && nuovaGiacenza <= p.giacenzaMinima) {
              avvisi.push({ nome: p.nome, giacenza: nuovaGiacenza, minima: p.giacenzaMinima })
            }
          }
        }
        if (avvisi.length > 0) setAvvisoMagazzino(avvisi)
        }
        await attendiMax(scalaGiacenze().catch(e => console.error('Giacenze non aggiornate:', e)), restoAttesa())
      }

    // Se non c'e' una cassa attiva non c'e' nessuna conferma da aspettare: la copia parte subito
    if (!(rtConfig?.attivo && rtConfig?.ip && scontrinoCorrente?.righe?.length > 0)) inviaEmailCliente(info)

    // Copia delle righe: se la cassa non stampa, l'avviso permette di rifare lo scontrino
    // senza ribattere tutto. Copia piatta: da qui in poi le righe non vengono piu' toccate.
    const righeDaRifare = (scontrinoCorrente?.righe || []).map(r => ({ ...r }))

    // Stampa su RT se configurato
    let stampaRtConfermata = false // RCH/Ditron: true dopo che la cassa ha accettato lo scontrino principale
    if (rtConfig?.attivo && rtConfig?.ip && scontrinoCorrente?.righe?.length > 0) {
      try {
        if (rtConfig.marca === '3i' || rtConfig.marca === 'edit') {
          // 3i Solution e E.D.It — stesso dialetto XON/XOFF (origine Sarema).
          // Le differenze fra le due marche sono marcate qui sotto una per una.
          let cmd = ''
          const mappatura = rtMappatura || {}



          for (const riga of scontrinoCorrente.righe) {
            // Salta righe sconto — le gestiamo separatamente
            if (riga.repartoId === null && riga.importo < 0) continue
            const reparto = mappatura[riga.repartoId]?.numeroRt || 1
            const importoCents = Math.round(riga.importo)
            const descr = soloAscii(riga.nome || '').replace(/"/g, '').substring(0, 38)
            if (riga.quantita > 1) {
              cmd += `"${descr}"${riga.quantita}*${importoCents}H${reparto}R`
            } else {
              cmd += `"${descr}"${importoCents}H${reparto}R`
            }
            // Stampa la nota (aggiunte/rimozioni) come riga descrittiva aggiuntiva sullo scontrino fiscale
            if (riga.nota) {
              const prefisso = riga.nota.match(/^([+-])/)?.[1] || ''
              const corpo = riga.nota.replace(/^([+-])\s*/, '')
              for (const voce of corpo.split(', ')) {
                const nota = soloAscii(`${prefisso} ${voce}`).replace(/"/g, '').substring(0, 38)
                cmd += `"  >> ${nota}"@`
              }
            }
          }




          // Applica sconti sul subtotale
          const righeSconto = scontrinoCorrente.righe.filter(r => r.repartoId === null && r.importo < 0)
          if (righeSconto.length > 0) {
            cmd += '='  // subtotale
            for (const sconto of righeSconto) {
              const scontoCents = Math.abs(Math.round(sconto.importo))
              if (sconto.nome.includes('%')) {
                // Sconto percentuale: formato 10.00*2M
                const perc = sconto.nome.match(/(\d+(?:\.\d+)?)%/)?.[1] || '0'
                cmd += `${perc}*2M`
              } else {
                // Sconto in euro: formato 150H4M
                cmd += `${scontoCents}H4M`
              }
            }
          }
         /* if (info.metodo === 'carta') {
            cmd += '3T'
          } else if (info.metodo === 'cortesia' || info.metodo === 'contanti') {*/

          if (info.metodo === 'carta') {
            cmd += '3T'
          } else if (info.metodo === 'nonriscosso') {
            // 3i: 102T. Su EDIT Zero Top il non riscosso e' la forma 2 (T.Vari):
            // 102T e 104T sono estensioni 3i e sulle EDIT non esistono.
            cmd += rtConfig.marca === 'edit' ? '2T' : '102T'
          } else if (info.metodo === 'seguefattura') {
            cmd += rtConfig.marca === 'edit' ? '2T' : '104T'
          } else if (info.metodo === 'cortesia' || info.metodo === 'contanti') {


            // Contanti o cortesia — stesso trattamento
            const contantiCents = info.totale + (info.resto || 0)
            if (contantiCents > info.totale) {
              cmd += `${contantiCents}H1T`
            } else {
              cmd += '1T'
            }
            // Apertura cassetto
            if (info.metodo === 'contanti') {
              cmd += 'a'
            }
          }





          // Il ticket a numero crescente serve alla verifica 84F, che e' solo delle 3i:
          // su EDIT la conferma la da' il service confrontando 42F prima e dopo.
          if (rtConfig.marca === '3i') ticketScontrino = registraInvio()
          const portaRt = rtConfig.porta || (rtConfig.marca === 'edit' ? 8000 : 9600)
          const rispostaScontrino = await callRT(rtConfig.marca, { ip: rtConfig.ip, porta: portaRt, azione: 'raw', dati: { cmd } }, rtConfig.serviceIp)

          // Stampa scontrino di cortesia se richiesto (cortesia o carta con modulo abilitato)
          console.log('metodo:', info.metodo, 'cortesiaAbilitato:', impostazioni.cortesiaAbilitato)
          if (info.metodo === 'cortesia' || (info.metodo === 'carta' && impostazioni.cortesiaAbilitato)) {
            let cmdCortesia = 'j'
            for (const riga of scontrinoCorrente.righe) {
              if (riga.importo < 0) continue
              const descr = soloAscii(riga.nome || '').replace(/"/g, '').substring(0, 38)
              const qta = riga.quantita > 1 ? `${riga.quantita}x ` : ''
              cmdCortesia += `"${qta}${descr}"@`
              if (riga.nota) {
                const prefisso = riga.nota.match(/^([+-])/)?.[1] || ''
                const corpo = riga.nota.replace(/^([+-])\s*/, '')
                for (const voce of corpo.split(', ')) {
                  const nota = soloAscii(`${prefisso} ${voce}`).replace(/"/g, '').substring(0, 38)
                  cmdCortesia += `"  >> ${nota}"@`
                }
              }}
            cmdCortesia += 'J'
            let rispostaCortesia = null
            for (let tentativo = 0; tentativo < 10; tentativo++) {
              await new Promise(r => setTimeout(r, 1500))
              try {
                rispostaCortesia = await callRT(rtConfig.marca, { ip: rtConfig.ip, porta: portaRt, azione: 'raw', dati: { cmd: cmdCortesia } }, rtConfig.serviceIp)
                if (rispostaCortesia?.ok !== false) break
              } catch (e) {
                console.log(`🧾 Tentativo ${tentativo + 1} cortesia 3i fallito, riprovo...`, e.message)
              }
            }
            console.log('🧾 Risposta cassa 3i per scontrino cortesia:', JSON.stringify(rispostaCortesia))
          }

          // Verifica che la cassa abbia DAVVERO emesso lo scontrino (comando 84F).
          // Avviene in background: il cassiere non aspetta niente.
          const datiScontrino = { totale: info.totale, metodo: info.metodo, resto: info.resto || 0, contatto: info.contatto || null, ora: new Date().toISOString(), righe: righeDaRifare }
          // Il messaggio cambia a seconda di chi parla con la cassa (servizio sul PC,
          // canale dell'app, browser): si riconoscono tutte le forme di "non risponde".
          // "nessun servizio" e "mai presa in carico" li scrive il rimbalzo via Supabase
          // quando in negozio non c'e' nessuno che raccolga la richiesta (cervellino
          // spento o senza rete). Senza, il programma proseguiva come se la cassa
          // avesse risposto, la verifica 84F falliva e usciva "non verificabile":
          // nessun avviso al cassiere, con la cassa che non aveva stampato niente.
          const erroreDiRete = /raggiungibile|refused|econnrefused|ehostunreach|etimedout|unreachable|timeout|failed to (connect|fetch)|networkerror|network is|socket|nessun servizio|mai presa in carico/i
          if (rtConfig.marca === 'edit') {
            // Su EDIT il service ha gia' verificato il documento con 42F: se risponde
            // ok, lo scontrino e' uscito davvero. Niente verifica 84F, che e' 3i.
            if (!esitoStampaGenerico(rispostaScontrino, 'edit', idScontrinoDb, datiScontrino)) return
          } else if (rispostaScontrino?.ok === false && erroreDiRete.test(rispostaScontrino?.error || '')) {
            annullaInvio(ticketScontrino)
            esitoStampa3i({ esito: 'cassa_non_risponde', motivo: rispostaScontrino?.error }, idScontrinoDb, datiScontrino)
          } else {
            let avvisoAnticipato = false
            verificaScontrino({
              ticket: ticketScontrino,
              chiediNumeri: chiediNumeri3i,
              onSilenzio: () => {
                avvisoAnticipato = true
                segnalaProblemaStampa({ esito: 'cassa_non_risponde', ...datiScontrino, idDb: idScontrinoDb, negozioId: NEGOZIO_ID })
              },
              onEsito: r => {
                esitoStampa3i(r, idScontrinoDb, datiScontrino, avvisoAnticipato)
                // emesso = confermato dalla cassa; non_verificabile = nessun segnale di errore (come per l'avviso rosso)
                if (r?.esito === 'emesso' || r?.esito === 'non_verificabile') inviaEmailCliente(info)
                else if (info?.emailDaInviare) console.warn('Email NON inviata: la cassa non ha confermato lo scontrino (' + r?.esito + ')')
              },
            })
          }
        } else if (rtConfig.marca === 'rch') {






          // RCH Print!F — HTTP XML
          const comandi = []
          for (const riga of scontrinoCorrente.righe) {
            if (riga.repartoId === null && riga.importo < 0) continue
            const ivaIndice = rtMappatura[riga.repartoId]?.ivaIndice || 1
            const importoCents = Math.round(riga.importo)
            const descr = (riga.nome || '').replace(/[()\/]/g, ' ').substring(0, 36)
            if (riga.quantita > 1) {
              comandi.push(`=R${ivaIndice}/$${importoCents}/*${riga.quantita}/(${descr})`)
            } else {
              comandi.push(`=R${ivaIndice}/$${importoCents}/(${descr})`)
            }
          }


          // Sconti RCH
          const righeSconto = scontrinoCorrente.righe.filter(r => r.repartoId === null && r.importo < 0)
          if (righeSconto.length > 0) {
            comandi.push('=S')
            for (const sconto of righeSconto) {
              const scontoCents = Math.abs(Math.round(sconto.importo))
              if (sconto.nome.includes('%')) {
                const perc = sconto.nome.match(/(\d+(?:\.\d+)?)%/)?.[1] || '0'
                comandi.push(`=%-/$${perc}`)
              } else {
                comandi.push(`=V-/$${scontoCents}`)
              }
            }
          }
          // Pagamento
          if (info.metodo === 'carta') {
            comandi.push('=T4')
          } else if (info.metodo === 'cortesia' || info.metodo === 'contanti') {
            const contantiCents = info.totale + (info.resto || 0)
            if (contantiCents > info.totale) {
              comandi.push(`=T1/$${contantiCents}`)
            } else {
              comandi.push('=T1')
            }
          }

          const resRch = await callRT('rch', { ip: rtConfig.ip, porta: rtConfig.porta || 80, comandi }, rtConfig.serviceIp)
          if (!esitoStampaGenerico(resRch, 'rch', idScontrinoDb, { totale: info.totale, metodo: info.metodo, resto: info.resto || 0, contatto: info.contatto || null, ora: new Date().toISOString(), righe: righeDaRifare })) return
          stampaRtConfermata = true

          // Stampa scontrino di cortesia RCH
          if (info.metodo === 'cortesia' || (info.metodo === 'carta' && impostazioni.cortesiaAbilitato)) {
            const comandiCortesia = ['=C0']
            for (const riga of scontrinoCorrente.righe) {
              if (riga.importo < 0) continue
              const descr = (riga.nome || '').replace(/[()\/]/g, ' ').substring(0, 36)
              const qta = riga.quantita > 1 ? `${riga.quantita}x ` : ''
              comandiCortesia.push(`="/?A/(${qta}${descr})`)
            }
            comandiCortesia.push('=C1')
            await new Promise(r => setTimeout(r, 1000))
            await callRT('rch', { ip: rtConfig.ip, porta: rtConfig.porta || 80, comandi: comandiCortesia }, rtConfig.serviceIp)
          }
        } else {
          // Ditron — TCP
          const righeConRt = scontrinoCorrente.righe.map(riga => ({
            ...riga,
            numeroRepartoRt: rtMappatura[riga.repartoId]?.numeroRt || 1,
          }))






          const resDitron = await callRT('ditron', { ip: rtConfig.ip, porta: rtConfig.porta, azione: 'scontrino', dati: { righe: righeConRt, metodo: info.metodo === 'cortesia' ? 'contanti' : info.metodo, totale: info.totale, resto: info.resto || 0, contatto: cfPivaPerCassa(info.contatto) } }, rtConfig.serviceIp)
          console.log('📟 Risposta Ditron (scontrino):', JSON.stringify(resDitron))
          if (!esitoStampaGenerico(resDitron, 'ditron', idScontrinoDb, { totale: info.totale, metodo: info.metodo, resto: info.resto || 0, contatto: info.contatto || null, ora: new Date().toISOString(), righe: righeDaRifare })) return
          stampaRtConfermata = true

          // Stampa scontrino di cortesia se richiesto (cortesia o carta con modulo abilitato)
          if (info.metodo === 'cortesia' || (info.metodo === 'carta' && impostazioni.cortesiaAbilitato)) {
            let cmdCortesia = 'j'
            for (const riga of scontrinoCorrente.righe) {
              if (riga.importo < 0) continue
              const descr = (riga.nome || '').replace(/"/g, '').substring(0, 38)
              const qta = riga.quantita > 1 ? `${riga.quantita}x ` : ''
              cmdCortesia += `"${qta}${descr}"@`
              if (riga.nota) {
                const nota = riga.nota.replace(/"/g, '').replace(/^([+-])/, '$1 ').substring(0, 38)
                cmdCortesia += `"  >> ${nota}"@`
              }
            }
            cmdCortesia += 'J'
            await new Promise(r => setTimeout(r, 9000))
            const rispostaCortesia = await callRT('ditron', { ip: rtConfig.ip, porta: rtConfig.porta || 9600, azione: 'raw', dati: { cmd: cmdCortesia } }, rtConfig.serviceIp)
            console.log('🧾 Risposta cassa per scontrino cortesia:', JSON.stringify(rispostaCortesia))
          }
        }
        // RCH / Ditron: se si arriva qui la cassa ha accettato lo scontrino (altrimenti c'e' stato un return)
        if (rtConfig.marca !== '3i') inviaEmailCliente(info)
      } catch(e) {
        console.error('Errore stampa RT:', e)
        // Errore dopo la conferma (es. solo lo scontrino di cortesia): lo scontrino principale c'e', la mail parte
        if (rtConfig?.marca !== '3i' && stampaRtConfermata) inviaEmailCliente(info)
        if (rtConfig?.marca !== '3i' && !stampaRtConfermata) esitoStampaGenerico({ ok: false, error: 'Servizio locale non raggiungibile: ' + (e?.message || e) }, rtConfig?.marca, idScontrinoDb, { totale: info.totale, metodo: info.metodo, resto: info.resto || 0, contatto: info.contatto || null, ora: new Date().toISOString(), righe: righeDaRifare })
        if (rtConfig?.marca === '3i') annullaInvio(ticketScontrino)
        if (rtConfig?.marca === '3i') esitoStampa3i({ esito: 'cassa_non_risponde' }, idScontrinoDb, { totale: info.totale, metodo: info.metodo, resto: info.resto || 0, contatto: info.contatto || null, ora: new Date().toISOString(), righe: righeDaRifare })
     
      }
    }
  }
  







  return (
    <>
    <Head><link rel="manifest" href="/manifest-cassa.json" /></Head>
  <div className={styles.page}>

      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <div className={styles.logoMark}>🧾</div>
          <div>
            <div className={styles.logoName}>DigitalCase</div>
            <div className={styles.headerUser}>{user?.name} · {user?.role === 'owner' ? 'Admin' : 'Cassiere'}</div>
          </div>
        </div>
        <div className={styles.headerCenter}>
          {errore && <div className={styles.errore}>⚠ {errore}</div>}
        </div>
        <div className={styles.headerRight}>

            {/* NASCONDE GLI SCONTRINI E LE CHIUSURE
          <div className={styles.contatori}>
            <span title="Scontrini oggi">🧾 {contatori.scontrini}</span>
            <span title="Chiusure oggi">🔒 {contatori.chiusure}</span>
          </div>*/}

          {user?.role === 'owner' && (
            <>
              <button className={styles.cfgBtn1} data-bip="no" onClick={() => { bipStorico(); router.push('/storico') }}>
                📋 Storico Scontrini
              </button>
              <button className={styles.cfgBtn} data-bip="no" onClick={() => { bipConfig(); router.push('/configurazione') }}>
                ⚙️ Configurazione
              </button>
            </>
          )}
          <button className={styles.logoutBtn} onClick={() => { logout(); router.replace('/login') }}>
            Esci
          </button>
        </div>
      </header>
      {inCoda > 0 && (
        <div style={{
          background:'#ff4d6a22', borderBottom:'2px solid #ff4d6a',
          padding:'10px 16px', textAlign:'center',
          fontSize:'0.82rem', color:'#ff4d6a',
          fontFamily:"'DM Mono',monospace"
        }}>
          ⚠️ {inCoda === 1 ? '1 scontrino non ancora salvato' : inCoda + ' scontrini non ancora salvati'} su internet: {inCoda === 1 ? 'resta' : 'restano'} in coda su questo dispositivo e {inCoda === 1 ? 'viene salvato' : 'vengono salvati'} appena la connessione torna. Non svuotare i dati del browser.
        </div>
      )}
      {negozio && !negozio.scaduto && negozio.giorniRimanenti <= 7 && (
        <div style={{
          background:'rgba(var(--dc-ambra-rgb), 0.13)', borderBottom:'2px solid var(--dc-ambra)',
          padding:'10px 16px', textAlign:'center',
          fontSize:'0.82rem', color:'var(--dc-ambra)',
          fontFamily:"'DM Mono',monospace"
        }}>
          ⚠️ Licenza in scadenza tra <strong>{negozio.giorniRimanenti} giorni</strong> ({new Date(negozio.data_scadenza).toLocaleDateString('it-IT')}) — contatta il rivenditore
        </div>
      )}

      {/* BENVENUTO */}
      {benvenuto && user && (
        <div style={{
          position:'fixed', inset:0, zIndex:500,
          display:'flex', alignItems:'center', justifyContent:'center',
          pointerEvents:'none',
          animation:'benvenutoFade 3s ease forwards',
        }}>
          <div style={{
            background:'var(--dc-surface)', border:'1px solid var(--dc-verde)',
            borderRadius:24, padding:'48px 72px',
            display:'flex', flexDirection:'column', alignItems:'center', gap:16,
            boxShadow:'0 0 64px rgba(var(--dc-verde-rgb), 0.2), 0 32px 80px rgba(0,0,0,0.7)',
            animation:'benvenutoIn 0.5s cubic-bezier(0.34,1.56,0.64,1)',
          }}>
            <div style={{
              width:88, height:88, borderRadius:'50%',
              background:'rgba(var(--dc-verde-rgb), 0.12)', border:'2px solid var(--dc-verde)',
              display:'flex', alignItems:'center', justifyContent:'center',
              boxShadow:'0 0 32px rgba(var(--dc-verde-rgb), 0.35)',
            }}>
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--dc-verde)" strokeWidth="2.5">
                <polyline points="20 6 9 17 4 12"/>
              </svg>
            </div>
            <div style={{fontSize:'0.72rem', color:' var(--dc-verde)', letterSpacing:4, fontFamily:"'DM Mono',monospace", textTransform:'uppercase'}}>
              Benvenuto/a
            </div>
            <div style={{fontFamily:"'Unbounded',sans-serif", fontSize:'1.8rem', fontWeight:700, color:'var(--dc-ambra-testo)', letterSpacing:'-0.5px'}}>
              {user.name}
            </div>
            <div style={{fontSize:'0.82rem', color:' var(--dc-verde)', fontFamily:"'DM Mono',monospace"}}>
              {user.role === 'owner' ? '👑 Titolare — Accesso Completo' : '👤 Cassiere — Solo Cassa'}
            </div>
          </div>
          <style>{`
            @keyframes benvenutoIn {
              from { transform:scale(0.7); opacity:0 }
              to   { transform:scale(1);   opacity:1 }
            }
            @keyframes benvenutoFade {
              0%   { opacity:1 }
              70%  { opacity:1 }
              100% { opacity:0 }
            }
          `}</style>
        </div>
      )}

      <div className={styles.main}>

        {/* SINISTRA */}
        <div className={styles.colLeft}>
          <div className={styles.displayImporto}>
            <div className={styles.displayLabel}>TOTALE IMPORTO</div>
            <div className={styles.displayValue}>
            {inputCents > 0 ? `€ ${fmt(inputCents)}` : righe.length > 0 ? `€ ${fmt(totale)}` : '€ 0,00'}
            </div>
            {ultimaChiusa && righe.length === 0 && (
              <div className={styles.ultimaChiusa}>
                Ultimo scontrino: €{fmt(ultimaChiusa.totale)}
              </div>
            )}
          </div>

          <div className={styles.numpad}>
            {['7','8','9','4','5','6','1','2','3'].map(n => (
              <button key={n} className={styles.key} onClick={() => pressDigit(n)}>{n}</button>
            ))}
            <button className={styles.key} onClick={pressClear}>C</button>
            <button className={styles.key} onClick={() => pressDigit('0')}>0</button>
            <button className={styles.key} onClick={pressDoubleZero}>00</button>
          </div>

          <div className={styles.funzioni}>
            <button data-bip="elimina" className={styles.fnBtn} onClick={annullaUltima} disabled={righe.length === 0}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>
              </svg>
              Ann. ultima
            </button>
            <button className={`${styles.fnBtn} ${styles.fnDanger}`}
              onClick={() => righe.length > 0 && setShowConfirmAnnulla(true)}
              disabled={righe.length === 0}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              </svg>
              Ann. tutto
            </button>
          </div>





          {(righe.length > 0 || scontrinoAperto) && (
            <div className={styles.subtotale}>
              <div className={styles.subtotaleRow} style={{alignItems:'center'}}>
                <span>Subtotale</span>
                {righe.length > 0 && (
                  <button
                    onClick={() => setShowSconto(true)}
                    style={{padding:'4px 14px', borderRadius:8, background:'var(--dc-surface2)',
                      border:'1px solid var(--dc-verde)', color:'var(--dc-verde)', fontWeight:700,
                      fontSize:'0.8rem', cursor:'pointer'}}>
                    ✂️ Sconto
                  </button>
                )}
                <span>€ {fmt(totale)}</span>
              </div>

              {Object.entries(subtotalePerIva).map(([iva, imp]) => (
                <div key={iva} className={styles.subtotaleIva}>
                  <span>IVA {iva}%</span>
                  <span>€ {fmt(Math.round(imp * parseInt(iva) / (100 + parseInt(iva))))}</span>
                </div>
              ))}
            </div>
          )}




          <div style={{display:'flex', gap:8, marginBottom:8, flexWrap:'wrap'}}>
          {impostazioni.asportoAbilitato && (
              <button data-bip="no" onClick={() => { bipAsporto(); router.push('/asporto') }}
                style={{width:60, height:60, background:'var(--dc-tasto)', border:'none', borderRadius:10,
                  color:'var(--dc-blu)', cursor:'pointer', fontSize:'0.72rem', fontWeight:700,
                  display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2,
                  position:'relative'}}>
                {asportiAperti > 0 && (
                  <div style={{
                    position:'absolute', top:-6, right:-6,
                    background:'var(--dc-blu)', color:'white',
                    borderRadius:'50%', width:20, height:20,
                    display:'flex', alignItems:'center', justifyContent:'center',
                    fontSize:'0.68rem', fontWeight:700,
                    fontFamily:"'DM Mono',monospace",
                    boxShadow:'0 0 8px rgba(var(--dc-blu-rgb), 0.6)',
                  }}>
                    {asportiAperti}
                  </div>
                )}
                <span style={{fontSize:'1.4rem'}}>🛵</span>
                <span>Asporto</span>
              </button>
            )}

          {impostazioni.agendaAbilitato && (
              <button data-bip="no" onClick={() => { bipAgenda(); router.push('/agenda') }}
                style={{width:60, height:60, background:'var(--dc-tasto)', border:'none', borderRadius:10,
                  color:'var(--dc-viola)', cursor:'pointer', fontSize:'0.72rem', fontWeight:700,
                  display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2,
                  position:'relative'}}>
                {prenotazioniOggi > 0 && (
                  <div style={{
                    position:'absolute', top:-6, right:-6,
                    background:'var(--dc-viola)', color:'white',
                    borderRadius:'50%', width:20, height:20,
                    display:'flex', alignItems:'center', justifyContent:'center',
                    fontSize:'0.68rem', fontWeight:700,
                    fontFamily:"'DM Mono',monospace",
                    boxShadow:'0 0 6px rgba(var(--dc-viola-rgb), 0.53)',
                  }}>
                    {prenotazioniOggi}
                  </div>
                )}
                <span style={{fontSize:'1.4rem'}}>🗓️</span>
                <span>Agenda</span>
              </button>
            )}


            {impostazioni.magazzinoAbilitato && (
              <button data-bip="no" onClick={() => { bipGiacenze(); router.push('/magazzino') }}
                style={{width:60, height:60, background:'var(--dc-tasto)', border:'none', borderRadius:10,
                  color:'var(--dc-ambra)', cursor:'pointer', fontSize:'0.72rem', fontWeight:700,
                  display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2}}>
                <span style={{fontSize:'1.4rem'}}>📦</span>
                <span>Giacenze</span>
              </button>
            )}








{impostazioni.tavoliAbilitati !== false && (
              <button data-bip="no" onClick={() => { bipTavoli(); router.push('/tavoli') }}
                style={{width:60, height:60, background:'var(--dc-tasto)', border:'none', borderRadius:10,
                  color:'var(--dc-verde)', cursor:'pointer', fontSize:'0.72rem', fontWeight:700,
                  display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2,
                  position:'relative'}}>
                {tavoliOccupati > 0 && (
                  <div style={{
                    position:'absolute', top:-6, right:-6,
                    background:'var(--dc-rosso)', color:'white',
                    borderRadius:'50%', width:20, height:20,
                    display:'flex', alignItems:'center', justifyContent:'center',
                    fontSize:'0.68rem', fontWeight:700,
                    fontFamily:"'DM Mono',monospace",
                    boxShadow:'0 0 6px rgba(var(--dc-rosso-rgb), 0.53)',
                  }}>
                    {tavoliOccupati}
                  </div>
                )}
                <span style={{fontSize:'1.4rem'}}>🍽️</span>
                <span>Tavoli</span>
              </button>
            )}



{impostazioni.fidelityAbilitato && (
              <button data-bip="no" onClick={() => {
                  bipFidelity()
                  if (righe.length > 0) {
                    sessionStorage.setItem('fidelity_ritorno_scontrino', JSON.stringify({ righe, totale }))
                  }
                  router.push('/fidelity')
                }}
                style={{width:60, height:60, background:'var(--dc-tasto)', border:'none', borderRadius:10,
                  color:'var(--dc-verde)', cursor:'pointer', fontSize:'0.72rem', fontWeight:700,
                  display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2,
                  position:'relative'}}>
                {clientiFidelityInScadenza > 0 && (
                  <div style={{
                    position:'absolute', top:-6, right:-6,
                    background:'var(--dc-ambra)', color:'var(--dc-bg)',
                    borderRadius:'50%', width:20, height:20,
                    display:'flex', alignItems:'center', justifyContent:'center',
                    fontSize:'0.68rem', fontWeight:700,
                    fontFamily:"'DM Mono',monospace",
                    boxShadow:'0 0 6px rgba(var(--dc-ambra-rgb), 0.53)',
                  }}>
                    {clientiFidelityInScadenza}
                  </div>
                )}
                <span style={{fontSize:'1.4rem'}}>💳</span>
                <span>Fidelity</span>
              </button>
            )}


{impostazioni.fatturazioneAbilitato && (
              <button data-bip="no" onClick={() => {
                  bipFatture()
                  if (righe.length > 0) {
                    sessionStorage.setItem('fattura_da_cassa', JSON.stringify({ righe, totale }))
                    router.push('/fatture/nuova')
                  } else {
                    router.push('/fatture')
                  }
                }}
                style={{width:60, height:60, background:'var(--dc-tasto)', border:'none', borderRadius:10,
                  color:'var(--dc-ambra-testo)', cursor:'pointer', fontSize:'0.72rem', fontWeight:700,
                  display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2}}>
                <span style={{fontSize:'1.4rem'}}>🧾</span>
                <span>Fatture</span>
              </button>
            )}

          </div>

          <div style={{marginTop:'auto', position:'sticky', bottom:0, zIndex:5,
            display:'flex', flexDirection:'column', gap:10}}>
            {scontrinoAperto && righe.length === 0 && (
              <button className={styles.chiudiBtn}
                style={{background:'var(--dc-rosso)', position:'static', marginTop:0}}
                onClick={() => setShowConfirmAnnulla(true)}>
                🗑️ Annulla scontrino
              </button>
            )}
            <button className={styles.chiudiBtn}
              style={{position:'static', marginTop:0}}
              onClick={handleChiudi}
              disabled={righe.length === 0 || (scontrinoAperto && righe.length === 0) || (righe.length > 0 && totale <= 0)}>
              Chiudi scontrino
              {righe.length > 0 && <span className={styles.chiudiBadge}>€ {fmt(totale)}</span>}
            </button>
          </div>
        </div>
        {/* CENTRO */}
        <div className={styles.colCenter}>
          {/* SCONTRINO IN CORSO - metà superiore */}
          <div className={styles.colCenterTop}>
            <div className={styles.displayHeader}>
              <div style={{display:'flex', alignItems:'center', gap:8, flex:1}}>
                <span style={{fontSize:'1rem'}}>📷</span>
                <input
                  type="text"
                  placeholder="Scansiona codice a barre..."
                  value={barcodeVal}
                  onChange={e => setBarcodeVal(e.target.value)}
                  onKeyDown={e => {
                    e.stopPropagation()
                    if (e.key === 'Enter') {
                      const val = barcodeVal.trim()
                      if (val.length > 0) {
                        cercaProdottoBarcode(val)
                        setBarcodeVal('')
                      }
                    }
                  }}
                  style={{
                    flex:1, background:'transparent', border:'none',
                    borderBottom:'1px solid var(--dc-border)', color:'var(--dc-text)',
                    fontSize:'0.85rem', padding:'4px 8px', outline:'none',
                    fontFamily:"'DM Mono',monospace"
                  }}
                />
              </div>
              <span className={styles.righeCount}>{righe.length} {righe.length === 1 ? 'VOCE' : 'VOCI'}</span>
            </div>
            <div className={styles.righeList}>
              {righe.length === 0 && (
                <div className={styles.righeEmpty}>
                  <div style={{fontSize:'2rem'}}>🧾</div>
                  <div>Digita un importo e seleziona un reparto</div>
                  <div style={{fontSize:'0.75rem',marginTop:4}}>oppure clicca direttamente su un prodotto</div>
                </div>
              )}
              {righe.map((r, i) => (
                <div key={r.id} className={`${styles.riga} ${i === righe.length-1 ? styles.rigaLast : ''}`}>
                  <div className={styles.rigaIcona} style={{background:r.colore+'22'}}>{ICONE[r.icona]||'📦'}</div>
                  <div className={styles.rigaInfo}>
                    <div className={styles.rigaNome}>
                      {r.nome}
                      {r.quantita > 1 && <span className={styles.rigaQty}>×{r.quantita}</span>}
                    </div>
                    {r.nota && (
                      <div style={{fontSize:'0.82rem', color: r.nota.startsWith('+') ? 'var(--dc-giallo)' : 'var(--dc-rosso-vivo)', marginTop:2}}>
                        📝 {r.nota}{r.nota.startsWith('+') && r.importoBase ? ` +€${((r.importo - r.importoBase)/100).toFixed(2).replace('.',',')}` : ''}
                      </div>
                    )}
                    <div className={styles.rigaMeta}>IVA {r.iva}% · €{fmt(r.importo)} cad.</div>
                  </div>







                  <div className={styles.rigaDestra}>
  <div className={styles.rigaTotale}>€ {fmt(r.totaleRiga)}</div>
  
  {/* Bottoni quantità */}
  {!(r.repartoId === null && r.importo < 0) && (
  <div style={{ display:'flex', alignItems:'center', gap:4, marginRight: 18 }}>
    <button
      onClick={() => aggiornaQuantita(r.id, -1)}
      style={{ width:24, height:24, borderRadius:6, background:'var(--dc-border)', border:'none', color:'var(--dc-text)', cursor:'pointer', fontSize:'1rem', display:'flex', alignItems:'center', justifyContent:'center' }}
    >−</button>
    <span style={{ fontSize:'0.82rem', color:'var(--dc-text)', minWidth:16, textAlign:'center', fontFamily:"'DM Mono',monospace" }}>
      {r.quantita}
    </span>
    <button
      onClick={() => aggiornaQuantita(r.id, 1)}
      style={{ width:24, height:24, borderRadius:6, background:'var(--dc-border)', border:'none', color:'var(--dc-text)', cursor:'pointer', fontSize:'1rem', display:'flex', alignItems:'center', justifyContent:'center' }}
    >+</button>
  </div>
  )}

    {(impostazioni.cortesiaAbilitato || impostazioni.tavoliAbilitati) && !(r.repartoId === null && r.importo < 0) && (
                    <button onClick={() => { setNotaModal(r.id); setNotaTesto(r.nota || '') }}
                      title="Aggiungi nota"
                      style={{ background:'transparent', border:'none', cursor:'pointer', color: r.nota ? 'var(--dc-ambra)' : 'var(--dc-muted)', fontSize:'1rem', padding:'4px' }}>
                      ✏️
                    </button>
                    )}
  <button data-bip="elimina" className={styles.rigaDelete} onClick={() => eliminaRiga(r.id)} title="Elimina voce">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
      <line x1="18" y1="6" x2="6" y2="18"/>
      <line x1="6" y1="6" x2="18" y2="18"/>
    </svg>
  </button>
</div>

                </div>
              ))}
            </div>
          </div>

          {/* PRODOTTI REPARTO - metà inferiore */}
          {repartoAttivo && pannelloProdotti && createPortal(
            <div className={styles.modalSfondo} onClick={() => setPannelloProdotti(false)}>
            <div className={styles.colCenterBottom} onClick={e => e.stopPropagation()} style={{ width: 'min(94vw, ' + Math.max(380, Math.min(Math.min((reparti.find(r => r.id === repartoAttivo)?.sottoreparti?.filter(s => s.abilitato).length) || 1, 7) * 140 + 40, 1000)) + 'px)' }}>
              {(() => {
                const rep = reparti.find(r => r.id === repartoAttivo)
                const prodotti = rep?.sottoreparti?.filter(s => s.abilitato) || []
                return (
                  <>
                    <div className={styles.prodottiHeader}>
                      <span style={{color: rep?.colore}}>{ICONE[rep?.icona]||'📦'}</span>
                      <span>{rep?.nome}</span>
                      <span className={styles.righeCount}>{prodotti.length} prodotti</span>
                      <button onClick={() => setPannelloProdotti(false)} style={{ marginLeft:'auto', minHeight:40, padding:'8px 16px', background:'var(--dc-surface2)', color:'var(--dc-text)', border:'1px solid var(--dc-border)', borderRadius:8, cursor:'pointer', fontSize:'0.85rem', letterSpacing:0 }}>✕ Chiudi</button>
                    </div>
                    {prodotti.length === 0 ? (
                      <div className={styles.righeEmpty} style={{padding:20}}>
                        <div style={{fontSize:'0.8rem', color:'var(--dc-muted)'}}>Nessun prodotto — digita importo e premi il reparto</div>
                      </div>
                    ) : (
                      <div className={styles.prodottiGrid}>
                       {prodotti.map(sr => {
  const qtaInScontrino = righe
  .filter(r => r.nome === sr.nome)
  .reduce((s, r) => s + r.quantita, 0)

  return (
    <button key={sr.id}
      className={styles.prodottoCard}
      style={{borderColor: rep?.colore + '66', position:'relative', ...(sr.immagine && /^https:\/\/[^"'()\s]+$/.test(sr.immagine) ? { backgroundSize: 'cover', backgroundPosition: 'center', backgroundRepeat: 'no-repeat', backgroundOrigin: 'border-box', minHeight: 110, justifyContent: 'space-between', textShadow: 'none' } : {})}}
      onClick={() => handleSottorepartoClick(rep, sr)}
    >
      {qtaInScontrino > 0 && (
        <div style={{
          position:'absolute', top:-8, right:-8,
          background: rep?.colore,
          color:'var(--dc-bg)',
          borderRadius:'50%',
          width:22, height:22,
          display:'flex', alignItems:'center', justifyContent:'center',
          fontSize:'0.72rem', fontWeight:700,
          fontFamily:"'DM Mono',monospace",
          boxShadow:`0 0 8px ${rep?.colore}88`,
          zIndex:1,
        }}>
          {qtaInScontrino}
        </div>
      )}
      {(sr.immagine && /^https:\/\/[^"'()\s]+$/.test(sr.immagine)) && <div style={{ width:'100%', aspectRatio:'1 / 1', flexShrink:0, borderRadius:8, marginBottom:4, backgroundImage:'url("' + sr.immagine + '")', backgroundSize:'cover', backgroundPosition:'center', backgroundRepeat:'no-repeat' }} />}
<div className={styles.prodottoNome} style={(sr.immagine && /^https:\/\/[^"'()\s]+$/.test(sr.immagine)) ? { fontSize:'0.95rem', fontWeight:700 } : undefined}>{sr.nome}</div>
      <div className={styles.prodottoPrezzo} style={{color: rep?.colore, ...((sr.immagine && /^https:\/\/[^"'()\s]+$/.test(sr.immagine)) ? { fontSize:'1.05rem', fontWeight:700 } : {})}}>
        € {fmt(sr.prezzoFisso)}
      </div>
    </button>
  )
})}
                      </div>
                    )}
                  </>
                )
              })()}
            </div>
            </div>,
            document.body
          )}
        </div>

        {/* DESTRA */}
        <div className={styles.colRight}>
          <div className={styles.repartiHeader}>REPARTI</div>
          <div className={styles.repartiList}>
          {reparti.map(r => {
  const qtaReparto = righe
    .filter(riga => riga.repartoId === r.id)
    .reduce((s, riga) => s + riga.quantita, 0)

  return (
    <button key={r.id}
      className={`${styles.repartoBtn} ${repartoAttivo === r.id ? styles.repartoActive : ''}`}
      style={{
        borderColor: repartoAttivo === r.id ? r.colore : 'transparent',
        background: repartoAttivo === r.id ? r.colore + '15' : 'transparent',
        position: 'relative',
      }}
      onClick={() => handleRepartoClick(r)}
    >
      {qtaReparto > 0 && (
        <div style={{
          position: 'absolute', top: -6, right: -6,
          background: r.colore,
          color: 'var(--dc-bg)',
          borderRadius: '50%',
          width: 20, height: 20,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: '0.68rem', fontWeight: 700,
          fontFamily: "'DM Mono',monospace",
          boxShadow: `0 0 6px ${r.colore}88`,
          zIndex: 1,
        }}>
          {qtaReparto}
        </div>
      )}
      <span className={styles.repartoIcn}>{ICONE[r.icona]||'📦'}</span>
      <span className={styles.repartoNm}>{r.nome}</span>
      {inputCents > 0 && (
        <span className={styles.repartoEuro} style={{background:r.colore+'22',color:r.colore}}>
          + €{fmt(inputCents)}
        </span>
      )}
    </button>
  )
})}
          </div>
        </div>
      </div>

      {/* MODAL CHIUSURA */}
      {showChiusura && scontrinoCorrente && (
       /* <ChiusuraModal
          scontrino={scontrinoCorrente}
          onAnnulla={handleAnnullaChiusura}
          onSuccesso={handleSuccesso}
          cortesiaAbilitato={impostazioni.cortesiaAbilitato}
        />*/

        <ChiusuraModal
          scontrino={scontrinoCorrente}
          onAnnulla={handleAnnullaChiusura}
          onSuccesso={handleSuccesso}
          auto={rifacimentoAuto}
          cortesiaAbilitato={impostazioni.cortesiaAbilitato}
          marca={rtConfig?.marca}
          nonRiscossoAbilitato={impostazioni.nonRiscossoAbilitato}
          fatturazioneAbilitato={impostazioni.fatturazioneAbilitato}
        />



      )}

      {/* MODAL CONFERMA ANNULLA */}
      {showConfirmAnnulla && (
        <div className={styles.overlay} onClick={() => setShowConfirmAnnulla(false)}>
          <div className={styles.confirmModal} onClick={e => e.stopPropagation()}>
            <div className={styles.confirmIcona}>🗑️</div>
            <div className={styles.confirmTitolo}>Annullare il conto?</div>
            <div className={styles.confirmSub}>
            {righe.length === 0
              ? 'Lo scontrino aperto verrà annullato.'
              : <>{righe.length === 1 ? 'Verrà eliminata 1 voce' : `Verranno eliminate ${righe.length} voci`} per un totale di €{fmt(totale)}.</>}<br/>
              Questa operazione non può essere annullata.
            </div>
            <div className={styles.confirmBtns}>
              <button className={styles.cancelBtn} onClick={() => setShowConfirmAnnulla(false)}>
                No, torna al conto
              </button>
              <button data-bip="elimina" className={styles.confirmDangerBtn} onClick={handleConfermAnnulla}>
                Sì, annulla tutto
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL SUCCESSO */}
      {showSuccesso && (
        <div className={styles.overlay} onClick={() => setShowSuccesso(null)}>
          <div className={styles.successModal} onClick={e => e.stopPropagation()}
            ref={el => { if(el) setTimeout(() => setShowSuccesso(null), 1500) }}>
            <div className={styles.successCircle}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polyline points="20 6 9 17 4 12"/>
              </svg>
            </div>
            <div className={styles.successTitolo}>Scontrino inviato!</div>
            <div className={styles.successId}>{showSuccesso.id}</div>
            <div className={styles.successContatori}>
              <span>🧾 Scontrino n° {showSuccesso.numeroScontrino}</span>
              <span>🔒 Chiusura n° {showSuccesso.numeroChiusure}</span>
            </div>
            {showSuccesso.contatto && (
              <div className={styles.successContatto}>📨 Copia via email a <strong>{showSuccesso.contatto}</strong></div>
            )}
            <div className={styles.successTotale}>€ {fmt(showSuccesso.totale)}</div>
            <div className={styles.successMeta}>
            {showSuccesso.metodo === 'carta' ? '💳 Carta / POS' : showSuccesso.metodo === 'nonriscosso' ? '🛵 Non riscosso (Glovo)' : showSuccesso.metodo === 'seguefattura' ? '📄 Segue fattura' : '💵 Contanti'}
              {showSuccesso.metodo === 'contanti' && showSuccesso.resto > 0 &&
                ` · Resto €${fmt(showSuccesso.resto)}`}
            </div>

          </div>
        </div>
      )}

      {/* AVVISO MEZZANOTTE */}
      {showAvvisoMezzanotte && (
        <div className={styles.overlay}>
          <div className={styles.avvisoModal}>
            <div className={styles.avvisoIcona}>⏰</div>
            <div className={styles.avvisoTitolo}>Chiusura tra 10 minuti!</div>
            <div className={styles.avvisoSub}>
              Sono le 23:50 — ricordati di effettuare la<br/>
              <strong>chiusura giornaliera</strong> prima della mezzanotte.
            </div>
            <div className={styles.avvisoContatori}>
              <div>Scontrini oggi: <strong>{contatori.scontrini}</strong></div>
              <div>Chiusure: <strong>{contatori.chiusure}</strong></div>
            </div>
            <button className={styles.avvisoBtn} onClick={() => setShowAvvisoMezzanotte(false)}>
              Ho capito, provvedo subito
            </button>
          </div>
        </div>
      )}

      {/* MODAL SCONTO */}
      {showSconto && (
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.8)',zIndex:99999,display:'flex',alignItems:'center',justifyContent:'center'}}>
          <div style={{background:'var(--dc-surface)',border:'2px solid var(--dc-verde)',borderRadius:16,padding:28,maxWidth:380,width:'90%'}}>
            <div style={{fontSize:'1.1rem',fontWeight:700,color:'var(--dc-verde)',marginBottom:8}}>✂️ Applica Sconto</div>
            <div style={{fontSize:'0.95rem',color:'var(--dc-ambra)',marginBottom:20}}>
              Totale attuale: <strong style={{color:'var(--dc-text)'}}>€ {fmt(totale)}</strong>
            </div>
            <div style={{display:'flex',gap:8,marginBottom:16}}>
              {['euro','percentuale'].map(t => (
                <button key={t} onClick={() => setTipoSconto(t)}
                  style={{flex:1,padding:'10px',borderRadius:8,border:'none',cursor:'pointer',
                    background: tipoSconto === t ? 'var(--dc-verde)' : 'var(--dc-surface2)',
                    color: tipoSconto === t ? 'var(--dc-bg)' : 'var(--dc-text)',
                    fontWeight: tipoSconto === t ? 700 : 400}}>
                  {t === 'euro' ? '€ Euro' : '% Percentuale'}
                </button>
              ))}
            </div>
            <input
              type="text" inputMode="decimal"
              value={valoreSconto}
              onChange={e => setValoreSconto(e.target.value)}
              placeholder={tipoSconto === 'euro' ? 'Es. 1,50' : 'Es. 10'}
              autoFocus
              style={{width:'100%',background:'var(--dc-surface2)',border:'1px solid var(--dc-border)',borderRadius:10,
                padding:'12px',color:'var(--dc-text)',fontSize:'1.2rem',textAlign:'center',
                boxSizing:'border-box',outline:'none',marginBottom:16,
                fontFamily:"'DM Mono',monospace"}}
            />
            {valoreSconto && tipoSconto === 'euro' && (
              <div style={{textAlign:'center',color:'var(--dc-verde)',marginBottom:12,fontSize:'0.85rem'}}>
                Sconto: € {fmt(euroInCentesimi(valoreSconto))} · Nuovo totale: € {fmt(totale - euroInCentesimi(valoreSconto))}
              </div>
            )}
            {valoreSconto && tipoSconto === 'percentuale' && (
              <div style={{textAlign:'center',color:'var(--dc-verde)',marginBottom:12,fontSize:'0.85rem'}}>
                Nuovo totale: € {fmt(totale - Math.round(totale * parseFloat(valoreSconto.replace(',','.') || 0) / 100))}
              </div>
            )}
            <div style={{display:'flex',gap:12}}>
              <button onClick={() => { setShowSconto(false); setValoreSconto('') }}
                style={{flex:1,padding:'12px',borderRadius:10,border:'1px solid var(--dc-border)',
                  background:'transparent',color:'var(--dc-text)',cursor:'pointer'}}>
                Annulla
              </button>
              <button onClick={() => {
                  if (applicaSconto(tipoSconto, valoreSconto)) {
                    setShowSconto(false)
                    setValoreSconto('')
                  }
                }}
                style={{flex:1,padding:'12px',borderRadius:10,border:'none',
                  background:'var(--dc-verde)',color:'var(--dc-bg)',cursor:'pointer',fontWeight:700}}>
                ✓ Applica
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MODAL NOTA */}
      {notaModal !== null && (
  <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.8)',zIndex:99999,display:'flex',alignItems:'center',justifyContent:'center'}}>
    <div style={{background:'var(--dc-surface)',border:'1px solid var(--dc-border)',borderRadius:20,padding:24,width:420,maxHeight:'90vh',overflowY:'auto',display:'flex',flexDirection:'column',gap:14}}>
      <div style={{fontSize:'0.99rem',fontWeight:700,color:'var(--dc-ambra)'}}>
        ✏️ Variante per: {righe.find(r => r.id === notaModal)?.nome}
      </div>

      {/* Tipo */}
      <div style={{display:'flex',gap:8}}>
      <button onClick={() => { setNotaTipo('rimozione'); setAggiunte([]) }}
          style={{flex:1,padding:'10px',borderRadius:10,border:`2px solid ${notaTipo==='rimozione' ? 'var(--dc-rosso)' : 'var(--dc-border)'}`,
            background: notaTipo==='rimozione' ? 'rgba(var(--dc-rosso-rgb), 0.15)' : 'transparent',
            color: notaTipo==='rimozione' ? 'var(--dc-rosso)' : 'var(--dc-muted)', cursor:'pointer', fontWeight:700, fontSize:'0.9rem'}}>
          − Rimozione
        </button>
        <button onClick={() => { if (notaTipo !== 'aggiunta') setAggiunte([]); setNotaTipo('aggiunta') }}
          style={{flex:1,padding:'10px',borderRadius:10,border:`2px solid ${notaTipo==='aggiunta' ? 'var(--dc-verde)' : 'var(--dc-border)'}`,
            background: notaTipo==='aggiunta' ? 'rgba(var(--dc-verde-rgb), 0.15)' : 'transparent',
            color: notaTipo==='aggiunta' ? 'var(--dc-verde)' : 'var(--dc-muted)', cursor:'pointer', fontWeight:700, fontSize:'0.9rem'}}>
          + Aggiunta
        </button>
      </div>

      {/* Aggiunte rapide 
{notaTipo === 'aggiunta' && (  QUESTO SE VUOI FARE LA MODIFICHE SU TUTTI I CLIENTI*/}

 {/* QUESTO MODIFICA SOLO IL CLIENTE POESIA */}


{notaTipo === 'rimozione' && impostazioni.aggiunteRapide?.length > 0 && (() => {
  const nomiRim = [...new Set(impostazioni.aggiunteRapide.map(a => a.nome))]
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
      <div style={{ fontSize:'0.8rem', color:'var(--dc-rosso)', letterSpacing:1 }}>RIMOZIONI RAPIDE</div>
      <div style={{ display:'flex', flexWrap:'wrap', gap:6 }}>
        {nomiRim.map(item => {
          const selected = aggiunte.some(a => a.nome === item)
          return (
            <button key={item}
              onClick={() => setAggiunte(prev => prev.some(a => a.nome === item) ? prev.filter(a => a.nome !== item) : [...prev, { nome: item, costo: 0 }])}
              style={{
                padding:'6px 12px', borderRadius:8, fontSize:'0.9rem', cursor:'pointer',
                border: `1px solid ${selected ? 'var(--dc-rosso)' : 'var(--dc-border)'}`,
                background: selected ? 'rgba(var(--dc-rosso-rgb), 0.15)' : 'var(--dc-surface2)',
                color: selected ? 'var(--dc-rosso)' : 'var(--dc-text)',
                fontWeight: selected ? 700 : 400,
              }}>
              {item}
            </button>
          )
        })}
      </div>
      {aggiunte.length > 0 && (
        <div style={{ fontSize:'0.75rem', color:'var(--dc-rosso)', background:'rgba(var(--dc-rosso-rgb), 0.1)', borderRadius:8, padding:'6px 10px' }}>
          Senza: {aggiunte.map(a => a.nome).join(', ')}
        </div>
      )}
    </div>
  )
})()}
{notaTipo === 'aggiunta' && impostazioni.aggiunteRapide?.length > 0 && (() => {
  const gruppiMap = {}
  for (const a of impostazioni.aggiunteRapide) {
    if (!gruppiMap[a.costo]) gruppiMap[a.costo] = []
    gruppiMap[a.costo].push(a.nome)
  }
  const tiers = Object.entries(gruppiMap)
    .map(([costo, items]) => ({ costo: parseInt(costo), items }))
    .sort((a, b) => a.costo - b.costo)
  return (

  <div style={{display:'flex',flexDirection:'column',gap:8}}>
    <div style={{fontSize:'0.8rem',color:'var(--dc-menta)',letterSpacing:1}}>AGGIUNTE RAPIDE</div>
    {tiers.map(({ costo, items }) => (

<div key={costo}>
<div style={{fontSize:'0.82rem',color:'var(--dc-ambra)',marginBottom:4}}>€ {(costo/100).toFixed(2).replace('.',',')}</div>
        <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
          {items.map(item => {
            const selected = aggiunte.some(a => a.nome === item && a.costo === costo)
            return (
              <button key={`${costo}-${item}`}
                onClick={() => {
                  setAggiunte(prev => {
                    const esiste = prev.find(a => a.nome === item)
                    if (esiste) return prev.filter(a => a.nome !== item)
                    return [...prev, { nome: item, costo }]
                  })
                }}
                style={{
                  padding:'6px 12px', borderRadius:8, fontSize:'0.9rem', cursor:'pointer',
                  border: `1px solid ${selected ? 'var(--dc-verde)' : 'var(--dc-border)'}`,
                  background: selected ? 'rgba(var(--dc-verde-rgb), 0.15)' : 'var(--dc-surface2)',
                  color: selected ? 'var(--dc-verde)' : 'var(--dc-text)',
                  fontWeight: selected ? 700 : 400,
                }}>
                {item}
              </button>
            )
          })}
        </div>
      </div>
    ))}
    {aggiunte.length > 0 && (
      <div style={{fontSize:'0.75rem',color:'var(--dc-verde)',background:'rgba(var(--dc-verde-rgb), 0.1)',borderRadius:8,padding:'6px 10px'}}>
        💰 Totale aggiunte: +€{(aggiunte.reduce((s,a) => s + a.costo, 0)/100).toFixed(2).replace('.',',')}
        {' — '}{aggiunte.map(a => a.nome).join(', ')}
      </div>
   )}
   </div>
   )
 })()}

      {/* Campo manuale */}
      <textarea value={notaTesto} onChange={e => { setNotaTesto(e.target.value.toUpperCase()) }}
        placeholder={notaTipo === 'rimozione' ? 'es. senza mozzarella...' : 'oppure scrivi una variante personalizzata...'}
        rows={2}
        style={{background:'var(--dc-surface2)',border:'1px solid var(--dc-border)',borderRadius:10,padding:12,color:'var(--dc-text)',fontSize:'0.9rem',resize:'none',fontFamily:"'DM Sans',sans-serif"}}
      />

      <div style={{display:'flex',gap:10}}>
      <button onClick={() => { setNotaModal(null); setNotaTesto(''); setNotaTipo('rimozione'); setAggiunte([]) }}
          style={{flex:1,padding:12,borderRadius:10,background:'transparent',border:'1px solid var(--dc-border)',color:'var(--dc-text)',cursor:'pointer'}}>
          Annulla
        </button>
        <button onClick={() => {
    const tutteLeAggiunte = [
      ...aggiunte.map(a => (notaTipo === 'rimozione' ? `SENZA ${a.nome}` : a.nome)),
      ...(notaTesto.trim() ? [notaTesto.trim()] : [])
    ]
    const costoTotale = aggiunte.length > 0
      ? aggiunte.reduce((s,a) => s + a.costo, 0)
      : (impostazioni.costoAggiunta ?? 50)
    const testoFinale = tutteLeAggiunte.join(', ')
    if (testoFinale) salvaNota(notaModal, testoFinale, notaTipo, costoTotale)
    setNotaModal(null); setNotaTesto(''); setNotaTipo('rimozione'); setAggiunte([])
  }}
  style={{flex:1,padding:12,borderRadius:10,background:'var(--dc-verde)',border:'none',color:'var(--dc-bg)',fontWeight:700,cursor:'pointer'}}>
  Salva
</button>
      </div>
    </div>
  </div>
)}
      {/* MODAL AVVISO SCORTE */}
      {avvisoMagazzino.length > 0 && (
        <div style={{position:'fixed',top:0,left:0,right:0,bottom:0,background:'rgba(0,0,0,0.8)',zIndex:99999,display:'flex',alignItems:'center',justifyContent:'center'}}>
          <div style={{background:'var(--dc-surface)',border:'2px solid var(--dc-ambra)',borderRadius:16,padding:28,maxWidth:400,width:'90%'}}>
            <div style={{fontSize:'1.1rem',fontWeight:700,color:'var(--dc-ambra)',marginBottom:16}}>⚠️ Scorte in esaurimento</div>
            {avvisoMagazzino.map((a,i) => (
              <div key={i} style={{padding:'8px 0',borderBottom:'1px solid var(--dc-border)',fontSize:'0.85rem'}}>
                <strong>{a.nome}</strong>
                <div style={{fontSize:'0.78rem',color:'var(--dc-forte)',marginTop:4}}>
                  Rimasti: <strong style={{color:'var(--dc-ambra)'}}>{a.giacenza}</strong> · Soglia minima: {a.minima}
                </div>
              </div>
            ))}
            <div style={{display:'flex',gap:12,marginTop:20}}>
              <button onClick={() => { setAvvisoMagazzino([]); router.push('/magazzino') }}
                style={{flex:1,padding:'10px',borderRadius:10,border:'none',background:'var(--dc-ambra)',color:'var(--dc-bg)',cursor:'pointer',fontWeight:700}}>
                📦 Vai al magazzino
              </button>
              <button onClick={() => setAvvisoMagazzino([])}
                style={{flex:1,padding:'10px',borderRadius:10,border:'1px solid var(--dc-border)',background:'transparent',color:'var(--dc-text)',cursor:'pointer'}}>
                Ignora
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MODAL GIACENZA INSUFFICIENTE */}
      {giacenzaInsuff.length > 0 && (
        <div style={{position:'fixed',top:0,left:0,right:0,bottom:0,background:'rgba(0,0,0,0.8)',zIndex:99999,display:'flex',alignItems:'center',justifyContent:'center'}}>
          <div style={{background:'var(--dc-surface)',border:'2px solid var(--dc-rosso)',borderRadius:16,padding:28,maxWidth:400,width:'90%'}}>
            <div style={{fontSize:'1.1rem',fontWeight:700,color:'var(--dc-rosso)',marginBottom:16}}>⚠️ Giacenza insufficiente</div>
            {giacenzaInsuff.map((r,i) => (
              <div key={i} style={{padding:'8px 0',borderBottom:'1px solid var(--dc-border)',fontSize:'0.85rem'}}>
                <strong>{r.nome}</strong>
                <div style={{fontSize:'0.78rem',color:'var(--dc-forte)',marginTop:4}}>
                  Disponibili: <strong style={{color:'var(--dc-rosso)'}}>{r.giacenza}</strong> · Richiesti: <strong>{r.quantita}</strong>
                </div>
              </div>
            ))}
            <button onClick={() => setGiacenzaInsuff([])} style={{width:'100%',marginTop:20,padding:'12px',borderRadius:10,border:'none',background:'var(--dc-rosso)',color:'white',cursor:'pointer',fontWeight:700}}>
              OK — Modifica lo scontrino
            </button>
          </div>
        </div>
      )}
<AvvisoComande negozioId={NEGOZIO_ID} conAsporti={!!impostazioni.asportoAbilitato} />
<PannelloRT
  rtConfig={rtConfig}
  mappatura={rtMappatura}
  scontrino={righe.length > 0 ? { righe, metodo: 'contanti', totale, resto: 0, contatto: null } : null}
  onStampa={() => setShowChiusura(true)}
  onChiusura={() => {
    const c = resetScontrini()
    setContatori(c)
  }}
  negozioId={NEGOZIO_ID}
/>
    </div>
    </>
  )
}

  function ChiusuraModal({ scontrino, onAnnulla, onSuccesso, auto, cortesiaAbilitato, marca, nonRiscossoAbilitato, fatturazioneAbilitato }) {
  const [metodo, setMetodo] = useState('carta')
  const [datoCliente, setDatoCliente] = useState('')
  const [contanti, setContanti] = useState('')
  const [invio, setInvio] = useState('idle') // idle | sending | error
  const contantiCents = Math.round(parseFloat(contanti.replace(',', '.') || '0') * 100)
  const resto = (metodo === 'contanti' || metodo === 'cortesia') ? Math.max(0, contantiCents - scontrino.totale) : 0
  // Rifacimento: si ripete la chiusura dell'originale senza chiedere niente.
  // Il riferimento impedisce il doppio invio se React rimonta il componente.
  const giaRifatto = useRef(false)
  useEffect(() => {
    if (!auto || giaRifatto.current) return
    if (Date.now() - (auto.quando || 0) > 10000) return
    giaRifatto.current = true
    setInvio('sending')
    const negozio = (() => { try { return JSON.parse(localStorage.getItem('sd_negozio') || '{}') } catch { return {} } })()
    const metodoAuto = auto.metodo || 'carta'
    const restoAuto = auto.resto || 0
    const contattoAuto = auto.contatto || null
    const emailDaInviare = (contattoAuto && contattoAuto.includes('@'))
      ? { destinatario: contattoAuto.trim(), scontrino: { ...scontrino, metodo: metodoAuto, resto: restoAuto }, negozio }
      : null
    onSuccesso({ id: scontrino.id, totale: scontrino.totale, contatto: contattoAuto, metodo: metodoAuto, resto: restoAuto, emailDaInviare })
  }, [auto])

  async function handleInvia() {
    const negozio = (() => { try { return JSON.parse(localStorage.getItem('sd_negozio') || '{}') } catch { return {} } })()
    // La mail NON parte qui: parte da handleSuccesso solo dopo che la cassa ha confermato lo scontrino.
    const emailDaInviare = (datoCliente && datoCliente.includes('@'))
      ? { destinatario: datoCliente.trim(), scontrino: { ...scontrino, metodo, resto }, negozio }
      : null
    onSuccesso({ id:scontrino.id, totale:scontrino.totale, contatto:datoCliente||null, metodo, resto, emailDaInviare })
  }

  return (
    <div className={styles.overlay} onClick={onAnnulla}>
      <div className={styles.chiusuraModal} onClick={e => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <div className={styles.modalTitle}>Chiudi Scontrino</div>
          <div className={styles.modalId}>{scontrino.id}</div>
        </div>
        <div className={styles.modalRighe}>
          {scontrino.righe.map(r => (
            <div key={r.id} className={styles.modalRiga} style={{flexDirection:'column', alignItems:'flex-start', gap:2}}>
              <div style={{display:'flex', justifyContent:'space-between', width:'100%'}}>
                <span>{r.nome}{r.quantita > 1 ? ` ×${r.quantita}` : ''}</span>
                <span>€ {fmt(r.totaleRiga)}</span>
              </div>
              {r.nota && (
                <div style={{fontSize:'0.72rem', color: r.nota.startsWith('+') ? 'var(--dc-verde)' : 'var(--dc-ambra)'}}>
                  {r.nota.startsWith('+') && r.importoBase
                    ? `📝 ${r.nota} +€${((r.importo - r.importoBase)/100).toFixed(2).replace('.',',')}`
                    : `📝 ${r.nota}`}
                </div>
              )}
            </div>
          ))}
        </div>
        <div style={{ padding:'12px 24px', borderBottom:'1px solid var(--border)', flexShrink:0 }}>
          <div className={styles.modalTotale} style={{ borderTop:'none', paddingTop:0 }}>
            <span>TOTALE</span>
            <span>€ {fmt(scontrino.totale)}</span>
          </div>
        </div>
        <div className={styles.modalIva}>

        {Object.entries(totaliPerIva(scontrino.righe)).map(([iva,imp]) => (


            <div key={iva} className={styles.modalIvaRow}>
              <span>IVA {iva}% su €{fmt(imp)}</span>
              <span>€ {fmt(Math.round(imp * parseInt(iva) / (100 + parseInt(iva))))}</span>
            </div>
          ))}
        </div>
        <div className={styles.modalSection}>
          <div className={styles.modalLabel}>Metodo di pagamento</div>
          <div className={styles.metodoGroup}>
            <button className={`${styles.metodoBtn} ${metodo==='carta' ? styles.metodoActive : ''}`} onClick={() => setMetodo('carta')}>
              💳 Carta / POS
            </button>
            <button className={`${styles.metodoBtn} ${metodo==='contanti' ? styles.metodoActive : ''}`} onClick={() => setMetodo('contanti')}>
              💵 Contanti
            </button>

            {marca === '3i' && nonRiscossoAbilitato && (
            <button className={`${styles.metodoBtn} ${metodo==='nonriscosso' ? styles.metodoActive : ''}`} onClick={() => setMetodo('nonriscosso')}>
              🛵 Non riscosso (Glovo)
            </button>
            )}
            {marca === '3i' && fatturazioneAbilitato && (
            <button className={`${styles.metodoBtn} ${metodo==='seguefattura' ? styles.metodoActive : ''}`} onClick={() => setMetodo('seguefattura')}>
              📄 Segue fattura
            </button>
            )}


            {cortesiaAbilitato && (
            <button className={`${styles.metodoBtn1} ${metodo==='cortesia' ? styles.metodoActive : ''}`} onClick={() => setMetodo('cortesia')}>
                            🧾 Fiscale + Cortesia
            </button>
            )}
          </div>
          {(metodo === 'contanti' || metodo === 'cortesia') && (
            <div className={styles.contantiWrap}>
              <input type="text" inputMode="decimal" placeholder="Importo ricevuto €"
                value={contanti} onChange={e => setContanti(e.target.value)}
                className={styles.contantiInput} autoFocus />
              {contantiCents > 0 && (
                <div className={styles.restoBox}>Resto: <strong>€ {fmt(resto)}</strong></div>
              )}
            </div>
          )}
        </div>
        <div className={styles.modalSection}>
          <div className={styles.modalLabel}>Cliente (opzionale)</div>
          <input type="text" inputMode="email" placeholder={marca === 'ditron' ? 'Email (copia) o codice fiscale / P.IVA' : 'Email per la copia dello scontrino'}
            value={datoCliente} onChange={e => setDatoCliente(e.target.value)}
            className={styles.clienteInput} />
        </div>
        <div className={styles.modalFooter}>
          <button className={styles.cancelBtn} onClick={onAnnulla}>← Torna al conto</button>
          <button className={styles.inviaBtn} onClick={handleInvia} disabled={invio === 'sending'}>
            {invio === 'sending' ? '⏳ Invio in corso...' : invio === 'error' ? '❌ Errore — riprova' : '✓ Conferma e invia'}
          </button>
        </div>
      </div>

    </div>
  )
}

