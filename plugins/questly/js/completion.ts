// Questly — Quest completion controller, pure-JS Activity achievement runner, and lifecycle watcher.
// Based on Questify by Wolfie (https://github.com/WolfPlugs/valenced-plugins)
// and Questify+ by dxckie (https://github.com/dxckie-cell/valenced-plugins).
// Licensed under GNU GPL-3.0. Modified and maintained by Not Anomix (https://github.com/notanomix).

import { ToastActionCreators } from '@valenced/discord/actions'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { lookupModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { getModules, lookupModule } from '@valenced/modules/finders'
import { withName, withProps } from '@valenced/modules/finders/filters'
import { before } from '@valenced/patcher'
import { AppState } from 'react-native'
import {
	completionAllowed,
	Defaults,
	isWebSessionValid,
	normalizeSettings,
	QuestTypes,
} from './config'
import {
	callQuestAction,
	currentAccount,
	protectUnauthorized,
	readQuests,
	refreshQuests,
} from './quests'
import { resetWebSession, sendWebHeartbeat } from './web-session'
import type { JsonStorage } from '@valenced/json-storage'
import type { Settings } from './config'
import type { Quest, QuestHTTPOptions, QuestTask } from './quests'

export type CompletionState =
	| { kind: 'queued'; progress: number; target: number }
	| { kind: 'running'; progress: number; target: number }
	| { kind: 'completed'; message: string }
	| { kind: 'stopped'; message: string }
	| { kind: 'error'; message: string }

interface ActiveEntry {
	account: string
	state: CompletionState
	abort: AbortController
}

type HTTPClient = Record<
	'get' | 'post' | 'del',
	(options: QuestHTTPOptions) => Promise<{ body: unknown }>
>

const SUPPORTED_TASKS = new Set([
	'WATCH_VIDEO',
	'WATCH_VIDEO_ON_MOBILE',
	'PLAY_ON_DESKTOP',
	'PLAY_ACTIVITY',
	'ACHIEVEMENT_IN_ACTIVITY',
])

const achievementBusy = new Set<string>()
let activeSettings: Settings = Defaults
let errorReporter: ((error: Error) => void) | undefined

function isRecord(value: unknown): value is Record<string, any> {
	return typeof value === 'object' && value !== null
}

function isMemoComponent(value: unknown, name: string): boolean {
	return (
		typeof value === 'object' &&
		value !== null &&
		'type' in value &&
		typeof (value as any).type === 'function' &&
		(value as any).type.name === name
	)
}

function patchVideoFocus(
	cleanup: (...fns: (() => void)[]) => void,
	enabled: () => boolean,
) {
	const hook = (args: any[]) => {
		const props = args[0]
		if (enabled() && typeof props === 'object' && props !== null) {
			return [{ ...props, externallyPaused: false }, ...args.slice(1)]
		}
		return args
	}

	cleanup(
		getModules(
			withProps('type'),
			(mod: any) => {
				if (isMemoComponent(mod, 'VideoQuestPlayer')) {
					cleanup(before(mod, 'type', hook))
				}
			},
			{ max: Infinity },
		),
		getModules(
			withName('VideoQuestPlayer'),
			(mod: any) => {
				if ('default' in mod && typeof mod.default === 'function') {
					cleanup(before(mod, 'default', hook))
				}
			},
			{ returnNamespace: true, max: Infinity },
		),
	)
}

async function postActivityEndpoint(
	appId: string,
	questId: string,
	path: string,
	body: Record<string, unknown>,
	referrer: string,
	activityToken = '',
): Promise<Record<string, any>> {
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), 8000)
	try {
		const res = await fetch(`https://${appId}.discordsays.com/.proxy/acf/${path}`, {
			method: 'POST',
			redirect: 'manual',
			signal: controller.signal,
			headers: {
				'Content-Type': 'application/json',
				'X-Discord-Quest-ID': questId,
				Referer: referrer,
				'X-Auth-Token': activityToken,
			},
			body: JSON.stringify(body),
		})
		if (res.status < 200 || res.status > 299) {
			throw new Error(`Activity ${path} failed (HTTP ${res.status}).`)
		}
		const text = await res.text()
		if (text.length > 4096) throw new Error('Activity response too large.')
		const parsed = JSON.parse(text)
		return isRecord(parsed) ? parsed : {}
	} finally {
		clearTimeout(timer)
	}
}

