package com.chill.mirroring

private const val LONG_SIDE_MAX = 1600

fun captureSize(width: Int, height: Int): Pair<Int, Int> {
    val longSide = maxOf(width, height)
    fun fit(side: Int): Int {
        val scaled = if (longSide > LONG_SIDE_MAX) side * LONG_SIDE_MAX / longSide else side
        return maxOf(2, scaled and 1.inv())
    }
    return fit(width) to fit(height)
}
