// Questly — Quest context menus, list filters, HTTP 401 guard, and usage warning modal.
// Based on Questify by Wolfie (https://github.com/WolfPlugs/valenced-plugins)
// and Questify+ by dxckie (https://github.com/dxckie-cell/valenced-plugins).
// Licensed under GNU GPL-3.0. Modified and maintained by Not Anomix (https://github.com/notanomix).

import {
	ActionSheetActionCreators,
	AlertActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { getModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { getModules, lookupModule } from '@valenced/modules/finders'
import { withName, withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import {
	Children,
	cloneElement,
	createElement,
	isValidElement,
	useEffect,
	useState,
} from 'react'
import { AppState, Linking, View } from 'react-native'
import { completion } from './completion'
import {
	completionAllowed,
	displayOnlySettings,
	normalizeSettings,
	PolicyUrl,
	UsageWarningBody,
} from './config'
import {
	filterNativeQuestResult,
	parseQuests,
	protectQuestRequest,
	readQuests,
} from './quests'
import { isCurrentWebSessionReady } from './web-session'
import type { JsonStorage } from '@valenced/json-storage'
import type { Settings } from './config'

const WARNING_ALERT_ID = 'questly-usage-warning'
let cachedQuestsIcon: any = undefined

function isMemoComponent(value: unknown, name: string): boolean {
	return (
		typeof value === 'object' &&
		value !== null &&
		'type' in value &&
		typeof (value as any).type === 'function' &&
		(value as any).type.name === name
	)
}

function QuestsIconWrapper(props: any) {
	if (cachedQuestsIcon === undefined) {
		const [mod] = lookupModule<any>(withProps('QuestsIcon'))
		cachedQuestsIcon = mod?.QuestsIcon ?? null
	}
	return cachedQuestsIcon ? createElement(cachedQuestsIcon, props) : null
}

function buildMenuAction(props: unknown) {
	if (typeof props !== 'object' || props === null) return undefined
	const rawQuest =
		'quest' in props
			? (props as any).quest
			: 'creative' in props &&
					typeof (props as any).creative === 'object' &&
					(props as any).creative !== null &&
					'quest' in (props as any).creative
				? (props as any).creative.quest
				: undefined
	const quest = parseQuests([rawQuest])[0]
	if (!quest || (quest.status !== 'active' && quest.status !== 'available')) {
		return undefined
	}

	const state = completion.state(quest.id)
	const running = state?.kind === 'queued' || state?.kind === 'running'
	if (!running && !completion.canComplete(quest)) return undefined

	return {
		key: 'questly-complete',
		label: running ? 'Stop Auto-Completion' : 'Auto-Complete Quest',
		IconComponent: QuestsIconWrapper,
		action: () => {
			try {
				if (running) {
					completion.stop(quest.id)
					return
				}
				const liveQuest =
					readQuests().quests.find(q => q.id === quest.id) ?? quest
				if (!isCurrentWebSessionReady()) {
					ToastActionCreators.open('QUESTLY_WEB_LOGIN', {
						text: 'Sign in to the web session in Questly settings first.',
					})
					return
				}
				if (liveQuest.status === 'available') {
					throw new Error(
						'Accept this quest in Discord first, then choose Auto-Complete Quest.',
					)
				}
				completion.queue(liveQuest)
				ToastActionCreators.open('QUESTLY_STARTED', {
					text: 'Quest queued. Keep Discord open; progress is shown in Questly settings.',
				})
			} catch (error) {
				ToastActionCreators.open('QUESTLY_ERROR', {
					text:
						error instanceof Error
							? error.message
							: 'Could not start quest.',
					variant: 'critical',
				})
			}
		},
	}
}

function appendMenuItem(items: unknown, item: unknown) {
	if (!Array.isArray(items) || !Array.isArray(items[0])) return items
	return [[...items[0], item], ...items.slice(1)]
}

function appendActionSheetRow(element: any, row: any) {
	if (!isValidElement(element)) return element
	const children = Children.toArray((element.props as any).children)
	const idx = children.findIndex(
		child => isValidElement(child) && (child.props as any).hasIcons === true,
	)
	const group = children[idx]
	if (!isValidElement(group)) return element
	children[idx] = cloneElement(group, {}, (group.props as any).children, row)
	return cloneElement(element, {}, ...children)
}

function patchContextMenuElement(props: unknown, result: any) {
	const item = buildMenuAction(props)
	if (!item || !isValidElement(result)) return result
	const nextItems = appendMenuItem((result.props as any).items, item)
	return nextItems === (result.props as any).items
		? result
		: cloneElement(result as any, { items: nextItems })
}

function patchActionSheetElement(props: unknown, result: any) {
	const item = buildMenuAction(props)
	if (!item) return result
	return appendActionSheetRow(
		result,
		<Design.ActionSheetRow
			key={item.key}
			label={item.label}
			icon={<Design.ActionSheetRow.Icon IconComponent={QuestsIconWrapper} />}
			onPress={() => {
				ActionSheetActionCreators.hideActionSheet()
				item.action()
			}}
		/>,
	)
}

export function patchQuestMenu(cleanup: (...fns: (() => void)[]) => void) {
	const patchByName = (
		name: string,
		transform: (props: unknown, result: any) => any,
	) => {
		cleanup(
			getModules(
				withProps('type'),
				(mod: any) => {
					if (isMemoComponent(mod, name)) {
						cleanup(
							instead(mod, 'type', function (this: any, args: any[], orig: any) {
								return transform(args[0], Reflect.apply(orig, this, args))
							}),
						)
					}
				},
				{ max: Infinity },
			),
			getModules(
				withName(name),
				(mod: any) => {
					if ('default' in mod && typeof mod.default === 'function') {
						cleanup(
							instead(
								mod,
								'default',
								function (this: any, args: any[], orig: any) {
									return transform(args[0], Reflect.apply(orig, this, args))
								},
							),
						)
					}
				},
				{ returnNamespace: true, max: Infinity },
			),
		)
	}

	patchByName('QuestContextMenu', patchContextMenuElement)
	patchByName('QuestDockContextMenuActionSheet', patchActionSheetElement)
}

export function patchQuestLists(
	cleanup: (...fns: (() => void)[]) => void,
	getSettings: () => Settings,
) {
	cleanup(
		getModules(
			withProps('useFilteredQuests', 'useClaimedQuests'),
			(mod: any) => {
				for (const key of ['useFilteredQuests', 'useClaimedQuests'] as const) {
					cleanup(
						instead(mod, key, function (this: any, args: any[], orig: any) {
							const settings = getSettings()
							return filterNativeQuestResult(
								Reflect.apply(orig, this, args),
								settings,
								Date.now(),
								completion.canComplete,
							)
						}),
					)
				}
			},
			{ max: Infinity },
		),
	)
}

export function patchQuestHTTP(cleanup: (...fns: (() => void)[]) => void) {
	cleanup(
		getModuleWithImportedPath(
			'../discord_common/js/packages/http-utils/HTTPUtils.tsx',
			({ HTTP }: any) => {
				if (!HTTP) return
				for (const method of ['get', 'post'] as const) {
					if (typeof HTTP[method] !== 'function') continue
					cleanup(
						instead(HTTP, method, ([options, ...rest]: any[], orig: any) =>
							orig(protectQuestRequest(method, options), ...rest),
						),
					)
				}
			},
		),
	)
}

function UsageWarningModal({
	accept,
	decline,
}: {
	accept: () => Promise<void>
	decline: () => Promise<void>
}) {
	const [secondsLeft, setSecondsLeft] = useState(10)
	const [saving, setSaving] = useState(false)
	const [saveError, setSaveError] = useState('')

	useEffect(() => {
		const timer = setInterval(() => {
			setSecondsLeft(prev => Math.max(0, prev - 1))
		}, 1000)
		return () => clearInterval(timer)
	}, [])

	async function run(fn: () => Promise<void>) {
		setSaving(true)
		try {
			await fn()
			AlertActionCreators.dismissAlert(WARNING_ALERT_ID)
		} catch {
			setSaveError('Could not save your choice. Please try again.')
			setSaving(false)
		}
	}

	return (
		<Design.AlertModal
			title="Questly: Read Before Using Auto-Completion"
			content={<Design.Text>{UsageWarningBody}</Design.Text>}
			extraContent={
				<View>
					<Design.Text
						color="text-link"
						onPress={() => Linking.openURL(PolicyUrl)}
					>
						Read Discord's Platform Manipulation Policy
					</Design.Text>
					{Boolean(saveError) && <Design.Text>{saveError}</Design.Text>}
				</View>
			}
			actions={
				<View style={{ gap: 8 }}>
					<Design.Button
						text="Use Display Features Only"
						variant="primary"
						disabled={saving}
						onPress={() => run(decline)}
					/>
					<Design.Button
						text={
							secondsLeft > 0
								? `Accept Risk (${secondsLeft}s)`
								: 'Accept Risk'
						}
						variant="destructive"
						disabled={saving || secondsLeft > 0}
						onPress={() => run(accept)}
					/>
				</View>
			}
		/>
	)
}

export async function showUsageWarning(
	jsonStorage: JsonStorage<Settings>,
	afterAccept?: () => Promise<void>,
): Promise<void> {
	try {
		await jsonStorage.get()
	} catch {
		ToastActionCreators.open('QUESTLY_SETTINGS_ERROR', {
			text: 'Could not load your saved choice. Please try again.',
			variant: 'critical',
		})
		return
	}

	if (normalizeSettings(jsonStorage.cache).warningVersion > 0) {
		jsonStorage
			.set({ autoCompletionAllowed: true })
			.then(() => afterAccept?.())
			.catch(() =>
				ToastActionCreators.open('QUESTLY_SETTINGS_ERROR', {
					text: 'Could not save this setting. Please try again.',
					variant: 'critical',
				}),
			)
		return
	}

	AlertActionCreators.openAlert(
		WARNING_ALERT_ID,
		<UsageWarningModal
			key={Date.now()}
			accept={async () => {
				await jsonStorage.set({
					warningVersion: 1,
					autoCompletionAllowed: true,
				})
				await afterAccept?.()
			}}
			decline={async () => {
				await jsonStorage.set(
					displayOnlySettings(normalizeSettings(jsonStorage.cache)),
					true,
				)
			}}
		/>,
		undefined,
		{ dismissable: false },
	)
}

export function warnBeforeSetting(
	jsonStorage: JsonStorage<Settings>,
	enabled: boolean,
	apply: () => Promise<void>,
) {
	if (enabled && !completionAllowed(normalizeSettings(jsonStorage.cache))) {
		void showUsageWarning(jsonStorage, apply)
	} else {
		apply().catch(() =>
			ToastActionCreators.open('QUESTLY_SETTINGS_ERROR', {
				text: 'Could not save this setting. Please try again.',
				variant: 'critical',
			}),
		)
	}
}

export function scheduleStartupWarning(
	cleanup: (...fns: (() => void)[]) => void,
	jsonStorage: JsonStorage<Settings>,
) {
	let disposed = false
	let shown = false
	let checking = false

	const check = async () => {
		if (disposed || shown || checking) return
		checking = true
		try {
			await jsonStorage.get()
		} catch {
			checking = false
			return
		}
		checking = false
		if (
			!disposed &&
			!shown &&
			AppState.currentState === 'active' &&
			normalizeSettings(jsonStorage.cache).warningVersion === 0
		) {
			shown = true
			void showUsageWarning(jsonStorage)
		}
	}

	const timer = setTimeout(check, 2000)
	const sub = AppState.addEventListener('change', check)
	cleanup(() => {
		disposed = true
		clearTimeout(timer)
		sub.remove()
		if (shown) AlertActionCreators.dismissAlert(WARNING_ALERT_ID)
	})
}
