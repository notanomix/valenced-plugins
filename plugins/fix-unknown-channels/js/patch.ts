import { Dispatcher } from '@valenced/discord/common/flux'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withName, withProps } from '@valenced/modules/finders/filters'
import { before } from '@valenced/patcher'
import type { Settings } from './state'

const CHANNEL_MENTION_RE = /<#(\d{17,22})>/g
const CHANNEL_LINK_RE =
	/https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(?:\d+|@me)\/(\d{17,22})/g

const THREAD_TYPES = new Set([10, 11, 12])
const FAILED_COOLDOWN_MS = 10 * 60 * 1000
const FETCH_SPACING_MS = 150
const MAX_CONCURRENT = 2
const MAX_CACHE_ENTRIES = 600

interface WaitingMessage {
	channelId: string
	messageId: string
	guildId?: string
}

let restApi: any = null
let channelActions: any = null

const inFlight = new Set<string>()
const queued = new Set<string>()
const queue: string[] = []
const failedAt = new Map<string, number>()
const waitingByTarget = new Map<string, Map<string, WaitingMessage>>()

let activeFetches = 0
let drainTimer: ReturnType<typeof setTimeout> | null = null
let alive = false

export function clearFailedCache() {
	failedAt.clear()
}

function getCachedChannel(channelId: string): any {
	try {
		return (Stores as any).ChannelStore?.getChannel?.(channelId)
	} catch {
		return undefined
	}
}

function isChannelCached(channelId: string): boolean {
	const ch = getCachedChannel(channelId)
	return Boolean(ch && ch.id)
}

function trimMap<K, V>(map: Map<K, V>, max: number) {
	if (map.size <= max) return
	const excess = map.size - max
	let removed = 0
	for (const key of map.keys()) {
		map.delete(key)
		removed++
		if (removed >= excess) break
	}
}

function extractChannelIdsFromText(text: string, includeLinks: boolean, out: Set<string>) {
	if (!text) return
	if (text.includes('<#')) {
		CHANNEL_MENTION_RE.lastIndex = 0
		let m: RegExpExecArray | null
		while ((m = CHANNEL_MENTION_RE.exec(text)) !== null) {
			if (m[1]) out.add(m[1])
		}
	}
	if (includeLinks && text.includes('/channels/')) {
		CHANNEL_LINK_RE.lastIndex = 0
		let m: RegExpExecArray | null
		while ((m = CHANNEL_LINK_RE.exec(text)) !== null) {
			if (m[1]) out.add(m[1])
		}
	}
}

function extractChannelIdsFromMessage(msg: any, includeLinks: boolean): string[] {
	if (!msg) return []
	const ids = new Set<string>()

	if (typeof msg.content === 'string') {
		extractChannelIdsFromText(msg.content, includeLinks, ids)
	}

	if (Array.isArray(msg.embeds)) {
		for (const embed of msg.embeds) {
			if (!embed) continue
			if (typeof embed.description === 'string') {
				extractChannelIdsFromText(embed.description, includeLinks, ids)
			}
			if (Array.isArray(embed.fields)) {
				for (const field of embed.fields) {
					if (typeof field?.value === 'string') {
						extractChannelIdsFromText(field.value, includeLinks, ids)
					}
				}
			}
		}
	}

	return Array.from(ids)
}

function registerWaiting(targetChannelId: string, msg: any) {
	const msgId = msg?.id
	const msgChannelId = msg?.channel_id
	if (!msgId || !msgChannelId) return

	let bucket = waitingByTarget.get(targetChannelId)
	if (!bucket) {
		bucket = new Map()
		waitingByTarget.set(targetChannelId, bucket)
		trimMap(waitingByTarget, MAX_CACHE_ENTRIES)
	}
	const key = `${msgChannelId}:${msgId}`
	if (!bucket.has(key)) {
		const hostChannel = getCachedChannel(msgChannelId)
		bucket.set(key, {
			channelId: msgChannelId,
			messageId: msgId,
			guildId: msg.guild_id ?? hostChannel?.guild_id,
		})
	}
}

function redrawWaitingMessages(targetChannelId: string) {
	const bucket = waitingByTarget.get(targetChannelId)
	if (!bucket) return
	waitingByTarget.delete(targetChannelId)

	// Defer redraw slightly so ChannelStore finishes processing the dispatch first
	setTimeout(() => {
		if (!alive) return
		for (const item of bucket.values()) {
			try {
				Dispatcher.dispatch({
					type: 'MESSAGE_UPDATE',
					guildId: item.guildId,
					message: {
						id: item.messageId,
						channel_id: item.channelId,
					},
				} as any)
			} catch {
				// Ignore
			}
		}
	}, 30)
}

function injectChannelIntoStore(ch: any) {
	if (!ch?.id) return
	try {
		if (THREAD_TYPES.has(Number(ch.type))) {
			Dispatcher.dispatch({
				type: 'THREAD_CREATE',
				channel: ch,
				isNewlyCreated: false,
			} as any)
		} else {
			Dispatcher.dispatch({
				type: 'CHANNEL_UPDATES',
				channels: [ch],
			} as any)
		}
	} catch {
		// Ignore
	}
}

