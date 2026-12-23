package app.relay.relay_flutter

import android.app.Activity
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.os.Build
import androidx.annotation.RequiresApi
import io.flutter.plugin.common.MethodChannel
import kotlin.concurrent.thread

// Android's own record of how Relay's processes ended, with the crashed ones
// of its web pages, which outlives the crash it tells of;
// flutter/lib/android_crash_reports.dart picks the crashes and reports them.
class ExitReasons(private val activity: Activity) {
    // Answers with the ends after [after] (ms since 1970), newest first; none
    // before Android 11, which keeps no such record.
    fun since(after: Long, result: MethodChannel.Result) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return result.success(emptyList<Any>())
        // A trace is a file of up to some MB.
        thread {
            val ends = runCatching {
                activity.getSystemService(ActivityManager::class.java)
                    .getHistoricalProcessExitReasons(null, 0, 0)
                    .filter { it.timestamp > after }
                    .map(::describe)
            }
            activity.runOnUiThread {
                ends.fold(result::success) { result.error("exits", it.message, null) }
            }
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun describe(end: ApplicationExitInfo) = mapOf(
        "at" to end.timestamp,
        "process" to end.processName,
        "app" to (end.processName == activity.packageName),
        "reason" to end.reason,
        "status" to end.status,
        "description" to end.description?.ifEmpty { null },
        // Whether this phone tells a kill for memory (reason 3) from other kills.
        "tellsMemoryKills" to ActivityManager.isLowMemoryKillReportSupported(),
        "importance" to end.importance,
        "pssKb" to end.pss,
        "rssKb" to end.rss,
        // A native crash's tombstone, or a freeze's text, main thread first.
        "trace" to when (end.reason) {
            ApplicationExitInfo.REASON_CRASH_NATIVE -> trace(end)
            ApplicationExitInfo.REASON_ANR -> trace(end)?.let { it.copyOf(minOf(it.size, ANR_BYTES)) }
            else -> null
        },
    )

    @RequiresApi(Build.VERSION_CODES.R)
    private fun trace(end: ApplicationExitInfo) =
        runCatching { end.traceInputStream?.use { it.readBytes() } }.getOrNull()

    private companion object {
        const val ANR_BYTES = 20_000
    }
}
