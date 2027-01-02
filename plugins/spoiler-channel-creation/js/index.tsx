import { getAssetIdByName } from '@valenced/assets'
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { before } from '@valenced/patcher'
import { React } from '@valenced/react'
import {
	canManageChannels,
	FLAG_IS_SPOILER_CHANNEL,
	getChannel,
	getGuild,
	hasFlag,
	patchChannel,
	showToast,
	SPOILER_SUPPORTED_TYPES,
} from './api'
import { openSpoilerChannelSheet, SPOILER_SHEET_KEY } from './sheet'

const IGNORED_SHEET_RE = /message|user|member|profile|emoji|reaction|sticker|voice.*user|call/i

function getEyeIcon(): any {
	try {
		const id = getAssetIdByName('EyeSlashIcon')
		if (!id) return undefined
		const Icon = (Design as any)?.ActionSheetRow?.Icon ?? (Design as any)?.TableRow?.Icon
		return Icon ? <Icon source={id} /> : undefined
	} catch {
		return undefined
	}
}

function getPlusIcon(): any {
	try {
		const id = getAssetIdByName('PlusLargeIcon') ?? getAssetIdByName('PlusSmallIcon')
		if (!id) return undefined
		const Icon = (Design as any)?.ActionSheetRow?.Icon ?? (Design as any)?.TableRow?.Icon
		return Icon ? <Icon source={id} /> : undefined
	} catch {
		return undefined
	}
}

function cloneAndInject(
	node: any,
	matchGroup: (children: any[]) => boolean,
	injectedItems: any[],
	depth = 0,
): { node: any; done: boolean } {
	if (!node || depth > 22) return { node, done: false }

	if (Array.isArray(node)) {
		let changed = false
		let done = false
		const next = node.map(child => {
			if (done) return child
			const res = cloneAndInject(child, matchGroup, injectedItems, depth + 1)
			if (res.done) {
				done = true
				changed = true
				return res.node
			}
			return child
		})
		return { node: changed ? next : node, done }
	}

	if (React.isValidElement(node)) {
		const props: any = node.props
		if (props && props.children !== undefined) {
			const childArray = React.Children.toArray(props.children)
			if (childArray.length > 0 && matchGroup(childArray)) {
				const cloned = React.cloneElement(
					node as any,
					undefined,
					...childArray,
					...injectedItems,
				)
				return { node: cloned, done: true }
			}

			const res = cloneAndInject(props.children, matchGroup, injectedItems, depth + 1)
			if (res.done) {
				const cloned = React.cloneElement(node as any, undefined, res.node)
				return { node: cloned, done: true }
			}
		}
	}

	return { node, done: false }
}

function buildChannelRows(channel: any, sheetKey: string): any[] {
	const { ActionSheetRow, TableRow } = Design as any
	const RowComp = ActionSheetRow ?? TableRow
	if (!RowComp) return []

	const isSpoiler = hasFlag(channel, FLAG_IS_SPOILER_CHANNEL)
	const canSpoiler = SPOILER_SUPPORTED_TYPES.has(Number(channel.type))
	const rows: any[] = []

	if (canSpoiler) {
		rows.push(
			<RowComp
				key="scc-toggle-spoiler"
				label={isSpoiler ? 'Disable Spoiler Channel' : 'Enable Spoiler Channel'}
				icon={getEyeIcon()}
				onPress={async () => {
					ActionSheetActionCreators.hideActionSheet(sheetKey)
					const currentFlags = Number(channel.flags ?? 0)
					const nextFlags = isSpoiler
						? currentFlags & ~FLAG_IS_SPOILER_CHANNEL
						: currentFlags | FLAG_IS_SPOILER_CHANNEL
					const res = await patchChannel(channel.id, { flags: nextFlags })
					if (res.ok) {
						showToast(
							isSpoiler ? 'Spoiler Channel disabled' : 'Spoiler Channel enabled',
							'success',
						)
					} else {
						showToast(res.error ?? 'Failed to update Spoiler Channel', 'critical')
					}
				}}
			/>,
		)
	}

	rows.push(
		<RowComp
			key="scc-create-or-edit"
			label="Create Spoiler Channel"
			icon={getPlusIcon()}
			onPress={() => {
				ActionSheetActionCreators.hideActionSheet(sheetKey)
				setTimeout(() => {
					openSpoilerChannelSheet({
						guildId: String(channel.guild_id),
						channelId: String(channel.id),
						initialParentId:
							Number(channel.type) === 4 ? String(channel.id) : (channel.parent_id ?? null),
						initialTab: 'create',
					})
				}, 140)
			}}
		/>,
	)

	return rows
}

