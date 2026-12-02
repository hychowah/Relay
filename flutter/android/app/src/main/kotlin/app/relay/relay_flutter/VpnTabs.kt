package app.relay.relay_flutter

import android.os.Handler
import android.os.Looper
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi

// VPN Browser tabs' web view settings; flutter/lib/android_vpn.dart routes them.
// Both calls reply with an error when the phone's WebView lacks the feature.
class VpnTabs(private val engine: FlutterEngine) {
    // Every web view in the app sends all loads, loopback ones too, to the tab
    // proxy at 127.0.0.1:[port]; replies once Android has applied it.
    fun tabProxy(port: Int, result: MethodChannel.Result) = answer(result) {
        require(WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) { "no proxy setting" }
        val config = ProxyConfig.Builder().addProxyRule("127.0.0.1:$port").removeImplicitRules().build()
        val main = Handler(Looper.getMainLooper())
        ProxyController.getInstance().setProxyOverride(config, { main.post(it) }) { result.success(null) }
    }

    // Puts the web view [view] into the profile all VPN tabs share, before
    // anything loads in it, and runs [script] at the start of every document
    // in every frame.
    fun vpnPage(view: Long, script: String, result: MethodChannel.Result) = answer(result) {
        require(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) { "no profiles" }
        require(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) { "no page scripts" }
        @Suppress("DEPRECATION")
        val webView = requireNotNull(WebViewFlutterAndroidExternalApi.getWebView(engine, view)) { "no page" }
        WebViewCompat.setProfile(webView, VPN_PROFILE)
        WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))
        result.success(null)
    }

    private fun answer(result: MethodChannel.Result, work: () -> Unit) {
        try {
            work()
        } catch (error: Exception) {
            result.error("vpn", error.message, null)
        }
    }

    private companion object {
        const val VPN_PROFILE = "vpn"
    }
}
