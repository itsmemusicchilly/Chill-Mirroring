package com.chill.mirroring

import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.X509TrustManager

class PinnedTrustManager(
    expected: String?,
    private val onFirstSeen: (String) -> Unit,
) : X509TrustManager {
    private var pin = expected

    @Synchronized
    override fun checkServerTrusted(chain: Array<X509Certificate>?, authType: String?) {
        if (chain.isNullOrEmpty()) throw CertificateException("empty certificate chain")
        val seen = sha256Hex(chain[0].encoded)
        val pinned = pin
        if (pinned == null) {
            // Later handshakes on this manager must match the certificate accepted first.
            pin = seen
            onFirstSeen(seen)
        } else if (!pinned.equals(seen, ignoreCase = true)) {
            throw CertificateException("certificate does not match the pin")
        }
    }

    override fun checkClientTrusted(chain: Array<X509Certificate>?, authType: String?) {
        throw CertificateException("client certificates are not used")
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

private fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