async function completeActivityAchievement(
	appId: string,
	questId: string,
	target: number,
	isActive: () => boolean,
): Promise<void> {
	if (
		![appId, questId].every(id => /^[1-9]\d{4,19}$/.test(id)) ||
		!Number.isSafeInteger(target) ||
		target < 1
	) {
		throw new Error('Invalid Activity achievement quest.')
	}

	const account = currentAccount()
	const http = lookupModuleWithImportedPath<{ HTTP?: HTTPClient }>(
		'../discord_common/js/packages/http-utils/HTTPUtils.tsx',
	)[0]?.HTTP
	if (!http || !account) {
		throw new Error('Open Quests while signed in, then retry.')
	}

	const busyKey = `${account}:${appId}`
	if (achievementBusy.has(busyKey)) {
		throw new Error('An achievement for this Activity is already running.')
	}
	achievementBusy.add(busyKey)

	async function grantId(): Promise<string | undefined> {
		const { body } =
			(await http?.get(protectUnauthorized({ url: '/oauth2/tokens' }))) ?? {}
		if (
			!Array.isArray(body) ||
			!body.every(
				item =>
					isRecord(item) &&
					typeof item.id === 'string' &&
					isRecord(item.application) &&
					typeof item.application.id === 'string',
			)
		) {
			throw new Error('Could not verify existing Activity authorization.')
		}
		const grant = body.find(item => item.application.id === appId)
		return typeof grant?.id === 'string' ? grant.id : undefined
	}

	let createdGrant = false
	let failure: Error | undefined
	let stage = 'checking authorization'

	try {
		const existingGrant = await grantId()
		if (!isActive()) return

		stage = 'obtaining the Activity proxy ticket'
		const { body: ticketRes } = await http.post(
			protectUnauthorized({
				url: `/applications/${appId}/proxy-tickets`,
				body: {},
			}),
		)
		const ticket =
			typeof ticketRes === 'string'
				? ticketRes
				: isRecord(ticketRes)
					? ticketRes.ticket
					: undefined
		if (
			typeof ticket !== 'string' ||
			ticket.length === 0 ||
			ticket.length > 8192 ||
			/[^\x21-\x7e]/.test(ticket)
		) {
			throw new Error('Discord returned no usable Activity proxy ticket.')
		}
		if (!isActive() || currentAccount() !== account) return

		stage = 'authorizing the Activity'
		const query = new URLSearchParams({
			client_id: appId,
			response_type: 'code',
			scope: 'identify applications.entitlements',
			state: '',
		})
		const { body } = await http.post(
			protectUnauthorized({
				url: `/oauth2/authorize?${query}`,
				body: { authorize: true },
			}),
		)
		createdGrant = !existingGrant

		let code: string | null = null
		if (isRecord(body) && typeof body.location === 'string') {
			try {
				code = new URL(body.location).searchParams.get('code')
			} catch {}
		}
		if (!code || !/^[A-Za-z0-9]+$/.test(code)) {
			throw new Error('Discord did not return an Activity authorization code.')
		}

		stage = 'submitting Activity progress'
		if (isActive() && currentAccount() === account) {
			const referrer = `https://${appId}.discordsays.com/?instance_id=example-cl-instance&platform=desktop&discord_proxy_ticket=${encodeURIComponent(ticket)}`
			const auth = await postActivityEndpoint(
				appId,
				questId,
				'authorize',
				{ code },
				referrer,
			)
			const token = typeof auth.token === 'string' ? auth.token : ''
			if (
				token.length > 4096 ||
				!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
			) {
				throw new Error('Activity authorization returned an invalid token.')
			}
			const result = await postActivityEndpoint(
				appId,
				questId,
				'quest/progress',
				{ progress: Math.trunc(target), quest_id: questId },
				referrer,
				token,
			)
			if (result.status !== 'ok') {
				throw new Error('Activity did not accept achievement progress.')
			}
		}
	} catch (error) {
		const detail = isRecord(error) && isRecord(error.err) ? error.err : error
		const status =
			isRecord(detail) && typeof detail.status === 'number'
				? ` (HTTP ${detail.status})`
				: error instanceof Error &&
						/Discord returned no usable Activity proxy ticket/.test(error.message)
					? ': Discord returned no usable ticket'
					: ''
		failure = new Error(`Achievement failed while ${stage}${status}.`)
	} finally {
		try {
			if (createdGrant && currentAccount() === account) {
				const id = await grantId()
				if (id && currentAccount() === account) {
					await http.del(
						protectUnauthorized({
							url: `/oauth2/tokens/${encodeURIComponent(id)}`,
						}),
					)
				}
			}
		} catch {
			failure = new Error(
				"Could not remove Questly's temporary grant. Check Discord's Authorized Apps.",
			)
		} finally {
			achievementBusy.delete(busyKey)
		}
	}

	if (failure) throw failure
}

