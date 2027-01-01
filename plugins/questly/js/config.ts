// Questly — Based on Questify by Wolfie (https://github.com/WolfPlugs/valenced-plugins)
// and Questify+ by dxckie (https://github.com/dxckie-cell/valenced-plugins).
// Licensed under GNU GPL-3.0. Modified and maintained by Not Anomix (https://github.com/notanomix).

export interface SavedResume {
	updatedAt: number
	questIds: string[]
}

export interface Settings {
	warningVersion: number
	webSessionReady: boolean
	webSessionAccountId: string | null
	webSessionNeedsClear: boolean
	autoCompletionAllowed: boolean
	notifyCompletion: boolean
	hideFinished: boolean
	expiringFirst: boolean
	ignored: string[]
	hideNonCompletable: boolean
	accelerateVideo: boolean
	preventVideoPausing: boolean
	simultaneous: boolean
	resumeInterrupted: boolean
	autoTypes: Record<string, boolean>
	resumeByAccount: Record<string, SavedResume>
}

export const QuestTypes: Record<string, string> = {
	WATCH_VIDEO: 'Video Quests',
	WATCH_VIDEO_ON_MOBILE: 'Mobile Video Quests',
	PLAY_ON_DESKTOP: 'Desktop Play Quests',
	PLAY_ACTIVITY: 'Activity Play Quests',
}

export const Defaults: Settings = {
	warningVersion: 0,
	webSessionReady: false,
	webSessionAccountId: null,
	webSessionNeedsClear: false,
	autoCompletionAllowed: false,
	notifyCompletion: true,
	hideFinished: true,
	expiringFirst: true,
	ignored: [],
	hideNonCompletable: false,
	accelerateVideo: false,
	preventVideoPausing: false,
	simultaneous: false,
	resumeInterrupted: false,
	autoTypes: {},
	resumeByAccount: {},
}

export const PolicyUrl =
	'https://discord.com/safety/platform-manipulation-policy-explainer'

export const UsageWarningBody =
	'Discord prohibits using scripts or plugins to simulate quest completion without doing the required activity. Using auto-completion can lead to loss of quest and reward access, account-standing violations, or other account action. No Questly setting guarantees safety or avoids detection.\n\nAcceleration, simultaneous completion, and preventing focus pauses change normal quest behavior. Automatic types and resume can send progress reports without another button press. You are responsible for choosing whether to use these features.'

export function normalizeSettings(raw: Partial<Settings> | undefined): Settings {
	return {
		...Defaults,
		...raw,
		ignored: Array.isArray(raw?.ignored) ? raw.ignored : [],
		autoTypes: raw?.autoTypes ?? {},
		resumeByAccount: raw?.resumeByAccount ?? {},
		webSessionAccountId:
			typeof raw?.webSessionAccountId === 'string' && raw.webSessionAccountId.length > 0
				? raw.webSessionAccountId
				: null,
		webSessionNeedsClear: Boolean(raw?.webSessionNeedsClear),
	}
}

export function completionAllowed(settings: Settings): boolean {
	return settings.warningVersion > 0 && settings.autoCompletionAllowed
}

export function isWebSessionValid(
	settings: Settings,
	accountId: string | undefined,
): boolean {
	return Boolean(
		settings.webSessionReady &&
			!settings.webSessionNeedsClear &&
			accountId &&
			settings.webSessionAccountId === accountId,
	)
}

export function displayOnlySettings(settings: Settings): Settings {
	return {
		...normalizeSettings(settings),
		warningVersion: 1,
		autoCompletionAllowed: false,
		accelerateVideo: false,
		preventVideoPausing: false,
		simultaneous: false,
		resumeInterrupted: false,
		autoTypes: {},
		resumeByAccount: {},
	}
}
