package app.relay.relay_flutter

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.view.SurfaceHolder
import android.view.View
import android.view.ViewTreeObserver
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.renderer.FlutterUiDisplayListener
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi
import kotlin.concurrent.thread

// What a blink of the whole app can coincide with, for bug reports: the app
// leaving the screen and coming back, the surface Flutter draws on being made
// and destroyed, and each page's web view going on and off the screen.
// flutter/lib/android_screen_notes.dart hears the notes and asks for [state].
class ScreenNotes(private val activity: Activity, private val engine: FlutterEngine) :
    Application.ActivityLifecycleCallbacks, SurfaceHolder.Callback, FlutterUiDisplayListener {
    private val channel = MethodChannel(engine.dartExecutor.binaryMessenger, "app.relay/screen-notes")

    init {
        activity.application.registerActivityLifecycleCallbacks(this)
        engine.renderer.addIsDisplayingFlutterUiListener(this)
    }

    private fun note(name: String, details: Map<String, Any?> = emptyMap()) =
        channel.invokeMethod("note", mapOf("at" to System.currentTimeMillis(), "name" to name) + details)

    override fun onActivityStarted(activity: Activity) = app(activity, "app started")
    override fun onActivityResumed(activity: Activity) = app(activity, "app resumed")
    override fun onActivityPaused(activity: Activity) = app(activity, "app paused")
    override fun onActivityStopped(activity: Activity) = app(activity, "app stopped")
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) {
        if (activity != this.activity) return
        activity.application.unregisterActivityLifecycleCallbacks(this)
        engine.renderer.removeIsDisplayingFlutterUiListener(this)
    }

    private fun app(activity: Activity, name: String) {
        if (activity == this.activity) note(name)
    }

    override fun surfaceCreated(holder: SurfaceHolder) = note("surface made")
    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) =
        note("surface sized", mapOf("width" to width, "height" to height))
    override fun surfaceDestroyed(holder: SurfaceHolder) = note("surface destroyed")

    // Flutter's first frame on a new surface, and the end of its drawing there.
    override fun onFlutterUiDisplayed() = note("first frame drawn")
    override fun onFlutterUiNoLongerDisplayed() = note("drawing stopped")

    // Notes when the web view [view] comes on screen and leaves it. As a native
    // layer, Flutter hides it by taking its parent out of the layout, which
    // ends in a layout pass. Drawn into a texture, it stays shown until removed.
    fun watchPage(view: Long) {
        @Suppress("DEPRECATION")
        val webView = WebViewFlutterAndroidExternalApi.getWebView(engine, view) ?: return
        PageWatch(webView, view)
    }

    private inner class PageWatch(private val webView: WebView, private val view: Long) :
        View.OnAttachStateChangeListener, ViewTreeObserver.OnGlobalLayoutListener {
        private var shown = false
        private var observer: ViewTreeObserver? = null

        init {
            webView.addOnAttachStateChangeListener(this)
            if (webView.isAttachedToWindow) onViewAttachedToWindow(webView)
        }

        override fun onViewAttachedToWindow(attached: View) {
            observer = webView.viewTreeObserver.also { it.addOnGlobalLayoutListener(this) }
            show(webView.isShown)
        }

        override fun onViewDetachedFromWindow(detached: View) {
            observer?.takeIf { it.isAlive }?.removeOnGlobalLayoutListener(this)
            observer = null
            show(false)
        }

        override fun onGlobalLayout() = show(webView.isShown)

        private fun show(now: Boolean) {
            if (now == shown) return
            shown = now
            note(if (now) "page shown" else "page hidden", mapOf("view" to view))
        }
    }

    // Answers once, when a report is saved: the versions, whether the phone's
    // own theme is dark (the window behind Flutter has its colour), and the
    // memory Relay holds now, its web views' drawing included.
    fun state(result: MethodChannel.Result) {
        val versions = mapOf(
            "android" to Build.VERSION.RELEASE,
            "sdk" to Build.VERSION.SDK_INT,
            "webView" to WebViewCompat.getCurrentWebViewPackage(activity)?.versionName,
            "phoneDark" to (activity.resources.configuration.uiMode and
                Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES),
        )
        // Android adds up the memory for some tenths of a second. Only it sees
        // the graphics memory: Debug.getMemoryInfo may leave that out.
        thread {
            val memory = activity.getSystemService(ActivityManager::class.java)
                .getProcessMemoryInfo(intArrayOf(Process.myPid())).firstOrNull()
            fun mb(stat: String) = memory?.getMemoryStat(stat)?.toIntOrNull()?.div(1024)
            val held = mapOf("graphicsMb" to mb("summary.graphics"), "totalMb" to mb("summary.total-pss"))
            activity.runOnUiThread { result.success(versions + held) }
        }
    }
}