export function completionTask(quest: Quest): QuestTask | undefined {
	if (quest.status !== 'active') return undefined
	return quest.tasks.find(
		task => SUPPORTED_TASKS.has(task.name) && task.progress < task.target,
	)
}

function questActionsModule(): any {
	return lookupModule(
		withProps('updateVideoProgress', 'sendHeartbeat', 'enrollInQuest'),
	)[0]
}

function activityStreamKey(): string {
	const channelId = (Stores.ChannelStore as any)?.getSortedPrivateChannels?.()?.[0]?.id
	if (!channelId) {
		throw new Error('Open a DM or voice channel before starting this quest.')
	}
	return `call:${channelId}:1`
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error('Stopped.'))
			return
		}
		const onAbort = () => {
			clearTimeout(timer)
			signal.removeEventListener('abort', onAbort)
			reject(new Error('Stopped.'))
		}
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort)
			resolve()
		}, ms)
		signal.addEventListener('abort', onAbort, { once: true })
	})
}

async function runWithTimeout<T>(label: string, fn: () => Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			fn(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() =>
						reject(
							new Error(
								'Discord request timed out. Reopen Quests before retrying.',
							),
						),
					20_000,
				)
			}),
		])
	} catch (error: any) {
		const message =
			error instanceof Error ? error.message : 'Quest request failed.'
		if (!error?._qSilent) {
			errorReporter?.(new Error(`[Questly ${label}] ${message}`))
		}
		throw error
	} finally {
		if (timer) clearTimeout(timer)
	}
}

