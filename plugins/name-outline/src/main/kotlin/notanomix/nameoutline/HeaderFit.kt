package notanomix.nameoutline

import android.text.TextUtils
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import de.robv.android.xposed.XposedBridge
import java.lang.ref.WeakReference
import java.util.WeakHashMap
import kotlin.math.ceil

/** What Discord set on a name before it was made narrower. */
private class Original(val width: Int, val maxLines: Int, val ellipsize: TextUtils.TruncateAt?)

// Only weak links back to the row, so that a closed chat's views can be freed
private class Watch(val name: WeakReference<TextView>, val listener: View.OnLayoutChangeListener) {
    var pending = false
}

/**
 * Icons and tags added by other plugins, or wide theme fonts, can push the end of a message header
 * off screen. This shortens the name by just enough to fit it all. Main thread only.
 */
internal class HeaderFit {
    private val originals = WeakHashMap<TextView, Original>()
    private val watches = WeakHashMap<ViewGroup, Watch>()

    var enabled = true
        set(value) {
            if (field == value) return
            field = value
            for ((header, watch) in watches.entries.toList()) {
                if (value) schedule(header) else watch.name.get()?.let(::restore)
            }
        }

    fun bind(header: ViewGroup, name: TextView) {
        // Rows are reused, so every new message starts from the name's full width
        restore(name)
        if (watches[header] == null) {
            val listener = View.OnLayoutChangeListener { view, _, _, _, _, _, _, _, _ -> schedule(view as ViewGroup) }
            watches[header] = Watch(WeakReference(name), listener)
            header.addOnLayoutChangeListener(listener)
        }
        schedule(header)
    }

    // Layout can't be changed while it's running, so measure right after it
    private fun schedule(header: ViewGroup) {
        val watch = watches[header] ?: return
        if (!enabled || watch.pending) return
        watch.pending = true
        header.post {
            watch.pending = false
            try {
                fit(header, watch)
            } catch (e: Throwable) {
                XposedBridge.log("NameOutline: $e")
            }
        }
    }

    private fun fit(header: ViewGroup, watch: Watch) {
        val message = header.parent as? ViewGroup ?: return
        val name = watch.name.get() ?: return
        if (!enabled || message.width <= 0 || name.width <= 0 || header.visibility != View.VISIBLE) return

        val overflow = rightEdge(header, leftOf(header, message)) - (message.width - message.paddingRight)
        if (overflow <= 1) return

        val smallest = (64 * name.resources.displayMetrics.density).toInt()
        val width = maxOf(name.width - overflow, smallest)
        if (width >= name.width) return

        val params = name.layoutParams ?: return
        // Already asked for this width: asking again would only repeat the layout pass forever
        if (originals[name] != null && params.width <= width) return
        if (originals[name] == null) originals[name] = Original(params.width, name.maxLines, name.ellipsize)
        name.maxLines = 1
        name.ellipsize = TextUtils.TruncateAt.END
        params.width = width
        name.layoutParams = params
    }

    // Where a view starts inside the message, going by layout only, so swipes don't count
    private fun leftOf(view: View, message: View): Int {
        var left = 0
        var current: View? = view
        while (current != null && current !== message) {
            left += current.left
            current = current.parent as? View
        }
        return left
    }

    private fun rightEdge(view: View, left: Int): Int {
        if (view.visibility != View.VISIBLE) return 0
        if (view is ViewGroup) {
            var edge = 0
            for (i in 0 until view.childCount) {
                val child = view.getChildAt(i)
                edge = maxOf(edge, rightEdge(child, left + child.left))
            }
            return edge
        }
        // Text squeezed to nothing (usually the time) still needs its room back
        if (view is TextView && view.width == 0 && view.text.isNotEmpty()) {
            return left + ceil(view.paint.measureText(view.text.toString()).toDouble()).toInt()
        }
        return left + view.width
    }

    private fun restore(name: TextView) {
        val original = originals.remove(name) ?: return
        val params = name.layoutParams ?: return
        name.maxLines = original.maxLines
        name.ellipsize = original.ellipsize
        params.width = original.width
        name.layoutParams = params
    }

    fun dispose() {
        for ((header, watch) in watches.entries.toList()) {
            header.removeOnLayoutChangeListener(watch.listener)
            watch.name.get()?.let(::restore)
        }
        watches.clear()
        originals.clear()
    }
}
