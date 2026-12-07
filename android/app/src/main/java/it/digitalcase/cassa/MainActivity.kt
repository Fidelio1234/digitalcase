package it.digitalcase.cassa

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.webkit.*
import android.widget.*
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL
import kotlin.concurrent.thread

/**
 * DigitalCase su Android.
 *
 * L'app non contiene il programma: lo carica da internet, come fa il browser sui PC.
 * In piu' espone a quel programma un canale TCP verso il registratore di cassa,
 * cosa che un browser non puo' fare. Tutta la logica resta quindi su Vercel e si
 * aggiorna da sola; questa app cambia solo se cambia il modo di parlare alla cassa.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private var tastoIndietro: OnBackPressedCallback? = null
    private var ultimoIndietro = 0L
    private val memoria by lazy { getSharedPreferences("digitalcase", Context.MODE_PRIVATE) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val indirizzo = memoria.getString("indirizzo", null)
        if (indirizzo.isNullOrBlank()) mostraConfigurazione(null) else apriProgramma(indirizzo)
    }

    // ─────────────────────── prima apertura: quale negozio ───────────────────────

    private fun mostraConfigurazione(errore: String?) {
        // Si lascia la pagina corrente e il tasto indietro torna al comportamento normale.
        tastoIndietro?.isEnabled = false
        if (::web.isInitialized) {
            runCatching { web.stopLoading(); web.loadUrl("about:blank") }
        }
        val d = resources.displayMetrics.density
        fun dp(v: Int) = (v * d).toInt()

        val colonna = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(48), dp(24), dp(24))
        }

        colonna.addView(TextView(this).apply {
            text = "DigitalCase"
            textSize = 26f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        })

        colonna.addView(TextView(this).apply {
            text = if (errore == null) "Indica il negozio da aprire."
                   else "Non riesco ad aprire il programma.\n\n" + errore
            textSize = 15f
            setPadding(0, dp(12), 0, dp(24))
        })

        val campo = EditText(this).apply {
            hint = "nome del negozio"
            setText(memoria.getString("indirizzo", "") ?: "")
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
        }
        colonna.addView(campo)

        colonna.addView(TextView(this).apply {
            text = "Basta il nome, per esempio  cabiria\nL'indirizzo completo va bene lo stesso."
            textSize = 13f
            setPadding(0, dp(8), 0, dp(20))
        })

        colonna.addView(Button(this).apply {
            text = "APRI IL PROGRAMMA"
            textSize = 16f
            setOnClickListener {
                val scritto = campo.text.toString().trim()
                if (scritto.isEmpty()) return@setOnClickListener
                val completo = completaIndirizzo(scritto)
                memoria.edit().putString("indirizzo", completo).apply()
                apriProgramma(completo)
            }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        setContentView(ScrollView(this).apply { addView(colonna) })
    }

    /** "cabiria" diventa "https://cabiria.digitalcase.it"; un indirizzo completo resta com'e'. */
    private fun completaIndirizzo(scritto: String): String {
        var s = scritto.trim().trimEnd('/')
        if (s.startsWith("http://") || s.startsWith("https://")) return s
        if (!s.contains(".")) s = "$s.digitalcase.it"
        return "https://$s"
    }

    // ─────────────────────────── il programma ───────────────────────────

    @SuppressLint("SetJavaScriptEnabled")
    private fun apriProgramma(indirizzo: String) {
        web = WebView(this)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true          // il programma usa molto la memoria del browser
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        WebView.setWebContentsDebuggingEnabled(true)

        web.addJavascriptInterface(PonteRT(), "DigitalCaseRT")

        web.webViewClient = object : WebViewClient() {
            override fun onReceivedError(v: WebView?, req: WebResourceRequest?, err: WebResourceError?) {
                // Solo l'errore della pagina principale fa tornare alla configurazione:
                // un'immagine che non carica non deve buttare fuori il cassiere.
                if (req?.isForMainFrame == true) {
                    mostraConfigurazione("Indirizzo: $indirizzo\n" + (err?.description ?: "pagina non raggiungibile"))
                }
            }
        }

        web.webChromeClient = WebChromeClient()

        // Il tasto indietro naviga dentro il programma; a fondo cronologia chiede conferma,
        // perche' una cassa non deve chiudersi per uno sfioramento.
        if (tastoIndietro == null) {
            tastoIndietro = object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val ora = System.currentTimeMillis()
                    // Due tocchi ravvicinati aprono il menu in qualunque punto del
                    // programma: la cronologia delle pagine non si esaurisce mai, quindi
                    // con il solo tasto indietro il menu non si raggiungeva.
                    if (ora - ultimoIndietro < 1500) {
                        ultimoIndietro = 0L
                        menuUscita()
                        return
                    }
                    ultimoIndietro = ora
                    if (web.canGoBack()) {
                        web.goBack()
                        Toast.makeText(this@MainActivity, "Ancora indietro per il menu", Toast.LENGTH_SHORT).show()
                    } else {
                        menuUscita()
                    }
                }
            }
            onBackPressedDispatcher.addCallback(this, tastoIndietro!!)
        } else {
            tastoIndietro?.isEnabled = true
        }

        setContentView(web)
        web.loadUrl(indirizzo)
    }

    private fun menuUscita() {
        AlertDialog.Builder(this)
            .setTitle("DigitalCase")
            .setMessage("Cosa vuoi fare?")
            .setNeutralButton("Cambia negozio") { _, _ -> mostraConfigurazione(null) }
            .setNegativeButton("Resta qui", null)
            .setPositiveButton("Chiudi") { _, _ -> finish() }
            .show()
    }

    // ─────────────────────── il canale verso la cassa ───────────────────────

    /**
     * Esposto al programma come window.DigitalCaseRT.
     * Fa solo da postino: riceve una lista di comandi gia' pronti, li manda in sequenza
     * e restituisce l'ultima risposta. Nessuna logica di cassa qui dentro, cosi' resta
     * tutta su Vercel e si aggiorna senza reinstallare l'app.
     */
    inner class PonteRT {

        @JavascriptInterface
        fun versione(): Int = 3   // 3 = invio TCP generico (terminatore, fine risposta e timeout decisi dal programma)

        /**
         * @param id          identificativo della richiesta, torna indietro con la risposta
         * @param ip          indirizzo della cassa
         * @param porta       porta della cassa
         * @param comandiJson lista di comandi, p.es. ["88F"] oppure ["z","1F","c"]
         * @param attendi     true per aspettare la risposta, false per i soli invii
         *                    (stampante delle comande, che non risponde)
         */
        @JavascriptInterface
        fun invia(id: String, ip: String, porta: Int, comandiJson: String, attendi: Boolean) {
            thread {
                val esito = JSONObject().put("id", id)
                try {
                    val lista = JSONArray(comandiJson)
                    var ultima = ""
                    for (i in 0 until lista.length()) {
                        ultima = mandaUno(ip, porta, lista.getString(i), attendi)
                        if (i < lista.length() - 1) Thread.sleep(200)
                    }
                    esito.put("ok", true).put("risposta", ultima)
                } catch (e: Exception) {
                    esito.put("ok", false).put("errore", e.message ?: e.toString())
                }
                val js = "window.__digitalcaseRTesito && window.__digitalcaseRTesito(" +
                    JSONObject.quote(esito.toString()) + ")"
                runOnUiThread { if (::web.isInitialized) web.evaluateJavascript(js, null) }
            }
        }

        /**
         * Invio su TCP, generico.
         *
         * Tutto cio' che cambia da una marca di cassa all'altra lo decide il
         * programma, non l'app: terminatore, come si capisce che la risposta e'
         * finita, quanto si aspetta. Cosi' per aggiungere una cassa basta
         * pubblicare su Vercel, senza reinstallare l'app su nessun tablet.
         *
         * invia() resta al suo posto per le versioni vecchie del programma.
         *
         * @param opzioniJson {
         *   "terminatore":  cosa si aggiunge in fondo a ogni comando ("\r" per le 3i, "\r\n" per le Ditron)
         *   "fineRisposta": appena arriva questa stringa si smette di leggere;
         *                   vuota = si legge finche' la cassa chiude o scade il timeout
         *   "attendi":      false per chi non risponde (stampante delle comande)
         *   "timeout":      millisecondi
         *   "pausa":        millisecondi fra un comando e il successivo
         *   "attesaDopoRisposta": una volta arrivato qualcosa, si aspetta solo
         *                 questo tempo e poi si chiude. Serve alle casse che
         *                 rispondono ma lasciano aperta la connessione: senza,
         *                 si aspetterebbe il timeout pieno a ogni comando.
         * }
         */
        @JavascriptInterface
        fun inviaTcp(id: String, ip: String, porta: Int, comandiJson: String, opzioniJson: String) {
            thread {
                val esito = JSONObject().put("id", id)
                try {
                    val o = JSONObject(opzioniJson)
                    val terminatore = o.optString("terminatore", "\r")
                    val fineRisposta = o.optString("fineRisposta", "")
                    val attendi = o.optBoolean("attendi", true)
                    val timeout = o.optInt("timeout", TIMEOUT)
                    val pausa = o.optInt("pausa", 200)
                    val attesaDopoRisposta = o.optInt("attesaDopoRisposta", 0)

                    val lista = JSONArray(comandiJson)
                    var ultima = ""
                    for (i in 0 until lista.length()) {
                        ultima = mandaUno(ip, porta, lista.getString(i), attendi, terminatore, fineRisposta, timeout, attesaDopoRisposta)
                        if (i < lista.length() - 1 && pausa > 0) Thread.sleep(pausa.toLong())
                    }
                    esito.put("ok", true).put("risposta", ultima)
                } catch (e: Exception) {
                    esito.put("ok", false).put("errore", e.message ?: e.toString())
                }
                rimanda(esito)
            }
        }

        /**
         * Una richiesta HTTP fatta da qui invece che dalla pagina.
         *
         * Il web service delle casse RCH sta su http:// dentro la rete del
         * negozio, e il programma gira su https: il browser blocca quella
         * chiamata come contenuto misto. Da Kotlin il blocco non c'e', e cosi'
         * non serve permettere il contenuto misto nella WebView, che lo
         * permetterebbe per tutto il programma.
         *
         * @param url  indirizzo completo, p.es. http://192.168.1.50:80/service.cgi
         * @param tipo valore di Content-Type; vuoto significa text/xml
         */
        @JavascriptInterface
        fun http(id: String, url: String, corpo: String, tipo: String) {
            thread {
                val esito = JSONObject().put("id", id)
                var c: HttpURLConnection? = null
                try {
                    c = (URL(url).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = TIMEOUT
                        readTimeout = TIMEOUT_HTTP
                        doOutput = true
                        setRequestProperty(
                            "Content-Type",
                            if (tipo.isEmpty()) "text/xml" else tipo
                        )
                    }
                    c.outputStream.use { it.write(corpo.toByteArray(Charsets.ISO_8859_1)) }
                    val stato = c.responseCode
                    val riuscita = stato in 200..299
                    val flusso = if (riuscita) c.inputStream else c.errorStream
                    val testo = flusso?.bufferedReader(Charsets.ISO_8859_1)
                        ?.use { it.readText() } ?: ""
                    esito.put("ok", riuscita).put("stato", stato).put("risposta", testo)
                    if (!riuscita) esito.put("errore", "La cassa risponde HTTP " + stato)
                } catch (e: Exception) {
                    esito.put("ok", false).put("errore", e.message ?: e.toString())
                } finally {
                    runCatching { c?.disconnect() }
                }
                rimanda(esito)
            }
        }

        /**
         * Il protocollo a pacchetti delle casse RCH, su una porta TCP.
         *
         * Tre differenze dalle 3i, tutte necessarie:
         *  - UNA sola connessione per tutta la lista: il documento fiscale
         *    resta aperto fra una vendita e la chiusura, e se la connessione
         *    cade a meta' lo scontrino si spezza;
         *  - i pacchetti si scrivono come arrivano, senza aggiungere il CR:
         *    arrivano completi dal programma, STX ed ETX compresi;
         *  - la risposta finisce con ETX, non con "@@".
         *
         * Qui non si costruisce niente e non si calcola nessun checksum: i
         * pacchetti li prepara il programma, cosi' una correzione al protocollo
         * non costringe a rifare l'APK.
         *
         * @param pacchettiJson lista di pacchetti gia' completi
         */
        @JavascriptInterface
        fun inviaRch(id: String, ip: String, porta: Int, pacchettiJson: String) {
            thread {
                val esito = JSONObject().put("id", id)
                val socket = Socket()
                try {
                    val lista = JSONArray(pacchettiJson)
                    socket.connect(InetSocketAddress(ip, porta), TIMEOUT)
                    socket.soTimeout = TIMEOUT_RCH
                    val out = socket.getOutputStream()
                    val ingresso = socket.getInputStream()
                    val risposte = JSONArray()
                    for (i in 0 until lista.length()) {
                        out.write(lista.getString(i).toByteArray(Charsets.ISO_8859_1))
                        out.flush()
                        risposte.put(leggiFinoAEtx(ingresso))
                    }
                    esito.put("ok", true).put("risposte", risposte)
                } catch (e: Exception) {
                    esito.put("ok", false).put("errore", e.message ?: e.toString())
                } finally {
                    runCatching { socket.close() }
                }
                rimanda(esito)
            }
        }
    }

    /** Riporta l'esito al programma, sul filo dell'interfaccia. */
    private fun rimanda(esito: JSONObject) {
        val js = "window.__digitalcaseRTesito && window.__digitalcaseRTesito(" +
            JSONObject.quote(esito.toString()) + ")"
        runOnUiThread { if (::web.isInitialized) web.evaluateJavascript(js, null) }
    }

    /**
     * Legge un pacchetto RCH: byte per byte fino a ETX (03h).
     *
     * Si ferma anche su NACK (15h), che la cassa manda da solo quando il
     * checksum non le torna, e sul timeout, tenendo cio' che e' arrivato:
     * meglio una risposta incompleta che il programma riconosce come tale,
     * che restare appesi.
     */
    private fun leggiFinoAEtx(ingresso: InputStream): String {
        val letto = StringBuilder()
        try {
            while (true) {
                val b = ingresso.read()
                if (b < 0) break
                letto.append(Char(b))
                if (b == 0x03 || b == 0x15) break
            }
        } catch (e: SocketTimeoutException) {
            // La cassa ha smesso di parlare: si tiene quello che e' arrivato.
        }
        return letto.toString()
    }

    /**
     * Manda un comando su TCP e, se richiesto, legge la risposta.
     *
     * I valori predefiniti sono quelli delle 3i (comando + CR, si smette a "@@",
     * timeout 3 s): cosi' invia() continua a comportarsi esattamente come prima.
     * Le altre marche passano i propri da inviaTcp.
     */
    private fun mandaUno(
        ip: String,
        porta: Int,
        comando: String,
        attendi: Boolean,
        terminatore: String = "\r",
        fineRisposta: String = "@@",
        timeout: Int = TIMEOUT,
        attesaDopoRisposta: Int = 0
    ): String {
        val socket = Socket()
        try {
            socket.connect(InetSocketAddress(ip, porta), timeout)
            socket.soTimeout = timeout
            val out = socket.getOutputStream()
            out.write((comando + terminatore).toByteArray(Charsets.ISO_8859_1))
            out.flush()
            if (!attendi) return "OK"

            val letto = StringBuilder()
            val buffer = ByteArray(4096)
            try {
                while (true) {
                    val quanti = socket.getInputStream().read(buffer)
                    if (quanti <= 0) break
                    letto.append(String(buffer, 0, quanti, Charsets.ISO_8859_1))
                    // Senza fineRisposta si legge finche' la cassa chiude o scade
                    // il timeout: e' il caso delle Ditron, che non mandano "@@".
                    if (fineRisposta.isNotEmpty() && letto.contains(fineRisposta)) break
                    // Arrivato qualcosa: da qui in poi si aspetta poco. Come fa
                    // service.js sul PC con le casse che non chiudono da sole.
                    if (attesaDopoRisposta > 0) socket.soTimeout = attesaDopoRisposta
                }
            } catch (e: SocketTimeoutException) {
                // La cassa ha smesso di parlare: si tiene quello che e' arrivato.
            }
            return if (letto.isEmpty()) "OK" else letto.toString()
        } finally {
            runCatching { socket.close() }
        }
    }

    companion object {
        private const val TIMEOUT = 3000
        /** Il web service puo' stampare prima di rispondere: serve respiro. */
        private const val TIMEOUT_HTTP = 15000
        /** Un comando RCH che stampa e taglia puo' prendersi qualche secondo. */
        private const val TIMEOUT_RCH = 5000
    }
}