function createCompletionController() {
	const entries = new Map<string, ActiveEntry>()
	const progressCache = new Map<string, number>()
	const listeners = new Set<() => void>()
	const runningMap = new Map<ActiveEntry, string>()
	let started = false
	let version = 0

	const cacheKey = (account: string, questId: string, task: QuestTask) =>
		JSON.stringify([account, questId, task.name])

	const currentProgress = (account: string, questId: string, task: QuestTask) =>
		Math.min(
			task.target,
			Math.max(task.progress, progressCache.get(cacheKey(account, questId, task)) ?? 0),
		)

	const notify = () => {
		version++
		for (const listener of listeners) listener()
	}

	const isAlive = (entry: ActiveEntry) =>
		started &&
		!entry.abort.signal.aborted &&
		AppState.currentState === 'active' &&
		currentAccount() === entry.account

	const supportsTask = (task: QuestTask) =>
		task.name.startsWith('WATCH_VIDEO')
			? Boolean(questActionsModule())
			: Boolean(task.applicationId)

	async function execute(questId: string, entry: ActiveEntry) {
		const quest = readQuests().quests.find(q => q.id === questId)
		const task = quest && completionTask(quest)
		if (!quest || !task || !supportsTask(task)) {
			throw new Error('This quest type is not supported on this Discord version.')
		}

		if (task.name === 'ACHIEVEMENT_IN_ACTIVITY') {
			if (!task.applicationId) throw new Error('Quest Activity is unavailable.')
			try {
				await completeActivityAchievement(
					task.applicationId,
					quest.id,
					task.target,
					() => isAlive(entry),
				)
			} catch (error) {
				errorReporter?.(
					error instanceof Error ? error : new Error(String(error)),
				)
				if (isAlive(entry)) {
					ToastActionCreators.open('QUESTLY_ACHIEVEMENT_ERROR', {
						text:
							error instanceof Error
								? error.message
								: 'Activity achievement failed.',
						variant: 'critical',
					})
				}
				throw error
			}

			if (isAlive(entry)) {
				for (let attempt = 0; attempt < 3 && isAlive(entry); attempt++) {
					await runWithTimeout('quest refresh', refreshQuests)
					const refreshed = readQuests().quests.find(q => q.id === quest.id)
					if (
						refreshed?.status === 'completed' ||
						refreshed?.status === 'claimed'
					) {
						if (isAlive(entry)) {
							ToastActionCreators.open('QUESTLY_ACHIEVEMENT_DONE', {
								text: 'Achievement complete. Claim your reward in Discord.',
							})
						}
						entry.state = {
							kind: 'completed',
							message: 'Completed. Claim your reward in Discord.',
						}
						notify()
						return
					}
					if (attempt < 2) {
						await new Promise(resolve => setTimeout(resolve, 1500))
					}
				}
			}

			if (!isAlive(entry)) return
			const finalQuest = readQuests().quests.find(q => q.id === questId)
			if (
				finalQuest?.status !== 'completed' &&
				finalQuest?.status !== 'claimed'
			) {
				throw new Error(
					'Discord has not confirmed the achievement yet. Refresh Quests to check progress.',
				)
			}
			entry.state = {
				kind: 'completed',
				message: 'Completed. Claim your reward in Discord.',
			}
			notify()
			return
		}

		const isVideo =
			task.name === 'WATCH_VIDEO' || task.name === 'WATCH_VIDEO_ON_MOBILE'
		const accelerate =
			activeSettings.accelerateVideo &&
			isVideo &&
			typeof quest.enrolledAt === 'number' &&
			Number.isFinite(quest.enrolledAt)
		const pKey = cacheKey(entry.account, questId, task)
		const initial = currentProgress(entry.account, questId, task)
		let prog = accelerate
			? Math.min(task.target, Math.max(initial, (Date.now() - quest.enrolledAt) / 1000))
			: initial
		let confirmed = prog
		let stalls = 0
		let firstTick = true

		while (isAlive(entry)) {
			const liveQuest = readQuests().quests.find(q => q.id === questId)
			if (!liveQuest || liveQuest.status === 'expired') {
				throw new Error('Quest is no longer available.')
			}
			if (liveQuest.status === 'completed' || liveQuest.status === 'claimed') {
				entry.state = {
					kind: 'completed',
					message: 'Completed. Claim your reward in Discord.',
				}
				notify()
				return
			}
			if (liveQuest.status !== 'active') {
				throw new Error('Accept this quest in Discord first.')
			}

			entry.state = { kind: 'running', progress: prog, target: task.target }
			notify()

			const tickStart = performance.now()
			const delayMs = isVideo
				? Math.min(7000, Math.max(1000, (task.target - prog) * 1000))
				: firstTick
					? 0
					: 20_000
			await waitAbortable(delayMs, entry.abort.signal)
			if (!isAlive(entry)) break
			firstTick = false

			if (isVideo) {
				prog = Math.min(
					task.target,
					prog + Math.min(7, Math.max(0, (performance.now() - tickStart) / 1000)),
				)
				await runWithTimeout('video progress', async () => {
					const actions = questActionsModule()
					if (!actions) {
						throw new Error('Quest actions are unavailable. Open Quests first.')
					}
					await callQuestAction(() => actions.updateVideoProgress(questId, prog))
					const updatedTask = readQuests()
						.quests.find(q => q.id === questId)
						?.tasks.find(t => t.name.startsWith('WATCH_VIDEO'))
					if (updatedTask && prog >= updatedTask.target) {
						await runWithTimeout('quest refresh', refreshQuests)
					}
				})
				progressCache.set(pKey, prog)
			} else {
				if (!task.applicationId) {
					throw new Error('Quest application is unavailable.')
				}
				await runWithTimeout(task.name, async () => {
					await sendWebHeartbeat(
						questId,
						task.applicationId!,
						false,
						task.name === 'PLAY_ACTIVITY' ? activityStreamKey() : undefined,
					)
					await runWithTimeout('quest refresh', refreshQuests)
				})
			}

			if (!isAlive(entry)) break
			await waitAbortable(1000, entry.abort.signal)

			const afterQuest = readQuests().quests.find(q => q.id === questId)
			if (
				afterQuest?.status === 'completed' ||
				afterQuest?.status === 'claimed'
			) {
				if (!isVideo && task.applicationId && isAlive(entry)) {
					await runWithTimeout(task.name, async () => {
						await sendWebHeartbeat(
							questId,
							task.applicationId!,
							true,
							task.name === 'PLAY_ACTIVITY' ? activityStreamKey() : undefined,
						)
						await runWithTimeout('quest refresh', refreshQuests)
					})
				}
				if (!isAlive(entry)) break
				entry.state = {
					kind: 'completed',
					message: 'Completed. Claim your reward in Discord.',
				}
				notify()
				return
			}

			const serverProg =
				afterQuest?.tasks.find(t => t.name === task.name)?.progress ?? confirmed
			stalls =
				serverProg > confirmed || (isVideo && prog < task.target) ? 0 : stalls + 1
			confirmed = Math.max(confirmed, serverProg)
			prog = Math.max(prog, serverProg)
			progressCache.set(pKey, prog)

			if (stalls >= 4) {
				throw new Error(
					'Discord did not confirm progress. Stopped; reopen Quests before retrying.',
				)
			}
		}

		entry.state = { kind: 'stopped', message: 'Stopped. Start again to resume.' }
		notify()
	}

	function stop(questId: string) {
		const entry = entries.get(questId)
		if (entry && (entry.state.kind === 'running' || entry.state.kind === 'queued')) {
			entry.abort.abort()
			entry.state = { kind: 'stopped', message: 'Stopped.' }
			notify()
		}
	}

	function reschedule() {
		if (!started) return
		const simultaneous = activeSettings.simultaneous
		if (!simultaneous && runningMap.size > 0) return

		for (const [questId, entry] of entries) {
			if (entry.state.kind !== 'queued' || [...runningMap.values()].includes(questId))
				continue
			if (!isAlive(entry)) {
				stop(questId)
				continue
			}
			entry.state = { ...entry.state, kind: 'running' }
			runningMap.set(entry, questId)
			notify()

			execute(questId, entry)
				.catch(error => {
					entry.state = entry.abort.signal.aborted
						? { kind: 'stopped', message: 'Stopped.' }
						: {
								kind: 'error',
								message:
									error instanceof Error
										? error.message
										: 'Completion failed.',
							}
					notify()
				})
				.finally(() => {
					runningMap.delete(entry)
					reschedule()
				})

			if (!simultaneous) break
		}
	}

	return {
		subscribe(listener: () => void) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		getSnapshot: () => version,
		state(questId: string): CompletionState | undefined {
			const entry = entries.get(questId)
			return entry && entry.account === currentAccount()
				? entry.state
				: undefined
		},
		start() {
			started = true
		},
		stop,
		reschedule,
		pending() {
			return [...entries]
				.filter(([questId]) => {
					const quest = readQuests().quests.find(q => q.id === questId)
					return !quest || completionTask(quest)?.name !== 'ACHIEVEMENT_IN_ACTIVITY'
				})
				.filter(
					([, entry]) =>
						entry.state.kind === 'queued' || entry.state.kind === 'running',
				)
				.map(([questId, entry]) => ({ questId, account: entry.account }))
		},
		canComplete(quest: Quest): boolean {
			return quest.tasks.some(
				task => SUPPORTED_TASKS.has(task.name) && supportsTask(task),
			)
		},
		canQueue(quest: Quest): boolean {
			const task = completionTask(quest)
			return Boolean(task && supportsTask(task))
		},
		stopAll() {
			for (const questId of entries.keys()) stop(questId)
		},
		dispose() {
			started = false
			for (const questId of entries.keys()) stop(questId)
			entries.clear()
			notify()
		},
		check() {
			for (const [questId, entry] of entries) {
				if (!isAlive(entry)) stop(questId)
			}
		},
		queue(quest: Quest) {
			const account = currentAccount()
			if (!completionAllowed(activeSettings)) {
				throw new Error(
					'Enable Allow Auto-Completion in Questly settings before starting a quest.',
				)
			}
			if (!isWebSessionValid(activeSettings, account)) {
				throw new Error(
					'Sign in to the web session in Questly settings first.',
				)
			}
			const task = completionTask(quest)
			if (!started || !account || AppState.currentState !== 'active') {
				throw new Error('Keep Discord open and signed in to complete quests.')
			}
			if (quest.status !== 'active') {
				throw new Error('Accept this quest in Discord first.')
			}
			if (!task) {
				throw new Error(
					`No supported incomplete task found: ${quest.tasks.map(t => t.name).join(', ') || 'no tasks'}.`,
				)
			}
			if (!supportsTask(task)) {
				throw new Error(
					`Could not find Discord's ${task.name} action. Open the quest's detail screen, then retry.`,
				)
			}

			const existing = entries.get(quest.id)
			if (
				existing &&
				(existing.state.kind === 'running' || existing.state.kind === 'queued')
			) {
				return
			}
			entries.set(quest.id, {
				account,
				state: {
					kind: 'queued',
					progress: currentProgress(account, quest.id, task),
					target: task.target,
				},
				abort: new AbortController(),
			})
			notify()
			reschedule()
		},
	}
}

