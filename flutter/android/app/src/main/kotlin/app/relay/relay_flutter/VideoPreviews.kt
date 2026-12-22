package app.relay.relay_flutter

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.flutter.FlutterInjector

// Android only. Let the site's thumbnail show through until the page
// supplies a poster or the script reveals a loaded first frame.
class VideoPreviews(assets: AssetManager) {
    private val script by lazy {
        val loader = FlutterInjector.instance().flutterLoader()
        val path = loader.getLookupKeyForAsset("assets/page_video_previews.js")
        assets.open(path).bufferedReader().use { it.readText() }
    }

    // Returning null makes WebView stretch its play icon over the video.
    fun defaultPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

    fun install(webView: WebView) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))
        }
    }
}
