package com.chill.mirroring

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLServerSocket

class SignalingTest {
    private val served = TestIdentity.create()
    private val other = TestIdentity.create()
    private val events = LinkedBlockingQueue<String>()
    private var signaling: Signaling? = null

    // Only the TLS handshake matters here, so the server drops each connection once it is done.
    private val server = (served.serverContext.serverSocketFactory.createServerSocket(0) as SSLServerSocket).also {
        Thread {
            while (!it.isClosed) {
                try {
                    it.accept().use { client -> (client as javax.net.ssl.SSLSocket).startHandshake() }
                } catch (e: Exception) {
                    // A refused handshake is expected.
                }
            }
        }.apply { isDaemon = true }.start()
    }

    private val listener = object : Signaling.Listener {
        override fun onFirstCertificate(sha256: String) { events += "first:$sha256" }
        override fun onMessage(message: ComputerMessage) { events += "message" }
        override fun onIdentityChanged() { events += "identityChanged" }
        override fun onLost() { events += "lost" }
    }

    @After
    fun tearDown() {
        signaling?.close()
        server.close()
    }

    private fun connect(pin: String?) {
        signaling = Signaling("127.0.0.1", server.localPort, pin, listener)
    }

    @Test
    fun differentCertificateFromThePinIsIdentityChangedNotLost() {
        connect(other.sha256)
        assertEquals("identityChanged", events.poll(10, TimeUnit.SECONDS))
        assertNull(events.poll(500, TimeUnit.MILLISECONDS))
    }

    @Test
    fun withoutPinTheFirstCertificateIsReportedOnce() {
        connect(null)
        assertEquals("first:${served.sha256}", events.poll(10, TimeUnit.SECONDS))
        assertEquals("lost", events.poll(10, TimeUnit.SECONDS))
        assertNull(events.poll(500, TimeUnit.MILLISECONDS))
    }

    @Test
    fun matchingPinReportsNothingExtra() {
        connect(served.sha256)
        assertEquals("lost", events.poll(10, TimeUnit.SECONDS))
        assertNull(events.poll(500, TimeUnit.MILLISECONDS))
    }
}
