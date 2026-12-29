package app.relay.relay_flutter

import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.flutter.FlutterInjector

// Android only. Runs assets/[name] at the start of every document [webView]
// loads from now on, before the document's own scripts.
fun addPageScript(webView: WebView, name: String) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val path = FlutterInjector.instance().flutterLoader().getLookupKeyForAsset("assets/$name")
    val script = webView.context.assets.open(path).bufferedReader().use { it.readText() }
    WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))
}
