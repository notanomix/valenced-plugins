import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { after, instead } from '@valenced/patcher'
import { parseEmojiInput } from './state'
import type { ReactionEmoji, Settings } from './state'

const USE_EXTERNAL_EMOJIS_BIT = 1n << 18n
const ADD_REACTIONS_BIT = 1n << 6n

interface DoubleTapContext {
	channelId: string
	messageId: string
	at: number
	reactionCalled: boolean
}

let activeDoubleTap: DoubleTapContext | null = null
let reactionActions: any = null

function getChannel(channelId: string): any {
	try {
		return (Stores as any).ChannelStore?.getChannel?.(channelId)
	} catch {
		return undefined
	}
}

function getMessage(channelId: string, messageId: string): any {
	try {
		return (Stores as any).MessageStore?.getMessage?.(channelId, messageId)
	} catch {
		return undefined
	}
}

function hasNitro(): boolean {
	try {
		return ((Stores as any).UserStore?.getCurrentUser?.()?.premiumType ?? 0) > 0
	} catch {
		return false
	}
}

function hasPermission(bit: bigint, channel: any): boolean {
	if (!channel?.guild_id) return true
	const permStore = (Stores as any).PermissionStore
	if (typeof permStore?.can !== 'function') return true
	try {
		return Boolean(permStore.can(bit, channel))
	} catch {
		try {
			return Boolean(permStore.can(Number(bit), channel))
		} catch {
			return true
		}
	}
}

function getCustomEmojiInfo(emojiId: string): { guildId?: string; animated?: boolean } | undefined {
	const emojiStore = (Stores as any).EmojiStore
	try {
		const found =
			emojiStore?.getCustomEmojiById?.(emojiId) ??
			emojiStore?.getUsableCustomEmojiById?.(emojiId)
		if (!found) return undefined
		return {
			guildId: found.guildId ?? found.guild_id,
			animated: Boolean(found.animated),
		}
	} catch {
		return undefined
	}
}

function isSameEmoji(a: any, b: ReactionEmoji): boolean {
	if (!a) return false
	if (b.id) return String(a.id ?? '') === String(b.id)
	return !a.id && a.name === b.name
}

function messageAlreadyHasEmoji(
	channelId: string,
	messageId: string,
	emoji: ReactionEmoji | any,
): boolean {
	const msg = getMessage(channelId, messageId)
	if (!Array.isArray(msg?.reactions)) return false
	return msg.reactions.some((r: any) => isSameEmoji(r?.emoji, emoji))
}

function hasMyReaction(channelId: string, messageId: string, emoji: ReactionEmoji): boolean {
	const msg = getMessage(channelId, messageId)
	if (!Array.isArray(msg?.reactions)) return false
	return msg.reactions.some(
		(r: any) => (r?.me || r?.me_burst) && isSameEmoji(r?.emoji, emoji),
	)
}

/**
 * Checks if the current user (Nitro or non-Nitro) can react with `emoji` in `channel`.
 * - Standard Unicode emoji: always usable.
 * - Already present on the message: usable without USE_EXTERNAL_EMOJIS or Nitro.
 * - Same-server static custom emoji: usable for both Nitro and non-Nitro users.
 * - Animated or external custom emoji: requires Nitro (+ USE_EXTERNAL_EMOJIS in servers).
 */
function canUseEmojiInChannel(
	emoji: ReactionEmoji | any,
	channel: any,
	channelId: string,
	messageId: string,
): boolean {
	if (!emoji?.id) return true

	if (messageAlreadyHasEmoji(channelId, messageId, emoji)) {
		return true
	}

	const guildId: string | undefined = channel?.guild_id
	const info = getCustomEmojiInfo(String(emoji.id))
	const isAnimated = Boolean(emoji.animated || info?.animated)
	const sameServer = Boolean(guildId && info?.guildId && String(info.guildId) === String(guildId))

	if (sameServer && !isAnimated) {
		return true
	}

	if (!hasNitro()) return false

	if (guildId && !sameServer && !hasPermission(USE_EXTERNAL_EMOJIS_BIT, channel)) {
		return false
	}

	return true
}

