import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { React } from '@valenced/react'
import { ScrollView, View } from 'react-native'
import { EmojiBadge, VisualEmojiPicker } from './emojiPicker'
import {
	canUseEmojiInChannel,
	canUseExternalEmojis,
	getChannel,
	getFallbackEmoji,
	hasNitro,
	resolveConfiguredEmoji,
} from './patch'
import {
	DEFAULT_SETTINGS,
	formatEmojiDisplay,
	parseEmojiInput,
	toEmojiMarkup,
} from './state'
import type { Settings, TargetOverride } from './state'

interface PickerOption {
	id: string
	name: string
	sub?: string
	guildId?: string
}

type ActiveEmojiPicker = null | 'fallback' | 'global' | 'dm' | 'override'
type ActiveTargetPicker = 'none' | 'servers' | 'channels' | 'dms'

function listJoinedServers(query: string): PickerOption[] {
	try {
		const q = query.trim().toLowerCase()
		const raw = (Stores as any).GuildStore?.getGuilds?.() ?? {}
		return Object.values(raw)
			.filter((g: any) => g?.id && g?.name)
			.map((g: any) => ({ id: String(g.id), name: String(g.name), sub: String(g.id) }))
			.filter(g => !q || g.name.toLowerCase().includes(q) || g.id.includes(q))
			.sort((a, b) => a.name.localeCompare(b.name))
			.slice(0, 40)
	} catch {
		return []
	}
}

function getGuildChannelsRaw(guildId: string): any[] {
	try {
		const gcStore = (Stores as any).GuildChannelStore
		const bucket = gcStore?.getChannels?.(guildId)
		if (bucket) {
			const selectable = Array.isArray(bucket.SELECTABLE) ? bucket.SELECTABLE : []
			const vocal = Array.isArray(bucket.VOCAL) ? bucket.VOCAL : []
			const merged = [...selectable, ...vocal]
				.map((entry: any) => entry?.channel ?? entry)
				.filter(Boolean)
			if (merged.length > 0) return merged
		}
		const chStore = (Stores as any).ChannelStore
		const byGuild = chStore?.getMutableGuildChannelsForGuild?.(guildId)
		if (byGuild && typeof byGuild === 'object') {
			return Object.values(byGuild)
		}
	} catch {
		// ignore
	}
	return []
}

