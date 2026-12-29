package app.relay.relay_flutter

import android.graphics.Bitmap
import android.webkit.WebView

// Android only. Let the site's thumbnail show through until the page
// supplies a poster or the script reveals a loaded first frame.
class VideoPreviews {
    // Returning null makes WebView stretch its play icon over the video.
    fun defaultPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

    fun install(webView: WebView) = addPageScript(webView, "page_video_previews.js")
}
