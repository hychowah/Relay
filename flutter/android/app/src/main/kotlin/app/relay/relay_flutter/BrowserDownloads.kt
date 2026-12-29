package app.relay.relay_flutter

import android.content.ContentResolver
import android.content.ContentValues
import android.os.Build
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi
import java.io.File
import kotlin.concurrent.thread

// Android only. WebView's download listener has no frame or method. A pending
// GET of this Browser tab's main document may become a download. Any other is
// sent as a `link` one: a link with a `download` attribute loads no document,
// so only the page can say whether it started it (page_downloads.js).
// Install after the plugin, whose listener loads the URL as a page again.
class BrowserDownloads(webView: WebView, view: Long, channel: MethodChannel) {
    private var pending: String? = null

    init {
        addPageScript(webView, "page_downloads.js")
        val cookies = if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            WebViewCompat.getProfile(webView).cookieManager
        } else {
            CookieManager.getInstance()
        }
        webView.setDownloadListener { url, agent, disposition, mime, _ ->
            val link = !take(url)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                channel.invokeMethod(
                    "download", mapOf("view" to view, "url" to url, "link" to link, "unsupported" to true),
                )
                return@setDownloadListener
            }
            channel.invokeMethod("download", mapOf(
                "view" to view, "url" to url, "link" to link, "agent" to agent, "cookie" to cookies.getCookie(url),
                "disposition" to disposition, "mime" to mime,
                "name" to URLUtil.guessFileName(url, disposition, mime),
            ))
        }
    }

    // shouldInterceptRequest runs on WebView's worker thread.
    @Synchronized
    fun requested(request: WebResourceRequest) {
        if (request.isForMainFrame) {
            pending = request.url.toString().substringBefore('#').takeIf { request.method == "GET" }
        } else if (pending != null && pending == request.url.toString().substringBefore('#')) {
            // A callback for this address could now belong to a frame.
            pending = null
        }
    }

    @Synchronized
    fun finished() {
        pending = null
    }

    @Synchronized
    private fun take(url: String): Boolean {
        if (pending != url.substringBefore('#')) return false
        pending = null
        return true
    }
}

// The plugin turns even an attachment in an app frame into a top-level
// navigation, which would send it to a Browser tab as an ordinary link.
@Suppress("DEPRECATION")
fun ignoreDownloads(engine: FlutterEngine, view: Long) {
    WebViewFlutterAndroidExternalApi.getWebView(engine, view)?.setDownloadListener(null)
}

// Publish a finished transfer in the public Downloads collection. MediaStore
// picks a free name. Until the copy succeeds only Relay can see the new entry.
fun publishDownload(resolver: ContentResolver, file: File, name: String, mime: String?, result: MethodChannel.Result) {
    thread {
        val saved = runCatching {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                if (!mime.isNullOrBlank()) put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
            try {
                file.inputStream().use { source ->
                    checkNotNull(resolver.openOutputStream(uri)).use { source.copyTo(it) }
                }
                values.clear()
                values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                check(resolver.update(uri, values, null, null) == 1)
            } catch (error: Exception) {
                resolver.delete(uri, null, null)
                throw error
            }
            // The name can change on publication. A failed lookup cannot
            // undo a successful save.
            runCatching {
                resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
                    ?.use { if (it.moveToFirst()) it.getString(0) else null }
            }.getOrNull() ?: name
        }
        result.success(saved.getOrNull())
    }
}
