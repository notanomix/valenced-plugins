import { ToastActionCreators } from '@valenced/discord/actions'
import { Dispatcher } from '@valenced/discord/common/flux'
import { Stores } from '@valenced/discord/flux'

export const MANAGE_CHANNELS_BIT = 1n << 4n
export const FLAG_HIDE_MEDIA_DOWNLOAD = 1 << 15
export const FLAG_IS_SPOILER_CHANNEL = 1 << 21

export const SPOILER_SUPPORTED_TYPES = new Set([0, 2, 5, 15, 16])

export const CHANNEL_TYPES = [
	{
		value: '0',
		type: 0,
		label: 'Text',
		subLabel: 'Send messages, images, GIFs, emoji, opinions, and puns',
	},
	{
		value: '2',
		type: 2,
		label: 'Voice',
		subLabel: 'Hang out together with voice, video, and screen share',
	},
	{
		value: '5',
		type: 5,
		label: 'Announcement',
		subLabel: 'Post updates for servers following this channel',
	},
	{
		value: '15',
		type: 15,
		label: 'Forum',
		subLabel: 'Create organized spaces for discussions',
	},
	{
		value: '16',
		type: 16,
		label: 'Media',
		subLabel: 'Share images, videos, and files in posts',
	},
] as const

export function showToast(text: string, variant: 'default' | 'success' | 'critical' = 'default') {
	try {
		;(ToastActionCreators as any)?.open?.('spoiler-channel-creation-toast', { text, variant })
	} catch {
		try {
			;(ToastActionCreators as any)?.open?.({
				key: 'spoiler-channel-creation-toast',
				content: text,
			})
		} catch {
			// Ignore
		}
	}
}

export function getChannel(channelId: string): any {
	try {
		return (Stores as any).ChannelStore?.getChannel?.(channelId)
	} catch {
		return undefined
	}
}

export function getGuild(guildId: string): any {
	try {
		return (Stores as any).GuildStore?.getGuild?.(guildId)
	} catch {
		return undefined
	}
}

export function canManageChannels(target: any): boolean {
	if (!target) return false
	const permStore = (Stores as any).PermissionStore
	if (typeof permStore?.can !== 'function') return false
	try {
		return Boolean(permStore.can(MANAGE_CHANNELS_BIT, target))
	} catch {
		try {
			return Boolean(permStore.can(Number(MANAGE_CHANNELS_BIT), target))
		} catch {
			return false
		}
	}
}

export function hasFlag(channel: any, flag: number): boolean {
	return (Number(channel?.flags ?? 0) & flag) === flag
}

export function listGuildCategories(guildId: string): Array<{ id: string; name: string }> {
	try {
		const gcStore = (Stores as any).GuildChannelStore
		const bucket = gcStore?.getChannels?.(guildId)
		const raw: any[] = []
		if (bucket && typeof bucket === 'object') {
			for (const list of Object.values(bucket)) {
				if (Array.isArray(list)) {
					for (const entry of list) {
						const ch = entry?.channel ?? entry
						if (ch?.id && Number(ch.type) === 4) raw.push(ch)
					}
				}
			}
		}
		if (raw.length === 0) {
			const byGuild = (Stores as any).ChannelStore?.getMutableGuildChannelsForGuild?.(guildId)
			if (byGuild && typeof byGuild === 'object') {
				for (const ch of Object.values(byGuild) as any[]) {
					if (ch?.id && Number(ch.type) === 4) raw.push(ch)
				}
			}
		}
		const seen = new Set<string>()
		return raw
			.filter(ch => {
				const id = String(ch.id)
				if (seen.has(id)) return false
				seen.add(id)
				return true
			})
			.sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
			.map(ch => ({ id: String(ch.id), name: String(ch.name ?? 'Category') }))
	} catch {
		return []
	}
}

export function formatChannelNameForType(raw: string, type: number): string {
	const trimmed = raw.trim()
	if (!trimmed) return ''
	if (type === 2 || type === 13) return trimmed
	return trimmed
		.toLowerCase()
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-+|-+$/g, '')
}

function getAuthToken(): string | undefined {
	try {
		return (Stores as any).AuthenticationStore?.getToken?.()
	} catch {
		return undefined
	}
}

export async function patchChannel(
	channelId: string,
	body: Record<string, any>,
): Promise<{ ok: boolean; channel?: any; error?: string }> {
	const token = getAuthToken()
	if (!token) return { ok: false, error: 'Missing auth token' }

	try {
		const resp = await fetch(`https://discord.com/api/v9/channels/${channelId}`, {
			method: 'PATCH',
			headers: {
				Authorization: token,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})
		const data = await resp.json().catch(() => ({}))
		if (!resp.ok) {
			return { ok: false, error: data?.message ?? `Error ${resp.status}` }
		}
		if (data?.id) {
			try {
				Dispatcher.dispatch({ type: 'CHANNEL_UPDATES', channels: [data] } as any)
			} catch {
				// Ignore
			}
		}
		return { ok: true, channel: data }
	} catch (e: any) {
		return { ok: false, error: String(e?.message ?? 'Request failed') }
	}
}

export async function createGuildChannel(
	guildId: string,
	payload: {
		name: string
		type: number
		parent_id?: string | null
		flags?: number
		nsfw?: boolean
	},
): Promise<{ ok: boolean; channel?: any; error?: string }> {
	const token = getAuthToken()
	if (!token) return { ok: false, error: 'Missing auth token' }

	try {
		const resp = await fetch(`https://discord.com/api/v9/guilds/${guildId}/channels`, {
			method: 'POST',
			headers: {
				Authorization: token,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(payload),
		})
		const data = await resp.json().catch(() => ({}))
		if (!resp.ok) {
			return { ok: false, error: data?.message ?? `Error ${resp.status}` }
		}
		if (data?.id) {
			try {
				Dispatcher.dispatch({ type: 'CHANNEL_CREATE', channel: data } as any)
			} catch {
				// Ignore
			}
		}
		return { ok: true, channel: data }
	} catch (e: any) {
		return { ok: false, error: String(e?.message ?? 'Request failed') }
	}
}
