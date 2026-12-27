package com.chill.mirroring

import java.io.File
import java.io.FileInputStream
import java.nio.file.Files
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.X509Certificate
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext

class TestIdentity private constructor(val certificate: X509Certificate, val serverContext: SSLContext) {
    val sha256: String =
        MessageDigest.getInstance("SHA-256").digest(certificate.encoded).joinToString("") { "%02x".format(it) }

    companion object {
        // keytool ships with the JDK that runs the tests, so no certificate needs to be checked in.
        fun create(): TestIdentity {
            val dir = Files.createTempDirectory("identity").toFile()
            try {
                val file = File(dir, "keystore.p12")
                val keytool = File(System.getProperty("java.home"), "bin/keytool").path
                val process = ProcessBuilder(
                    keytool, "-genkeypair", "-alias", "a", "-keyalg", "RSA", "-keysize", "2048",
                    "-dname", "CN=test", "-validity", "1", "-storetype", "PKCS12",
                    "-keystore", file.path, "-storepass", "changeit", "-keypass", "changeit",
                ).redirectErrorStream(true).start()
                val output = process.inputStream.readBytes().decodeToString()
                check(process.waitFor() == 0) { "keytool failed: $output" }

                val store = KeyStore.getInstance("PKCS12")
                FileInputStream(file).use { store.load(it, "changeit".toCharArray()) }
                val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
                keys.init(store, "changeit".toCharArray())
                val context = SSLContext.getInstance("TLS").apply { init(keys.keyManagers, null, null) }
                return TestIdentity(store.getCertificate("a") as X509Certificate, context)
            } finally {
                dir.deleteRecursively()
            }
        }
    }
}
