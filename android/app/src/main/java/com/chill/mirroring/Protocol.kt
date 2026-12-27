package com.chill.mirroring

import org.json.JSONObject

sealed interface ComputerMessage {
    object Pending : ComputerMessage
    data class Accepted(val token: String) : ComputerMessage
    object Declined : ComputerMessage
    data class Answer(val sdp: String) : ComputerMessage
    data class Ice(val candidate: String, val sdpMid: String?, val sdpMLineIndex: Int?) : ComputerMessage
    object Stop : ComputerMessage
}

fun parseComputerMessage(raw: String): ComputerMessage? = try {
    val json = JSONObject(raw)
    when (json.opt("type")) {
        "pending" -> ComputerMessage.Pending
        "accepted" -> ComputerMessage.Accepted(json.requiredString("token"))
        "declined" -> ComputerMessage.Declined
        "answer" -> ComputerMessage.Answer(json.requiredString("sdp"))
        "ice" -> ComputerMessage.Ice(
            json.requiredString("candidate"),
            json.optionalValue<String>("sdpMid"),
            json.optionalValue<Int>("sdpMLineIndex"),
        )
        "stop" -> ComputerMessage.Stop
        else -> null
    }
} catch (e: Exception) {
    null
}

private fun JSONObject.requiredString(key: String): String =
    opt(key) as? String ?: throw IllegalArgumentException(key)

// Absent and null are both fine; a value of the wrong type makes the whole message malformed.
private inline fun <reified T> JSONObject.optionalValue(key: String): T? {
    val value = opt(key)
    if (value == null || value == JSONObject.NULL) return null
    return value as? T ?: throw IllegalArgumentException(key)
}
