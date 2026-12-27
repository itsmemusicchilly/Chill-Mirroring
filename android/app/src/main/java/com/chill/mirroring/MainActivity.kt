package com.chill.mirroring

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.TextView

private const val REQUEST_PERMISSIONS = 1
private const val REQUEST_PROJECTION = 2

class MainActivity : Activity() {
    private val store by lazy { Store(this) }
    private val banner by lazy { findViewById<TextView>(R.id.banner) }
    private val setup by lazy { findViewById<View>(R.id.setup) }
    private val computersList by lazy { findViewById<LinearLayout>(R.id.computers) }
    private val addressToggle by lazy { findViewById<TextView>(R.id.addressToggle) }
    private val address by lazy { findViewById<EditText>(R.id.address) }
    private val soundSwitch by lazy { findViewById<Switch>(R.id.soundSwitch) }
    private val soundNote by lazy { findViewById<View>(R.id.soundNote) }
    private val start by lazy { findViewById<Button>(R.id.start) }
    private val waiting by lazy { findViewById<View>(R.id.waiting) }
    private val waitingText by lazy { findViewById<TextView>(R.id.waitingText) }
    private val sharing by lazy { findViewById<View>(R.id.sharing) }
    private val sharingTitle by lazy { findViewById<TextView>(R.id.sharingTitle) }
    private val soundLine by lazy { findViewById<TextView>(R.id.soundLine) }
    private val echoNote by lazy { findViewById<View>(R.id.echoNote) }

    private var discovery: Discovery? = null
    private var found = emptyList<Computer>()
    private var selected: Computer? = null

    // Kept while Android shows its permission and allow prompts.
    private var chosen: Computer? = null
    private var chosenSound = false

