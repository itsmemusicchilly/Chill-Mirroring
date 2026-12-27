package com.chill.mirroring

import android.app.Activity
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Bundle
import android.widget.TextView
import kotlin.math.PI
import kotlin.math.sin

private const val RATE = 48000

// Debug only: gives the reviewer something to hear in the shared sound.
class ToneActivity : Activity() {
    @Volatile private var running = true

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(TextView(this).apply {
            text = "440 Hz tone: 6 seconds on, 6 seconds off"
            setPadding(48, 48, 48, 48)
        })
        Thread(::play).start()
    }

    private fun play() {
        val track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build(),
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build(),
            )
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(RATE / 5 * 2)
            .build()
        track.play()
        val chunk = ShortArray(RATE / 10)
        var phase = 0L
        var chunks = 0
        var on = true
        while (running) {
            for (i in chunk.indices) {
                chunk[i] = if (on) (sin(2 * PI * 440.0 * phase++ / RATE) * 16000).toInt().toShort() else 0
            }
            track.write(chunk, 0, chunk.size)
            if (++chunks % 60 == 0) on = !on
        }
        track.stop()
        track.release()
    }

    override fun onDestroy() {
        running = false
        super.onDestroy()
    }
}
