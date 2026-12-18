package app.relay.relay_flutter

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi
import java.io.ByteArrayOutputStream
import kotlin.concurrent.thread

// Pictures of pages for reports' screenshots; flutter/lib/android_page_snapshot.dart
// asks. Flutter's own picture of the window leaves native web views out.
class PageSnapshot(private val engine: FlutterEngine) {
    // Replies with a PNG of the part of the web view [view] shown on screen.
    fun snapshot(view: Long, result: MethodChannel.Result) {
        @Suppress("DEPRECATION")
        val webView = WebViewFlutterAndroidExternalApi.getWebView(engine, view)
        if (webView == null || webView.width == 0 || webView.height == 0) {
            return result.error("snapshot", "no page", null)
        }
        val bitmap = Bitmap.createBitmap(webView.width, webView.height, Bitmap.Config.ARGB_8888)
        // A parent view draws its child shifted by the child's scroll; do the same.
        val canvas = Canvas(bitmap)
        canvas.translate(-webView.scrollX.toFloat(), -webView.scrollY.toFloat())
        webView.draw(canvas)
        val main = Handler(Looper.getMainLooper())
        thread {
            val png = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, png)
            bitmap.recycle()
            main.post { result.success(png.toByteArray()) }
        }
    }
}
