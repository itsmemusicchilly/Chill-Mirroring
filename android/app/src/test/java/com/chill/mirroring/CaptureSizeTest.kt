package com.chill.mirroring

import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureSizeTest {
    @Test
    fun shrinksPortraitToLongSide1600() = assertEquals(720 to 1600, captureSize(1080, 2400))

    @Test
    fun shrinksLandscapeToLongSide1600() = assertEquals(1600 to 720, captureSize(2400, 1080))

    @Test
    fun neverEnlarges() = assertEquals(720 to 1280, captureSize(720, 1280))

    @Test
    fun alwaysEven() {
        assertEquals(720 to 1280, captureSize(721, 1281))
        val (w, h) = captureSize(1081, 2401)
        assertEquals(0, w % 2)
        assertEquals(0, h % 2)
    }
}
