import { Dispatcher } from '@valenced/discord/common/flux'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withName, withProps } from '@valenced/modules/finders/filters'
import { after, instead } from '@valenced/patcher'
import type { Settings } from './state'

const CHANNEL_MENTION_RE = /<#(\d{17,22})>/g
const CHANNEL_LINK_RE =
	/https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(?:\d+|@me)\/(\d{17,22})/g

const THREAD_TYPES = new Set([10, 11, 12])
const FAILED_COOLDOWN_MS = 10 * 60 * 1000
const FETCH_SPACING_MS = 160
const MAX_CONCURRENT = 2
const MAX_CACHE_ENTRIES = 800

interface WaitingMessage {
	channelId: string
	messageId: string
	guildId?: string
}

let restApi: any = null
let channelActions: any = null
let tokenGetter: (() => string | undefined) | null = null

const resolvedChannels = new Map<string, any>()
const changedMessages = new Set<string>()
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

function getStoreChannelRaw(channelId: string): any {
	try {
		return (Stores as any).ChannelStore?.getChannel?.(channelId)
	} catch {
		return undefined
	}
}

function buildChannelRecord(ch: any): any {
	const id = String(ch.id)
	const name = String(ch.name ?? '')
	const type = Number(ch.type ?? 0)
	const guild_id = ch.guild_id ? String(ch.guild_id) : undefined
	const parent_id = ch.parent_id ? String(ch.parent_id) : undefined
	const flags = Number(ch.flags ?? 0)
	const threadMetadata = ch.thread_metadata ?? ch.threadMetadata
	const isThreadType = THREAD_TYPES.has(type)

	const isParentForum = () => {
		if (!parent_id) return false
		const parent = getStoreChannelRaw(parent_id) ?? resolvedChannels.get(parent_id)
		return parent?.type === 15 || parent?.type === 16
	}

	return {
		...ch,
		id,
		name,
		type,
		guild_id,
		parent_id,
		flags,
		threadMetadata,
		ownerId: ch.owner_id ?? ch.ownerId,
		getGuildId: () => guild_id ?? null,
		isThread: () => isThreadType,
		isActiveThread: () => isThreadType && !threadMetadata?.archived,
		isArchivedThread: () => isThreadType && Boolean(threadMetadata?.archived),
		isForumPost: () => (type === 11 || type === 12) && isParentForum(),
		isForumChannel: () => type === 15,
		isMediaChannel: () => type === 16,
		isForumLikeChannel: () => type === 15 || type === 16,
		isPrivate: () => type === 1 || type === 3,
		isDM: () => type === 1,
		isGroupDM: () => type === 3,
		isMultiUserDM: () => type === 3,
		isGuildVoice: () => type === 2,
		isGuildStageVoice: () => type === 13,
		isVocal: () => type === 2 || type === 13,
		isCategory: () => type === 4,
		isAnnouncementChannel: () => type === 5,
		isDirectory: () => type === 14,
		isNSFW: () => Boolean(ch.nsfw),
		isSystemDM: () => false,
		isManaged: () => false,
		hasFlag: (flag: number) => (flags & flag) === flag,
		toString: () => name,
	}
}

