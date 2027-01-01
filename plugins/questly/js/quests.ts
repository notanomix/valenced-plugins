// Questly — Based on Questify by Wolfie (https://github.com/WolfPlugs/valenced-plugins)
// and Questify+ by dxckie (https://github.com/dxckie-cell/valenced-plugins).
// Licensed under GNU GPL-3.0. Modified and maintained by Not Anomix (https://github.com/notanomix).

import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import type { Settings } from './config'

export type QuestStatus =
	| 'available'
	| 'active'
	| 'completed'
	| 'claimed'
	| 'expired'

export interface QuestTask {
	name: string
	applicationId?: string
	target: number
	progress: number
}

export interface Quest {
	id: string
	name: string
	expiresAt: number
	enrolledAt: number
	status: QuestStatus
	tasks: QuestTask[]
}

export interface QuestSnapshot {
	available: boolean
	quests: Quest[]
}

export interface QuestHTTPOptions {
	url: string
	body?: unknown
	interceptResponse?: (
		response: unknown,
		retry: unknown,
		reject: unknown,
	) => boolean
}

function isRecord(value: unknown): value is Record<string, any> {
	return typeof value === 'object' && value !== null
}

function parseTime(value: unknown): number {
	return typeof value === 'string' ? Date.parse(value) : Number.NaN
}

export function parseQuests(source: unknown, now = Date.now()): Quest[] {
	const items =
		source instanceof Map
			? [...source.values()]
			: Array.isArray(source)
				? source
				: isRecord(source)
					? Object.values(source)
					: []

	return items.flatMap(entry => {
		if (!isRecord(entry) || typeof entry.id !== 'string' || !isRecord(entry.config))
			return []
		const config = entry.config
		const messages = isRecord(config.messages) ? config.messages : {}
		const userStatus = isRecord(entry.userStatus)
			? entry.userStatus
			: isRecord(entry.user_status)
				? entry.user_status
				: {}
		const expiresAt = parseTime(config.expiresAt ?? config.expires_at)
		const enrolledAt = parseTime(userStatus.enrolledAt ?? userStatus.enrolled_at)
		const taskConfig =
			config.taskConfigV2 ??
			config.task_config_v2 ??
			config.taskConfig ??
			config.task_config
		const rawTasks = isRecord(taskConfig) && isRecord(taskConfig.tasks) ? taskConfig.tasks : {}
		const rawProgress = isRecord(userStatus.progress) ? userStatus.progress : {}

		const status: QuestStatus =
			userStatus.claimedAt || userStatus.claimed_at
				? 'claimed'
				: userStatus.completedAt || userStatus.completed_at
					? 'completed'
					: expiresAt <= now
						? 'expired'
						: userStatus.enrolledAt || userStatus.enrolled_at
							? 'active'
							: 'available'

		const name =
			typeof messages.questName === 'string'
				? messages.questName
				: typeof messages.quest_name === 'string'
					? messages.quest_name
					: entry.id

		const tasks: QuestTask[] = Object.entries(rawTasks).flatMap(([taskName, taskDef]) => {
			if (
				!isRecord(taskDef) ||
				typeof taskDef.target !== 'number' ||
				!Number.isFinite(taskDef.target) ||
				taskDef.target <= 0
			)
				return []
			const progEntry = rawProgress[taskName]
			const progVal = isRecord(progEntry) ? progEntry.value : undefined
			const applicationId =
				Array.isArray(taskDef.applications) &&
				isRecord(taskDef.applications[0]) &&
				typeof taskDef.applications[0].id === 'string'
					? taskDef.applications[0].id
					: isRecord(config.application) && typeof config.application.id === 'string'
						? config.application.id
						: undefined

			return [
				{
					name: taskName,
					applicationId,
					target: taskDef.target,
					progress:
						typeof progVal === 'number' && Number.isFinite(progVal)
							? Math.max(0, progVal)
							: 0,
				},
			]
		})

		return [{ id: entry.id, name, expiresAt, enrolledAt, status, tasks }]
	})
}

