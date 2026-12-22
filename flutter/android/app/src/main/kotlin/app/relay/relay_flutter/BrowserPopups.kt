package app.relay.relay_flutter

import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.HttpAuthHandler
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.webkit.WebViewCompat
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebChromeClientProxyApi
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi

// A sized window that a Browser page opens (`window.open` with a width or
// height, as sign-in pages ask) shows over the app as a popup holding a real
// child web view, so `window.opener` and `postMessage` reach the page and the
// popup's `window.close()` closes it. Any other new window keeps the WebView
// plugin's way and loads in the opener's tab. The Mac's popups are in
// BrowserNewPages.swift.
class BrowserPopups(
    private val activity: Activity,
    private val engine: FlutterEngine,
    private val channel: MethodChannel,
    private val vpnTabs: VpnTabs,
) {
    private val videoPreviews = VideoPreviews(activity.assets)

    // Makes the web view [view] show video previews and open sized windows
    // as popups. Call it once the plugin has set the web view's clients.
    fun install(view: Long, result: MethodChannel.Result) {
        @Suppress("DEPRECATION")
        val webView = WebViewFlutterAndroidExternalApi.getWebView(engine, view)
            ?: return result.error("popups", "no page", null)
        val inner = WebViewCompat.getWebChromeClient(webView)
        if (inner is WebChromeClientProxyApi.SecureWebChromeClient && inner !is Opener) {
            webView.webChromeClient = Opener(inner)
            videoPreviews.install(webView)
        }
        result.success(null)
    }

    // The plugin's chrome client, which Relay's Dart code answers through,
    // with new windows and the default video poster handled here. The
    // plugin's web view refuses any chrome client but its own kind.
    private inner class Opener(private val inner: WebChromeClientProxyApi.SecureWebChromeClient) :
        WebChromeClientProxyApi.SecureWebChromeClient() {
        override fun setWebViewClient(webViewClient: WebViewClient) {
            super.setWebViewClient(webViewClient)
            inner.setWebViewClient(webViewClient)
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            if (!isDialog) return inner.onCreateWindow(view, isDialog, isUserGesture, resultMsg)
            val transport = resultMsg.obj as WebView.WebViewTransport
            transport.webView = Popup(view).webView
            resultMsg.sendToTarget()
            return true
        }

        override fun onProgressChanged(view: WebView, newProgress: Int) = inner.onProgressChanged(view, newProgress)
        override fun onReceivedTitle(view: WebView, title: String?) = inner.onReceivedTitle(view, title)
        override fun onReceivedIcon(view: WebView, icon: Bitmap?) = inner.onReceivedIcon(view, icon)
        override fun onShowCustomView(view: View?, callback: CustomViewCallback?) = inner.onShowCustomView(view, callback)
        override fun onHideCustomView() = inner.onHideCustomView()
        override fun onCloseWindow(window: WebView?) = inner.onCloseWindow(window)
        override fun onRequestFocus(view: WebView?) = inner.onRequestFocus(view)
        override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?) =
            inner.onJsAlert(view, url, message, result)
        override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?) =
            inner.onJsConfirm(view, url, message, result)
        override fun onJsPrompt(view: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult?) =
            inner.onJsPrompt(view, url, message, defaultValue, result)
        override fun onJsBeforeUnload(view: WebView?, url: String?, message: String?, result: JsResult?) =
            inner.onJsBeforeUnload(view, url, message, result)
        override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) =
            inner.onGeolocationPermissionsShowPrompt(origin, callback)
        override fun onGeolocationPermissionsHidePrompt() = inner.onGeolocationPermissionsHidePrompt()
        override fun onPermissionRequest(request: PermissionRequest?) = inner.onPermissionRequest(request)
        override fun onPermissionRequestCanceled(request: PermissionRequest?) = inner.onPermissionRequestCanceled(request)
        override fun onConsoleMessage(consoleMessage: ConsoleMessage?) = inner.onConsoleMessage(consoleMessage)
        override fun getDefaultVideoPoster(): Bitmap = videoPreviews.defaultPoster()
        override fun getVideoLoadingProgressView(): View? = inner.videoLoadingProgressView
        override fun getVisitedHistory(callback: ValueCallback<Array<String>>?) = inner.getVisitedHistory(callback)
        override fun onShowFileChooser(
            webView: WebView?,
            filePathCallback: ValueCallback<Array<Uri>>?,
            fileChooserParams: FileChooserParams?,
        ) = inner.onShowFileChooser(webView, filePathCallback, fileChooserParams)
    }

    // One popup over the app: a bar naming the site, since the popup has no
    // address bar, with Close; back closes it too.
    private inner class Popup(opener: WebView) {
        val webView = WebView(activity)
        private val vpn = vpnTabs.isVpn(opener)
        private val dialog = Dialog(activity, android.R.style.Theme_DeviceDefault_Light_NoActionBar)
        private val site = TextView(activity).apply {
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.MIDDLE
            textSize = 16f
        }

        init {
            vpnTabs.routePopup(opener, webView)
            webView.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                userAgentString = opener.settings.userAgentString
                allowFileAccess = false
                allowContentAccess = false
            }
            android.webkit.CookieManager.getInstance().let {
                it.setAcceptThirdPartyCookies(webView, it.acceptThirdPartyCookies(opener))
            }
            webView.webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                    site.text = Uri.parse(url).host ?: url
                    askAddressRule(url)
                }

                override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String?, realm: String?) =
                    vpnTabs.proxyLogin(vpn, realm, handler)
            }
            webView.webChromeClient = object : WebChromeClient() {
                override fun onCloseWindow(window: WebView?) = dialog.dismiss()
            }

            val gap = (12 * activity.resources.displayMetrics.density).toInt()
            val bar = LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(gap, 0, 0, 0)
                addView(site, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                addView(Button(activity, null, android.R.attr.borderlessButtonStyle).apply {
                    text = "Close"
                    setOnClickListener { dialog.dismiss() }
                })
            }
            dialog.setContentView(LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                addView(bar)
                addView(webView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            })
            @Suppress("DEPRECATION")
            dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            dialog.setOnDismissListener {
                webView.stopLoading()
                webView.destroy()
            }
            dialog.show()
        }

        // The Browser's address rule (Dart `pageAllowed`) judges each page
        // the popup shows; a refused page closes it. The load goes on
        // meanwhile: stopping it to load the address again once allowed, as
        // the plugin does for a tab, would start a new load from the app,
        // which can cut the popup from its opener and drops a form's data.
        private fun askAddressRule(url: String) {
            channel.invokeMethod(
                "allowPopupPage",
                mapOf("url" to url, "profile" to if (vpn) "vpn" else null),
                object : MethodChannel.Result {
                    override fun success(result: Any?) {
                        if (result != true) dialog.dismiss()
                    }

                    override fun error(code: String, message: String?, details: Any?) = dialog.dismiss()
                    override fun notImplemented() = dialog.dismiss()
                },
            )
        }
    }
}
