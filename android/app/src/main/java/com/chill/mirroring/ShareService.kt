package com.chill.mirroring

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.drawable.Icon
import android.hardware.display.DisplayManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import org.json.JSONObject
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpTransceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer

private const val TAG = "ShareService"
private const val CHANNEL = "share"
private const val NOTIFICATION_ID = 1
private const val RATE = 48000
private const val FPS = 30
private const val MAX_BITRATE = 8_000_000
private const val RETRY_FOR_MS = 20_000L
private const val RETRY_EVERY_MS = 1_000L
private const val CONNECT_WITHIN_MS = 10_000L
private const val STREAM = "screen"

class ShareService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var store: Store
    private lateinit var computer: Computer
    private var started = false
    private var ended = false

    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var adm: JavaAudioDeviceModule? = null
    private var helper: SurfaceTextureHelper? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var videoSource: VideoSource? = null
    private var videoTrack: VideoTrack? = null
    private var audioSource: AudioSource? = null
    private var audioTrack: AudioTrack? = null
    private var captureWidth = 0
    private var captureHeight = 0

    // Read on the audio thread, so it must be visible there.
    @Volatile private var playbackRecord: AudioRecord? = null
    @Volatile private var drainQueued = true

    private var signaling: Signaling? = null
    // Callbacks from an older connection or ended session carry an old number and are ignored.
    private var generation = 0
    private var peer: PeerConnection? = null
    private var accepted = false
    private var offered = false
    private var offerSent = false
    private var lostAt = 0L
    private val earlyCandidates = mutableListOf<JSONObject>()

    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY) resizeCapture()
        }

        override fun onDisplayAdded(displayId: Int) {}
        override fun onDisplayRemoved(displayId: Int) {}
    }

    override fun onBind(intent: Intent?): IBinder? = null

    // The display event can arrive before this process sees the new size; this one comes after.
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        resizeCapture()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            if (started) end(sendStop = true, ShareStatus.Idle) else stopSelf()
            return START_NOT_STICKY
        }
        if (intent == null || started) return START_NOT_STICKY
        started = true
        store = Store(this)
        computer = Computer(
            intent.getStringExtra(EXTRA_NAME)!!,
            intent.getStringExtra(EXTRA_HOST)!!,
            intent.getIntExtra(EXTRA_PORT, PORT),
            intent.getStringExtra(EXTRA_KEY)!!,
        )
        val wantSound = intent.getBooleanExtra(EXTRA_SOUND, false)
        ShareState.set(ShareStatus.Waiting(computer.name))
        try {
            startAsForeground(wantSound)
            @Suppress("DEPRECATION")
            startCapture(intent.getParcelableExtra(EXTRA_CONSENT)!!, wantSound)
        } catch (e: Exception) {
            Log.e(TAG, "could not start sharing", e)
            end(sendStop = false, ShareStatus.Idle)
            return START_NOT_STICKY
        }
        connect()
        return START_NOT_STICKY
    }

    // Without the notification, a swiped-away app would leave no Stop button in sight.
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (started && !getSystemService(NotificationManager::class.java).areNotificationsEnabled()) {
            end(sendStop = true, ShareStatus.Idle)
        }
    }

    override fun onDestroy() {
        end(sendStop = false, ShareStatus.Idle)
        super.onDestroy()
    }

    private fun startAsForeground(sound: Boolean) {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.app_name), NotificationManager.IMPORTANCE_LOW),
        )
        var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        // Android 10 has no microphone service type.
        if (sound && Build.VERSION.SDK_INT >= 30) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        startForeground(NOTIFICATION_ID, notification(), type)
    }

    private fun notification(): Notification {
        val stop = PendingIntent.getService(
            this, 0,
            Intent(this, ShareService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val text = when (val status = ShareState.status) {
            is ShareStatus.Waiting -> getString(R.string.waiting_for, status.computer)
            is ShareStatus.Sharing ->
                getString(if (status.reconnecting) R.string.reconnecting_to else R.string.sharing_to, status.computer)
            else -> getString(R.string.app_name)
        }
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(text)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(
                    Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel),
                    getString(R.string.stop),
                    stop,
                ).build(),
            )
            .build()
    }

    private fun setStatus(status: ShareStatus) {
        ShareState.set(status)
        if (!ended) getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
    }

    private fun sharing(reconnecting: Boolean) =
        ShareStatus.Sharing(computer.name, playbackRecord != null, reconnecting)

    private fun startCapture(consent: Intent, wantSound: Boolean) {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(applicationContext).createInitializationOptions(),
        )
        val eglBase = EglBase.create().also { egl = it }
        val audioModule = JavaAudioDeviceModule.builder(applicationContext)
            .setSampleRate(RATE)
            .setUseStereoInput(true)
            .setUseHardwareAcousticEchoCanceler(false)
            .setUseHardwareNoiseSuppressor(false)
            .setAudioBufferCallback { buffer, _, _, _, _, captureTimeNs ->
                fillFromPlayback(buffer)
                captureTimeNs
            }
            .createAudioDeviceModule()
            .also { adm = it }
        val f = PeerConnectionFactory.builder()
            .setAudioDeviceModule(audioModule)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .createPeerConnectionFactory()
            .also { factory = it }

        val source = f.createVideoSource(true).also { videoSource = it }
        val textureHelper = SurfaceTextureHelper.create("capture", eglBase.eglBaseContext).also { helper = it }
        val screen = ScreenCapturerAndroid(
            consent,
            object : MediaProjection.Callback() {
                override fun onStop() {
                    // Stopping the capturer must not run on its own callback thread.
                    main.post { end(sendStop = true, ShareStatus.Idle) }
                }
            },
        ).also { capturer = it }
        screen.initialize(textureHelper, applicationContext, source.capturerObserver)
        val (width, height) = currentSize()
        captureWidth = width
        captureHeight = height
        screen.startCapture(width, height, FPS)
        videoTrack = f.createVideoTrack("video", source)
        getSystemService(DisplayManager::class.java).registerDisplayListener(displayListener, main)

        if (wantSound) {
            startPlaybackCapture(screen.mediaProjection)
            if (playbackRecord != null) {
                val constraints = MediaConstraints()
                for (key in listOf("googEchoCancellation", "googNoiseSuppression", "googAutoGainControl", "googHighpassFilter")) {
                    constraints.mandatory.add(MediaConstraints.KeyValuePair(key, "false"))
                }
                audioSource = f.createAudioSource(constraints).also { audioTrack = f.createAudioTrack("audio", it) }
            }
        }
    }

    // The consent only works once, so the projection comes from the screen capturer.
    private fun startPlaybackCapture(projection: MediaProjection?) {
        try {
            val config = AudioPlaybackCaptureConfiguration.Builder(projection!!)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build()
            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                .build()
            val minimum = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT)
            val record = AudioRecord.Builder()
                .setAudioFormat(format)
                .setAudioPlaybackCaptureConfig(config)
                // About 100 ms: a bigger queue fills up before sending starts and then delays the sound.
                .setBufferSizeInBytes(maxOf(RATE * 4 / 10, minimum))
                .build()
            try {
                record.startRecording()
                // startRecording can fail without throwing.
                check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "not recording" }
            } catch (e: Exception) {
                record.release()
                throw e
            }
            playbackRecord = record
        } catch (e: Exception) {
            Log.w(TAG, "sound capture could not start; sending no sound", e)
        }
    }

    private fun fillFromPlayback(buffer: ByteBuffer) {
        val record = playbackRecord
        if (record != null && drainQueued) {
            drainQueued = false
            quietly { discardQueued(record, buffer.capacity()) }
        }
        // The library sends the whole buffer, so all of it must be replaced.
        replaceMicrophone(buffer, buffer.capacity()) { target, size ->
            playbackRecord?.read(target, size, AudioRecord.READ_NON_BLOCKING) ?: -1
        }
    }

    private fun discardQueued(record: AudioRecord, size: Int) {
        val scratch = ByteBuffer.allocateDirect(size)
        var reads = 0
        while (reads++ < 100 && record.read(scratch, size, AudioRecord.READ_NON_BLOCKING) > 0) {
            // Dropped on purpose.
        }
    }

    private fun currentSize(): Pair<Int, Int> {
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(metrics)
        return captureSize(metrics.widthPixels, metrics.heightPixels)
    }

    private fun resizeCapture() {
        val (width, height) = currentSize()
        if (width == captureWidth && height == captureHeight) return
        captureWidth = width
        captureHeight = height
        capturer?.changeCaptureFormat(width, height, FPS)
    }

    private fun connect() {
        val id = ++generation
        offered = false
        val listener = object : Signaling.Listener {
            override fun onFirstCertificate(sha256: String) = store.savePin(computer.key, sha256)
            override fun onMessage(message: ComputerMessage) = onMain(id) { handle(message) }
            override fun onIdentityChanged() =
                onMain(id) { end(sendStop = false, ShareStatus.IdentityChanged(computer.name, computer.key)) }
            override fun onLost() = onMain(id) { lost() }
        }
        val link = try {
            Signaling(computer.host, computer.port, store.pin(computer.key), listener)
        } catch (e: IllegalArgumentException) {
            // The typed address can't be an address at all, for example because it has a space in it.
            return end(sendStop = false, ShareStatus.Unreachable(computer.name))
        }
        signaling = link
        link.send(hello())
    }

    private fun onMain(id: Int, block: () -> Unit) {
        main.post { if (id == generation && !ended) block() }
    }

    private fun hello(): JSONObject {
        val name = Settings.Global.getString(contentResolver, "device_name")?.takeIf { it.isNotBlank() } ?: Build.MODEL
        return JSONObject()
            .put("type", "hello")
            .put("v", 1)
            .put("deviceId", store.deviceId)
            .put("name", name)
            // True only while captured sound is really what gets sent.
            .put("audio", playbackRecord != null)
            .apply { store.token(computer.key)?.let { put("token", it) } }
    }

    private fun handle(message: ComputerMessage) {
        when (message) {
            ComputerMessage.Pending -> setStatus(ShareStatus.Waiting(computer.name))
            is ComputerMessage.Accepted -> {
                store.saveToken(computer.key, message.token)
                store.saveAddress(computer.host, computer.key)
                if (!offered) {
                    offered = true
                    accepted = true
                    setStatus(sharing(reconnecting = lostAt != 0L))
                    sendOffer()
                }
            }
            ComputerMessage.Declined -> end(sendStop = false, ShareStatus.Declined(computer.name))
            ComputerMessage.Stop -> end(sendStop = false, ShareStatus.Idle)
            is ComputerMessage.Answer -> {
                val id = generation
                peer?.setRemoteDescription(Sdp { failedOffer(id) }, SessionDescription(SessionDescription.Type.ANSWER, message.sdp))
            }
            is ComputerMessage.Ice -> {
                if (message.sdpMid == null && message.sdpMLineIndex == null) return
                peer?.addIceCandidate(IceCandidate(message.sdpMid ?: "", message.sdpMLineIndex ?: 0, message.candidate))
            }
        }
    }

    private fun lost() {
        generation++
        signaling?.close(returning = accepted)
        signaling = null
        closePeer()
        if (!accepted) return end(sendStop = false, ShareStatus.Unreachable(computer.name))
        val now = SystemClock.elapsedRealtime()
        if (lostAt == 0L) lostAt = now
        if (now - lostAt >= RETRY_FOR_MS) return end(sendStop = false, ShareStatus.Unreachable(computer.name))
        setStatus(sharing(reconnecting = true))
        main.postDelayed({ connect() }, RETRY_EVERY_MS)
    }

    private fun failedOffer(id: Int) = onMain(id) { lost() }

    // A new connection needs a new peer; the capture and tracks stay the same.
    private fun sendOffer() {
        closePeer()
        val f = factory ?: return
        val id = generation
        drainQueued = true
        val config = PeerConnection.RTCConfiguration(emptyList()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
        val pc = f.createPeerConnection(config, object : IdleObserver() {
            override fun onIceCandidate(candidate: IceCandidate) = onMain(id) {
                val message = JSONObject()
                    .put("type", "ice")
                    .put("candidate", candidate.sdp)
                    .put("sdpMid", candidate.sdpMid ?: JSONObject.NULL)
                    .put("sdpMLineIndex", candidate.sdpMLineIndex)
                if (offerSent) {
                    signaling?.send(message)
                } else {
                    earlyCandidates += message
                }
            }

            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
                when (newState) {
                    PeerConnection.PeerConnectionState.FAILED -> onMain(id) { lost() }
                    PeerConnection.PeerConnectionState.CONNECTED -> onMain(id) {
                        lostAt = 0
                        setStatus(sharing(reconnecting = false))
                    }
                    else -> Unit
                }
            }
        }) ?: return failedOffer(id)
        peer = pc

        val encoding = RtpParameters.Encoding(null, true, null).apply {
            maxBitrateBps = MAX_BITRATE
            maxFramerate = FPS
        }
        val video = pc.addTransceiver(
            videoTrack,
            RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf(STREAM), listOf(encoding)),
        )
        val parameters = video.sender.parameters
        parameters.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
        video.sender.setParameters(parameters)
        audioTrack?.let {
            pc.addTransceiver(it, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf(STREAM)))
        }

        pc.createOffer(object : Sdp({ failedOffer(id) }) {
            override fun onCreateSuccess(offer: SessionDescription) {
                onMain(id) {
                    pc.setLocalDescription(object : Sdp({ failedOffer(id) }) {
                        override fun onSetSuccess() = onMain(id) {
                            signaling?.send(JSONObject().put("type", "offer").put("sdp", offer.description))
                            offerSent = true
                            earlyCandidates.forEach { signaling?.send(it) }
                            earlyCandidates.clear()
                        }
                    }, offer)
                }
            }
        }, MediaConstraints())
        // WebRTC never reports a failure for a path that was blocked from the start.
        main.postDelayed({
            if (id == generation && !ended && pc.connectionState() != PeerConnection.PeerConnectionState.CONNECTED) lost()
        }, CONNECT_WITHIN_MS)
    }

    private fun closePeer() {
        val pc = peer
        peer = null
        offerSent = false
        earlyCandidates.clear()
        quietly { pc?.close() }
        quietly { pc?.dispose() }
    }

    private fun end(sendStop: Boolean, finalStatus: ShareStatus) {
        if (ended) return
        ended = true
        generation++
        main.removeCallbacksAndMessages(null)
        if (sendStop) quietly { signaling?.send(JSONObject().put("type", "stop")) }
        quietly { signaling?.close() }
        signaling = null
        quietly { getSystemService(DisplayManager::class.java).unregisterDisplayListener(displayListener) }

        val projection = capturer?.mediaProjection
        // Closing the peer stops the audio thread that reads the record.
        closePeer()
        val record = playbackRecord
        playbackRecord = null
        quietly { record?.stop() }
        quietly { record?.release() }
        quietly { capturer?.stopCapture() }
        quietly { projection?.stop() }
        quietly { capturer?.dispose() }
        quietly { videoTrack?.dispose() }
        quietly { videoSource?.dispose() }
        quietly { audioTrack?.dispose() }
        quietly { audioSource?.dispose() }
        quietly { helper?.dispose() }
        quietly { factory?.dispose() }
        quietly { adm?.release() }
        quietly { egl?.release() }

        ShareState.set(finalStatus)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    // One failed release step must not stop the others.
    private fun quietly(step: () -> Unit) {
        try {
            step()
        } catch (e: Exception) {
            Log.w(TAG, "release step failed", e)
        }
    }

    companion object {
        const val ACTION_STOP = "com.chill.mirroring.STOP"
        private const val EXTRA_CONSENT = "consent"
        private const val EXTRA_NAME = "name"
        private const val EXTRA_HOST = "host"
        private const val EXTRA_PORT = "port"
        private const val EXTRA_KEY = "key"
        private const val EXTRA_SOUND = "sound"

        fun start(context: Context, consent: Intent, computer: Computer, sound: Boolean) {
            context.startForegroundService(
                Intent(context, ShareService::class.java)
                    .putExtra(EXTRA_CONSENT, consent)
                    .putExtra(EXTRA_NAME, computer.name)
                    .putExtra(EXTRA_HOST, computer.host)
                    .putExtra(EXTRA_PORT, computer.port)
                    .putExtra(EXTRA_KEY, computer.key)
                    .putExtra(EXTRA_SOUND, sound),
            )
        }
    }
}

private open class Sdp(private val onFailure: () -> Unit) : SdpObserver {
    override fun onCreateSuccess(description: SessionDescription) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(error: String?) {
        Log.e(TAG, "create failed: $error")
        onFailure()
    }

    override fun onSetFailure(error: String?) {
        Log.e(TAG, "set failed: $error")
        onFailure()
    }
}

private open class IdleObserver : PeerConnection.Observer {
    override fun onSignalingChange(state: PeerConnection.SignalingState?) {}
    override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {}
    override fun onIceConnectionReceivingChange(receiving: Boolean) {}
    override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {}
    override fun onIceCandidate(candidate: IceCandidate) {}
    override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) {}
    override fun onAddStream(stream: org.webrtc.MediaStream?) {}
    override fun onRemoveStream(stream: org.webrtc.MediaStream?) {}
    override fun onDataChannel(channel: org.webrtc.DataChannel?) {}
    override fun onRenegotiationNeeded() {}
    override fun onAddTrack(receiver: org.webrtc.RtpReceiver?, streams: Array<out org.webrtc.MediaStream>?) {}
}
