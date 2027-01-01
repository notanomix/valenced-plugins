package notanomix.nameoutline

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import app.valenced.xposed.api.DexFinder
import de.robv.android.xposed.XC_MethodHook
import de.robv.android.xposed.XposedBridge
import java.util.WeakHashMap
import kotlin.math.cos
import kotlin.math.sin

private const val MESSAGE_VIEW = "com.discord.chat.presentation.message.MessageView"
private const val MESSAGE = "com.discord.chat.bridge.Message"
private const val DIRECTIONS = 8

internal class OutlineHooks(dexFinder: DexFinder) {
    // message id -> the color of its author's name, only for colored names
    private val colors = HashMap<String, Int>()

    // Main thread only: name views to outline, with the name's color
    private val names = WeakHashMap<TextView, Int>()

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
                    val name = names[view] ?: return
                    try {
                        outline(view, param.args[0] as Canvas, name)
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

        val color = synchronized(colors) { colors[messageId] }
        if (color != null && name.visibility == View.VISIBLE) {
            // Lets the outline show past the edge of the name
            (name.parent as? ViewGroup)?.clipChildren = false
            names[name] = color
            name.invalidate()
        } else if (names.remove(name) != null) {
            // Rows are reused, so a view can move to a name without a color
            name.invalidate()
        }
    }

    // Draws the name in one color, shifted around a circle. Discord then draws the real name on top
    private fun outline(view: TextView, canvas: Canvas, nameColor: Int) {
        val width = widthDp * view.resources.displayMetrics.density
        val color = fixedColor.takeIf { it != 0 } ?: contrasting(nameColor)
        val paint = Paint().apply { colorFilter = PorterDuffColorFilter(color, PorterDuff.Mode.SRC_IN) }

        val layer = canvas.saveLayer(-width, -width, view.width + width, view.height + width, paint)
        for (step in 0 until DIRECTIONS) {
            val angle = 2 * Math.PI * step / DIRECTIONS
            canvas.save()
            canvas.translate(width * cos(angle).toFloat(), width * sin(angle).toFloat())
            XposedBridge.invokeOriginalMethod(onDraw, view, arrayOf<Any?>(canvas))
            canvas.restore()
        }
        canvas.restoreToCount(layer)
    }

    // A soft shade of the name's own color: lighter for dark names, darker for light ones
    private fun contrasting(color: Int): Int {
        val brightness = (299 * Color.red(color) + 587 * Color.green(color) + 114 * Color.blue(color)) / 1000
        val toward = if (brightness < 128) 255 else 0
        fun mix(channel: Int) = channel + (toward - channel) * 65 / 100
        return Color.rgb(mix(Color.red(color)), mix(Color.green(color)), mix(Color.blue(color)))
    }

    fun put(messageId: String, color: Int) {
        synchronized(colors) {
            if (color == 0) colors.remove(messageId) else colors[messageId] = color
        }
    }

    fun style(width: Float, color: Int) {
        widthDp = width
        fixedColor = color
        mainHandler.post { for (view in names.keys) view.invalidate() }
    }

    fun dispose() {
        for (unhook in unhooks) unhook.unhook()
        synchronized(colors) { colors.clear() }
        mainHandler.post {
            val views = names.keys.toList()
            names.clear()
            for (view in views) view.invalidate()
        }
    }
}
