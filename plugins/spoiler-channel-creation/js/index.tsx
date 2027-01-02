import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { before } from '@valenced/patcher'
import { React } from '@valenced/react'
import {
	canManageChannels,
	FLAG_IS_SPOILER_CHANNEL,
	getChannel,
	getGuild,
	getSelectedGuildId,
	hasFlag,
	patchChannel,
	showToast,
	SPOILER_SUPPORTED_TYPES,
} from './api'
import { openSpoilerChannelSheet, renderNativeIcon, SPOILER_SHEET_KEY } from './sheet'

const IGNORED_SHEET_RE =
	/message|user|member|profile|emoji|reaction|sticker|voice.*user|call|role|invite|boost|nitro|gift|thread/i

const SKIP_WRAP_NAME_RE =
	/^(Text|View|Image|ScrollView|FlatList|FlashList|Pressable|Touchable|Button|IconButton|Icon|TableRowAssetIcon|TableRow|ActionSheetRow|TableSwitchRow|ActionSheetSwitchRow|TableRadioRow|FormSwitch|FormRadio|Checkbox|TextInput)$/i

interface SheetTarget {
	kind: 'channel' | 'guild' | 'create_menu'
	guildId: string
	channelId?: string
	sheetKey: string
	cache: WeakMap<any, any>
}

