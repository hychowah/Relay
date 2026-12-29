package app.relay.relay_flutter

import android.annotation.SuppressLint
import android.os.SystemClock
import android.view.MotionEvent
import android.view.ViewTreeObserver
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi
import kotlin.math.roundToInt

// The touches each page's web view receives, one note per sequence (first
// finger down to lift or cancel), for bug reports;
// flutter/lib/pages/android_page_touches.dart asks and hears. The listener only
// watches, so the page gets every event as before. `unfinished` counts the
// sequences on this web view since it opened that got a new first touch
// before their lift or cancel.
class PageTouches(private val engine: FlutterEngine) {
    private val channel = MethodChannel(engine.dartExecutor.binaryMessenger, "app.relay/page-touches")

    @SuppressLint("ClickableViewAccessibility")
    fun watch(view: Long, result: MethodChannel.Result) {
        @Suppress("DEPRECATION")
        val webView = WebViewFlutterAndroidExternalApi.getWebView(engine, view)
            ?: return result.error("touches", "no page", null)
        val density = webView.resources.displayMetrics.density
        var start: Sequence? = null
        var unfinished = 0
        webView.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    start?.let {
                        unfinished++
                        it.stopCounting()
                    }
                    start = Sequence(event.getPointerId(0), event.x, event.y, webView.viewTreeObserver)
                }
                MotionEvent.ACTION_POINTER_DOWN -> start?.let { it.fingers = maxOf(it.fingers, event.pointerCount) }
                MotionEvent.ACTION_MOVE -> start?.let {
                    it.moves++
                    val index = event.findPointerIndex(it.finger)
                    if (index >= 0) {
                        it.lastX = event.getX(index)
                        it.lastY = event.getY(index)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> start?.let {
                    start = null
                    it.stopCounting()
                    fun logical(pixels: Float) = (pixels / density).roundToInt()
                    channel.invokeMethod("touch", mapOf(
                        "view" to view,
                        "x" to logical(it.x),
                        "y" to logical(it.y),
                        "dx" to logical(it.lastX - it.x),
                        "dy" to logical(it.lastY - it.y),
                        "moves" to it.moves,
                        // The finger's own times: Flutter may hold a touch's events
                        // and hand them to the page together.
                        "ms" to (event.eventTime - event.downTime).toInt(),
                        "end" to if (event.actionMasked == MotionEvent.ACTION_UP) "up" else "cancel",
                        "fingers" to it.fingers,
                        "fps" to it.fps(),
                        "unfinished" to unfinished,
                    ))
                }
            }
            false
        }
        result.success(null)
    }

    // dx and dy run from the first finger's touch to its last move.
    private class Sequence(val finger: Int, val x: Float, val y: Float, private val window: ViewTreeObserver) {
        var lastX = x
        var lastY = y
        var moves = 0
        var fingers = 1
        private var frames = 0
        private val began = SystemClock.uptimeMillis()
        private val drawn = ViewTreeObserver.OnDrawListener { frames++ }

        init {
            window.addOnDrawListener(drawn)
        }

        fun stopCounting() {
            if (window.isAlive) window.removeOnDrawListener(drawn)
        }

        // How often the window drew a second, from the first event the page got
        // to now. Null for a touch too short to tell, such as a tap.
        fun fps(): Int? {
            val ms = SystemClock.uptimeMillis() - began
            return if (ms < 100) null else (frames * 1000 / ms).toInt()
        }
    }
}
