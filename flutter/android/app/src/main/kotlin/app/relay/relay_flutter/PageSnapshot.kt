package app.relay.relay_flutter

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi
import java.io.ByteArrayOutputStream
import kotlin.concurrent.thread

// Pictures of pages for reports; flutter/lib/pages/android_page_snapshot.dart
// asks. Flutter's own picture of the window leaves native web views out.
class PageSnapshot(private val engine: FlutterEngine) {
    // Replies with a PNG of the part of the web view [view] shown on screen.
    fun snapshot(view: Long, result: MethodChannel.Result) =
        picture(view, null, Bitmap.CompressFormat.PNG, 100, result)

    // The same as a JPEG, at most [side] pixels on its longer side.
    fun preview(view: Long, side: Int, quality: Int, result: MethodChannel.Result) =
        picture(view, side, Bitmap.CompressFormat.JPEG, quality, result)

    private fun picture(
        view: Long, side: Int?, format: Bitmap.CompressFormat, quality: Int, result: MethodChannel.Result,
    ) {
        @Suppress("DEPRECATION")
        val webView = WebViewFlutterAndroidExternalApi.getWebView(engine, view)
        if (webView == null || webView.width == 0 || webView.height == 0) {
            return result.error("snapshot", "no page", null)
        }
        val scale = if (side == null) 1f else minOf(1f, side.toFloat() / maxOf(webView.width, webView.height))
        val bitmap = Bitmap.createBitmap(
            maxOf(1, (webView.width * scale).toInt()), maxOf(1, (webView.height * scale).toInt()),
            Bitmap.Config.ARGB_8888,
        )
        val canvas = Canvas(bitmap)
        // JPEG has no transparency: a page without a background would be black.
        if (format == Bitmap.CompressFormat.JPEG) canvas.drawColor(Color.WHITE)
        canvas.scale(scale, scale)
        // A parent view draws its child shifted by the child's scroll; do the same.
        canvas.translate(-webView.scrollX.toFloat(), -webView.scrollY.toFloat())
        webView.draw(canvas)
        val main = Handler(Looper.getMainLooper())
        thread {
            val image = ByteArrayOutputStream()
            bitmap.compress(format, quality, image)
            bitmap.recycle()
            main.post { result.success(image.toByteArray()) }
        }
    }
}
