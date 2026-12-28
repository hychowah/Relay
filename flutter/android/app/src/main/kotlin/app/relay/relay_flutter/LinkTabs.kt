package app.relay.relay_flutter

import android.graphics.Bitmap
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.KeyEvent
import android.webkit.ClientCertRequest
import android.webkit.HttpAuthHandler
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi

// Address switching, one setting for the whole app (`linksOpenTabs` on the
// browser channel): while on, a person's tap on a web link that would load
// another document in a Browser tab goes to Relay as a shown new tab
// (`openInNewTab` {view, url, show, link}), which brings back the tab already
// showing that address, and the tab keeps its page. The Mac's is in
// BrowserNewPages.swift, Windows' in the WebView2 plugin's webview.h.
//
// Android tells only that a gesture led to a load. The tapped element, from
// the web view's hit test, tells a link from a form's button or a page's
// script, which stay in the tab, as do a #fragment jump, a redirect,
// back/forward, reload and Relay's own loads. A link whose own script goes
// elsewhere stays too, since the load's address differs from the link's.
// Off, links load as before.
class LinkTabs(
    private val engine: FlutterEngine, private val channel: MethodChannel, private val lists: BackForwardList,
) {
    var on = false
    private val handler = Handler(Looper.getMainLooper())

    // Sends the web view [view]'s link taps through Relay while [on]. Call
    // it once the plugin has set the web view's clients: it wraps the
    // plugin's web view client, which the plugin's new-window handling then
    // asks too, so a tapped link with a target opens its tab the same way.
    fun install(view: Long) {
        @Suppress("DEPRECATION")
        val webView = WebViewFlutterAndroidExternalApi.getWebView(engine, view) ?: return
        val inner = WebViewCompat.getWebViewClient(webView)
        if (inner !is Taps) {
            webView.webViewClient = Taps(inner, view, BrowserDownloads(webView, view, channel))
        }
    }

    private fun linkTap(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (!on || !request.isForMainFrame || !request.hasGesture() || request.isRedirect) return false
        if (url.scheme != "http" && url.scheme != "https") return false
        val type = view.hitTestResult.type
        if (type != WebView.HitTestResult.SRC_ANCHOR_TYPE && type != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE) {
            return false
        }
        return tappedHref(view) == url.toString() && document(url.toString()) != view.url?.let(::document)
    }

    // The tapped link's address, a picture link's too, whose hit test names
    // only the picture. WebView fills the message in before it sends it.
    private fun tappedHref(view: WebView): String? {
        val message = handler.obtainMessage()
        view.requestFocusNodeHref(message)
        return message.data.getString("url")
    }

    private fun document(address: String) = address.substringBefore('#')

    // The plugin's client, with every call it answers forwarded; only a link
    // tap under [on] changes, and [lists] hears each request and page. Check
    // the list on a webview_flutter_android upgrade.
    private inner class Taps(
        private val inner: WebViewClient, private val id: Long, private val downloads: BrowserDownloads,
    ) : WebViewClient() {
        override fun shouldOverrideUrlLoading(webView: WebView, request: WebResourceRequest): Boolean {
            // The plugin stops main-frame loads (including redirects) and
            // reissues each allowed one as a new request after Dart checks it.
            if (request.isForMainFrame) downloads.finished()
            if (!linkTap(webView, request)) return inner.shouldOverrideUrlLoading(webView, request)
            channel.invokeMethod(
                "openInNewTab",
                mapOf("view" to id, "url" to request.url.toString(), "show" to true, "link" to true),
            )
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            downloads.requested(request)
            lists.requested(view, request)
            return inner.shouldInterceptRequest(view, request)
        }
        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) =
            inner.onPageStarted(view, url, favicon)
        override fun onPageFinished(view: WebView, url: String) = inner.onPageFinished(view, url)
        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame) downloads.finished()
            inner.onReceivedHttpError(view, request, response)
        }
        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) downloads.finished()
            inner.onReceivedError(view, request, error)
        }
        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            downloads.finished()
            lists.shown(view, url)
            inner.doUpdateVisitedHistory(view, url, isReload)
        }
        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) =
            inner.onReceivedHttpAuthRequest(view, handler, host, realm)
        override fun onFormResubmission(view: WebView, dontResend: Message, resend: Message) =
            inner.onFormResubmission(view, dontResend, resend)
        override fun onLoadResource(view: WebView, url: String) = inner.onLoadResource(view, url)
        override fun onPageCommitVisible(view: WebView, url: String) = inner.onPageCommitVisible(view, url)
        override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) =
            inner.onReceivedClientCertRequest(view, request)
        override fun onReceivedLoginRequest(view: WebView, realm: String, account: String?, args: String) =
            inner.onReceivedLoginRequest(view, realm, account, args)
        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) =
            inner.onReceivedSslError(view, handler, error)
        override fun onScaleChanged(view: WebView, oldScale: Float, newScale: Float) =
            inner.onScaleChanged(view, oldScale, newScale)
        override fun onUnhandledKeyEvent(view: WebView, event: KeyEvent) = inner.onUnhandledKeyEvent(view, event)
    }
}
