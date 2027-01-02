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

const IGNORED_SHEET_RE =
	/message|user|member|profile|emoji|reaction|sticker|voice.*user|call|role|invite|boost|Nitro|gift/i

interface SheetTarget {
	kind: 'channel' | 'guild'
	guildId: string
	channelId?: string
	sheetKey: string
}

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

function buildInjectedRows(target: SheetTarget): any[] {
	const { ActionSheetRow, TableRow } = Design as any
	const RowComp = ActionSheetRow ?? TableRow
	if (!RowComp) return []

	if (target.kind === 'channel' && target.channelId) {
		const channel = getChannel(target.channelId)
		if (!channel) return []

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
						ActionSheetActionCreators.hideActionSheet(target.sheetKey)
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
					ActionSheetActionCreators.hideActionSheet(target.sheetKey)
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

	return [
		<RowComp
			key="scc-guild-create-spoiler"
			label="Create Spoiler Channel"
			icon={getEyeIcon()}
			onPress={() => {
				ActionSheetActionCreators.hideActionSheet(target.sheetKey)
				setTimeout(() => {
					openSpoilerChannelSheet({
						guildId: target.guildId,
						initialTab: 'create',
					})
				}, 140)
			}}
		/>,
	]
}

function getComponentName(type: any): string {
	if (!type) return ''
	if (typeof type === 'string') return type
	return String(type.displayName ?? type.name ?? type.type?.displayName ?? type.type?.name ?? '')
}

function isActionSheetContainer(node: any): boolean {
	if (!React.isValidElement(node)) return false
	const { ActionSheet, BottomSheet } = Design as any
	if (ActionSheet && node.type === ActionSheet) return true
	if (BottomSheet && node.type === BottomSheet) return true
	const name = getComponentName(node.type)
	return /ActionSheet|BottomSheet|ScrollView/i.test(name)
}

function isRowGroupContainer(node: any): boolean {
	if (!React.isValidElement(node)) return false
	const { TableRowGroup, ActionSheetRowGroup } = Design as any
	if (TableRowGroup && node.type === TableRowGroup) return true
	if (ActionSheetRowGroup && node.type === ActionSheetRowGroup) return true
	const name = getComponentName(node.type)
	return /RowGroup/i.test(name)
}

function hasAlreadyInjected(children: any[]): boolean {
	return children.some(
		(c: any) =>
			c?.key &&
			typeof c.key === 'string' &&
			(c.key.includes('scc-') || c.key.includes('spoiler-channel-group')),
	)
}

function injectIntoRenderedTree(
	node: any,
	target: SheetTarget,
	depth = 0,
	componentDepth = 0,
): { node: any; done: boolean } {
	if (!node || depth > 24) return { node, done: false }

	if (Array.isArray(node)) {
		let changed = false
		let done = false
		const next = node.map(child => {
			if (done) return child
			const res = injectIntoRenderedTree(child, target, depth + 1, componentDepth)
			if (res.done) {
				done = true
				changed = true
				return res.node
			}
			return child
		})
		return { node: changed ? next : node, done }
	}

	if (!React.isValidElement(node)) return { node, done: false }

	const props: any = node.props ?? {}

	// 1. If this element is a RowGroup with native channel/server rows, inject directly inside it
	if (props.children !== undefined) {
		const childArray = React.Children.toArray(props.children)
		if (childArray.length > 0 && !hasAlreadyInjected(childArray)) {
			const hasMatchingLabel = childArray.some((c: any) => {
				const lbl = c?.props?.label ?? c?.props?.text ?? c?.props?.title
				return (
					typeof lbl === 'string' &&
					/edit channel|edit category|create channel|create category|mute|mark as read|copy link|server settings/i.test(
						lbl,
					)
				)
			})

			if (hasMatchingLabel || isRowGroupContainer(node)) {
				const rows = buildInjectedRows(target)
				if (rows.length > 0) {
					return {
						node: React.cloneElement(node as any, undefined, ...childArray, ...rows),
						done: true,
					}
				}
			}
		}

		// Recurse into children first
		const childRes = injectIntoRenderedTree(props.children, target, depth + 1, componentDepth)
		if (childRes.done) {
			return {
				node: React.cloneElement(node as any, undefined, childRes.node),
				done: true,
			}
		}

		// 2. Fallback: if this is an ActionSheet / BottomSheet / ScrollView container and no RowGroup matched,
		// append a clean native TableRowGroup right inside it!
		if (isActionSheetContainer(node) && childArray.length > 0 && !hasAlreadyInjected(childArray)) {
			const rows = buildInjectedRows(target)
			if (rows.length > 0) {
				const { TableRowGroup, ActionSheetRowGroup } = Design as any
				const GroupComp = ActionSheetRowGroup ?? TableRowGroup
				const block = GroupComp ? (
					<GroupComp key="scc-spoiler-channel-group">{rows}</GroupComp>
				) : (
					rows
				)
				return {
					node: React.cloneElement(node as any, undefined, ...childArray, block),
					done: true,
				}
			}
		}
	}

	// 3. If this element is a nested custom functional/memo component (common in Discord RN ActionSheets!),
	// wrap it so we inspect its rendered output when React renders it!
	if (componentDepth < 4) {
		const elType: any = node.type
		const isCustomFn = typeof elType === 'function'
		const isCustomMemo = elType && typeof elType === 'object' && typeof elType.type === 'function'

		if ((isCustomFn || isCustomMemo) && !isActionSheetContainer(node)) {
			const Wrapped = wrapComponent(elType, target, componentDepth + 1)
			if (Wrapped !== elType) {
				return {
					node: React.createElement(Wrapped, { ...props, key: node.key ?? undefined }),
					done: true,
				}
			}
		}
	}

	return { node, done: false }
}

function wrapComponent(Original: any, target: SheetTarget, componentDepth = 0): any {
	if (typeof Original === 'function') {
		const Wrapped = (props: any) => {
			const rendered = Original(props)
			try {
				return injectIntoRenderedTree(rendered, target, 0, componentDepth).node
			} catch {
				return rendered
			}
		}
		Wrapped.displayName = `SCC(${getComponentName(Original) || 'Sheet'})`
		return Wrapped
	}

	if (Original && typeof Original === 'object' && typeof Original.type === 'function') {
		const Inner = Original.type
		const WrappedInner = (props: any) => {
			const rendered = Inner(props)
			try {
				return injectIntoRenderedTree(rendered, target, 0, componentDepth).node
			} catch {
				return rendered
			}
		}
		WrappedInner.displayName = `SCC(${getComponentName(Inner) || 'MemoSheet'})`
		return React.memo(WrappedInner, Original.compare)
	}

	return Original
}

function resolveSheetTarget(sheetKey: any, props: any): SheetTarget | null {
	const keyStr = String(sheetKey ?? '')
	if (!keyStr || keyStr === SPOILER_SHEET_KEY) return null
	if (props?.message || props?.user || props?.member || IGNORED_SHEET_RE.test(keyStr)) return null

	// Channel or Category sheet
	const channelObj =
		props?.channel ?? (props?.channelId ? getChannel(String(props.channelId)) : null)

	if (channelObj?.id && channelObj?.guild_id) {
		const guildObj = getGuild(String(channelObj.guild_id))
		if (!canManageChannels(channelObj) && !canManageChannels(guildObj)) return null
		return {
			kind: 'channel',
			guildId: String(channelObj.guild_id),
			channelId: String(channelObj.id),
			sheetKey: keyStr,
		}
	}

	// Server / Guild menu sheet
	const guildObj = props?.guild ?? (props?.guildId ? getGuild(String(props.guildId)) : null)
	if (guildObj?.id) {
		if (!canManageChannels(guildObj)) return null
		return {
			kind: 'guild',
			guildId: String(guildObj.id),
			sheetKey: keyStr,
		}
	}

	return null
}

export default plugin({
	start({ cleanup, plugin }) {
		if (plugin.startedLate) {
			plugin.requireReload()
		}

		// Patch openLazy (zero synchronous store access or module scans on startup!)
		if (typeof (ActionSheetActionCreators as any)?.openLazy === 'function') {
			cleanup(
				before(ActionSheetActionCreators as any, 'openLazy', (args: any[]) => {
					try {
						const [componentPromise, sheetKey, props] = args
						if (!componentPromise) return args

						const target = resolveSheetTarget(sheetKey, props)
						if (!target) return args

						const wrappedPromise = Promise.resolve(componentPromise).then((mod: any) => {
							if (!mod?.default) return mod
							return {
								...mod,
								default: wrapComponent(mod.default, target, 0),
							}
						})

						return [wrappedPromise, sheetKey, props, ...args.slice(3)]
					} catch {
						return args
					}
				}),
			)
		}

		// Also patch open(key, Component, props) in case this Discord build opens channel sheets directly
		if (typeof (ActionSheetActionCreators as any)?.open === 'function') {
			cleanup(
				before(ActionSheetActionCreators as any, 'open', (args: any[]) => {
					try {
						const [sheetKey, Component, props] = args
						if (!Component) return args

						const target = resolveSheetTarget(sheetKey, props)
						if (!target) return args

						return [sheetKey, wrapComponent(Component, target, 0), props, ...args.slice(3)]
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
