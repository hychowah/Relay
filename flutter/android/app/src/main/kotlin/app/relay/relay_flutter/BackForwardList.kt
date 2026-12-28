package app.relay.relay_flutter

import android.os.Bundle
import android.webkit.URLUtil
import android.webkit.WebResourceRequest
import android.webkit.WebView
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi
import java.util.Collections
import java.util.WeakHashMap

// A Browser tab's back-forward list as bytes for its file, and a new web view
// given it back; flutter/lib/pages/back_forward_list.dart asks. WebView's own saved
// state is one byte array, which it refuses when its version cannot read it.
//
// The state also holds what a form sent, a password too, and a new web view
// cannot show such a form's result, which it never asks the site for again.
// So nothing is given of a web view once a page that a form sent for has shown,
// or once a frame has sent a form, whose result is not told apart.
class BackForwardList(private val engine: FlutterEngine) {
    // The address each web view's last page was sent a form at, or null.
    private val sent = Collections.synchronizedMap(WeakHashMap<WebView, String?>())
    private val showedResult = Collections.synchronizedSet(Collections.newSetFromMap(WeakHashMap<WebView, Boolean>()))

    // Hears every request of [webView], on any thread. A redirect makes none
    // of its own, so a form that led elsewhere is told by the page's address.
    fun requested(webView: WebView, request: WebResourceRequest) {
        val post = request.method == "POST"
        if (request.isForMainFrame) {
            sent[webView] = request.url.toString().takeIf { post }
        } else if (post && request.requestHeaders["Accept"]?.startsWith("text/html") == true) {
            // A page for the frame, not a script's own request.
            showedResult.add(webView)
        }
    }

    // Hears the address of each page that [webView] starts to show.
    fun shown(webView: WebView, url: String) {
        if (sent[webView]?.substringBefore('#') == url.substringBefore('#')) showedResult.add(webView)
        // Relay's own start page is an entry here, unlike on the Mac: Back
        // from the first page would end on it. Not during WebView's own call.
        val list = webView.copyBackForwardList()
        if (list.currentIndex == 1 && !URLUtil.isNetworkUrl(list.getItemAtIndex(0).url)) {
            webView.post { webView.clearHistory() }
        }
    }

    fun read(view: Long): ByteArray? {
        val webView = webView(view) ?: return null
        if (webView in showedResult) return null
        val state = Bundle()
        webView.saveState(state)
        return state.getByteArray(STATE)
    }

    // Gives the web view [view], which has loaded nothing yet, the [list] and
    // starts loading its current page. False when the list cannot be read.
    fun reopen(view: Long, list: ByteArray): Boolean {
        val state = Bundle().apply { putByteArray(STATE, list) }
        return webView(view)?.restoreState(state)?.currentItem != null
    }

    @Suppress("DEPRECATION")
    private fun webView(view: Long): WebView? = WebViewFlutterAndroidExternalApi.getWebView(engine, view)

    private companion object {
        const val STATE = "WEBVIEW_CHROMIUM_STATE"
    }
}