function listServerChannels(query: string, preferredGuildId?: string): PickerOption[] {
	try {
		const q = query.trim().toLowerCase().replace(/^#/, '')
		const guildStore = (Stores as any).GuildStore
		const activeGuildId =
			preferredGuildId || (Stores as any).SelectedGuildStore?.getGuildId?.() || ''

		const guildIds: string[] = activeGuildId
			? [String(activeGuildId)]
			: Object.keys(guildStore?.getGuilds?.() ?? {}).slice(0, 15)

		const out: PickerOption[] = []
		const seen = new Set<string>()
		for (const gid of guildIds) {
			if (out.length >= 40) break
			const gName = guildStore?.getGuild?.(gid)?.name
			const channels = getGuildChannelsRaw(gid)
			for (const ch of channels) {
				if (out.length >= 40) break
				if (!ch?.id || !ch?.name || ch.type === 4) continue
				const id = String(ch.id)
				if (seen.has(id)) continue
				const chName = String(ch.name)
				const label = gName ? `${gName} / #${chName}` : `#${chName}`
				if (q && !chName.toLowerCase().includes(q) && !label.toLowerCase().includes(q) && !id.includes(q)) {
					continue
				}
				seen.add(id)
				out.push({
					id,
					name: `#${chName}`,
					sub: gName ? String(gName) : id,
					guildId: gid,
				})
			}
		}
		return out
	} catch {
		return []
	}
}

function listRecentDms(query: string): PickerOption[] {
	try {
		const q = query.trim().toLowerCase()
		const ids: string[] =
			(Stores as any).PrivateChannelSortStore?.getPrivateChannelIds?.() ?? []
		const channelStore = (Stores as any).ChannelStore
		const userStore = (Stores as any).UserStore
		const out: PickerOption[] = []
		for (const id of ids) {
			if (out.length >= 40) break
			const ch = channelStore?.getChannel?.(id)
			if (!ch) continue
			let label = ch.name ? String(ch.name) : ''
			if (!label && Array.isArray(ch.recipients)) {
				label = ch.recipients
					.map((uid: string) => {
						const u = userStore?.getUser?.(uid)
						return u?.globalName || u?.username || uid
					})
					.filter(Boolean)
					.join(', ')
			}
			const finalLabel = label || `DM ${id}`
			if (q && !finalLabel.toLowerCase().includes(q) && !String(id).includes(q)) continue
			out.push({ id: String(id), name: finalLabel, sub: String(id) })
		}
		return out
	} catch {
		return []
	}
}

function getCurrentTarget(preferChannel: boolean): {
	id: string
	kind: 'server' | 'channel' | 'dm'
	label: string
	guildId?: string
} | null {
	try {
		const guildId = (Stores as any).SelectedGuildStore?.getGuildId?.()
		const channelId = (Stores as any).SelectedChannelStore?.getChannelId?.()
		if (guildId) {
			const guild = (Stores as any).GuildStore?.getGuild?.(guildId)
			if (preferChannel && channelId) {
				const ch = (Stores as any).ChannelStore?.getChannel?.(channelId)
				const chName = ch?.name ? `#${ch.name}` : channelId
				const gName = guild?.name ? `${guild.name} / ` : ''
				return {
					id: String(channelId),
					kind: 'channel',
					label: `${gName}${chName}`,
					guildId: String(guildId),
				}
			}
			return {
				id: String(guildId),
				kind: 'server',
				label: guild?.name ? String(guild.name) : `Server ${guildId}`,
				guildId: String(guildId),
			}
		}
		if (channelId) {
			const ch = (Stores as any).ChannelStore?.getChannel?.(channelId)
			let label = ch?.name ? String(ch.name) : ''
			if (!label && Array.isArray(ch?.recipients)) {
				label = ch.recipients
					.map((uid: string) => {
						const u = (Stores as any).UserStore?.getUser?.(uid)
						return u?.globalName || u?.username || uid
					})
					.filter(Boolean)
					.join(', ')
			}
			return {
				id: String(channelId),
				kind: 'dm',
				label: label ? `DM: ${label}` : `DM ${channelId}`,
			}
		}
	} catch {
		// ignore
	}
	return null
}

function describeCurrentChatStatus(settings: Settings): string {
	try {
		const channelId = (Stores as any).SelectedChannelStore?.getChannelId?.()
		if (!channelId) return 'Open any server or DM to preview its active reaction.'
		const channel = getChannel(channelId)
		const extAllowed = canUseExternalEmojis(channel)
		const resolved = resolveConfiguredEmoji(channelId, settings)
		if (!resolved) {
			if (!extAllowed && settings.autoFallback) {
				const fb = getFallbackEmoji(settings)
				return `Current chat blocks external emojis → falls back to ${fb.name} if external.`
			}
			return 'Current chat uses your Discord double-tap emoji.'
		}
		const usable = canUseEmojiInChannel(resolved.emoji, channel, channelId)
		if (!usable && settings.autoFallback) {
			const fb = getFallbackEmoji(settings)
			return `Current chat (${resolved.source}) → auto-fallback to ${fb.name}.`
		}
		return `Current chat (${resolved.source}) → ${formatEmojiDisplay(toEmojiMarkup(resolved.emoji))}.`
	} catch {
		return 'Ready.'
	}
}

export function SettingsComponent({ api }: { api: any }) {
	const stored = api.jsonStorage.use() as Partial<Settings> | undefined
	const settings: Settings = {
		...DEFAULT_SETTINGS,
		...(stored ?? {}),
		overrides: { ...(stored?.overrides ?? {}) },
	}

	const [emojiPicker, setEmojiPicker] = React.useState<ActiveEmojiPicker>(null)
	const [targetPicker, setTargetPicker] = React.useState<ActiveTargetPicker>('none')
	const [targetSearch, setTargetSearch] = React.useState('')
	const [channelScopeGuildId, setChannelScopeGuildId] = React.useState<string>('')

	const [targetId, setTargetId] = React.useState('')
	const [targetKind, setTargetKind] = React.useState<'server' | 'channel' | 'dm'>('server')
	const [targetLabel, setTargetLabel] = React.useState('')
	const [overrideEmoji, setOverrideEmoji] = React.useState('')
	const [statusMsg, setStatusMsg] = React.useState('')

	const {
		Button,
		Card,
		Stack,
		TableRadioGroup,
		TableRadioRow,
		TableRow,
		TableRowGroup,
		TableSwitchRow,
		Text,
		TextInput,
	} = Design

	const update = (patch: Partial<Settings>) => {
		api.jsonStorage.set({ ...settings, ...patch })
	}

	const handleEmojiSelected = (value: string) => {
		if (emojiPicker === 'fallback') {
			update({ fallbackEmoji: value })
		} else if (emojiPicker === 'global') {
			update({ globalEmoji: value })
		} else if (emojiPicker === 'dm') {
			update({ dmDefaultEmoji: value })
		} else if (emojiPicker === 'override') {
			setOverrideEmoji(value)
		}
		setEmojiPicker(null)
	}

	const saveOverride = () => {
		const cleanId = targetId.trim()
		const parsed = parseEmojiInput(overrideEmoji)
		if (!cleanId) {
			setStatusMsg('Pick a Server, Channel, or DM first.')
			return
		}
		if (!parsed) {
			setStatusMsg('Tap Pick Emoji to choose a reaction first.')
			return
		}
		const normalizedEmoji = toEmojiMarkup(parsed)
		const fallbackLabel =
			targetKind === 'server'
				? `Server ${cleanId}`
				: targetKind === 'channel'
					? `Channel ${cleanId}`
					: `DM ${cleanId}`
		const entry: TargetOverride = {
			id: cleanId,
			kind: targetKind,
			label: targetLabel.trim() || fallbackLabel,
			emoji: normalizedEmoji,
		}
		update({
			overrides: {
				...settings.overrides,
				[cleanId]: entry,
			},
		})
		setTargetId('')
		setTargetLabel('')
		setOverrideEmoji('')
		setTargetPicker('none')
		setEmojiPicker(null)
		setStatusMsg(`Saved ${entry.label} → ${formatEmojiDisplay(normalizedEmoji)}`)
	}

	const editOverride = (item: TargetOverride) => {
		setTargetId(item.id)
		setTargetKind(item.kind)
		setTargetLabel(item.label)
		setOverrideEmoji(item.emoji)
		setStatusMsg(`Editing ${item.label}`)
	}

	const removeOverride = (id: string) => {
		const next = { ...settings.overrides }
		delete next[id]
		update({ overrides: next })
		setStatusMsg('Removed override.')
	}

	const overrideList = Object.values(settings.overrides)
	const servers = React.useMemo(
		() => (targetPicker === 'servers' ? listJoinedServers(targetSearch) : []),
		[targetPicker, targetSearch],
	)
	const channels = React.useMemo(
		() =>
			targetPicker === 'channels'
				? listServerChannels(
						targetSearch,
						channelScopeGuildId || (targetKind === 'server' ? targetId : undefined),
					)
				: [],
		[targetPicker, targetSearch, channelScopeGuildId, targetKind, targetId],
	)
	const dms = React.useMemo(
		() => (targetPicker === 'dms' ? listRecentDms(targetSearch) : []),
		[targetPicker, targetSearch],
	)
	const nitro = hasNitro()

	const activePickerItems =
		targetPicker === 'servers' ? servers : targetPicker === 'channels' ? channels : dms

	const renderEmojiRow = (
		label: string,
		subLabel: string,
		value: string,
		pickerKey: Exclude<ActiveEmojiPicker, null>,
		canClear: boolean,
		onClear?: () => void,
	) => (
		<View style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
			<View
				style={{
					flexDirection: 'row',
					alignItems: 'center',
					justifyContent: 'space-between',
					gap: 10,
				}}
			>
				<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
					<View
						style={{
							width: 38,
							height: 38,
							borderRadius: 10,
							backgroundColor: '#2B2D31',
							alignItems: 'center',
							justifyContent: 'center',
						}}
					>
						<EmojiBadge raw={value} size={26} />
					</View>
					<View style={{ flex: 1 }}>
						<Text variant="text-md/semibold" color="text-strong">
							{label}
						</Text>
						<Text variant="text-xs/normal" color="text-muted">
							{value ? formatEmojiDisplay(value) : subLabel}
						</Text>
					</View>
				</View>
				<View style={{ flexDirection: 'row', gap: 6 }}>
					<Button
						size="sm"
						variant={emojiPicker === pickerKey ? 'primary' : 'secondary'}
						text="Pick"
						onPress={() => setEmojiPicker(cur => (cur === pickerKey ? null : pickerKey))}
					/>
					{canClear && value && onClear ? (
						<Button size="sm" variant="secondary" text="Clear" onPress={onClear} />
					) : null}
				</View>
			</View>
		</View>
	)

	return (
		<ScrollView
			contentContainerStyle={{ padding: 16, paddingBottom: 64 }}
			keyboardShouldPersistTaps="handled"
		>
			<Stack spacing={18}>
				<Card>
					<Stack spacing={6}>
						<Text variant="heading-sm/semibold" color="text-strong">
							Status • {nitro ? 'Nitro Account' : 'Standard Account'}
						</Text>
						<Text variant="text-sm/normal" color="text-default">
							{describeCurrentChatStatus(settings)}
						</Text>
					</Stack>
				</Card>

				<TableRowGroup title="General">
					<TableSwitchRow
						label="Enable Double Tap React+"
						subLabel="Works for both Nitro and non-Nitro users"
						value={settings.enabled}
						onValueChange={(enabled: boolean) => update({ enabled })}
					/>
					<TableSwitchRow
						label="Auto-fallback when custom emoji is blocked"
						subLabel="Falls back to your standard emoji if external emojis or Nitro are unavailable"
						value={settings.autoFallback}
						onValueChange={(autoFallback: boolean) => update({ autoFallback })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Default Emojis">
					{renderEmojiRow(
						'Fallback Emoji',
						'Used when external emojis are blocked',
						settings.fallbackEmoji,
						'fallback',
						false,
					)}
					{renderEmojiRow(
						'Global Double-Tap Emoji',
						'Uses Discord default',
						settings.globalEmoji,
						'global',
						true,
						() => update({ globalEmoji: '' }),
					)}
					{renderEmojiRow(
						'Default DM Emoji',
						'Uses Global / Discord default',
						settings.dmDefaultEmoji,
						'dm',
						true,
						() => update({ dmDefaultEmoji: '' }),
					)}
				</TableRowGroup>

				{emojiPicker && emojiPicker !== 'override' && (
					<VisualEmojiPicker
						title={
							emojiPicker === 'fallback'
								? 'Pick Fallback Emoji'
								: emojiPicker === 'global'
									? 'Pick Global Emoji'
									: 'Pick Default DM Emoji'
						}
						allowCustom={emojiPicker !== 'fallback'}
						selectedValue={
							emojiPicker === 'fallback'
								? settings.fallbackEmoji
								: emojiPicker === 'global'
									? settings.globalEmoji
									: settings.dmDefaultEmoji
						}
						onSelect={handleEmojiSelected}
						onClose={() => setEmojiPicker(null)}
					/>
				)}

				<Card>
					<Stack spacing={12}>
						<Text variant="heading-md/semibold" color="text-strong">
							Add Server, Channel, or DM Override
						</Text>

						<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
							<Button
								size="sm"
								variant="secondary"
								text="Current Server / DM"
								onPress={() => {
									const cur = getCurrentTarget(false)
									if (!cur) {
										setStatusMsg('Open a server or DM first, or use a picker below.')
										return
									}
									setTargetId(cur.id)
									setTargetKind(cur.kind)
									setTargetLabel(cur.label)
									if (cur.guildId) setChannelScopeGuildId(cur.guildId)
									setTargetPicker('none')
									setStatusMsg(`Selected ${cur.label}`)
								}}
							/>
							<Button
								size="sm"
								variant="secondary"
								text="Current Channel"
								onPress={() => {
									const cur = getCurrentTarget(true)
									if (!cur) {
										setStatusMsg('Open a channel first, or tap Pick Channel.')
										return
									}
									setTargetId(cur.id)
									setTargetKind(cur.kind)
									setTargetLabel(cur.label)
									if (cur.guildId) setChannelScopeGuildId(cur.guildId)
									setTargetPicker('none')
									setStatusMsg(`Selected ${cur.label}`)
								}}
							/>
							<Button
								size="sm"
								variant={targetPicker === 'servers' ? 'primary' : 'secondary'}
								text="Pick Server"
								onPress={() => {
									setTargetSearch('')
									setTargetPicker(m => (m === 'servers' ? 'none' : 'servers'))
								}}
							/>
							<Button
								size="sm"
								variant={targetPicker === 'channels' ? 'primary' : 'secondary'}
								text="Pick Channel"
								onPress={() => {
									setTargetSearch('')
									setTargetPicker(m => (m === 'channels' ? 'none' : 'channels'))
								}}
							/>
							<Button
								size="sm"
								variant={targetPicker === 'dms' ? 'primary' : 'secondary'}
								text="Pick DM"
								onPress={() => {
									setTargetSearch('')
									setTargetPicker(m => (m === 'dms' ? 'none' : 'dms'))
								}}
							/>
						</View>

						{targetPicker !== 'none' && (
							<Stack spacing={8}>
								<TextInput
									label={
										targetPicker === 'servers'
											? 'Search servers'
											: targetPicker === 'channels'
												? 'Search channels'
												: 'Search DMs'
									}
									placeholder="Type a name..."
									value={targetSearch}
									onChange={setTargetSearch}
								/>
								<TableRadioGroup
									title={
										targetPicker === 'servers'
											? `Servers (${servers.length})`
											: targetPicker === 'channels'
												? `Channels (${channels.length})`
												: `Recent DMs (${dms.length})`
									}
									value={targetId}
									onChange={(id: string) => {
										const found = activePickerItems.find(x => x.id === id)
										if (!found) return
										setTargetId(found.id)
										if (targetPicker === 'servers') {
											setTargetKind('server')
											setTargetLabel(found.name)
											setChannelScopeGuildId(found.id)
										} else if (targetPicker === 'channels') {
											setTargetKind('channel')
											setTargetLabel(found.sub ? `${found.sub} / ${found.name}` : found.name)
											if (found.guildId) setChannelScopeGuildId(found.guildId)
										} else {
											setTargetKind('dm')
											setTargetLabel(`DM: ${found.name}`)
										}
										setTargetPicker('none')
										setTargetSearch('')
									}}
								>
									{activePickerItems.length === 0 ? (
										<TableRow label="No matches found" />
									) : (
										activePickerItems.map(item => (
											<TableRadioRow
												key={item.id}
												label={item.name}
												subLabel={item.sub}
												value={item.id}
											/>
										))
									)}
								</TableRadioGroup>
							</Stack>
						)}

						<View
							style={{
								flexDirection: 'row',
								alignItems: 'center',
								justifyContent: 'space-between',
								backgroundColor: '#1E1F22',
								borderRadius: 10,
								padding: 12,
								gap: 10,
							}}
						>
							<View style={{ flex: 1 }}>
								<Text variant="text-sm/semibold" color="text-strong">
									{targetLabel || 'No target selected yet'}
								</Text>
								<Text variant="text-xs/normal" color="text-muted">
									{overrideEmoji
										? `Emoji: ${formatEmojiDisplay(overrideEmoji)}`
										: 'Tap Pick Emoji to choose a reaction'}
								</Text>
							</View>
							<View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
								<EmojiBadge raw={overrideEmoji} size={26} />
								<Button
									size="sm"
									variant={emojiPicker === 'override' ? 'primary' : 'secondary'}
									text="Pick Emoji"
									onPress={() => setEmojiPicker(cur => (cur === 'override' ? null : 'override'))}
								/>
							</View>
						</View>

						{emojiPicker === 'override' && (
							<VisualEmojiPicker
								title="Pick Override Emoji"
								allowCustom={true}
								scopedGuildId={
									targetKind === 'server' && targetId
										? targetId
										: channelScopeGuildId || undefined
								}
								selectedValue={overrideEmoji}
								onSelect={handleEmojiSelected}
								onClose={() => setEmojiPicker(null)}
							/>
						)}

						<Button variant="primary" text="Save Override" onPress={saveOverride} />

						{statusMsg ? (
							<Text variant="text-sm/normal" color="text-muted">
								{statusMsg}
							</Text>
						) : null}
					</Stack>
				</Card>

				<TableRowGroup title={`Saved Overrides (${overrideList.length})`}>
					{overrideList.length === 0 ? (
						<TableRow
							label="No overrides yet"
							subLabel="Uses your global double-tap emoji and falls back automatically when needed."
						/>
					) : (
						overrideList.map(item => (
							<View key={item.id} style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
								<View
									style={{
										flexDirection: 'row',
										alignItems: 'center',
										justifyContent: 'space-between',
										gap: 10,
									}}
								>
									<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
										<View
											style={{
												width: 36,
												height: 36,
												borderRadius: 10,
												backgroundColor: '#2B2D31',
												alignItems: 'center',
												justifyContent: 'center',
											}}
										>
											<EmojiBadge raw={item.emoji} size={24} />
										</View>
										<View style={{ flex: 1 }}>
											<Text variant="text-md/semibold" color="text-strong">
												{item.label}
											</Text>
											<Text variant="text-xs/normal" color="text-muted">
												{item.kind} • {formatEmojiDisplay(item.emoji)}
											</Text>
										</View>
									</View>
									<View style={{ flexDirection: 'row', gap: 6 }}>
										<Button
											size="sm"
											variant="secondary"
											text="Edit"
											onPress={() => editOverride(item)}
										/>
										<Button
											size="sm"
											variant="destructive"
											text="Remove"
											onPress={() => removeOverride(item.id)}
										/>
									</View>
								</View>
							</View>
						))
					)}
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}
