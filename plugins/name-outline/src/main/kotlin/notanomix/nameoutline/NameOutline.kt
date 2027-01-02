@file:JvmName("NameOutline")

package notanomix.nameoutline

import app.valenced.plugins.plugin
import app.valenced.xposed.api.registerNativeMethod

/** Draws an outline around colored names in chat. */
@Suppress("UNUSED")
val nameOutline = plugin {
    var hooks: OutlineHooks? = null

    start {
        hooks = OutlineHooks(dexFinder)

        registerNativeMethod("notanomix.nameoutline.put") { args ->
            hooks?.put(args[0] as String, args[1] as String, (args[2] as Number).toInt(), (args[3] as Number).toInt())
            null
        }

        registerNativeMethod("notanomix.nameoutline.reply") { args ->
            hooks?.putReply(args[0] as String, args[1] as String, (args[2] as Number).toInt(), (args[3] as Number).toInt())
            null
        }

        registerNativeMethod("notanomix.nameoutline.style") { args ->
            hooks?.style(
                (args[0] as Number).toFloat(),
                (args[1] as Number).toInt(),
                args[2] as Boolean,
                args[3] as Boolean,
                args[4] as Boolean,
            )
            null
        }
    }

    stop {
        hooks?.dispose()
        hooks = null
    }
}
