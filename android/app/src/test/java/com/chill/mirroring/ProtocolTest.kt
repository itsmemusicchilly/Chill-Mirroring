package com.chill.mirroring

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProtocolTest {
    @Test
    fun parsesEveryComputerMessage() {
        assertEquals(ComputerMessage.Pending, parseComputerMessage("""{"type":"pending"}"""))
        assertEquals(ComputerMessage.Accepted("t"), parseComputerMessage("""{"type":"accepted","token":"t"}"""))
        assertEquals(ComputerMessage.Declined, parseComputerMessage("""{"type":"declined"}"""))
        assertEquals(ComputerMessage.Answer("s"), parseComputerMessage("""{"type":"answer","sdp":"s"}"""))
        assertEquals(ComputerMessage.Stop, parseComputerMessage("""{"type":"stop"}"""))
    }

    @Test
    fun parsesIceWithAndWithoutMediaLine() {
        assertEquals(
            ComputerMessage.Ice("c", "0", 0),
            parseComputerMessage("""{"type":"ice","candidate":"c","sdpMid":"0","sdpMLineIndex":0}"""),
        )
        assertEquals(
            ComputerMessage.Ice("c", null, null),
            parseComputerMessage("""{"type":"ice","candidate":"c","sdpMid":null,"sdpMLineIndex":null}"""),
        )
    }

    @Test
    fun malformedOrUnknownIsNull() {
        listOf(
            "", "not json", "[]", "null", "{}", """{"type":"bogus"}""", """{"type":5}""",
            """{"type":"accepted"}""", """{"type":"accepted","token":7}""",
            """{"type":"answer"}""", """{"type":"ice"}""",
            """{"type":"ice","candidate":"c","sdpMid":1}""",
            """{"type":"ice","candidate":"c","sdpMLineIndex":"0"}""",
        ).forEach { assertNull(it, parseComputerMessage(it)) }
    }
}
