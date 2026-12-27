package com.chill.soundproof

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.projection.MediaProjection
import android.os.IBinder
import android.util.Log
import org.webrtc.*
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

private const val TAG = "PROOF"
private const val RATE = 48000

class ProofService : Service() {

    private var factory: PeerConnectionFactory? = null
    private var pcS: PeerConnection? = null
    private var pcR: PeerConnection? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var playbackRecord: AudioRecord? = null

    // stats shared between threads
    @Volatile private var toneOn = false
    @Volatile private var framesDecoded = -1L
    @Volatile private var shortReads = 0
    private val micPeak = AtomicInteger(0)
    private val sentPeak = AtomicInteger(0)
    private val recvPeak = AtomicInteger(0)
    private val shortReadCount = AtomicInteger(0)

    // last second of received mono samples
    private val ring = ShortArray(RATE)
    private var ringPos = 0
    private val ringLock = Any()

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startAsForeground()
            @Suppress("DEPRECATION")
            val consent = intent!!.getParcelableExtra<Intent>("data")!!
            startProof(consent)
        } catch (t: Throwable) {
            Log.e(TAG, "start failed", t)
        }
        return START_NOT_STICKY
    }

    private fun startAsForeground() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("proof", "proof", NotificationManager.IMPORTANCE_LOW))
        val n = Notification.Builder(this, "proof")
            .setContentTitle("SoundProof")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .build()
        startForeground(
            1, n,
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        )
    }

    private fun startProof(consent: Intent) {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(applicationContext).createInitializationOptions()
        )
        val egl = EglBase.create()

        val adm = JavaAudioDeviceModule.builder(applicationContext)
            .setSampleRate(RATE)
            .setUseStereoInput(true)
            .setUseHardwareAcousticEchoCanceler(false)
            .setUseHardwareNoiseSuppressor(false)
            .setAudioBufferCallback(object : JavaAudioDeviceModule.AudioBufferCallback {
                override fun onBuffer(
                    buffer: ByteBuffer, audioFormat: Int, channelCount: Int,
                    sampleRate: Int, bytesRead: Int, captureTimeNs: Long
                ): Long {
                    try {
                        buffer.order(ByteOrder.LITTLE_ENDIAN)
                        micPeak.accumulateAndGet(peak(buffer, bytesRead)) { a, b -> maxOf(a, b) }
                        // zero the whole buffer
                        buffer.clear()
                        val zeros = ByteArray(buffer.capacity())
                        buffer.put(zeros)
                        buffer.clear()
                        // fill from playback capture
                        val rec = playbackRecord
                        if (rec != null) {
                            val n = rec.read(buffer, bytesRead, AudioRecord.READ_NON_BLOCKING)
                            if (n != bytesRead) shortReadCount.incrementAndGet()
                        } else {
                            shortReadCount.incrementAndGet()
                        }
                        sentPeak.accumulateAndGet(peak(buffer, bytesRead)) { a, b -> maxOf(a, b) }
                    } catch (t: Throwable) {
                        Log.e(TAG, "onBuffer failed", t)
                    }
                    return captureTimeNs
                }
            })
            .setPlaybackSamplesReadyCallback { s -> onReceived(s) }
            .createAudioDeviceModule()

        val f = PeerConnectionFactory.builder()
            .setAudioDeviceModule(adm)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
        factory = f

        // video: screen capture, consent used once here
        val videoSource = f.createVideoSource(true)
        val helper = SurfaceTextureHelper.create("capture", egl.eglBaseContext)
        val cap = ScreenCapturerAndroid(consent, object : MediaProjection.Callback() {
            override fun onStop() { Log.w(TAG, "projection stopped") }
        })
        capturer = cap
        cap.initialize(helper, applicationContext, videoSource.capturerObserver)
        cap.startCapture(720, 1600, 30)
        val projection = cap.mediaProjection ?: throw IllegalStateException("no MediaProjection")

        // playback capture, same projection
        val cfg = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        val fmt = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(RATE)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()
        val rec = AudioRecord.Builder()
            .setAudioFormat(fmt)
            .setAudioPlaybackCaptureConfig(cfg)
            .setBufferSizeInBytes(RATE * 4) // 1 s
            .build()
        rec.startRecording()
        playbackRecord = rec

        // audio source with all processing off
        val ac = MediaConstraints()
        for (k in listOf("googEchoCancellation", "googNoiseSuppression", "googAutoGainControl", "googHighpassFilter")) {
            ac.mandatory.add(MediaConstraints.KeyValuePair(k, "false"))
        }
        val audioTrack = f.createAudioTrack("a0", f.createAudioSource(ac))
        val videoTrack = f.createVideoTrack("v0", videoSource)

        startPeers(f, audioTrack, videoTrack)
        startTone()
        startLogger()
    }

    private fun startPeers(f: PeerConnectionFactory, a: AudioTrack2, v: VideoTrack) {
        val cfg = PeerConnection.RTCConfiguration(emptyList())
        pcS = f.createPeerConnection(cfg, object : BaseObserver() {
            override fun onIceCandidate(c: IceCandidate) { pcR?.addIceCandidate(c) }
        })
        pcR = f.createPeerConnection(cfg, object : BaseObserver() {
            override fun onIceCandidate(c: IceCandidate) { pcS?.addIceCandidate(c) }
            override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {
                val t = r.track()
                if (t is VideoTrack) t.addSink(VideoSink { })
            }
        })
        val s = pcS!!
        val r = pcR!!
        s.addTrack(a, listOf("stream"))
        s.addTrack(v, listOf("stream"))

        s.createOffer(object : Sdp("offer") {
            override fun onCreateSuccess(offer: SessionDescription) {
                s.setLocalDescription(Sdp("setLocal(offer)"), offer)
                r.setRemoteDescription(object : Sdp("setRemote(offer)") {
                    override fun onSetSuccess() {
                        r.createAnswer(object : Sdp("answer") {
                            override fun onCreateSuccess(ans: SessionDescription) {
                                val sdp = stereoOpus(ans.description)
                                val a2 = SessionDescription(SessionDescription.Type.ANSWER, sdp)
                                r.setLocalDescription(Sdp("setLocal(answer)"), a2)
                                s.setRemoteDescription(Sdp("setRemote(answer)"), a2)
                            }
                        }, MediaConstraints())
                    }
                }, offer)
            }
        }, MediaConstraints())
    }

    private fun stereoOpus(sdp: String): String {
        val pt = Regex("a=rtpmap:(\\d+) opus/48000/2").find(sdp)?.groupValues?.get(1) ?: return sdp
        return sdp.split("\r\n").joinToString("\r\n") { line ->
            if (line.startsWith("a=fmtp:$pt ") && !line.contains("stereo=1")) "$line;stereo=1" else line
        }
    }

    private fun onReceived(s: JavaAudioDeviceModule.AudioSamples) {
        try {
            val d = s.data
            val ch = maxOf(1, s.channelCount)
            var p = 0
            synchronized(ringLock) {
                var i = 0
                while (i + 1 < d.size) {
                    val v = ((d[i + 1].toInt() shl 8) or (d[i].toInt() and 0xff)).toShort()
                    ring[ringPos] = v
                    ringPos = (ringPos + 1) % ring.size
                    p = maxOf(p, abs(v.toInt()))
                    i += 2 * ch
                }
            }
            recvPeak.accumulateAndGet(p) { x, y -> maxOf(x, y) }
        } catch (t: Throwable) {
            Log.e(TAG, "onReceived failed", t)
        }
    }

    private fun startTone() {
        Thread {
            try {
                val track = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
                    )
                    .setAudioFormat(
                        AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
                    )
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .setBufferSizeInBytes(RATE / 5 * 2)
                    .build()
                track.play()
                val chunk = RATE / 10 // 100 ms
                val buf = ShortArray(chunk)
                var phase = 0L
                var on = true
                var chunks = 0
                while (!Thread.currentThread().isInterrupted) {
                    toneOn = on
                    for (i in 0 until chunk) {
                        buf[i] = if (on) (sin(2 * PI * 440.0 * (phase++) / RATE) * 16000).toInt().toShort() else 0
                    }
                    track.write(buf, 0, chunk)
                    if (++chunks % 60 == 0) on = !on
                }
            } catch (t: Throwable) {
                Log.e(TAG, "tone failed", t)
            }
        }.start()
    }

    private fun startLogger() {
        Executors.newSingleThreadScheduledExecutor().scheduleAtFixedRate({
            try {
                val snap: ShortArray
                synchronized(ringLock) {
                    snap = ShortArray(ring.size) { ring[(ringPos + it) % ring.size] }
                }
                val hz = peakHz(snap)
                pcR?.getStats { report ->
                    for (st in report.statsMap.values) {
                        if (st.type == "inbound-rtp" && st.members["kind"] == "video") {
                            framesDecoded = (st.members["framesDecoded"] as? Number)?.toLong() ?: -1L
                        }
                    }
                }
                Log.i(
                    TAG,
                    "toneOn=$toneOn peakHz=$hz receivedPeak=${recvPeak.getAndSet(0)} " +
                        "micPeakBeforeOverwrite=${micPeak.getAndSet(0)} " +
                        "sentPeakAfterOverwrite=${sentPeak.getAndSet(0)} " +
                        "shortReads=${shortReadCount.get()} framesDecoded=$framesDecoded"
                )
            } catch (t: Throwable) {
                Log.e(TAG, "logger failed", t)
            }
        }, 1, 1, TimeUnit.SECONDS)
    }

    // Goertzel sweep 100-2000 Hz, 5 Hz steps; 0 if silent
    private fun peakHz(x: ShortArray): Int {
        var maxAbs = 0
        for (v in x) maxAbs = maxOf(maxAbs, abs(v.toInt()))
        if (maxAbs < 200) return 0
        var bestHz = 0
        var bestP = 0.0
        var hz = 100
        while (hz <= 2000) {
            val coeff = 2.0 * cos(2.0 * PI * hz / RATE)
            var s1 = 0.0
            var s2 = 0.0
            for (v in x) {
                val s0 = v + coeff * s1 - s2
                s2 = s1
                s1 = s0
            }
            val p = s1 * s1 + s2 * s2 - coeff * s1 * s2
            if (p > bestP) { bestP = p; bestHz = hz }
            hz += 5
        }
        return bestHz
    }

    private fun peak(b: ByteBuffer, bytes: Int): Int {
        var m = 0
        var i = 0
        while (i + 1 < bytes) {
            m = maxOf(m, abs(b.getShort(i).toInt()))
            i += 2
        }
        return m
    }

    override fun onDestroy() {
        try {
            playbackRecord?.stop(); playbackRecord?.release()
            capturer?.stopCapture()
            pcS?.close(); pcR?.close()
        } catch (t: Throwable) {
            Log.e(TAG, "destroy failed", t)
        }
        super.onDestroy()
    }
}

typealias AudioTrack2 = org.webrtc.AudioTrack

open class Sdp(private val what: String) : SdpObserver {
    override fun onCreateSuccess(d: SessionDescription) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(e: String?) { Log.e(TAG, "$what create failed: $e", Throwable()) }
    override fun onSetFailure(e: String?) { Log.e(TAG, "$what set failed: $e", Throwable()) }
}

open class BaseObserver : PeerConnection.Observer {
    override fun onSignalingChange(s: PeerConnection.SignalingState?) {}
    override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) { Log.i(TAG, "ice: $s") }
    override fun onIceConnectionReceivingChange(b: Boolean) {}
    override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {}
    override fun onIceCandidate(c: IceCandidate) {}
    override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) {}
    override fun onAddStream(s: MediaStream?) {}
    override fun onRemoveStream(s: MediaStream?) {}
    override fun onDataChannel(d: DataChannel?) {}
    override fun onRenegotiationNeeded() {}
    override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {}
}