export function readQuests(): QuestSnapshot {
	const store: any =
		(Stores as any).QuestsStore ??
		lookupModule(withProps('getQuest', 'getQuestConfig'))[0]
	if (!store) return { available: false, quests: [] }
	const merged = new Map<string, Quest>()
	for (const quest of [...parseQuests(store.claimedQuests), ...parseQuests(store.quests)]) {
		merged.set(quest.id, quest)
	}
	return { available: true, quests: [...merged.values()] }
}

export function currentAccount(): string | undefined {
	try {
		return (Stores.UserStore as any)?.getCurrentUser?.()?.id
	} catch {
		return undefined
	}
}

export async function refreshQuests(): Promise<void> {
	const [actions] = lookupModule<any>(withProps('fetchCurrentQuests'))
	if (!actions) {
		throw new Error("Quest actions are not loaded. Open Discord's Quests screen first.")
	}
	await actions.fetchCurrentQuests()
}

export function questVisible(
	quest: Quest,
	settings: Pick<Settings, 'ignored' | 'hideFinished' | 'hideNonCompletable'>,
	canComplete: (quest: Quest) => boolean,
	now = Date.now(),
): boolean {
	if (settings.ignored.includes(quest.id)) return false
	if (settings.hideFinished && (quest.status === 'claimed' || quest.expiresAt <= now))
		return false
	if (settings.hideNonCompletable && !canComplete(quest)) return false
	return true
}

function filterRawQuestList(
	list: unknown[],
	settings: Pick<Settings, 'ignored' | 'hideFinished' | 'hideNonCompletable'>,
	now: number,
	canComplete: (quest: Quest) => boolean,
): unknown[] {
	const filtered = list.filter(raw => {
		const parsed = parseQuests([raw], now)[0]
		return !parsed || questVisible(parsed, settings, canComplete, now)
	})
	return filtered.length === list.length ? list : filtered
}

export function filterNativeQuestResult(
	result: unknown,
	settings: Pick<Settings, 'ignored' | 'hideFinished' | 'hideNonCompletable'>,
	now = Date.now(),
	canComplete: (quest: Quest) => boolean = () => false,
): unknown {
	if (!isRecord(result)) return result
	let next = result
	for (const key of ['quests', 'excludedQuests', 'claimedQuests'] as const) {
		if (key in next) {
			const value = Reflect.get(next, key)
			if (Array.isArray(value)) {
				const filtered = filterRawQuestList(value, settings, now, canComplete)
				if (filtered !== value) next = { ...next, [key]: filtered }
			}
		}
	}
	return next
}

export function questRequestError(error: unknown): Error {
	if (!isRecord(error)) return new Error('Discord quest request failed.')
	const inner = isRecord(error.err) ? error.err : error
	const body = isRecord(error.body)
		? error.body
		: isRecord(inner.body)
			? inner.body
			: {}
	const status = error.status ?? inner.status
	const statusText = typeof status === 'number' ? ` HTTP ${status}` : ''
	const codeText =
		typeof body.code === 'number' ? ` (Discord code ${body.code})` : ''
	const message =
		typeof body.message === 'string'
			? body.message
			: typeof inner.message === 'string'
				? inner.message
				: 'Request failed.'
	return new Error(`Discord quest request failed${statusText}: ${message}${codeText}`)
}

export async function callQuestAction(run: () => Promise<unknown>): Promise<void> {
	try {
		await run()
	} catch (error) {
		throw questRequestError(error)
	}
}

export function protectUnauthorized<T extends QuestHTTPOptions>(options: T): T {
	return {
		...options,
		interceptResponse(response: unknown, retry: unknown, reject: unknown) {
			if (
				isRecord(response) &&
				'status' in response &&
				response.status === 401 &&
				typeof reject === 'function'
			) {
				reject(
					Object.assign(new Error('Unauthorized'), {
						status: 401,
						body: 'body' in response ? response.body : undefined,
					}),
				)
				return true
			}
			return options.interceptResponse?.(response, retry, reject) ?? false
		},
	}
}

export function protectQuestRequest(
	method: 'get' | 'post',
	options: QuestHTTPOptions,
): QuestHTTPOptions {
	const matches =
		method === 'get'
			? /^\/quests\/@me(?:\?|$)/.test(options.url)
			: /^\/quests\/\d+\/video-progress(?:\?|$)/.test(options.url)
	return matches ? protectUnauthorized(options) : options
}