function getFallbackEmoji(settings: Settings): ReactionEmoji {
	const parsed = parseEmojiInput(settings.fallbackEmoji)
	if (!parsed || parsed.id) return { id: null, name: '❤️', animated: false }
	return parsed
}

/**
 * Priority order:
 * 1. Exact channel / DM override
 * 2. Server override (when in a guild)
 * 3. Default DM emoji (when in a DM / Group DM)
 * 4. Plugin global emoji (if set)
 * 5. null -> use Discord's built-in double-tap emoji
 */
function resolveConfiguredEmoji(channelId: string, settings: Settings): ReactionEmoji | null {
	const channel = getChannel(channelId)
	const guildId: string | undefined = channel?.guild_id

	const direct = settings.overrides[channelId]
	if (direct?.emoji) {
		const parsed = parseEmojiInput(direct.emoji)
		if (parsed) return parsed
	}

	if (guildId) {
		const server = settings.overrides[guildId]
		if (server?.emoji) {
			const parsed = parseEmojiInput(server.emoji)
			if (parsed) return parsed
		}
	} else if (settings.dmDefaultEmoji.trim()) {
		const dmParsed = parseEmojiInput(settings.dmDefaultEmoji)
		if (dmParsed) return dmParsed
	}

	if (settings.globalEmoji.trim()) {
		const globalParsed = parseEmojiInput(settings.globalEmoji)
		if (globalParsed) return globalParsed
	}

	return null
}

function toggleReaction(
	channelId: string,
	messageId: string,
	emoji: ReactionEmoji,
	settings: Settings,
) {
	if (!reactionActions || typeof reactionActions.addReaction !== 'function') return
	const channel = getChannel(channelId)
	if (channel?.guild_id && !hasPermission(ADD_REACTIONS_BIT, channel)) return

	let target = emoji
	if (settings.autoFallback && !canUseEmojiInChannel(target, channel, channelId, messageId)) {
		target = getFallbackEmoji(settings)
	}

	const already = hasMyReaction(channelId, messageId, target)
	if (already && typeof reactionActions.removeReaction === 'function') {
		return reactionActions.removeReaction(channelId, messageId, target, 'Message Double Tap')
	}

	const res = reactionActions.addReaction(channelId, messageId, target, 'Message Double Tap', {
		burst: false,
	})

	if (settings.autoFallback && target.id && res && typeof res.catch === 'function') {
		return res.catch(() => {
			const fb = getFallbackEmoji(settings)
			return reactionActions.addReaction(channelId, messageId, fb, 'Message Double Tap', {
				burst: false,
			})
		})
	}
	return res
}

function isDoubleTapAddReaction(channelId: string, messageId: string, location: any): boolean {
	if (
		activeDoubleTap &&
		Date.now() - activeDoubleTap.at < 1500 &&
		activeDoubleTap.messageId === messageId &&
		(!activeDoubleTap.channelId || activeDoubleTap.channelId === channelId)
	) {
		return true
	}
	if (typeof location === 'string' && /double[\s_-]*tap/i.test(location)) {
		return true
	}
	return false
}

