package app.relay.relay_flutter

import android.content.Intent
import android.webkit.MimeTypeMap
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.android.FlutterSurfaceView
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

class MainActivity : FlutterActivity() {
    // The page waiting for the file picker; one picker opens at a time.
    private var pending: MethodChannel.Result? = null
    private val statusBar = StatusBar(this)
    private lateinit var screen: ScreenNotes

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val vpnTabs = VpnTabs(flutterEngine)
        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "app.relay/browser")
        val popups = BrowserPopups(this, flutterEngine, channel, vpnTabs)
        val lists = BackForwardList(flutterEngine)
        val linkTabs = LinkTabs(flutterEngine, channel, lists)
        val snapshots = PageSnapshot(flutterEngine)
        val touches = PageTouches(flutterEngine)
        val exits = ExitReasons(this)
        val lateDrawing = LateDrawing(this)
        screen = ScreenNotes(this, flutterEngine)
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "ignoreDownloads" -> {
                    ignoreDownloads(flutterEngine, call.argument<Number>("view")!!.toLong())
                    result.success(null)
                }
                "publishDownload" -> publishDownload(
                    contentResolver, File(call.argument<String>("path")!!),
                    call.argument<String>("name")!!, call.argument<String>("mime"), result,
                )
                "chooseFiles" -> {
                    if (pending != null) return@setMethodCallHandler result.success(emptyList<String>())
                    pending = result
                    chooseFiles(
                        call.argument<List<String>>("types") ?: emptyList(),
                        call.argument<Boolean>("multiple") ?: false,
                    )
                }
                "hideStatusBar" -> {
                    statusBar.hide(call.argument<Boolean>("hidden")!!)
                    result.success(null)
                }
                "tabProxy" -> vpnTabs.tabProxy(call.argument<Int>("port")!!, result)
                "newPages" -> call.argument<Number>("view")!!.toLong().let {
                    linkTabs.install(it)
                    popups.install(it, result)
                }
                "linksOpenTabs" -> {
                    linkTabs.on = call.arguments == true
                    result.success(null)
                }
                "watchPage" -> call.argument<Number>("view")!!.toLong().let {
                    screen.watchPage(it)
                    touches.watch(it, result)
                }
                "screenState" -> screen.state(result)
                "lateDrawing" -> lateDrawing.sample(result)
                "exitReasons" -> exits.since(call.argument<Number>("after")!!.toLong(), result)
                "backForwardList" -> result.success(lists.read(call.argument<Number>("view")!!.toLong()))
                "reopenBackForwardList" -> result.success(
                    lists.reopen(call.argument<Number>("view")!!.toLong(), call.argument<ByteArray>("list")!!),
                )
                "snapshot" -> snapshots.snapshot(call.argument<Number>("view")!!.toLong(), result)
                "preview" -> snapshots.preview(
                    call.argument<Number>("view")!!.toLong(),
                    call.argument<Int>("side")!!,
                    call.argument<Int>("quality")!!,
                    result,
                )
                "proxyPage" -> vpnTabs.proxyPage(
                    call.argument<String>("profile")!!,
                    call.argument<Number>("view")!!.toLong(),
                    call.argument<String>("script")!!,
                    result,
                )
                else -> result.notImplemented()
            }
        }
    }

    // Flutter makes the surface it draws on after the engine is set up.
    override fun onFlutterSurfaceViewCreated(flutterSurfaceView: FlutterSurfaceView) {
        super.onFlutterSurfaceViewCreated(flutterSurfaceView)
        flutterSurfaceView.holder.addCallback(screen)
    }

    override fun onPostResume() {
        super.onPostResume()
        statusBar.apply()
    }

    // A page's accept list names MIME types ("image/*") or extensions (".pdf");
    // the picker takes MIME types only, so an unknown extension allows any file.
    private fun chooseFiles(accept: List<String>, multiple: Boolean) {
        val types = accept.flatMap { it.split(',') }.map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
            .map { if (it.startsWith('.')) MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.drop(1)) else it }
        val known = if (types.isEmpty() || types.contains(null)) emptyList() else types.filterNotNull().distinct()
        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = known.singleOrNull() ?: "*/*"
            if (known.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, known.toTypedArray())
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        }
        startActivityForResult(Intent.createChooser(intent, null), CHOOSE_FILES)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != CHOOSE_FILES) return
        val uris = mutableListOf<String>()
        if (resultCode == RESULT_OK && data != null) {
            val clips = data.clipData
            if (clips != null) {
                for (i in 0 until clips.itemCount) uris.add(clips.getItemAt(i).uri.toString())
            } else {
                data.data?.let { uris.add(it.toString()) }
            }
        }
        pending?.success(uris)
        pending = null
    }

    private companion object {
        const val CHOOSE_FILES = 7301
    }
}
