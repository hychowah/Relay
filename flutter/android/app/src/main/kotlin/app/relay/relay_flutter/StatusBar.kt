package app.relay.relay_flutter

import android.app.Activity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

// Full screen hides the status bar through Android's insets controller:
// Android ignores Flutter's own system UI modes in an app that targets
// SDK 36, as this one does. A swipe from the top shows it for a moment.
class StatusBar(private val activity: Activity) {
    private var hidden = false

    fun hide(hidden: Boolean) {
        this.hidden = hidden
        apply()
    }

    // Flutter sets the system bars again each time the app returns to the
    // front, so MainActivity applies this again then.
    fun apply() {
        val window = activity.window
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (hidden) {
            controller.hide(WindowInsetsCompat.Type.statusBars())
        } else {
            controller.show(WindowInsetsCompat.Type.statusBars())
        }
    }
}
