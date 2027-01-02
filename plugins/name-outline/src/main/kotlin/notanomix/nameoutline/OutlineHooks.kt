package notanomix.nameoutline

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.os.Handler
import android.os.Looper
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import app.valenced.xposed.api.DexFinder
import de.robv.android.xposed.XC_MethodHook
import de.robv.android.xposed.XposedBridge
import java.lang.ref.WeakReference
import java.util.WeakHashMap
import kotlin.math.cos
import kotlin.math.sin

private const val MESSAGE_VIEW = "com.discord.chat.presentation.message.MessageView"
private const val MESSAGE = "com.discord.chat.bridge.Message"
private const val DIRECTIONS = 8

/** A message's author: their role color (0 for none), their normal color and the name shown. */
private class Name(val role: Int, val plain: Int, val text: String)

/** A view showing a name. A reply preview holds the message too, so only the name in it is outlined. */
private class Target(val name: Name, val reply: Boolean)

internal class OutlineHooks(dexFinder: DexFinder) {
    // message id -> its author, and the author shown in its reply preview
    private val authors = HashMap<String, Name>()
    private val replies = HashMap<String, Name>()

    // Role colors seen in chat, used to spot names outside it
    private val roleColors = HashSet<Int>()

    // Main thread only: views to outline, and each message view's current reply name
    private val names = WeakHashMap<TextView, Target>()
    private val replyViews = WeakHashMap<ViewGroup, WeakReference<TextView>>()

    // Main thread only: text outside chat that has been outlined, so it can be redrawn
    private val outside = WeakHashMap<TextView, Boolean>()
    private val headerFit = HeaderFit()

    @Volatile private var allNames = false
    @Volatile private var outsideChat = false
    @Volatile private var widthDp = 1f
    // 0 means a shade of the name's own color
    @Volatile private var fixedColor = 0

    private val mainHandler = Handler(Looper.getMainLooper())

    private val messageIdField = dexFinder.classLoader.loadClass(MESSAGE).getDeclaredField("id")
        .apply { isAccessible = true }

    private val onDraw = TextView::class.java.getDeclaredMethod("onDraw", Canvas::class.java)
        .apply { isAccessible = true }

    private val unhooks: List<XC_MethodHook.Unhook>

    init {
        val setMessage = dexFinder.findMethod {
            matcher {
                declaredClass(MESSAGE_VIEW)
                usingEqStrings("message", "messageContext", "eventHandler")
            }
        } ?: error("MessageView.setMessage not found")

        unhooks = listOf(
            XposedBridge.hookMethod(setMessage, object : XC_MethodHook() {
                override fun afterHookedMethod(param: MethodHookParam) {
                    try {
                        bind(param.thisObject as ViewGroup, messageIdField.get(param.args[0]) as String)
                    } catch (e: Throwable) {
                        XposedBridge.log("NameOutline: $e")
                    }
                }
            }),
            XposedBridge.hookMethod(onDraw, object : XC_MethodHook() {
                override fun beforeHookedMethod(param: MethodHookParam) {
                    val view = param.thisObject as TextView
                    val target = names[view]
                    if (target == null && !outsideChat) return
                    try {
                        val canvas = param.args[0] as Canvas
                        if (target != null) outlineName(view, canvas, target) else outlineOutside(view, canvas)
                    } catch (e: Throwable) {
                        names.remove(view)
                        XposedBridge.log("NameOutline: $e")
                    }
                }
            }),
        )
    }

    @Suppress("DiscouragedApi")
    private fun View.idOf(name: String) = resources.getIdentifier(name, "id", context.packageName)

    private fun bind(view: ViewGroup, messageId: String) {
        // Only the message's own header, as reply previews are separate views
        val headerId = view.idOf("header")
        val header = (0 until view.childCount).map { view.getChildAt(it) }.firstOrNull { it.id == headerId } ?: return
        val name = header.findViewById<View>(view.idOf("author_name")) as? TextView ?: return

        val author = synchronized(authors) { authors[messageId] }
        if (author != null && name.visibility == View.VISIBLE) {
            names[name] = Target(author, false)
            name.invalidate()
        } else if (names.remove(name) != null) {
            // Rows are reused, so a view can move to a name without an outline
            name.invalidate()
        }
        (header as? ViewGroup)?.let { headerFit.bind(it, name) }
        bindReply(view, header, name, messageId)
    }

    // Reply previews have no known view id, so look for smaller text that starts with the replied-to name
    private fun bindReply(view: ViewGroup, header: View, name: TextView, messageId: String) {
        replyViews.remove(view)?.get()?.let {
            names.remove(it)
            it.invalidate()
        }
        val reply = synchronized(authors) { replies[messageId] } ?: return
        if (reply.text.isEmpty()) return
        val found = findReply(view, header, name.textSize, reply.text) ?: return
        replyViews[view] = WeakReference(found)
        names[found] = Target(reply, true)
        found.invalidate()
    }

    private fun findReply(view: View, header: View, nameSize: Float, text: String): TextView? {
        if (view === header || view.visibility != View.VISIBLE) return null
        if (view is TextView) {
            return view.takeIf { it.textSize < nameSize && it.text.toString().indexOf(text) in 0..2 }
        }
        val group = view as? ViewGroup ?: return null
        return (0 until group.childCount).firstNotNullOfOrNull { findReply(group.getChildAt(it), header, nameSize, text) }
    }

