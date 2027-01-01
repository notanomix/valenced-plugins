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
            hooks?.put(args[0] as String, (args[1] as Number).toInt())
            null
        }

        registerNativeMethod("notanomix.nameoutline.style") { args ->
            hooks?.style((args[0] as Number).toFloat(), (args[1] as Number).toInt())
            null
        }
    }

    stop {
        hooks?.dispose()
        hooks = null
    }
}