export function patchDoubleTapReact(
	getSettings: () => Settings,
	cleanup: (...callbacks: Array<() => void>) => void,
) {
	// 1. Intercept addReaction & removeReaction
	cleanup(
		getModules(withProps('addReaction', 'getReactors'), (actions: any) => {
			reactionActions = actions

			if (typeof actions.removeReaction === 'function') {
				cleanup(
					instead(actions, 'removeReaction', function (this: any, args: any[], original: any) {
						if (activeDoubleTap && args[1] === activeDoubleTap.messageId) {
							activeDoubleTap.reactionCalled = true
						}
						return original.apply(this, args)
					}),
				)
			}

			cleanup(
				instead(actions, 'addReaction', function (this: any, args: any[], original: any) {
					const settings = getSettings()
					const [channelId, messageId, emoji, location, options] = args

					if (activeDoubleTap && messageId === activeDoubleTap.messageId) {
						activeDoubleTap.reactionCalled = true
					}

					if (!settings.enabled || !isDoubleTapAddReaction(channelId, messageId, location)) {
						return original.apply(this, args)
					}

					const channel = getChannel(channelId)
					let chosen: any = emoji

					const configured = resolveConfiguredEmoji(channelId, settings)
					if (configured) chosen = configured

					if (
						settings.autoFallback &&
						chosen?.id &&
						!canUseEmojiInChannel(chosen, channel, channelId, messageId)
					) {
						chosen = getFallbackEmoji(settings)
					}

					const nextArgs = [channelId, messageId, chosen, location, options, ...args.slice(5)]
					const result = original.apply(this, nextArgs)

					if (
						settings.autoFallback &&
						chosen?.id &&
						result &&
						typeof result.catch === 'function'
					) {
						return result.catch(() => {
							const fb = getFallbackEmoji(settings)
							return original.apply(this, [
								channelId,
								messageId,
								fb,
								location,
								options,
								...args.slice(5),
							])
						})
					}

					return result
				}),
			)
		}),
	)

	// 2. Intercept MessagesHandlers.handleDoubleTapMessage so per-server/channel/DM/global overrides
	//    work for both Nitro & non-Nitro users, and catch silent Discord blocks on external emojis
	cleanup(
		getModules(
			withProps<{ MessagesHandlers: new (...args: never[]) => any }>('MessagesHandlers'),
			(mod: any) => {
				cleanup(
					after(mod, 'MessagesHandlers', (handlers: any) => {
						if (typeof handlers?.handleDoubleTapMessage !== 'function') return handlers

						cleanup(
							instead(
								handlers,
								'handleDoubleTapMessage',
								function (this: any, args: any[], original: any) {
									const settings = getSettings()
									if (!settings.enabled) return original.apply(this, args)
									if (handlers.isModalOrActionsheetObstructing?.()) return

									const event = args[0]
									const messageId: string | undefined = event?.nativeEvent?.messageId
									const channelId: string | undefined =
										event?.nativeEvent?.channelId ??
										handlers?.params?.channelId ??
										(Stores as any).SelectedChannelStore?.getChannelId?.()

									if (!messageId || !channelId) {
										return original.apply(this, args)
									}

									const configured = resolveConfiguredEmoji(channelId, settings)
									if (configured && reactionActions) {
										return toggleReaction(channelId, messageId, configured, settings)
									}

									const ctx: DoubleTapContext = {
										channelId,
										messageId,
										at: Date.now(),
										reactionCalled: false,
									}
									activeDoubleTap = ctx

									let ret: any
									try {
										ret = original.apply(this, args)
									} finally {
										setTimeout(() => {
											if (activeDoubleTap === ctx) {
												const skipped = !ctx.reactionCalled
												activeDoubleTap = null
												if (skipped && settings.autoFallback && reactionActions) {
													const channel = getChannel(channelId)
													const blockedByPerms =
														Boolean(channel?.guild_id) &&
														!hasPermission(USE_EXTERNAL_EMOJIS_BIT, channel)
													const blockedByNoNitro = !hasNitro()
													if (
														(blockedByPerms || blockedByNoNitro) &&
														hasPermission(ADD_REACTIONS_BIT, channel)
													) {
														const fb = getFallbackEmoji(settings)
														toggleReaction(channelId, messageId, fb, settings)
													}
												}
											}
										}, 80)
									}
									return ret
								},
							),
						)
						return handlers
					}),
				)
			},
			{ max: 1 },
		),
	)
}