function getKnownChannelName(channelId: string): string | null {
	const local = resolvedChannels.get(channelId)
	if (local?.name) return String(local.name)
	const storeCh = getStoreChannelRaw(channelId)
	if (storeCh?.name) return String(storeCh.name)
	return null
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

function extractIdsFromText(text: string, includeLinks: boolean, out: Set<string>) {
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

function extractIdsFromAst(nodes: any, includeLinks: boolean, out: Set<string>) {
	if (!nodes) return
	if (typeof nodes === 'string') {
		extractIdsFromText(nodes, includeLinks, out)
		return
	}
	if (Array.isArray(nodes)) {
		for (const item of nodes) {
			extractIdsFromAst(item, includeLinks, out)
		}
		return
	}
	if (typeof nodes === 'object') {
		if (typeof nodes.channelId === 'string' && /^\d{17,22}$/.test(nodes.channelId)) {
			out.add(nodes.channelId)
		}
		if (typeof nodes.target === 'string' && includeLinks) {
			extractIdsFromText(nodes.target, includeLinks, out)
		}
		if (nodes.content) extractIdsFromAst(nodes.content, includeLinks, out)
		if (nodes.items) extractIdsFromAst(nodes.items, includeLinks, out)
	}
}

function extractChannelIdsFromSingleMessage(msg: any, includeLinks: boolean, out: Set<string>) {
	if (!msg) return
	if (msg.content) extractIdsFromAst(msg.content, includeLinks, out)

	if (Array.isArray(msg.embeds)) {
		for (const embed of msg.embeds) {
			if (!embed) continue
			if (embed.title) extractIdsFromAst(embed.title, includeLinks, out)
			if (embed.description) extractIdsFromAst(embed.description, includeLinks, out)
			if (Array.isArray(embed.fields)) {
				for (const field of embed.fields) {
					if (field?.value) extractIdsFromAst(field.value, includeLinks, out)
				}
			}
		}
	}

	// Replied-to message
	if (msg.referenced_message) {
		extractChannelIdsFromSingleMessage(msg.referenced_message, includeLinks, out)
	}
	if (msg.messageReference?.channel_id && /^\d{17,22}$/.test(String(msg.messageReference.channel_id))) {
		out.add(String(msg.messageReference.channel_id))
	}

	// Forwarded message snapshots
	const snapshots = msg.messageSnapshots ?? msg.message_snapshots
	if (Array.isArray(snapshots)) {
		for (const snap of snapshots) {
			if (snap?.message) {
				extractChannelIdsFromSingleMessage(snap.message, includeLinks, out)
			}
		}
	}
}

function registerWaiting(
	targetChannelId: string,
	msgChannelId: string,
	msgId: string,
	guildId?: string,
) {
	if (!msgId || !msgChannelId) return
	let bucket = waitingByTarget.get(targetChannelId)
	if (!bucket) {
		bucket = new Map()
		waitingByTarget.set(targetChannelId, bucket)
		trimMap(waitingByTarget, MAX_CACHE_ENTRIES)
	}
	const key = `${msgChannelId}:${msgId}`
	if (!bucket.has(key)) {
		const host = getStoreChannelRaw(msgChannelId)
		bucket.set(key, {
			channelId: msgChannelId,
			messageId: msgId,
			guildId: guildId ?? host?.guild_id,
		})
	}
}

function redrawWaitingMessages(targetChannelId: string) {
	const bucket = waitingByTarget.get(targetChannelId)
	if (!bucket) return
	waitingByTarget.delete(targetChannelId)

	setTimeout(() => {
		if (!alive) return
		for (const item of bucket.values()) {
			changedMessages.add(item.messageId)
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
	}, 35)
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

function saveResolved(ch: any): boolean {
	if (!ch?.id || !ch?.name) return false
	const record = buildChannelRecord(ch)
	resolvedChannels.set(record.id, record)
	trimMap(resolvedChannels, MAX_CACHE_ENTRIES)
	injectChannelIntoStore(ch)
	return true
}

function getAuthToken(): string | undefined {
	try {
		const fromStore = (Stores as any).AuthenticationStore?.getToken?.()
		if (fromStore) return fromStore
	} catch {
		// Fall through
	}
	try {
		return tokenGetter?.()
	} catch {
		return undefined
	}
}

async function fetchSingleChannel(targetId: string): Promise<'ok' | 'fail' | number> {
	if (getKnownChannelName(targetId)) return 'ok'

	// 1. Discord's real RestAPI module
	if (typeof restApi?.get === 'function') {
		try {
			const res = await restApi.get({
				url: `/channels/${targetId}`,
				rejectWithError: true,
			})
			const ch = res?.body ?? res
			if (saveResolved(ch)) return 'ok'
		} catch (err: any) {
			const status = Number(err?.status ?? 0)
			if (status === 429) {
				const retryAfter = Number(err?.body?.retry_after ?? 1.5)
				return Math.max(500, Math.ceil(retryAfter * 1000))
			}
			if (status === 403 || status === 404) return 'fail'
		}
	}

	// 2. Optional native ChannelActions.fetchChannel
	if (typeof channelActions?.fetchChannel === 'function') {
		try {
			const res = await channelActions.fetchChannel(targetId)
			const storeCh = getStoreChannelRaw(targetId)
			if (storeCh?.name && saveResolved(storeCh)) return 'ok'
			if (saveResolved(res)) return 'ok'
		} catch {
			// Fall through
		}
	}

	// 3. Direct Discord REST API fallback with AuthenticationStore token
	const token = getAuthToken()
	if (token && typeof fetch === 'function') {
		try {
			const resp = await fetch(`https://discord.com/api/v9/channels/${targetId}`, {
				method: 'GET',
				headers: { Authorization: token },
			})
			if (resp.status === 429) {
				const body = await resp.json().catch(() => ({}))
				const retryAfter = Number(body?.retry_after ?? 1.5)
				return Math.max(500, Math.ceil(retryAfter * 1000))
			}
			if (!resp.ok) return 'fail'
			const ch = await resp.json()
			if (saveResolved(ch)) return 'ok'
		} catch {
			return 'fail'
		}
	}

	return 'fail'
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

		if (getKnownChannelName(nextId)) {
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
			.then(result => {
				if (result === 'ok') {
					failedAt.delete(nextId)
					redrawWaitingMessages(nextId)
				} else if (typeof result === 'number') {
					// Rate limited: requeue politely after retry_after
					if (!queued.has(nextId)) {
						queued.add(nextId)
						queue.unshift(nextId)
					}
					scheduleDrain(result)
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

function enqueueUnknown(
	targetId: string,
	msgChannelId: string,
	msgId: string,
	guildId?: string,
) {
	if (getKnownChannelName(targetId)) return

	const lastFail = failedAt.get(targetId)
	if (lastFail && Date.now() - lastFail < FAILED_COOLDOWN_MS) return

	registerWaiting(targetId, msgChannelId, msgId, guildId)

	if (!inFlight.has(targetId) && !queued.has(targetId)) {
		queued.add(targetId)
		queue.push(targetId)
		scheduleDrain(20)
	}
}

function inspectMessage(msg: any, settings: Settings) {
	if (!settings.enabled || !msg) return
	const msgId = msg.id
	const msgChannelId = msg.channel_id ?? msg.channelId
	if (!msgId || !msgChannelId) return

	const ids = new Set<string>()
	extractChannelIdsFromSingleMessage(msg, settings.resolveLinks, ids)
	for (const id of ids) {
		enqueueUnknown(id, String(msgChannelId), String(msgId), msg.guild_id ?? msg.guildId)
	}
}

function scanVisibleChannel(channelId: string | undefined, settings: Settings) {
	if (!channelId || !settings.enabled) return
	try {
		const bag = (Stores as any).MessageStore?.getMessages?.(channelId)
		const list = bag?._array ?? bag?.toArray?.() ?? (Array.isArray(bag) ? bag : [])
		for (const msg of list) {
			inspectMessage(msg, settings)
		}
	} catch {
		// Ignore
	}
}

function replaceUnknownText(content: any, realName: string): any {
	if (typeof content === 'string') {
		const trimmed = content.trim().toLowerCase()
		if (trimmed === 'unknown') return realName
		if (trimmed === '#unknown') return `#${realName}`
		return content
	}
	if (Array.isArray(content)) {
		return content.map(child => {
			if (!child || typeof child !== 'object') return child
			if (child.type === 'em' && child.content) {
				const inner = replaceUnknownText(child.content, realName)
				if (inner !== child.content) {
					return Array.isArray(inner) && inner.length === 1
						? inner[0]
						: { type: 'text', content: realName }
				}
			}
			if (child.type === 'text' && typeof child.content === 'string') {
				const next = replaceUnknownText(child.content, realName)
				if (next !== child.content) return { ...child, content: next }
			}
			if (child.content) {
				const next = replaceUnknownText(child.content, realName)
				if (next !== child.content) return { ...child, content: next }
			}
			return child
		})
	}
	return content
}

function patchAstNodes(
	nodes: any,
	msgChannelId: string,
	msgId: string,
	guildId: string | undefined,
	settings: Settings,
): any {
	if (!Array.isArray(nodes)) return nodes
	let mutated = false
	const next = nodes.map(node => {
		if (!node || typeof node !== 'object') return node

		const chId = typeof node.channelId === 'string' ? node.channelId : undefined
		if (chId && /^\d{17,22}$/.test(chId)) {
			const realName = getKnownChannelName(chId)
			if (realName) {
				const updatedContent = replaceUnknownText(node.content, realName)
				if (updatedContent !== node.content || node.inaccessible) {
					mutated = true
					return {
						...node,
						inaccessible: false,
						content: updatedContent,
					}
				}
			} else {
				enqueueUnknown(chId, msgChannelId, msgId, guildId)
			}
		}

		if (Array.isArray(node.content)) {
			const childNext = patchAstNodes(node.content, msgChannelId, msgId, guildId, settings)
			if (childNext !== node.content) {
				mutated = true
				return { ...node, content: childNext }
			}
		}

		return node
	})
	return mutated ? next : nodes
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
		changedMessages.clear()
	})

	// Locate Discord's real RestAPI client
	cleanup(
		getModules(withProps('getAPIBaseURL', 'get', 'post'), (mod: any) => {
			if (typeof mod?.get === 'function') restApi = mod
		}),
	)
	cleanup(
		getModules(withProps('get', 'post', 'patch', 'put', 'del'), (mod: any) => {
			if (!restApi && typeof mod?.get === 'function') restApi = mod
		}),
	)

	// Locate optional native ChannelActions.fetchChannel & token fallback
	cleanup(
		getModules(withProps('fetchChannel'), (mod: any) => {
			if (typeof mod?.fetchChannel === 'function' && !channelActions) {
				channelActions = mod
			}
		}),
	)
	cleanup(
		getModules(withProps('getToken'), (mod: any) => {
			if (typeof mod?.getToken === 'function' && !tokenGetter) {
				tokenGetter = () => mod.getToken()
			}
		}),
	)

	// Patch ChannelStore.getChannel & getBasicChannel so resolved channels work EVERYWHERE in Discord
	const channelStore = (Stores as any).ChannelStore
	if (channelStore) {
		for (const method of ['getChannel', 'getBasicChannel'] as const) {
			if (typeof channelStore[method] === 'function') {
				cleanup(
					after(channelStore, method, (result: any, args: any[]) => {
						if (result) return result
						const id = args[0]
						if (typeof id === 'string' && resolvedChannels.has(id)) {
							return resolvedChannels.get(id)
						}
						return result
					}),
				)
			}
		}
	}

	// Scan message events
	cleanup(
		onFluxEventDispatched<any>('LOAD_MESSAGES_SUCCESS', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && Array.isArray(payload?.messages)) {
				for (const msg of payload.messages) inspectMessage(msg, settings)
			}
			return payload
		}),
		onFluxEventDispatched<any>('LOAD_PINNED_MESSAGES_SUCCESS', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && Array.isArray(payload?.messages)) {
				for (const msg of payload.messages) inspectMessage(msg, settings)
			}
			return payload
		}),
		onFluxEventDispatched<any>('SEARCH_FINISH', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && Array.isArray(payload?.messages)) {
				for (const group of payload.messages) {
					if (Array.isArray(group)) {
						for (const msg of group) inspectMessage(msg, settings)
					} else {
						inspectMessage(group, settings)
					}
				}
			}
			return payload
		}),
		onFluxEventDispatched<any>('MESSAGE_CREATE', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && payload?.message) inspectMessage(payload.message, settings)
			return payload
		}),
		onFluxEventDispatched<any>('MESSAGE_UPDATE', (payload: any) => {
			const settings = getSettings()
			if (settings.enabled && payload?.message && typeof payload.message.content === 'string') {
				inspectMessage(payload.message, settings)
			}
			return payload
		}),
		onFluxEventDispatched<any>('CHANNEL_SELECT', (payload: any) => {
			if (payload?.channelId) {
				setTimeout(() => scanVisibleChannel(payload.channelId, getSettings()), 120)
			}
			return payload
		}),
	)

	// Scan current open channel right away on startup
	setTimeout(() => {
		const currentId = (Stores as any).SelectedChannelStore?.getChannelId?.()
		scanVisibleChannel(currentId, getSettings())
	}, 250)

	// Patch RowManager.prototype.generate for live repaint (row.changeType = 2) + AST fallback
	cleanup(
		getModules(withName<any>('RowManager'), ({ prototype }: any) => {
			if (typeof prototype?.generate !== 'function') return
			cleanup(
				instead(prototype, 'generate', function (this: any, args: any[], original: any) {
					const settings = getSettings()
					const input = args[0]
					if (settings.enabled && input?.rowType === 1 && input?.message) {
						inspectMessage(input.message, settings)
					}

					const row = original.apply(this, args)
					if (!settings.enabled || row?.type !== 1 || !row?.message) return row

					const msg = row.message
					const msgId = String(msg.id ?? input?.message?.id ?? '')
					const msgChannelId = String(msg.channelId ?? input?.message?.channel_id ?? '')
					const guildId = input?.message?.guild_id

					if (changedMessages.delete(msgId)) {
						row.changeType = 2
					}

					if (msgId && msgChannelId && Array.isArray(msg.content)) {
						const patched = patchAstNodes(msg.content, msgChannelId, msgId, guildId, settings)
						if (patched !== msg.content) {
							msg.content = patched
							row.changeType = 2
						}
					}

					return row
				}),
			)
		}),
	)
}
