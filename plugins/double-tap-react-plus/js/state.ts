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

export const FALLBACK_PRESETS = ['❤️', '💙', '👍', '🔥', '✨', '😂'] as const

/**
 * Parses a Unicode emoji ("💙") or Discord custom emoji ("<:name:123>", "<a:name:123>", "name:123").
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
	if (parsed.id) return `:${parsed.name}: (${parsed.animated ? 'animated' : 'custom'})`
	return parsed.name
}
