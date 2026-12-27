package com.chill.mirroring

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.cert.CertificateException

class TrustTest {
    private val a = TestIdentity.create()
    private val b = TestIdentity.create()

    @Test
    fun acceptsThePinnedCertificate() {
        val seen = mutableListOf<String>()
        PinnedTrustManager(a.sha256) { seen += it }.checkServerTrusted(arrayOf(a.certificate), "RSA")
        assertEquals(emptyList<String>(), seen)
    }

    @Test
    fun refusesAnotherCertificate() {
        assertThrows(CertificateException::class.java) {
            PinnedTrustManager(a.sha256) {}.checkServerTrusted(arrayOf(b.certificate), "RSA")
        }
    }

    @Test
    fun refusesAnEmptyChain() {
        assertThrows(CertificateException::class.java) {
            PinnedTrustManager(a.sha256) {}.checkServerTrusted(emptyArray(), "RSA")
        }
    }

    @Test
    fun withoutPinReportsTheFirstCertificateOnceAndKeepsIt() {
        val seen = mutableListOf<String>()
        val manager = PinnedTrustManager(null) { seen += it }
        manager.checkServerTrusted(arrayOf(a.certificate), "RSA")
        manager.checkServerTrusted(arrayOf(a.certificate), "RSA")
        assertEquals(listOf(a.sha256), seen)
        assertThrows(CertificateException::class.java) {
            manager.checkServerTrusted(arrayOf(b.certificate), "RSA")
        }
    }
}
