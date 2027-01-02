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
	handledByDiscord: boolean
}

let activeDoubleTap: DoubleTapContext | null = null
let reactionActions: any = null
let removeReactionUsesObject = true

export function getChannel(channelId: string): any {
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

function isReactableMessage(channelId: string, messageId: string): boolean {
	const msg = getMessage(channelId, messageId)
	if (!msg) return true
	if (msg.state === 'SENDING' || msg.state === 'SEND_FAILED') return false
	if (msg.blocked || msg.deleted) return false
	return true
}

export function hasNitro(): boolean {
	try {
		return ((Stores as any).UserStore?.getCurrentUser?.()?.premiumType ?? 0) > 0
	} catch {
		return false
	}
}

export function hasPermission(bit: bigint, channel: any): boolean {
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

export function canUseExternalEmojis(channel: any): boolean {
	if (!channel?.guild_id) return true
	return hasPermission(USE_EXTERNAL_EMOJIS_BIT, channel)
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

function normalizeUnicode(name: any): string {
	return String(name ?? '').replace(/\uFE0F/g, '')
}

function isSameEmoji(a: any, b: ReactionEmoji): boolean {
	if (!a) return false
	if (b.id) return String(a.id ?? '') === String(b.id)
	return !a.id && normalizeUnicode(a.name) === normalizeUnicode(b.name)
}

function messageAlreadyHasEmoji(
	channelId: string,
	messageId: string,
	emoji: ReactionEmoji | any,
): boolean {
	if (!messageId) return false
	const msg = getMessage(channelId, messageId)
	if (!Array.isArray(msg?.reactions)) return false
	return msg.reactions.some((r: any) => isSameEmoji(r?.emoji, emoji))
}

function findMyReaction(channelId: string, messageId: string, emoji: ReactionEmoji): any | null {
	const msg = getMessage(channelId, messageId)
	if (!Array.isArray(msg?.reactions)) return null
	return (
		msg.reactions.find(
			(r: any) => (r?.me || r?.me_burst) && isSameEmoji(r?.emoji, emoji),
		) ?? null
	)
}

function callRemoveReaction(
	channelId: string,
	messageId: string,
	emoji: any,
	burst = false,
) {
	const removeFn = reactionActions?.removeReaction
	if (typeof removeFn !== 'function') return

	if (removeReactionUsesObject) {
		return removeFn({
			channelId,
			messageId,
			emoji,
			location: 'Message Double Tap',
			burst,
		})
	}

	return removeFn(channelId, messageId, emoji, 'Message Double Tap', burst)
}

/**
 * Checks if the current user (Nitro or non-Nitro) can add `emoji` in `channel`.
 * - Standard Unicode emoji: always usable.
 * - Already present on the message: usable without USE_EXTERNAL_EMOJIS or Nitro.
 * - Same-server static custom emoji: usable for both Nitro and non-Nitro users.
 * - Animated or external custom emoji: requires Nitro (+ USE_EXTERNAL_EMOJIS in servers).
 */
export function canUseEmojiInChannel(
	emoji: ReactionEmoji | any,
	channel: any,
	channelId: string,
	messageId = '',
): boolean {
	if (!emoji?.id) return true

	if (messageId && messageAlreadyHasEmoji(channelId, messageId, emoji)) {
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

export function getFallbackEmoji(settings: Settings): ReactionEmoji {
	const parsed = parseEmojiInput(settings.fallbackEmoji)
	if (!parsed || parsed.id) return { id: null, name: '❤️', animated: false }
	return parsed
}

/**
 * Priority order:
 * 1. Exact channel / DM override
 * 2. Parent channel override (when inside a thread or forum post)
 * 3. Server override (when in a guild)
 * 4. Default DM emoji (when in a DM / Group DM)
 * 5. Plugin global emoji (if set)
 * 6. null -> use Discord's built-in double-tap emoji
 */
export function resolveConfiguredEmoji(
	channelId: string,
	settings: Settings,
): { emoji: ReactionEmoji; source: string } | null {
	const channel = getChannel(channelId)
	const guildId: string | undefined = channel?.guild_id
	const parentId: string | undefined = channel?.parent_id

	const direct = settings.overrides[channelId]
	if (direct?.emoji) {
		const parsed = parseEmojiInput(direct.emoji)
		if (parsed) return { emoji: parsed, source: `${direct.kind} override` }
	}

	if (parentId && settings.overrides[parentId]?.emoji) {
		const parent = settings.overrides[parentId]
		const parsed = parseEmojiInput(parent.emoji)
		if (parsed) return { emoji: parsed, source: 'parent channel override' }
	}

	if (guildId) {
		const server = settings.overrides[guildId]
		if (server?.emoji) {
			const parsed = parseEmojiInput(server.emoji)
			if (parsed) return { emoji: parsed, source: 'server override' }
		}
	} else if (settings.dmDefaultEmoji.trim()) {
		const dmParsed = parseEmojiInput(settings.dmDefaultEmoji)
		if (dmParsed) return { emoji: dmParsed, source: 'DM default' }
	}

	if (settings.globalEmoji.trim()) {
		const globalParsed = parseEmojiInput(settings.globalEmoji)
		if (globalParsed) return { emoji: globalParsed, source: 'global setting' }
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
	if (!isReactableMessage(channelId, messageId)) return

	// Always allow removing your own existing reaction first
	const existing = findMyReaction(channelId, messageId, emoji)
	if (existing && typeof reactionActions.removeReaction === 'function') {
		return callRemoveReaction(
			channelId,
			messageId,
			existing.emoji ?? emoji,
			Boolean(existing.me_burst && !existing.me),
		)
	}

	const channel = getChannel(channelId)
	let target = emoji
	if (settings.autoFallback && !canUseEmojiInChannel(target, channel, channelId, messageId)) {
		target = getFallbackEmoji(settings)
	}

	const existingTarget = findMyReaction(channelId, messageId, target)
	if (existingTarget && typeof reactionActions.removeReaction === 'function') {
		return callRemoveReaction(
			channelId,
			messageId,
			existingTarget.emoji ?? target,
			Boolean(existingTarget.me_burst && !existingTarget.me),
		)
	}

	if (channel?.guild_id && !hasPermission(ADD_REACTIONS_BIT, channel)) return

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
				// Capture original arity BEFORE patching (patcher wrapper has .length === 0)
				removeReactionUsesObject = actions.removeReaction.length <= 1

				cleanup(
					instead(actions, 'removeReaction', function (this: any, args: any[], original: any) {
						const msgId =
							args[0] && typeof args[0] === 'object' ? args[0].messageId : args[1]
						if (activeDoubleTap && msgId === activeDoubleTap.messageId) {
							activeDoubleTap.handledByDiscord = true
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
						activeDoubleTap.handledByDiscord = true
					}

					if (!settings.enabled || !isDoubleTapAddReaction(channelId, messageId, location)) {
						return original.apply(this, args)
					}

					const channel = getChannel(channelId)
					let chosen: any = emoji

					const resolved = resolveConfiguredEmoji(channelId, settings)
					if (resolved) chosen = resolved.emoji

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

	// 2. Intercept MessagesHandlers.handleDoubleTapMessage
	cleanup(
		getModules(
			withProps<{ MessagesHandlers: new (...args: never[]) => any }>('MessagesHandlers'),
			(mod: any) => {
				cleanup(
					after(mod, 'MessagesHandlers', (handlers: any) => {
						if (typeof handlers?.handleDoubleTapMessage !== 'function') return handlers

						for (const method of ['handleInitiateReply', 'handleInitiateEdit'] as const) {
							if (typeof handlers[method] === 'function') {
								cleanup(
									instead(handlers, method, function (this: any, args: any[], original: any) {
										if (activeDoubleTap) activeDoubleTap.handledByDiscord = true
										return original.apply(this, args)
									}),
								)
							}
						}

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

									const resolved = resolveConfiguredEmoji(channelId, settings)
									if (resolved && reactionActions) {
										return toggleReaction(channelId, messageId, resolved.emoji, settings)
									}

									const ctx: DoubleTapContext = {
										channelId,
										messageId,
										at: Date.now(),
										handledByDiscord: false,
									}
									activeDoubleTap = ctx

									let ret: any
									try {
										ret = original.apply(this, args)
									} finally {
										setTimeout(() => {
											if (activeDoubleTap === ctx) {
												const skipped = !ctx.handledByDiscord
												activeDoubleTap = null
												if (
													skipped &&
													settings.autoFallback &&
													reactionActions &&
													isReactableMessage(channelId, messageId)
												) {
													const channel = getChannel(channelId)
													if (
														channel?.guild_id &&
														hasPermission(ADD_REACTIONS_BIT, channel) &&
														!hasPermission(USE_EXTERNAL_EMOJIS_BIT, channel)
													) {
														const fb = getFallbackEmoji(settings)
														toggleReaction(channelId, messageId, fb, settings)
													}
												}
											}
										}, 250)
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