async function fetchSingleChannel(targetId: string): Promise<boolean> {
	if (isChannelCached(targetId)) return true

	// Try Discord's native fetchChannel action first if present
	if (typeof channelActions?.fetchChannel === 'function') {
		try {
			const res = await channelActions.fetchChannel(targetId)
			if (isChannelCached(targetId)) return true
			if (res?.id) {
				injectChannelIntoStore(res)
				return isChannelCached(targetId)
			}
		} catch {
			// Fall through to RestAPI
		}
	}

	// Fallback: Discord's authenticated RestAPI
	if (typeof restApi?.get === 'function') {
		try {
			const res = await restApi.get({
				url: `/channels/${targetId}`,
				rejectWithError: true,
			})
			const ch = res?.body ?? res
			if (ch?.id) {
				injectChannelIntoStore(ch)
				return true
			}
		} catch {
			return false
		}
	}

	return false
}

function scheduleDrain(delayMs = 0) {
	if (!alive || drainTimer) return
	drainTimer = setTimeout(() => {
		drainTimer = null
		drainQueue()
	}, delayMs)
}

function drainQueue() {
	if (!alive) return
	while (activeFetches < MAX_CONCURRENT && queue.length > 0) {
		const nextId = queue.shift()!
		queued.delete(nextId)

		if (isChannelCached(nextId)) {
			redrawWaitingMessages(nextId)
			continue
		}

		const lastFail = failedAt.get(nextId)
		if (lastFail && Date.now() - lastFail < FAILED_COOLDOWN_MS) {
			waitingByTarget.delete(nextId)
			continue
		}

		activeFetches++
		inFlight.add(nextId)

		fetchSingleChannel(nextId)
			.then(ok => {
				if (ok) {
					failedAt.delete(nextId)
					redrawWaitingMessages(nextId)
				} else {
					failedAt.set(nextId, Date.now())
					trimMap(failedAt, MAX_CACHE_ENTRIES)
					waitingByTarget.delete(nextId)
				}
			})
			.catch(() => {
				failedAt.set(nextId, Date.now())
				trimMap(failedAt, MAX_CACHE_ENTRIES)
				waitingByTarget.delete(nextId)
			})
			.finally(() => {
				inFlight.delete(nextId)
				activeFetches--
				if (queue.length > 0) {
					scheduleDrain(FETCH_SPACING_MS)
				}
			})
	}
}

function inspectMessage(msg: any, settings: Settings) {
	if (!settings.enabled || !msg) return
	const ids = extractChannelIdsFromMessage(msg, settings.resolveLinks)
	if (ids.length === 0) return

	for (const id of ids) {
		if (isChannelCached(id)) continue

		const lastFail = failedAt.get(id)
		if (lastFail && Date.now() - lastFail < FAILED_COOLDOWN_MS) continue

		registerWaiting(id, msg)

		if (!inFlight.has(id) && !queued.has(id)) {
			queued.add(id)
			queue.push(id)
			scheduleDrain(25)
		}
	}
}

export function patchFixUnknownChannels(
	getSettings: () => Settings,
	cleanup: (...callbacks: Array<() => void>) => void,
) {
	alive = true

	cleanup(() => {
		alive = false
		if (drainTimer) {
			clearTimeout(drainTimer)
			drainTimer = null
		}
		queue.length = 0
		queued.clear()
		inFlight.clear()
		waitingByTarget.clear()
	})

	// Locate Discord's RestAPI client
	cleanup(
		getModules(withProps('get', 'post', 'put', 'del'), (mod: any) => {
			if (typeof mod?.get === 'function' && !restApi) {
				restApi = mod
			}
		}),
	)

	// Locate optional native ChannelActions.fetchChannel
	cleanup(
		getModules(withProps('fetchChannel'), (mod: any) => {
			if (typeof mod?.fetchChannel === 'function' && !channelActions) {
				channelActions = mod
			}
		}),
	)

	// 1. Scan loaded message batches (opening or scrolling channels/forums/threads)
	cleanup(
		onFluxEventDispatched<any>('LOAD_MESSAGES_SUCCESS', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && Array.isArray(payload?.messages)) {
				for (const msg of payload.messages) {
					inspectMessage(msg, settings)
				}
			}
			return payload
		}),
	)

	// 2. Scan new incoming messages
	cleanup(
		onFluxEventDispatched<any>('MESSAGE_CREATE', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && payload?.message) {
				inspectMessage(payload.message, settings)
			}
			return payload
		}),
	)

	// 3. Scan edited messages
	cleanup(
		onFluxEventDispatched<any>('MESSAGE_UPDATE', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && payload?.message && typeof payload.message.content === 'string') {
				inspectMessage(payload.message, settings)
			}
			return payload
		}),
	)

	// 4. Scan rendered rows so already-loaded messages also resolve immediately
	cleanup(
		getModules(withName<any>('RowManager'), ({ prototype }: any) => {
			if (typeof prototype?.generate !== 'function') return
			cleanup(
				before(prototype, 'generate', (args: any[]) => {
					const row = args[0]
					if (row?.rowType === 1 && row?.message) {
						inspectMessage(row.message, getSettings())
					}
					return args
				}),
			)
		}),
	)
}
