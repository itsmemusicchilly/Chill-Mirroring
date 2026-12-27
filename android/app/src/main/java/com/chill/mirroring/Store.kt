package com.chill.mirroring

import android.content.Context
import java.util.UUID

class Store(context: Context) {
    private val prefs = context.getSharedPreferences("chill", Context.MODE_PRIVATE)

    val deviceId: String
        get() = prefs.getString("deviceId", null)
            ?: UUID.randomUUID().toString().also { prefs.edit().putString("deviceId", it).apply() }

    var shareSound: Boolean
        get() = prefs.getBoolean("shareSound", false)
        set(value) = prefs.edit().putBoolean("shareSound", value).apply()

    // The key is "id:<network id>" for a discovered computer and "host:<address>" for a typed one.
    fun pin(key: String): String? = prefs.getString("pin.$key", null)

    fun token(key: String): String? = prefs.getString("token.$key", null)

    fun savePin(key: String, pin: String) {
        prefs.edit().putString("pin.$key", pin).apply()
    }

    fun saveToken(key: String, token: String) {
        prefs.edit().putString("token.$key", token).apply()
    }

    // Which computer an address belonged to last, so typing the address still checks that computer's certificate.
    fun keyAt(host: String): String? = prefs.getString("address.$host", null)

    fun saveAddress(host: String, key: String) {
        prefs.edit().putString("address.$host", key).apply()
    }

    fun forget(key: String) {
        val edit = prefs.edit().remove("pin.$key").remove("token.$key")
        prefs.all.filter { it.key.startsWith("address.") && it.value == key }.keys.forEach { edit.remove(it) }
        edit.apply()
    }
}