function buildInjectedRows(target: SheetTarget, withIcons: boolean): any[] {
	const { ActionSheetRow, TableRow } = Design as any
	const RowComp = ActionSheetRow ?? TableRow
	if (!RowComp) return []

	if (target.kind === 'channel' && target.channelId) {
		const channel = getChannel(target.channelId)
		if (!channel) return []

		const typeNum = Number(channel.type)
		const isSpoiler = hasFlag(channel, FLAG_IS_SPOILER_CHANNEL)
		const canSpoiler = SPOILER_SUPPORTED_TYPES.has(typeNum)
		const isCategory = typeNum === 4
		const rows: any[] = []

		if (canSpoiler) {
			rows.push(
				<RowComp
					key="scc-toggle-spoiler"
					label={isSpoiler ? 'Disable Spoiler Channel' : 'Enable Spoiler Channel'}
					icon={withIcons ? renderNativeIcon(['EyeSlashIcon', 'EyeIcon']) : undefined}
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

			rows.push(
				<RowComp
					key="scc-channel-options"
					label="Spoiler Channel Options"
					icon={withIcons ? renderNativeIcon(['SettingsIcon', 'WrenchIcon', 'EyeSlashIcon']) : undefined}
					onPress={() => {
						ActionSheetActionCreators.hideActionSheet(target.sheetKey)
						setTimeout(() => {
							openSpoilerChannelSheet({
								guildId: String(channel.guild_id),
								channelId: String(channel.id),
								initialParentId: channel.parent_id ? String(channel.parent_id) : null,
								initialTab: 'edit',
							})
						}, 140)
					}}
				/>,
			)
		} else if (isCategory) {
			rows.push(
				<RowComp
					key="scc-category-create-spoiler"
					label="Create Spoiler Channel"
					icon={withIcons ? renderNativeIcon(['EyeSlashIcon', 'PlusLargeIcon']) : undefined}
					onPress={() => {
						ActionSheetActionCreators.hideActionSheet(target.sheetKey)
						setTimeout(() => {
							openSpoilerChannelSheet({
								guildId: String(channel.guild_id),
								channelId: String(channel.id),
								initialParentId: String(channel.id),
								initialTab: 'create',
							})
						}, 140)
					}}
				/>,
			)
		} else {
			rows.push(
				<RowComp
					key="scc-channel-create-spoiler"
					label="Create Spoiler Channel"
					icon={withIcons ? renderNativeIcon(['EyeSlashIcon', 'PlusLargeIcon']) : undefined}
					onPress={() => {
						ActionSheetActionCreators.hideActionSheet(target.sheetKey)
						setTimeout(() => {
							openSpoilerChannelSheet({
								guildId: String(channel.guild_id),
								initialParentId: channel.parent_id ? String(channel.parent_id) : null,
								initialTab: 'create',
							})
						}, 140)
					}}
				/>,
			)
		}

		return rows
	}

	if (target.kind === 'create_menu') {
		return [
			<RowComp
				key="scc-create-menu-spoiler"
				label="Spoiler Channel"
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

	return [
		<RowComp
			key="scc-guild-create-spoiler"
			label="Create Spoiler Channel"
			icon={withIcons ? renderNativeIcon(['EyeSlashIcon']) : undefined}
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
	return String(
		type.displayName ??
			type.name ??
			type.type?.displayName ??
			type.type?.name ??
			type.render?.displayName ??
			type.render?.name ??
			'',
	)
}

function isActionSheetContainer(node: any): boolean {
	if (!React.isValidElement(node)) return false
	const { ActionSheet, BottomSheet } = Design as any
	if (ActionSheet && node.type === ActionSheet) return true
	if (BottomSheet && node.type === BottomSheet) return true
	const name = getComponentName(node.type)
	return /ActionSheet|BottomSheet|ScrollView/i.test(name)
}

function hasAlreadyInjected(children: any[]): boolean {
	return children.some(
		(c: any) =>
			c?.key &&
			typeof c.key === 'string' &&
			(c.key.includes('scc-') || c.key.includes('spoiler-channel-group')),
	)
}

function getRowLabel(c: any): string {
	const lbl = c?.props?.label ?? c?.props?.text ?? c?.props?.title
	if (typeof lbl === 'string') return lbl
	if (typeof c?.props?.children === 'string') return c.props.children
	return ''
}

function groupHasIcons(children: any[]): boolean {
	return children.some((c: any) => Boolean(c?.props?.icon))
}

function findInsertionMatch(
	children: any[],
	kind: SheetTarget['kind'],
): { index: number; effectiveKind: SheetTarget['kind'] } | null {
	if (kind === 'channel') {
		const editIdx = children.findIndex(c =>
			/edit channel|edit category/i.test(getRowLabel(c)),
		)
		if (editIdx !== -1) return { index: editIdx + 1, effectiveKind: 'channel' }
		if (
			children.some(c =>
				/duplicate channel|copy channel id|delete channel|channel settings/i.test(getRowLabel(c)),
			)
		) {
			return { index: children.length, effectiveKind: 'channel' }
		}
		return null
	}

	// Match Server Settings -> Channels "+" Create sheet (Category / Channel) whether guildId was passed or not
	const hasCat = children.some(c => /^category$/i.test(getRowLabel(c).trim()))
	const chanIdx = children.findIndex(c => /^channel$/i.test(getRowLabel(c).trim()))
	if (hasCat && chanIdx !== -1) {
		return { index: chanIdx + 1, effectiveKind: 'create_menu' }
	}

	if (kind === 'create_menu') return null

	// Guild / Server menu: specifically target the "Create Channel / Create Category / Create Event" group
	const createChanIdx = children.findIndex(c => /create channel/i.test(getRowLabel(c)))
	if (createChanIdx !== -1) return { index: createChanIdx + 1, effectiveKind: 'guild' }
	if (children.some(c => /create category|create event/i.test(getRowLabel(c)))) {
		return { index: children.length, effectiveKind: 'guild' }
	}
	return null
}

function injectExactPass(node: any, target: SheetTarget, depth = 0): { node: any; done: boolean } {
	if (!node || depth > 28) return { node, done: false }

	if (Array.isArray(node)) {
		let changed = false
		let done = false
		const next = node.map(child => {
			if (done) return child
			const res = injectExactPass(child, target, depth + 1)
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

	if (props.children !== undefined) {
		const childArray = React.Children.toArray(props.children)
		if (childArray.length > 0 && !hasAlreadyInjected(childArray)) {
			const match = findInsertionMatch(childArray, target.kind)
			if (match) {
				const effectiveTarget =
					match.effectiveKind === target.kind ? target : { ...target, kind: match.effectiveKind }
				const withIcons =
					effectiveTarget.kind === 'channel' ? true : groupHasIcons(childArray)
				const rows = buildInjectedRows(effectiveTarget, withIcons)
				if (rows.length > 0) {
					const merged = [
						...childArray.slice(0, match.index),
						...rows,
						...childArray.slice(match.index),
					]
					return {
						node: React.cloneElement(node as any, undefined, ...merged),
						done: true,
					}
				}
			}
		}

		const childRes = injectExactPass(props.children, target, depth + 1)
		if (childRes.done) {
			return {
				node: React.cloneElement(node as any, undefined, childRes.node),
				done: true,
			}
		}
	}

	return { node, done: false }
}

function isWrappableComponentType(elType: any): boolean {
	if (!elType) return false
	if (typeof elType === 'function') {
		// Never wrap React class components with function invocation
		if (elType.prototype?.isReactComponent) return false
		return true
	}
	if (typeof elType === 'object') {
		if (typeof elType.type === 'function' && !elType.type.prototype?.isReactComponent) return true
		if (typeof elType.render === 'function') return true
	}
	return false
}

// Wrap ALL custom non-leaf components in the tree (do NOT stop at the first sibling!)
// so every sibling group component (Header, Favorites, Admin/Edit Channel, Create Group) is reached.
function wrapAllCustomChildren(
	node: any,
	target: SheetTarget,
	depth = 0,
	componentDepth = 0,
): { node: any; wrappedCount: number } {
	if (!node || depth > 28) return { node, wrappedCount: 0 }

	if (Array.isArray(node)) {
		let totalWrapped = 0
		const next = node.map(child => {
			const res = wrapAllCustomChildren(child, target, depth + 1, componentDepth)
			totalWrapped += res.wrappedCount
			return res.node
		})
		return { node: totalWrapped > 0 ? next : node, wrappedCount: totalWrapped }
	}

	if (!React.isValidElement(node)) return { node, wrappedCount: 0 }
	const props: any = node.props ?? {}

	if (componentDepth < 8 && isWrappableComponentType(node.type) && !isActionSheetContainer(node)) {
		const name = getComponentName(node.type)
		if (!SKIP_WRAP_NAME_RE.test(name)) {
			const Wrapped = wrapComponent(node.type, target, componentDepth + 1)
			if (Wrapped !== node.type) {
				return {
					node: React.createElement(Wrapped, { ...props, key: node.key ?? undefined }),
					wrappedCount: 1,
				}
			}
		}
	}

	if (props.children !== undefined) {
		const childRes = wrapAllCustomChildren(props.children, target, depth + 1, componentDepth)
		if (childRes.wrappedCount > 0) {
			return {
				node: React.cloneElement(node as any, undefined, childRes.node),
				wrappedCount: childRes.wrappedCount,
			}
		}
	}

	return { node, wrappedCount: 0 }
}

function injectContainerFallback(node: any, target: SheetTarget, depth = 0): { node: any; done: boolean } {
	if (!node || depth > 20 || target.kind === 'create_menu') return { node, done: false }

	if (Array.isArray(node)) {
		let changed = false
		let done = false
		const next = node.map(child => {
			if (done) return child
			const res = injectContainerFallback(child, target, depth + 1)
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

	if (props.children !== undefined) {
		const childRes = injectContainerFallback(props.children, target, depth + 1)
		if (childRes.done) {
			return {
				node: React.cloneElement(node as any, undefined, childRes.node),
				done: true,
			}
		}

		const childArray = React.Children.toArray(props.children)
		if (
			isActionSheetContainer(node) &&
			childArray.length > 0 &&
			!hasAlreadyInjected(childArray)
		) {
			const rows = buildInjectedRows(target, target.kind === 'channel')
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

	return { node, done: false }
}

function processRendered(rendered: any, target: SheetTarget, componentDepth: number): any {
	// Pass 1: exact group match (Edit Channel group, Create Channel group, or Category/Channel menu)
	const exact = injectExactPass(rendered, target, 0)
	if (exact.done) return exact.node

	// Pass 2: wrap ALL sibling custom components so inner group components get inspected
	const wrapped = wrapAllCustomChildren(rendered, target, 0, componentDepth)
	if (wrapped.wrappedCount > 0) return wrapped.node

	// Pass 3: only if no inner components remain at root level, append a clean group to ActionSheet
	if (componentDepth === 0) {
		const fallback = injectContainerFallback(rendered, target, 0)
		if (fallback.done) return fallback.node
	}

	return rendered
}

function wrapComponent(Original: any, target: SheetTarget, componentDepth = 0): any {
	if (!isWrappableComponentType(Original)) return Original

	const cached = target.cache.get(Original)
	if (cached) return cached

	let result: any = Original

	if (typeof Original === 'function') {
		const Wrapped = (props: any) => {
			const rendered = Original(props)
			try {
				return processRendered(rendered, target, componentDepth)
			} catch {
				return rendered
			}
		}
		Wrapped.displayName = `SCC(${getComponentName(Original) || 'Sheet'})`
		result = Wrapped
	} else if (typeof Original.type === 'function') {
		const Inner = Original.type
		const WrappedInner = (props: any) => {
			const rendered = Inner(props)
			try {
				return processRendered(rendered, target, componentDepth)
			} catch {
				return rendered
			}
		}
		WrappedInner.displayName = `SCC(${getComponentName(Inner) || 'MemoSheet'})`
		result = React.memo(WrappedInner, Original.compare)
	} else if (typeof Original.render === 'function') {
		const InnerRender = Original.render
		const WrappedRef = React.forwardRef((props: any, ref: any) => {
			const rendered = InnerRender(props, ref)
			try {
				return processRendered(rendered, target, componentDepth)
			} catch {
				return rendered
			}
		})
		WrappedRef.displayName = `SCC(${getComponentName(Original) || 'RefSheet'})`
		result = WrappedRef
	}

	target.cache.set(Original, result)
	return result
}

function extractChannelFromProps(props: any): any {
	if (!props || typeof props !== 'object') return null

	if (props.channel && typeof props.channel === 'object' && props.channel.id) {
		const real = getChannel(String(props.channel.id))
		return real ?? props.channel
	}

	const rawId =
		(typeof props.channel === 'string' ? props.channel : null) ??
		props.channelId ??
		props.channel_id ??
		props.guildChannel?.id ??
		(props.guild_id && props.id ? props.id : null)

	if (rawId) {
		return getChannel(String(rawId)) ?? props.guildChannel ?? null
	}

	return null
}

function resolveSheetTarget(sheetKey: any, props: any): SheetTarget | null {
	const keyStr = String(sheetKey ?? '')
	if (!keyStr || keyStr === SPOILER_SHEET_KEY) return null
	if (props?.message || props?.user || props?.member || IGNORED_SHEET_RE.test(keyStr)) return null

	// 1. Channel or Category long-press sheet
	const channelObj = extractChannelFromProps(props)
	if (channelObj?.id && channelObj?.guild_id) {
		const guildObj = getGuild(String(channelObj.guild_id))
		if (!canManageChannels(channelObj, guildObj)) return null
		return {
			kind: 'channel',
			guildId: String(channelObj.guild_id),
			channelId: String(channelObj.id),
			sheetKey: keyStr,
			cache: new WeakMap(),
		}
	}

	// 2. Server / Guild menu sheet
	const rawGuildId =
		(typeof props?.guild === 'string' ? props.guild : props?.guild?.id) ??
		props?.guildId ??
		props?.guild_id
	const guildObj =
		props?.guild && typeof props.guild === 'object' && props.guild.id
			? props.guild
			: rawGuildId
				? getGuild(String(rawGuildId))
				: null

	if (guildObj?.id) {
		if (!canManageChannels(guildObj)) return null
		return {
			kind: 'guild',
			guildId: String(guildObj.id),
			sheetKey: keyStr,
			cache: new WeakMap(),
		}
	}

	// 3. Server Settings -> Channels -> "+" Create bottom sheet (strictly matches Category + Channel rows)
	const selectedGuildId = getSelectedGuildId()
	if (selectedGuildId) {
		const selectedGuild = getGuild(selectedGuildId)
		if (selectedGuild && canManageChannels(selectedGuild)) {
			return {
				kind: 'create_menu',
				guildId: selectedGuildId,
				sheetKey: keyStr,
				cache: new WeakMap(),
			}
		}
	}

	return null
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
