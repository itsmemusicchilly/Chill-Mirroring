package com.chill.mirroring

import android.util.Log
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.Proxy
import java.security.cert.CertificateException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext

class Signaling(host: String, port: Int, pin: String?, private val listener: Listener) {
    // Callbacks may arrive on OkHttp's threads.
    interface Listener {
        fun onFirstCertificate(sha256: String)
        fun onMessage(message: ComputerMessage)
        fun onIdentityChanged()
        fun onLost()
    }

    private val ended = AtomicBoolean(false)
    private val client: OkHttpClient
    private val socket: WebSocket

    init {
        val trust = PinnedTrustManager(pin) { listener.onFirstCertificate(it) }
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        client = OkHttpClient.Builder()
            .sslSocketFactory(tls.socketFactory, trust)
            // The exact certificate is pinned, so its host name carries no information.
            .hostnameVerifier { _, _ -> true }
            // The computer is on the same network; a proxy set on the phone can't reach it.
            .proxy(Proxy.NO_PROXY)
            // Without pings, a phone that loses Wi-Fi would not notice for minutes.
            .pingInterval(3, TimeUnit.SECONDS)
            .connectTimeout(3, TimeUnit.SECONDS)
            .build()
        val url = HttpUrl.Builder().scheme("https").host(host).port(port).build()
        socket = client.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (ended.get()) return
                parseComputerMessage(text)?.let(listener::onMessage)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                // Echoing the code would throw when the computer sent none.
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (ended.compareAndSet(false, true)) listener.onLost()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!ended.compareAndSet(false, true)) return
                Log.w("Signaling", "connection failed", t)
                if (pin != null && generateSequence(t) { it.cause }.any { it is CertificateException }) {
                    listener.onIdentityChanged()
                } else {
                    listener.onLost()
                }
            }
        })
    }

    fun send(json: JSONObject) {
        socket.send(json.toString())
    }

    // The computer takes an orderly close as "the phone has stopped", so a phone that will return must not send one.
    fun close(returning: Boolean = false) {
        ended.set(true)
        if (returning) socket.cancel() else socket.close(1000, null)
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
    }
}
