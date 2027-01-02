import { Stores } from '@valenced/discord/flux'

export interface ReactionEmoji {
	id: string | null
	name: string
	animated: boolean
}

export interface TargetOverride {
	id: string
	kind: 'server' | 'channel' | 'dm'
	label: string
	emoji: string
}

export interface Settings {
	enabled: boolean
	autoFallback: boolean
	globalEmoji: string
	fallbackEmoji: string
	dmDefaultEmoji: string
	overrides: Record<string, TargetOverride>
}

export const DEFAULT_SETTINGS: Settings = {
	enabled: true,
	autoFallback: true,
	globalEmoji: '',
	fallbackEmoji: '❤️',
	dmDefaultEmoji: '',
	overrides: {},
}

export const STANDARD_EMOJI_CATEGORIES: Array<{ id: string; label: string; emojis: string[] }> = [
	{
		id: 'popular',
		label: 'Popular',
		emojis: [
			'❤️', '💙', '💚', '💛', '💜', '🖤', '🤍', '🩷',
			'👍', '👎', '🔥', '✨', '😂', '😭', '😍', '🥺',
			'💀', '👀', '🎉', '💯', '🙌', '🫡', '🤝', '🫶',
		],
	},
	{
		id: 'faces',
		label: 'Faces',
		emojis: [
			'😀', '😄', '😁', '😆', '😅', '🤣', '😊', '😇',
			'😉', '😌', '😎', '🥳', '😏', '😒', '🙄', '😬',
			'😮', '😲', '😱', '🤯', '🤔', '😴', '😈', '👻',
		],
	},
	{
		id: 'hearts',
		label: 'Hearts',
		emojis: [
			'💖', '💗', '💓', '💞', '💕', '💘', '💝', '🩵',
			'🩶', '🤎', '🧡', '❤️‍🔥', '👏', '✌️', '🤞', '🤟',
			'🤘', '👌', '🤙', '💪', '🙏', '🫂', '💅', '👋',
		],
	},
	{
		id: 'symbols',
		label: 'Symbols',
		emojis: [
			'⭐', '🌟', '💫', '⚡', '🌈', '☀️', '🌙', '🌸',
			'🍀', '💎', '👑', '🏆', '🎯', '🎮', '🎵', '🎬',
			'📌', '✅', '❌', '⚠️', '❓', '❗', '💤', '💬',
		],
	},
]

export function getCustomEmojiUrl(id: string): string {
	return `https://cdn.discordapp.com/emojis/${id}.webp?size=64&quality=lossless`
}

export function findCustomEmojiByName(name: string): ReactionEmoji | null {
	const needle = name.trim().replace(/^:|:$/g, '').toLowerCase()
	if (!needle) return null
	try {
		const emojiStore = (Stores as any).EmojiStore
		const guilds = emojiStore?.getGuilds?.()
		if (!guilds || typeof guilds !== 'object') return null
		for (const g of Object.values(guilds) as any[]) {
			const list: any[] = g?.emojis ?? []
			for (const e of list) {
				if (e?.id && e?.name && e?.available !== false && String(e.name).toLowerCase() === needle) {
					return {
						id: String(e.id),
						name: String(e.name),
						animated: Boolean(e.animated),
					}
				}
			}
		}
	} catch {
		// ignore
	}
	return null
}

/**
 * Parses:
 * - Unicode emoji ("💙")
 * - Full Discord markup ("<:name:123>", "<a:name:123>")
 * - Short markup ("name:123", "a:name:123")
 * - Custom emoji shortcode (":name:") resolved from EmojiStore
 */
export function parseEmojiInput(raw: string): ReactionEmoji | null {
	const text = raw.trim()
	if (!text) return null

	const fullMatch = text.match(/^<(a?):([a-zA-Z0-9_~]+):(\d+)>$/)
	if (fullMatch) {
		return {
			id: fullMatch[3],
			name: fullMatch[2],
			animated: fullMatch[1] === 'a',
		}
	}

	const shortMatch = text.match(/^(a:)?([a-zA-Z0-9_~]+):(\d+)$/)
	if (shortMatch) {
		return {
			id: shortMatch[3],
			name: shortMatch[2],
			animated: Boolean(shortMatch[1]),
		}
	}

	const shortcodeMatch = text.match(/^:([a-zA-Z0-9_~]+):$/)
	if (shortcodeMatch) {
		return findCustomEmojiByName(shortcodeMatch[1])
	}

	return {
		id: null,
		name: text,
		animated: false,
	}
}

export function toEmojiMarkup(emoji: ReactionEmoji): string {
	if (!emoji.id) return emoji.name
	return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`
}

export function formatEmojiDisplay(raw: string): string {
	const parsed = parseEmojiInput(raw)
	if (!parsed) return 'None'
	if (parsed.id) return `:${parsed.name}:`
	return parsed.name
}
