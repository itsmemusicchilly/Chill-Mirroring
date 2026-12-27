package com.chill.mirroring

import java.nio.ByteBuffer

fun replaceMicrophone(buffer: ByteBuffer, size: Int, read: (ByteBuffer, Int) -> Int) {
    fun zero() {
        for (i in 0 until size) buffer.put(i, 0)
    }

    // The buffer arrives holding microphone samples; none may survive a short or failed read.
    zero()
    buffer.clear()
    buffer.limit(size)
    val count = try {
        read(buffer, size)
    } catch (e: Exception) {
        -1
    }
    if (count < 0) zero()
    buffer.clear()
}
