package com.chill.mirroring

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper

const val PORT = 47100

data class Computer(val name: String, val host: String, val port: Int, val key: String)

private const val SERVICE_TYPE = "_chillmirroring._tcp"

// Callbacks of onChange arrive on the main thread.
class Discovery(context: Context, private val onChange: (List<Computer>) -> Unit) {
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val byService = LinkedHashMap<String, Computer>()
    private val toResolve = ArrayDeque<NsdServiceInfo>()
    private var listener: NsdManager.DiscoveryListener? = null
    private var resolving = false

    fun start() {
        val mine = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(info: NsdServiceInfo) {
                main.post {
                    if (listener !== this) return@post
                    toResolve.addLast(info)
                    resolveNext()
                }
            }

            override fun onServiceLost(info: NsdServiceInfo) {
                main.post {
                    if (listener === this && byService.remove(info.serviceName) != null) publish()
                }
            }

            override fun onStartDiscoveryFailed(type: String, code: Int) {}
            override fun onStopDiscoveryFailed(type: String, code: Int) {}
            override fun onDiscoveryStarted(type: String) {}
            override fun onDiscoveryStopped(type: String) {}
        }
        listener = mine
        nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, mine)
    }

    fun stop() {
        val mine = listener ?: return
        listener = null
        main.removeCallbacksAndMessages(null)
        toResolve.clear()
        byService.clear()
        resolving = false
        try {
            nsd.stopServiceDiscovery(mine)
        } catch (e: IllegalArgumentException) {
            // Discovery never started, so there is nothing to stop.
        }
    }

    // Android resolves one service at a time.
    private fun resolveNext() {
        val mine = listener ?: return
        if (resolving) return
        val info = toResolve.removeFirstOrNull() ?: return
        resolving = true
        nsd.resolveService(info, object : NsdManager.ResolveListener {
            override fun onResolveFailed(failed: NsdServiceInfo, code: Int) {
                main.post {
                    if (listener !== mine) return@post
                    resolving = false
                    resolveNext()
                }
            }

            override fun onServiceResolved(resolved: NsdServiceInfo) {
                main.post {
                    if (listener !== mine) return@post
                    resolving = false
                    add(resolved)
                    resolveNext()
                }
            }
        })
    }

    private fun add(info: NsdServiceInfo) {
        val id = info.attributes["id"]?.let { String(it, Charsets.UTF_8) } ?: return
        val host = info.host?.hostAddress ?: return
        byService[info.serviceName] = Computer(info.serviceName, host, info.port, "id:$id")
        publish()
    }

    // One computer can be announced on several networks; show it once, preferring an IPv4 address.
    private fun publish() {
        onChange(
            byService.values.groupBy { it.key }
                .map { (_, same) -> same.minBy { it.host.contains(':') } }
                .sortedBy { it.name.lowercase() },
        )
    }
}
