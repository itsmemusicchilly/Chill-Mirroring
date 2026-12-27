package com.chill.mirroring

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import java.nio.ByteBuffer

class AudioTest {
    private fun microphoneBuffer() = ByteBuffer.allocate(960).also { while (it.hasRemaining()) it.put(0x55) }

    private fun contents(buf: ByteBuffer) = ByteArray(960) { buf.get(it) }

    @Test
    fun fullReadReplacesEverything() {
        val buf = microphoneBuffer()
        replaceMicrophone(buf, 960) { b, _ -> b.put(ByteArray(960) { 1 }); 960 }
        assertArrayEquals(ByteArray(960) { 1 }, contents(buf))
    }

    @Test
    fun shortReadIsPaddedWithSilence() {
        val buf = microphoneBuffer()
        replaceMicrophone(buf, 960) { b, _ -> b.put(ByteArray(400) { 1 }); 400 }
        assertArrayEquals(ByteArray(400) { 1 } + ByteArray(560), contents(buf))
    }

    @Test
    fun negativeResultIsSilence() {
        val buf = microphoneBuffer()
        replaceMicrophone(buf, 960) { _, _ -> -3 }
        assertArrayEquals(ByteArray(960), contents(buf))
    }

    @Test
    fun failedReadIsSilenceAndDoesNotThrow() {
        val buf = microphoneBuffer()
        replaceMicrophone(buf, 960) { _, _ -> error("capture died") }
        assertArrayEquals(ByteArray(960), contents(buf))
    }

    @Test
    fun partialWriteBeforeFailureIsSilenced() {
        val buf = microphoneBuffer()
        replaceMicrophone(buf, 960) { b, _ -> b.put(ByteArray(100) { 1 }); error("capture died") }
        assertArrayEquals(ByteArray(960), contents(buf))
    }

    @Test
    fun onlyTheBlockIsTouched() {
        val buf = ByteBuffer.allocate(1000).also { while (it.hasRemaining()) it.put(0x55) }
        replaceMicrophone(buf, 960) { _, _ -> -1 }
        assertEquals(0x55.toByte(), buf.get(960))
    }
}
