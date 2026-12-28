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

// VPN Browser tabs' web view settings; flutter/lib/pages/android_vpn.dart routes them.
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
        vpnScript = script
        result.success(null)
    }

    // Whether the web view [view] is a VPN page.
    fun isVpn(view: WebView) =
        WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) &&
            WebViewCompat.getProfile(view).name == VPN_PROFILE

    // Gives a new [popup] the route of its [opener], before anything loads in it.
    fun routePopup(opener: WebView, popup: WebView) {
        if (!isVpn(opener)) return
        WebViewCompat.setProfile(popup, VPN_PROFILE)
        vpnScript?.let { WebViewCompat.addDocumentStartJavaScript(popup, it, setOf("*")) }
    }

    // Answers the tab proxy's login as a page of the route [vpn] does
    // (proxyLoginOnAndroid in android_vpn.dart); refuses any other login.
    fun proxyLogin(vpn: Boolean, realm: String?, handler: HttpAuthHandler) {
        if (realm == PROXY_REALM) handler.proceed(if (vpn) "vpn" else "direct", "") else handler.cancel()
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
