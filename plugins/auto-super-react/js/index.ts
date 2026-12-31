import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'

// premiumType: 1 Nitro Classic, 2 Nitro, 3 Nitro Basic. All have unlimited Super Reactions.
function hasNitro() {
	try {
		return (Stores.UserStore as any).getCurrentUser()?.premiumType > 0
	} catch {
		return false
	}
}

export default plugin({
	start({ cleanup, plugin }) {
		// Enabled while Discord is running: ask for a reload so every reaction button picks it up
		if (plugin.startedLate) plugin.requireReload()
		cleanup(
			getModules(withProps('addReaction', 'getReactors'), (actions: any) => {
				cleanup(
					// addReaction(channelId, messageId, emoji, location, options)
					instead(actions, 'addReaction', function (this: any, args: any[], original: any) {
						if (args[4]?.burst || !hasNitro()) return original.apply(this, args)

						const boosted = [args[0], args[1], args[2], args[3], { ...args[4], burst: true }]
						// Send a normal reaction if Discord refuses the super one
						const normal = () => original.apply(this, args)
						try {
							const result = original.apply(this, boosted)
							return result?.then ? result.catch(normal) : result
						} catch {
							return normal()
						}
					}),
				)
			}),
		)
	},
})