    private var dialog: AlertDialog? = null
    private val observer: () -> Unit = { render() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        soundSwitch.isChecked = store.shareSound
        soundNote.visibility = if (soundSwitch.isChecked) View.VISIBLE else View.GONE
        soundSwitch.setOnCheckedChangeListener { _, checked ->
            store.shareSound = checked
            soundNote.visibility = if (checked) View.VISIBLE else View.GONE
        }
        addressToggle.setOnClickListener {
            address.visibility = View.VISIBLE
            address.requestFocus()
            selected = null
            showComputers()
            updateStart()
        }
        address.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                if (!s.isNullOrBlank()) {
                    selected = null
                    showComputers()
                }
                updateStart()
            }
        })
        start.setOnClickListener { startPressed() }
        findViewById<View>(R.id.cancel).setOnClickListener { stopSharing() }
        findViewById<View>(R.id.stop).setOnClickListener { stopSharing() }

        if (BuildConfig.DEBUG) {
            intent.getStringExtra("address")?.let {
                address.visibility = View.VISIBLE
                address.setText(it)
            }
            if (savedInstanceState == null && intent.getBooleanExtra("autostart", false)) {
                window.decorView.post { if (start.isEnabled && setup.visibility == View.VISIBLE) startPressed() }
            }
        }
        updateStart()
    }

    override fun onStart() {
        super.onStart()
        ShareState.observe(observer)
        discovery = Discovery(this) { list ->
            found = list
            list.firstOrNull { it.key == selected?.key }?.let { selected = it }
            showComputers()
        }.also { it.start() }
        render()
    }

    override fun onStop() {
        discovery?.stop()
        discovery = null
        ShareState.unobserve(observer)
        dialog?.dismiss()
        super.onStop()
    }

    private fun render() {
        val status = ShareState.status
        setup.visibility = if (status is ShareStatus.Waiting || status is ShareStatus.Sharing) View.GONE else View.VISIBLE
        waiting.visibility = if (status is ShareStatus.Waiting) View.VISIBLE else View.GONE
        sharing.visibility = if (status is ShareStatus.Sharing) View.VISIBLE else View.GONE
        banner.visibility = View.GONE
        when (status) {
            is ShareStatus.Waiting -> waitingText.text = getString(R.string.waiting_for, status.computer)
            is ShareStatus.Sharing -> {
                sharingTitle.text =
                    getString(if (status.reconnecting) R.string.reconnecting_to else R.string.sharing_to, status.computer)
                soundLine.setText(if (status.sound) R.string.sound_on else R.string.sound_off)
                echoNote.visibility = if (status.sound) View.VISIBLE else View.GONE
            }
            is ShareStatus.Declined -> showBanner(
                getString(R.string.declined, status.computer), R.drawable.banner_danger, R.color.danger,
            )
            is ShareStatus.Unreachable -> showBanner(
                getString(R.string.unreachable, status.computer), R.drawable.banner_warning, R.color.warning_text,
            )
            is ShareStatus.IdentityChanged -> if (dialog?.isShowing != true) showIdentityDialog(status)
            ShareStatus.Idle -> Unit
        }
    }

    private fun showBanner(text: String, background: Int, color: Int) {
        banner.text = text
        banner.setBackgroundResource(background)
        banner.setTextColor(getColor(color))
        banner.visibility = View.VISIBLE
    }

    private fun showIdentityDialog(status: ShareStatus.IdentityChanged) {
        val shown = AlertDialog.Builder(this)
            .setTitle(R.string.changed_title)
            .setMessage(getString(R.string.changed_message, status.computer))
            .setPositiveButton(R.string.forget) { _, _ ->
                store.forget(status.key)
                ShareState.set(ShareStatus.Idle)
            }
            .setNegativeButton(R.string.cancel) { _, _ -> ShareState.set(ShareStatus.Idle) }
            .setOnCancelListener { ShareState.set(ShareStatus.Idle) }
            .setOnDismissListener { dialog = null }
            .show()
        shown.getButton(AlertDialog.BUTTON_POSITIVE).apply {
            contentDescription = getString(R.string.cd_forget)
            minHeight = dp(48)
        }
        shown.getButton(AlertDialog.BUTTON_NEGATIVE).minHeight = dp(48)
        dialog = shown
    }

    // A chosen computer that has since left the list stays visible, so Start never acts on something hidden.
    private fun showComputers() {
        computersList.removeAllViews()
        val current = selected
        val rows = if (current != null && found.none { it.key == current.key }) listOf(current) + found else found
        for (computer in rows) {
            val row = layoutInflater.inflate(R.layout.item_computer, computersList, false) as TextView
            row.text = computer.name
            row.isSelected = computer.key == current?.key
            row.setOnClickListener {
                selected = computer
                address.visibility = View.GONE
                showComputers()
                updateStart()
            }
            computersList.addView(row)
        }
        updateStart()
    }

    private fun typedComputer(): Computer? {
        if (address.visibility != View.VISIBLE) return null
        val host = address.text.toString().trim()
        if (host.isEmpty()) return null
        return found.firstOrNull { it.host == host && it.port == PORT } ?: Computer(host, host, PORT, store.keyAt(host) ?: "host:$host")
    }

    private fun updateStart() {
        start.isEnabled = selected != null || typedComputer() != null
    }

    private fun startPressed() {
        val target = selected ?: typedComputer() ?: return
        ShareState.set(ShareStatus.Idle)
        chosen = target
        val wantSound = soundSwitch.isChecked
        val missing = buildList {
            if (wantSound && !granted(Manifest.permission.RECORD_AUDIO)) add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        if (missing.isEmpty()) askToCapture(wantSound) else requestPermissions(missing.toTypedArray(), REQUEST_PERMISSIONS)
    }

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        if (requestCode != REQUEST_PERMISSIONS) return
        // Refused sound still shares the screen; the sharing view then says "Sound off".
        askToCapture(soundSwitch.isChecked && granted(Manifest.permission.RECORD_AUDIO))
    }

    private fun askToCapture(sound: Boolean) {
        chosenSound = sound
        val projections = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        @Suppress("DEPRECATION")
        startActivityForResult(projections.createScreenCaptureIntent(), REQUEST_PROJECTION)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST_PROJECTION || resultCode != RESULT_OK || data == null) return
        val computer = chosen ?: return
        ShareService.start(this, data, computer, chosenSound)
    }

    private fun stopSharing() {
        startService(Intent(this, ShareService::class.java).setAction(ShareService.ACTION_STOP))
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
