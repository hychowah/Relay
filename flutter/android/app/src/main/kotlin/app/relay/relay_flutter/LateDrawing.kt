package app.relay.relay_flutter

import android.app.Activity
import android.app.ActivityManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.Process
import android.view.FrameMetrics
import android.view.Window
import androidx.annotation.RequiresApi
import io.flutter.plugin.common.MethodChannel
import java.io.File
import kotlin.math.roundToInt

// What the window draws and how busy the phone is, for bug reports.
// flutter/lib/android_late_drawing.dart asks once a second. With pages as native
// layers, the window's frames are the pages' and one for each that Flutter draws.
class LateDrawing(private val activity: Activity) {
    private var listening = false

    // Only the meter's thread touches these.
    private var drawn = Drawn()
    private var before = Spent(at = 0, cpuMs = 0, main = null)

    // Answers what was drawn and spent since the last call, `ms` long and ending
    // `at`, and starts again from zero. Null before Android 12, which cannot say
    // whether a frame was late, and on a phone that refuses to tell.
    fun sample(result: MethodChannel.Result) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return result.success(null)
        if (!listening) {
            listening = true
            activity.window.addOnFrameMetricsAvailableListener(::count, meter)
        }
        meter.post {
            // A failure on this thread would end Relay. Without an answer the
            // measuring ends instead.
            val answer = runCatching(::sinceLast).getOrNull()
            activity.runOnUiThread { result.success(answer) }
        }
    }

    private fun sinceLast(): Map<String, Any?> {
        val now = Spent.now()
        val main = now.main?.zip(before.main ?: now.main) { new, old -> (new - old) / NANOS }
        val answer = mapOf(
            "at" to now.at,
            // At least 1: two calls can share a millisecond.
            "ms" to maxOf(1, now.at - before.at),
            "window" to drawn.report(),
            "phone" to phoneNow(activity) + mapOf(
                "cpuMs" to now.cpuMs - before.cpuMs,
                "mainRanMs" to main?.get(0),
                "mainWaitedMs" to main?.get(1),
            ),
        )
        before = now
        drawn = Drawn()
        return answer
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun count(window: Window, frame: FrameMetrics, dropped: Int) {
        // A window's first frame has no deadline to keep.
        if (frame.getMetric(FrameMetrics.FIRST_DRAW_FRAME) == 1L) return
        val total = frame.getMetric(FrameMetrics.TOTAL_DURATION)
        drawn.frames++
        if (total >= frame.getMetric(FrameMetrics.DEADLINE)) drawn.late++
        if (total <= drawn.longest) return
        drawn.longest = total
        drawn.wait = frame.getMetric(FrameMetrics.UNKNOWN_DELAY_DURATION)
        drawn.gpu = frame.getMetric(FrameMetrics.GPU_DURATION)
    }

    // Times in nanoseconds; `wait`, for the main thread, and `gpu` are the
    // longest frame's.
    private class Drawn {
        var frames = 0
        var late = 0
        var longest = 0L
        var wait = 0L
        var gpu = 0L

        fun report() = mapOf(
            "frames" to frames,
            "late" to late,
            "longestMs" to longest / NANOS,
            "waitMs" to wait / NANOS,
            "gpuMs" to gpu / NANOS,
        )
    }

    // What Relay's process had used by [at], without its pages' own process.
    // `main` is how long the main thread ran and how long it waited for a
    // processor, null on a phone that does not let an app read it.
    private class Spent(val at: Long, val cpuMs: Long, val main: List<Long>?) {
        companion object {
            fun now() = Spent(
                System.currentTimeMillis(),
                Process.getElapsedCpuTime(),
                runCatching {
                    File("/proc/self/schedstat").readText().trim().split(' ').take(2).map { it.toLong() }
                }.getOrNull(),
            )
        }
    }

    private companion object {
        const val NANOS = 1_000_000L

        // One for the process, so that measuring costs the main thread nothing
        // and a new activity needs no new thread.
        val meter by lazy { Handler(HandlerThread("late drawing").apply { start() }.looper) }
    }
}

// How the phone is now: the screen's rate, its heat in Android's words (Android
// 10 and later), the power saver, and the memory left for all apps.
fun phoneNow(activity: Activity): Map<String, Any?> {
    val power = activity.getSystemService(PowerManager::class.java)
    val memory = ActivityManager.MemoryInfo()
    activity.getSystemService(ActivityManager::class.java).getMemoryInfo(memory)
    @Suppress("DEPRECATION")
    val hz = activity.windowManager.defaultDisplay.refreshRate.roundToInt()
    return mapOf(
        "hz" to hz,
        "heat" to if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) null else heat(power.currentThermalStatus),
        "powerSaver" to power.isPowerSaveMode,
        "freeMb" to memory.availMem / (1024 * 1024),
        "lowMemory" to memory.lowMemory,
    )
}

private fun heat(status: Int) = when (status) {
    PowerManager.THERMAL_STATUS_NONE -> "none"
    PowerManager.THERMAL_STATUS_LIGHT -> "light"
    PowerManager.THERMAL_STATUS_MODERATE -> "moderate"
    PowerManager.THERMAL_STATUS_SEVERE -> "severe"
    PowerManager.THERMAL_STATUS_CRITICAL -> "critical"
    PowerManager.THERMAL_STATUS_EMERGENCY -> "emergency"
    else -> "shutdown"
}