function buildGuildRows(guildId: string, sheetKey: string): any[] {
	const { ActionSheetRow, TableRow } = Design as any
	const RowComp = ActionSheetRow ?? TableRow
	if (!RowComp) return []

	return [
		<RowComp
			key="scc-guild-create-spoiler"
			label="Create Spoiler Channel"
			icon={getEyeIcon()}
			onPress={() => {
				ActionSheetActionCreators.hideActionSheet(sheetKey)
				setTimeout(() => {
					openSpoilerChannelSheet({
						guildId,
						initialTab: 'create',
					})
				}, 140)
			}}
		/>,
	]
}

function wrapSheetComponent(
	Original: any,
	injector: (rendered: any) => any,
): any {
	if (typeof Original === 'function') {
		const Wrapped = (props: any) => {
			const rendered = Original(props)
			try {
				return injector(rendered)
			} catch {
				return rendered
			}
		}
		return Wrapped
	}

	// Handle React.memo wrapped components
	if (Original && typeof Original === 'object' && typeof Original.type === 'function') {
		const Inner = Original.type
		const WrappedInner = (props: any) => {
			const rendered = Inner(props)
			try {
				return injector(rendered)
			} catch {
				return rendered
			}
		}
		return React.memo(WrappedInner, Original.compare)
	}

	return Original
}

export default plugin({
	start({ cleanup, plugin }) {
		if (plugin.startedLate) {
			plugin.requireReload()
		}

		// Zero synchronous store access or module scans on startup!
		if (typeof (ActionSheetActionCreators as any)?.openLazy === 'function') {
			cleanup(
				before(ActionSheetActionCreators as any, 'openLazy', (args: any[]) => {
					try {
						const [componentPromise, sheetKey, props] = args
						const keyStr = String(sheetKey ?? '')
						if (!componentPromise || !keyStr || keyStr === SPOILER_SHEET_KEY) return args
						if (props?.message || props?.user || IGNORED_SHEET_RE.test(keyStr)) return args

						// Case 1: Channel or Category long-press sheet
						const channelObj =
							props?.channel ?? (props?.channelId ? getChannel(String(props.channelId)) : null)

						if (channelObj?.id && channelObj?.guild_id) {
							if (!canManageChannels(channelObj)) return args

							const wrappedPromise = Promise.resolve(componentPromise).then((mod: any) => {
								if (!mod?.default) return mod
								const Wrapped = wrapSheetComponent(mod.default, rendered => {
									const latest = getChannel(String(channelObj.id)) ?? channelObj
									const rows = buildChannelRows(latest, keyStr)
									if (rows.length === 0) return rendered

									const primary = cloneAndInject(
										rendered,
										children =>
											children.some(
												(c: any) =>
													typeof c?.props?.label === 'string' &&
													/edit channel|edit category|create channel|mute|mark as read|copy link/i.test(
														c.props.label,
													),
											),
										rows,
									)
									if (primary.done) return primary.node

									return rendered
								})
								return { ...mod, default: Wrapped }
							})

							return [wrappedPromise, sheetKey, props, ...args.slice(3)]
						}

						// Case 2: Server menu sheet (tap server name -> Create Channel)
						const guildObj =
							props?.guild ?? (props?.guildId ? getGuild(String(props.guildId)) : null)

						if (guildObj?.id && /guild|server/i.test(keyStr)) {
							if (!canManageChannels(guildObj)) return args

							const wrappedPromise = Promise.resolve(componentPromise).then((mod: any) => {
								if (!mod?.default) return mod
								const Wrapped = wrapSheetComponent(mod.default, rendered => {
									const rows = buildGuildRows(String(guildObj.id), keyStr)
									if (rows.length === 0) return rendered

									const res = cloneAndInject(
										rendered,
										children =>
											children.some(
												(c: any) =>
													typeof c?.props?.label === 'string' &&
													/create channel|create category|server settings/i.test(c.props.label),
											),
										rows,
									)
									return res.done ? res.node : rendered
								})
								return { ...mod, default: Wrapped }
							})

							return [wrappedPromise, sheetKey, props, ...args.slice(3)]
						}

						return args
					} catch {
						return args
					}
				}),
			)
		}
	},

	stop({ plugin }) {
		plugin.requireReload()
	},
})
