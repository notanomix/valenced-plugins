import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { after, instead } from '@valenced/patcher'

const TRIPLE_TAP_WINDOW_MS = 550

interface DoubleTapState {
	channelId: string
	messageId: string
	at: number
	event: any
	handlers: any
}

let messageActions: any = null
let lastDoubleTap: DoubleTapState | null = null

function getCurrentUserId(): string | undefined {
	try {
		return (Stores as any).UserStore?.getCurrentUser?.()?.id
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

function isOwnEditableMessage(channelId: string, messageId: string): any | null {
	const msg = getMessage(channelId, messageId)
	if (!msg) return null
	if (msg.state === 'SENDING' || msg.state === 'SEND_FAILED' || msg.deleted) return null
	if (typeof msg.type === 'number' && msg.type !== 0 && msg.type !== 19) return null
	const uid = getCurrentUserId()
	if (!uid || msg.author?.id !== uid) return null
	return msg
}

function extractIds(event: any, handlers: any): { channelId?: string; messageId?: string } {
	const messageId: string | undefined = event?.nativeEvent?.messageId ?? event?.messageId
	const channelId: string | undefined =
		event?.nativeEvent?.channelId ??
		event?.channelId ??
		handlers?.params?.channelId ??
		(Stores as any).SelectedChannelStore?.getChannelId?.()
	return { channelId, messageId }
}

function editNow(handlers: any, event: any, channelId: string, messageId: string, msg: any) {
	try {
		if (typeof handlers?.handleInitiateEdit === 'function') {
			return handlers.handleInitiateEdit(event)
		}
	} catch {
		// Fall through to MessageActions
	}

	try {
		if (typeof messageActions?.startEditMessageRecord === 'function' && msg) {
			return messageActions.startEditMessageRecord(channelId, msg)
		}
	} catch {
		// Fall through
	}

	try {
		if (typeof messageActions?.startEditMessage === 'function') {
			return messageActions.startEditMessage(channelId, messageId, msg?.content ?? '')
		}
	} catch {
		// Ignore
	}
}

function triggerEditIfTriple(channelId: string, messageId: string, event: any, handlers: any): boolean {
	if (!lastDoubleTap) return false
	if (Date.now() - lastDoubleTap.at > TRIPLE_TAP_WINDOW_MS) {
		lastDoubleTap = null
		return false
	}
	if (lastDoubleTap.messageId !== messageId) return false
	if (channelId && lastDoubleTap.channelId !== channelId) return false

	const targetChannel = lastDoubleTap.channelId
	const targetEvent = event ?? lastDoubleTap.event
	const targetHandlers = handlers ?? lastDoubleTap.handlers
	lastDoubleTap = null

	// Cancel any pending Double Tap to Delete timer if both plugins are installed
	;(globalThis as any).__notanomixCancelPendingDelete?.()

	const msg = isOwnEditableMessage(targetChannel, messageId)
	if (!msg) return false

	editNow(targetHandlers, targetEvent, targetChannel, messageId, msg)
	return true
}

export default plugin({
	start({ cleanup, plugin }) {
		if (plugin.startedLate) {
			plugin.requireReload()
		}

		const bridge = { active: true, windowMs: TRIPLE_TAP_WINDOW_MS }
		const onDoubleTap = (channelId: string, messageId: string, event: any, handlers: any) => {
			if (isOwnEditableMessage(channelId, messageId)) {
				lastDoubleTap = { channelId, messageId, at: Date.now(), event, handlers }
			}
		}

		;(globalThis as any).__notanomixTripleTapEdit = bridge
		;(globalThis as any).__notanomixOnDoubleTap = onDoubleTap

		cleanup(() => {
			lastDoubleTap = null
			if ((globalThis as any).__notanomixTripleTapEdit === bridge) {
				delete (globalThis as any).__notanomixTripleTapEdit
			}
			if ((globalThis as any).__notanomixOnDoubleTap === onDoubleTap) {
				delete (globalThis as any).__notanomixOnDoubleTap
			}
		})

		cleanup(
			getModules(withProps('deleteMessage', 'sendMessage'), (actions: any) => {
				messageActions = actions
			}),
		)

		cleanup(
			getModules(
				withProps<{ MessagesHandlers: new (...args: never[]) => any }>('MessagesHandlers'),
				(mod: any) => {
					cleanup(
						after(mod, 'MessagesHandlers', (handlers: any) => {
							if (typeof handlers?.handleDoubleTapMessage !== 'function') return handlers

							for (const tapMethod of [
								'handleTapMessage',
								'handleTapMessageCell',
								'handlePressMessage',
							] as const) {
								if (typeof handlers[tapMethod] === 'function') {
									cleanup(
										instead(handlers, tapMethod, function (this: any, args: any[], original: any) {
											if (lastDoubleTap) {
												const { channelId, messageId } = extractIds(args[0], handlers)
												if (
													messageId &&
													triggerEditIfTriple(channelId ?? '', messageId, args[0], handlers)
												) {
													return
												}
											}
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
										if (handlers.isModalOrActionsheetObstructing?.()) {
											return original.apply(this, args)
										}

										const event = args[0]
										const { channelId, messageId } = extractIds(event, handlers)
										if (channelId && messageId) {
											if (triggerEditIfTriple(channelId, messageId, event, handlers)) {
												return
											}
											if (isOwnEditableMessage(channelId, messageId)) {
												lastDoubleTap = {
													channelId,
													messageId,
													at: Date.now(),
													event,
													handlers,
												}
											}
										}
										return original.apply(this, args)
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
	},

	stop({ plugin }) {
		plugin.requireReload()
	},
})