    private fun outlineName(view: TextView, canvas: Canvas, target: Target) {
        val author = target.name
        val base = author.role.takeIf { it != 0 } ?: if (allNames) author.plain else 0
        if (base == 0) return

        // Only the name, when other text shares the view: a reply's message, or another plugin's addition
        val text = view.text.toString()
        val clip = author.text.takeIf { it.isNotEmpty() && (target.reply || (text.length > it.length && text.contains(it))) }
        outline(view, canvas, base, clip)
    }

    // The member list, profiles and so on aren't chat views: their text is matched by role color
    private fun outlineOutside(view: TextView, canvas: Canvas) {
        if (!view.javaClass.name.endsWith("ReactTextView")) return
        val text = view.text
        if (text.length !in 1..40) return
        val span = (text as? Spanned)?.getSpans(0, text.length, ForegroundColorSpan::class.java)?.singleOrNull()
        val color = span?.foregroundColor ?: view.currentTextColor
        if (synchronized(authors) { color !in roleColors }) return
        outside[view] = true
        outline(view, canvas, color, null)
    }

    // Draws the name in one color, shifted around a circle. Discord then draws the real name on top
    private fun outline(view: TextView, canvas: Canvas, base: Int, clip: String?) {
        val width = widthDp * view.resources.displayMetrics.density
        val color = fixedColor.takeIf { it != 0 } ?: contrasting(base)
        val paint = Paint().apply { colorFilter = PorterDuffColorFilter(color, PorterDuff.Mode.SRC_IN) }

        canvas.save()
        if (clip != null && !clipTo(view, canvas, clip, width)) {
            canvas.restore()
            return
        }
        val layer = canvas.saveLayer(-width, -width, view.width + width, view.height + width, paint)
        for (step in 0 until DIRECTIONS) {
            val angle = 2 * Math.PI * step / DIRECTIONS
            canvas.save()
            canvas.translate(width * cos(angle).toFloat(), width * sin(angle).toFloat())
            XposedBridge.invokeOriginalMethod(onDraw, view, arrayOf<Any?>(canvas))
            canvas.restore()
        }
        canvas.restoreToCount(layer)
        canvas.restore()
    }

    // Keeps the outline on the name itself, as the same view can hold other text
    private fun clipTo(view: TextView, canvas: Canvas, text: String, width: Float): Boolean {
        val layout = view.layout ?: return false
        val start = view.text.toString().indexOf(text)
        if (start < 0) return false
        val end = start + text.length
        val line = layout.getLineForOffset(start)
        val left = layout.getPrimaryHorizontal(start)
        val right = if (layout.getLineForOffset(end) == line) layout.getPrimaryHorizontal(end) else layout.getLineRight(line)
        val x = view.totalPaddingLeft.toFloat()
        val y = view.totalPaddingTop.toFloat()
        canvas.clipRect(
            x + minOf(left, right) - width, y + layout.getLineTop(line) - width,
            x + maxOf(left, right) + width, y + layout.getLineBottom(line) + width,
        )
        return true
    }

    // A soft shade of the name's own color: lighter for dark names, darker for light ones
    private fun contrasting(color: Int): Int {
        val brightness = (299 * Color.red(color) + 587 * Color.green(color) + 114 * Color.blue(color)) / 1000
        val toward = if (brightness < 128) 255 else 0
        fun mix(channel: Int) = channel + (toward - channel) * 65 / 100
        return Color.rgb(mix(Color.red(color)), mix(Color.green(color)), mix(Color.blue(color)))
    }

    fun put(messageId: String, name: String, role: Int, plain: Int) {
        synchronized(authors) {
            authors[messageId] = Name(role, plain, name)
            remember(role)
        }
    }

    fun putReply(messageId: String, name: String, role: Int, plain: Int) {
        synchronized(authors) {
            replies[messageId] = Name(role, plain, name)
            remember(role)
        }
    }

    // Greys and white are left out, as ordinary text uses them too
    private fun remember(color: Int) {
        val channels = intArrayOf(Color.red(color), Color.green(color), Color.blue(color))
        if (color != 0 && channels.maxOf { it } - channels.minOf { it } >= 40) roleColors.add(color)
    }

    fun style(width: Float, color: Int, all: Boolean, fit: Boolean, outsideNames: Boolean) {
        widthDp = width
        fixedColor = color
        allNames = all
        outsideChat = outsideNames
        mainHandler.post {
            headerFit.enabled = fit
            for (view in names.keys) view.invalidate()
            for (view in outside.keys) view.invalidate()
        }
    }

    fun dispose() {
        for (unhook in unhooks) unhook.unhook()
        synchronized(authors) {
            authors.clear()
            replies.clear()
            roleColors.clear()
        }
        mainHandler.post {
            headerFit.dispose()
            val views = names.keys.toList() + outside.keys.toList()
            names.clear()
            outside.clear()
            replyViews.clear()
            for (view in views) view.invalidate()
        }
    }
}
