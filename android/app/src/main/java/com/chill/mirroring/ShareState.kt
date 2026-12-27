package com.chill.mirroring

import android.os.Handler
import android.os.Looper

sealed interface ShareStatus {
    object Idle : ShareStatus
    data class Waiting(val computer: String) : ShareStatus
    data class Sharing(val computer: String, val sound: Boolean, val reconnecting: Boolean) : ShareStatus
    data class Declined(val computer: String) : ShareStatus
    data class Unreachable(val computer: String) : ShareStatus
    data class IdentityChanged(val computer: String, val key: String) : ShareStatus
}

// How the service tells the screen what is happening. Observers run on the main thread.
object ShareState {
    private val main = Handler(Looper.getMainLooper())
    private val observers = mutableListOf<() -> Unit>()

    @Volatile
    var status: ShareStatus = ShareStatus.Idle
        private set

    fun set(next: ShareStatus) {
        status = next
        main.post { observers.toList().forEach { it() } }
    }

    fun observe(observer: () -> Unit) {
        observers += observer
    }

    fun unobserve(observer: () -> Unit) {
        observers -= observer
    }
}
