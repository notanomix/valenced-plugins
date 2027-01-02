import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { after, instead } from '@valenced/patcher'

const MANAGE_MESSAGES_BIT = 1n << 13n

interface PendingDelete {
	channelId: string
	messageId: string
	timer: ReturnType<typeof setTimeout>
}

interface TripleTapBridge {
	active: boolean
	windowMs: number
	cancelPendingDelete?: () => void
}

let messageActions: any = null
let pendingDelete: PendingDelete | null = null

function clearPendingDelete() {
	if (pendingDelete) {
		clearTimeout(pendingDelete.timer)
		pendingDelete = null
	}
}

function getBridge(): TripleTapBridge | undefined {
	return (globalThis as any).__notanomixTripleTapEdit
}

function getCurrentUserId(): string | undefined {
	try {
		return (Stores as any).UserStore?.getCurrentUser?.()?.id
	} catch {
		return undefined
	}
}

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

function hasManageMessages(channel: any): boolean {
	if (!channel?.guild_id) return false
	const permStore = (Stores as any).PermissionStore
	if (typeof permStore?.can !== 'function') return false
	try {
		return Boolean(permStore.can(MANAGE_MESSAGES_BIT, channel))
	} catch {
		try {
			return Boolean(permStore.can(Number(MANAGE_MESSAGES_BIT), channel))
		} catch {
			return false
		}
	}
}

function isUsableMessage(msg: any): boolean {
	if (!msg) return false
	if (msg.state === 'SENDING' || msg.state === 'SEND_FAILED') return false
	if (msg.deleted) return false
	return true
}

function isEditableMessage(msg: any): boolean {
	if (!isUsableMessage(msg)) return false
	if (typeof msg.type === 'number' && msg.type !== 0 && msg.type !== 19) return false
	return true
}

function deleteNow(channelId: string, messageId: string) {
	if (typeof messageActions?.deleteMessage !== 'function') return
	try {
		return messageActions.deleteMessage(channelId, messageId)
	} catch {
		return undefined
	}
}

export default plugin({
	start({ cleanup, plugin }) {
		if (plugin.startedLate) {
			plugin.requireReload()
		}

		const cancelBridge = () => clearPendingDelete()
		;(globalThis as any).__notanomixCancelPendingDelete = cancelBridge

		cleanup(() => {
			clearPendingDelete()
			if ((globalThis as any).__notanomixCancelPendingDelete === cancelBridge) {
				delete (globalThis as any).__notanomixCancelPendingDelete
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

							cleanup(
								instead(
									handlers,
									'handleDoubleTapMessage',
									function (this: any, args: any[], original: any) {
										if (handlers.isModalOrActionsheetObstructing?.()) return

										const event = args[0]
										const messageId: string | undefined =
											event?.nativeEvent?.messageId ?? event?.messageId
										const channelId: string | undefined =
											event?.nativeEvent?.channelId ??
											event?.channelId ??
											handlers?.params?.channelId ??
											(Stores as any).SelectedChannelStore?.getChannelId?.()

										if (!channelId || !messageId) {
											return original.apply(this, args)
										}

										const msg = getMessage(channelId, messageId)
										if (!isUsableMessage(msg)) {
											return original.apply(this, args)
										}

										const currentUserId = getCurrentUserId()
										const isOwn = Boolean(currentUserId && msg.author?.id === currentUserId)

										if (!isOwn) {
											const channel = getChannel(channelId)
											if (!hasManageMessages(channel)) {
												return original.apply(this, args)
											}
											clearPendingDelete()
											return deleteNow(channelId, messageId)
										}

										// If Triple Tap to Edit is also installed, wait briefly for a 3rd tap before deleting
										const bridge = getBridge()
										if (bridge?.active && isEditableMessage(msg)) {
											if (
												pendingDelete &&
												pendingDelete.messageId === messageId &&
												pendingDelete.channelId === channelId
											) {
												clearPendingDelete()
												return original.apply(this, args)
											}

											clearPendingDelete()
											const waitMs = Math.max(250, Math.min(900, bridge.windowMs || 500))
											pendingDelete = {
												channelId,
												messageId,
												timer: setTimeout(() => {
													const current = pendingDelete
													pendingDelete = null
													if (current) {
														deleteNow(current.channelId, current.messageId)
													}
												}, waitMs),
											}
											// Let Triple Tap to Edit observe the double tap without running Discord's react
											;(globalThis as any).__notanomixOnDoubleTap?.(channelId, messageId, event, handlers)
											return
										}

										clearPendingDelete()
										return deleteNow(channelId, messageId)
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
