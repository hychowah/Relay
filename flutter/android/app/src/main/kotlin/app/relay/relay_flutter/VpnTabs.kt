package app.relay.relay_flutter

import android.os.Handler
import android.os.Looper
import android.webkit.HttpAuthHandler
import android.webkit.WebView
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi

// VPN and local Browser tabs' web view settings; flutter/lib/pages/android_vpn.dart routes them.
// Both calls reply with an error when the phone's WebView lacks the feature.
class VpnTabs(private val engine: FlutterEngine) {
    // The script VPN pages run, kept for their popups.
    private var vpnScript: String? = null

    // Every web view in the app sends all loads, loopback ones too, to the tab
    // proxy at 127.0.0.1:[port]; replies once Android has applied it.
    fun tabProxy(port: Int, result: MethodChannel.Result) = answer(result) {
        require(WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) { "no proxy setting" }
        val config = ProxyConfig.Builder().addProxyRule("127.0.0.1:$port").removeImplicitRules().build()
        val main = Handler(Looper.getMainLooper())
        ProxyController.getInstance().setProxyOverride(config, { main.post(it) }) { result.success(null) }
    }

    // Each proxied route has its own login cache. A VPN page also needs
    // WebRTC disabled before any page script runs.
    fun proxyPage(profile: String, view: Long, script: String, result: MethodChannel.Result) = answer(result) {
        require(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) { "no profiles" }
        @Suppress("DEPRECATION")
        val webView = requireNotNull(WebViewFlutterAndroidExternalApi.getWebView(engine, view)) { "no page" }
        WebViewCompat.setProfile(webView, profile)
        if (profile == VPN_PROFILE) {
            require(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) { "no page scripts" }
            WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))
            vpnScript = script
        }
        result.success(null)
    }

    // Inherit the opener's route before loading anything. The returned
    // profile is both the proxy login and the route for navigation checks.
    fun routePopup(opener: WebView, popup: WebView): String? {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return null
        val profile = WebViewCompat.getProfile(opener).name
        if (profile != VPN_PROFILE && profile != "local") return null
        WebViewCompat.setProfile(popup, profile)
        if (profile == VPN_PROFILE) {
            vpnScript?.let { WebViewCompat.addDocumentStartJavaScript(popup, it, setOf("*")) }
        }
        return profile
    }

    fun proxyLogin(profile: String?, realm: String?, handler: HttpAuthHandler) {
        if (realm == PROXY_REALM) handler.proceed(profile ?: "direct", "") else handler.cancel()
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
        const val PROXY_REALM = "Relay tabs"
    }
}