export const completion = createCompletionController()

function shouldAutoComplete(quest: Quest, settings: Settings): boolean {
	return (
		quest.status === 'active' &&
		!settings.ignored.includes(quest.id) &&
		quest.tasks.some(
			task =>
				task.name in QuestTypes &&
				settings.autoTypes[task.name] === true &&
				task.progress < task.target,
		)
	)
}

function savedQuestIds(settings: Settings, accountId: string | undefined): string[] {
	return settings.resumeInterrupted && accountId
		? (settings.resumeByAccount[accountId]?.questIds ?? [])
		: []
}

function resumableQuests(ids: string[], quests: Quest[]): Quest[] {
	const set = new Set(ids)
	return quests.filter(q => set.has(q.id) && q.status === 'active')
}

export function startCompletionLifecycle(
	cleanup: (...fns: (() => void)[]) => void,
	jsonStorage: JsonStorage<Settings>,
	reportError: (error: Error) => void,
) {
	errorReporter = reportError
	cleanup(() => {
		errorReporter = undefined
	})

	let settings = normalizeSettings(jsonStorage.cache)
	let activeAccount: string | undefined
	let resumeSet = new Set<string>()
	let lastSavedSig = ''
	let refreshedAccount: string | undefined
	let refreshing = false
	let lastRefreshTry = 0
	let suppressSave = false
	let saveChain = Promise.resolve()

	const applySettings = (next: Settings) => {
		activeSettings = next
		if (completionAllowed(next) && isWebSessionValid(next, currentAccount())) {
			completion.reschedule()
		} else {
			completion.stopAll()
		}
	}

	applySettings(settings)
	completion.start()

	function persistResume() {
		if (suppressSave || !activeAccount) return
		const ids = settings.resumeInterrupted
			? [
					...new Set([
						...resumeSet,
						...completion
							.pending()
							.filter(item => item.account === activeAccount)
							.map(item => item.questId),
					]),
				].sort()
			: []
		const sig = JSON.stringify([activeAccount, ids])
		if (sig === lastSavedSig) return
		lastSavedSig = sig
		const acc = activeAccount
		saveChain = saveChain
			.then(() =>
				jsonStorage.set({
					resumeByAccount: { [acc]: { updatedAt: Date.now(), questIds: ids } },
				}),
			)
			.catch(reportError)
	}

	function checkAccountAndReset(reasonIfSwitched?: string) {
		const nextAccount = currentAccount()
		const boundAccount = settings.webSessionAccountId

		// Logout or account switch: immediately invalidate and reset the web session.
		if (!nextAccount) {
			if (settings.webSessionReady || boundAccount) {
				resetWebSession()
			}
			return nextAccount
		}

		if (
			(settings.webSessionReady && !boundAccount) ||
			(boundAccount && boundAccount !== nextAccount)
		) {
			resetWebSession(
				reasonIfSwitched ??
					'Discord account changed. Sign in to Questly again in settings.',
			)
		}

		return nextAccount
	}

	const unsubCompletion = completion.subscribe(persistResume)
	cleanup(
		jsonStorage.subscribe(() => {
			settings = normalizeSettings(jsonStorage.cache)
			if (!settings.resumeInterrupted) resumeSet.clear()
			applySettings(settings)
			persistResume()
		}),
	)

	patchVideoFocus(
		cleanup,
		() => completionAllowed(settings) && settings.preventVideoPausing,
	)

	// Listen to Discord auth/account Flux events for immediate session reset.
	cleanup(
		onFluxEventDispatched<any>('LOGOUT', payload => {
			resetWebSession()
			return payload
		}),
		onFluxEventDispatched<any>('CONNECTION_OPEN', payload => {
			checkAccountAndReset()
			return payload
		}),
		onFluxEventDispatched<any>('MULTI_ACCOUNT_SWITCH_SUCCESS', payload => {
			checkAccountAndReset(
				'Switched Discord accounts. Sign in to Questly again in settings.',
			)
			return payload
		}),
		onFluxEventDispatched<any>('CURRENT_USER_UPDATE', payload => {
			checkAccountAndReset()
			return payload
		}),
	)

	function tick() {
		try {
			const accountId = checkAccountAndReset()
			if (activeAccount !== accountId) {
				suppressSave = true
				completion.check()
				suppressSave = false
				activeAccount = accountId
				resumeSet = new Set(savedQuestIds(settings, activeAccount))
				lastSavedSig = ''
				lastRefreshTry = 0
			}

			if (
				!activeAccount ||
				AppState.currentState !== 'active' ||
				!completionAllowed(settings) ||
				!isWebSessionValid(settings, activeAccount)
			) {
				return
			}

			completion.check()
			const snapshot = readQuests()
			if (!snapshot.available) return

			if (
				(resumeSet.size > 0 ||
					Object.values(settings.autoTypes).some(Boolean)) &&
				refreshedAccount !== activeAccount
			) {
				if (!refreshing && Date.now() - lastRefreshTry > 30_000) {
					refreshing = true
					lastRefreshTry = Date.now()
					const targetAcc = activeAccount
					refreshQuests()
						.then(() => {
							if (currentAccount() === targetAcc) refreshedAccount = targetAcc
						})
						.catch(() => {})
						.finally(() => {
							refreshing = false
							tick()
						})
				}
				return
			}

			if (snapshot.quests.length === 0) return

			suppressSave = true
			try {
				for (const quest of snapshot.quests) {
					if (quest.status !== 'active' && quest.status !== 'available') {
						resumeSet.delete(quest.id)
					}
				}
				for (const quest of resumableQuests([...resumeSet], snapshot.quests)) {
					if (completion.canQueue(quest)) {
						resumeSet.delete(quest.id)
						const st = completion.state(quest.id)
						if (!st || st.kind === 'stopped') completion.queue(quest)
					}
				}
				for (const quest of snapshot.quests) {
					if (
						shouldAutoComplete(quest, settings) &&
						!completion.state(quest.id) &&
						completion.canQueue(quest)
					) {
						completion.queue(quest)
					}
				}
			} finally {
				suppressSave = false
			}
			persistResume()
		} catch (error) {
			suppressSave = false
			reportError(error instanceof Error ? error : new Error(String(error)))
		}
	}

	const appStateSub = AppState.addEventListener('change', state => {
		if (state !== 'active') {
			if (settings.resumeInterrupted) {
				for (const item of completion.pending()) {
					if (item.account === activeAccount) resumeSet.add(item.questId)
				}
			}
			suppressSave = true
			completion.stopAll()
			suppressSave = false
			persistResume()
		} else {
			tick()
		}
	})

	const timer = setInterval(tick, 5000)
	tick()

	cleanup(() => {
		clearInterval(timer)
		appStateSub.remove()
		persistResume()
		unsubCompletion()
		completion.dispose()
	})
}
