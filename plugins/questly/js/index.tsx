// Questly — Browse Discord quests, track progress, and auto-complete supported quests safely.
// Based on Questify by Wolfie (https://github.com/WolfPlugs/valenced-plugins)
// and Questify+ by dxckie (https://github.com/dxckie-cell/valenced-plugins).
// Licensed under GNU GPL-3.0. Modified and maintained by Not Anomix (https://github.com/notanomix).

import { ToastActionCreators } from '@valenced/discord/actions'
import { AppState } from 'react-native'
import { completion, startCompletionLifecycle } from './completion'
import { Defaults, normalizeSettings } from './config'
import {
	patchQuestHTTP,
	patchQuestLists,
	patchQuestMenu,
	scheduleStartupWarning,
} from './patches'
import { currentAccount, readQuests } from './quests'
import SettingsComponent from './settings'
import { setWebSessionStorage, stopWebHost } from './web-session'
import type { Settings } from './config'
import type { QuestStatus } from './quests'

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: Defaults },
	start({ cleanup, jsonStorage, plugin }) {
		setWebSessionStorage(jsonStorage, () => completion.stopAll())
		cleanup(() => {
			stopWebHost()
			setWebSessionStorage(null)
		})

		scheduleStartupWarning(cleanup, jsonStorage)
		patchQuestHTTP(cleanup)
		startCompletionLifecycle(cleanup, jsonStorage, error =>
			plugin.reportError(error),
		)
		patchQuestMenu(cleanup)

		if (plugin.startedLate) {
			plugin.requireReload()
		} else {
			patchQuestLists(cleanup, () => normalizeSettings(jsonStorage.use()))
		}

		let trackedAccount: string | undefined
		let previousStatuses = new Map<string, QuestStatus>()

		const timer = setInterval(() => {
			if (AppState.currentState !== 'active') return
			try {
				const accountId = currentAccount()
				if (!accountId) {
					trackedAccount = undefined
					previousStatuses.clear()
					return
				}
				const snapshot = readQuests()
				if (!snapshot.available) return
				if (accountId !== trackedAccount) {
					previousStatuses.clear()
					trackedAccount = accountId
				}
				for (const quest of snapshot.quests) {
					if (
						jsonStorage.cache?.notifyCompletion &&
						previousStatuses.get(quest.id) === 'active' &&
						quest.status === 'completed'
					) {
						ToastActionCreators.open(`QUESTLY_${quest.id}`, {
							text: `${quest.name} completed. Your reward is ready to claim.`,
						})
					}
				}
				previousStatuses = new Map(
					snapshot.quests.map(quest => [quest.id, quest.status]),
				)
			} catch {
				previousStatuses.clear()
			}
		}, 5000)

		cleanup(() => clearInterval(timer))
	},
	stop({ plugin }) {
		stopWebHost()
		plugin.requireReload()
	},
	SettingsComponent,
})
