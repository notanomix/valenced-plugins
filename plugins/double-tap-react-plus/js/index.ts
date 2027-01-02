import { patchDoubleTapReact } from './patch'
import { SettingsComponent } from './settings'
import { DEFAULT_SETTINGS } from './state'
import type { Settings } from './state'

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { default: DEFAULT_SETTINGS, load: true },

	SettingsComponent,

	start({ cleanup, jsonStorage, plugin }) {
		if (plugin.startedLate) {
			plugin.requireReload()
		}

		const getSettings = (): Settings => ({
			...DEFAULT_SETTINGS,
			...((jsonStorage.cache as Partial<Settings> | undefined) ?? {}),
			overrides: {
				...((jsonStorage.cache as Partial<Settings> | undefined)?.overrides ?? {}),
			},
		})

		patchDoubleTapReact(getSettings, cleanup)
	},

	stop({ plugin }) {
		plugin.requireReload()
	},
})
