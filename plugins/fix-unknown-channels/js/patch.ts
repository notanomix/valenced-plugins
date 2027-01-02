import { Dispatcher } from '@valenced/discord/common/flux'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withName } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import type { Settings } from './state'

const CHANNEL_MENTION_RE = /<#(\d{17,22})>/g
const CHANNEL_LINK_RE =
	/https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(?:\d+|@me)\/(\d{17,22})/g

const THREAD_TYPES = new Set([10, 11, 12])
const FAILED_COOLDOWN_MS = 10 * 60 * 1000
const FETCH_SPACING_MS = 200
const MAX_CONCURRENT = 2
const MAX_CACHE_ENTRIES = 600

interface WaitingMessage {
	channelId: string
	messageId: string
	guildId?: string
}

interface ResolvedChannel {
	id: string
	name: string
	type?: number
}

const resolvedChannels = new Map<string, ResolvedChannel>()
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

function getStoreChannel(channelId: string): any {
	try {
		return (Stores as any).ChannelStore?.getChannel?.(channelId)
	} catch {
		return undefined
	}
}

function getKnownChannelName(channelId: string): string | null {
	const local = resolvedChannels.get(channelId)
	if (local?.name) return local.name
	const storeCh = getStoreChannel(channelId)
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
	}
}

function extractChannelIdsFromMessage(msg: any, includeLinks: boolean, out: Set<string>) {
	if (!msg) return
	if (msg.content) extractIdsFromAst(msg.content, includeLinks, out)

	if (Array.isArray(msg.embeds)) {
		for (const embed of msg.embeds) {
			if (!embed) continue
			if (embed.description) extractIdsFromAst(embed.description, includeLinks, out)
			if (Array.isArray(embed.fields)) {
				for (const field of embed.fields) {
					if (field?.value) extractIdsFromAst(field.value, includeLinks, out)
				}
			}
		}
	}

	if (msg.referenced_message) {
		extractChannelIdsFromMessage(msg.referenced_message, includeLinks, out)
	}

	const snapshots = msg.messageSnapshots ?? msg.message_snapshots
	if (Array.isArray(snapshots)) {
		for (const snap of snapshots) {
			if (snap?.message) {
				extractChannelIdsFromMessage(snap.message, includeLinks, out)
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
		const host = getStoreChannel(msgChannelId)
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
	}, 40)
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

function getAuthToken(): string | undefined {
	try {
		return (Stores as any).AuthenticationStore?.getToken?.()
	} catch {
		return undefined
	}
}

async function fetchSingleChannel(targetId: string): Promise<'ok' | 'fail' | number> {
	if (getKnownChannelName(targetId)) return 'ok'

	const token = getAuthToken()
	if (!token || typeof fetch !== 'function') return 'fail'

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
		if (!ch?.id || !ch?.name) return 'fail'

		resolvedChannels.set(String(ch.id), {
			id: String(ch.id),
			name: String(ch.name),
			type: typeof ch.type === 'number' ? ch.type : undefined,
		})
		trimMap(resolvedChannels, MAX_CACHE_ENTRIES)
		injectChannelIntoStore(ch)
		return 'ok'
	} catch {
		return 'fail'
	}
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
		scheduleDrain(25)
	}
}

function inspectMessage(msg: any, settings: Settings) {
	if (!settings.enabled || !msg) return
	const msgId = msg.id
	const msgChannelId = msg.channel_id ?? msg.channelId
	if (!msgId || !msgChannelId) return

	const ids = new Set<string>()
	extractChannelIdsFromMessage(msg, settings.resolveLinks, ids)
	for (const id of ids) {
		enqueueUnknown(id, String(msgChannelId), String(msgId), msg.guild_id ?? msg.guildId)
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
		let changed = false
		const mapped = content.map(child => {
			if (!child || typeof child !== 'object') return child
			if (child.type === 'em' && child.content) {
				const inner = replaceUnknownText(child.content, realName)
				if (inner !== child.content) {
					changed = true
					return Array.isArray(inner) && inner.length === 1
						? inner[0]
						: { type: 'text', content: realName }
				}
			}
			if (child.type === 'text' && typeof child.content === 'string') {
				const next = replaceUnknownText(child.content, realName)
				if (next !== child.content) {
					changed = true
					return { ...child, content: next }
				}
			}
			if (child.content) {
				const next = replaceUnknownText(child.content, realName)
				if (next !== child.content) {
					changed = true
					return { ...child, content: next }
				}
			}
			return child
		})
		return changed ? mapped : content
	}
	return content
}

function patchAstNodes(
	nodes: any,
	msgChannelId: string,
	msgId: string,
	guildId: string | undefined,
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
			const childNext = patchAstNodes(node.content, msgChannelId, msgId, guildId)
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

	// Zero synchronous store access or broad module scans on startup!
	cleanup(
		onFluxEventDispatched<any>('LOAD_MESSAGES_SUCCESS', (payload: any) => {
			try {
				const settings = getSettings()
				if (settings.enabled && Array.isArray(payload?.messages)) {
					for (const msg of payload.messages) inspectMessage(msg, settings)
				}
			} catch {
				// Never block Discord dispatch
			}
			return payload
		}),
		onFluxEventDispatched<any>('MESSAGE_CREATE', (payload: any) => {
			try {
				const settings = getSettings()
				if (settings.enabled && payload?.message) inspectMessage(payload.message, settings)
			} catch {
				// Never block Discord dispatch
			}
			return payload
		}),
		onFluxEventDispatched<any>('MESSAGE_UPDATE', (payload: any) => {
			try {
				const settings = getSettings()
				if (settings.enabled && payload?.message && typeof payload.message.content === 'string') {
					inspectMessage(payload.message, settings)
				}
			} catch {
				// Never block Discord dispatch
			}
			return payload
		}),
		getModules(withName<any>('RowManager'), ({ prototype }: any) => {
			if (typeof prototype?.generate !== 'function') return
			cleanup(
				instead(prototype, 'generate', function (this: any, args: any[], original: any) {
					const row = original.apply(this, args)
					try {
						const settings = getSettings()
						if (!settings.enabled || row?.type !== 1 || !row?.message) return row

						const input = args[0]
						if (input?.rowType === 1 && input?.message) {
							inspectMessage(input.message, settings)
						}

						const msg = row.message
						const msgId = String(msg.id ?? input?.message?.id ?? '')
						const msgChannelId = String(msg.channelId ?? input?.message?.channel_id ?? '')
						const guildId = input?.message?.guild_id

						if (changedMessages.delete(msgId)) {
							row.changeType = 2
						}

						if (msgId && msgChannelId && Array.isArray(msg.content)) {
							const patched = patchAstNodes(msg.content, msgChannelId, msgId, guildId)
							if (patched !== msg.content) {
								msg.content = patched
								row.changeType = 2
							}
						}
					} catch {
						// Never break row rendering
					}
					return row
				}),
			)
		}),
	)
}
