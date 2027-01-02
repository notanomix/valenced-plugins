import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { React } from '@valenced/react'
import { ScrollView, View } from 'react-native'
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
	FALLBACK_PRESETS,
	formatEmojiDisplay,
	parseEmojiInput,
	toEmojiMarkup,
} from './state'
import type { Settings, TargetOverride } from './state'

interface PickerOption {
	id: string
	name: string
	sub?: string
}

type EmojiTargetField = 'global' | 'dm' | 'override'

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

function listCustomEmojis(query: string, guildId?: string): Array<{ label: string; markup: string }> {
	try {
		const q = query.trim().toLowerCase().replace(/^:|:$/g, '')
		const emojiStore = (Stores as any).EmojiStore
		const list: any[] = guildId
			? (emojiStore?.getGuildEmoji?.(guildId) ?? [])
			: emojiStore?.getGuilds?.()
				? Object.values(emojiStore.getGuilds()).flatMap((g: any) => g?.emojis ?? [])
				: []
		const seen = new Set<string>()
		const out: Array<{ label: string; markup: string }> = []
		for (const e of list) {
			if (out.length >= 40) break
			if (!e?.id || !e?.name || e?.available === false) continue
			const id = String(e.id)
			if (seen.has(id)) continue
			if (q && !String(e.name).toLowerCase().includes(q) && !id.includes(q)) continue
			seen.add(id)
			out.push({
				label: `:${e.name}:${e.animated ? ' (animated)' : ''}`,
				markup: toEmojiMarkup({
					id,
					name: String(e.name),
					animated: Boolean(e.animated),
				}),
			})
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
				return { id: String(channelId), kind: 'channel', label: `${gName}${chName}` }
			}
			return {
				id: String(guildId),
				kind: 'server',
				label: guild?.name ? String(guild.name) : `Server ${guildId}`,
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
				return `Current chat blocks external emojis → Discord default (falls back to ${fb.name} if external).`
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

	const [globalDraft, setGlobalDraft] = React.useState(settings.globalEmoji)
	const [fallbackDraft, setFallbackDraft] = React.useState(settings.fallbackEmoji)
	const [dmDraft, setDmDraft] = React.useState(settings.dmDefaultEmoji)
	const [targetId, setTargetId] = React.useState('')
	const [targetKind, setTargetKind] = React.useState<'server' | 'channel' | 'dm'>('server')
	const [targetLabel, setTargetLabel] = React.useState('')
	const [overrideEmoji, setOverrideEmoji] = React.useState('')
	const [pickerMode, setPickerMode] = React.useState<'none' | 'servers' | 'dms' | 'emojis'>('none')
	const [emojiField, setEmojiField] = React.useState<EmojiTargetField>('override')
	const [searchQuery, setSearchQuery] = React.useState('')
	const [allServerEmojis, setAllServerEmojis] = React.useState(true)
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

	const openEmojiPicker = (field: EmojiTargetField) => {
		if (pickerMode === 'emojis' && emojiField === field) {
			setPickerMode('none')
			return
		}
		setEmojiField(field)
		setSearchQuery('')
		setPickerMode('emojis')
	}

	const applyPickedEmoji = (markup: string) => {
		if (emojiField === 'global') {
			setGlobalDraft(markup)
			update({ globalEmoji: markup })
		} else if (emojiField === 'dm') {
			setDmDraft(markup)
			update({ dmDefaultEmoji: markup })
		} else {
			setOverrideEmoji(markup)
		}
		setPickerMode('none')
		setSearchQuery('')
	}

	const saveOverride = () => {
		const cleanId = targetId.trim()
		const cleanEmoji = overrideEmoji.trim()
		if (!cleanId) {
			setStatusMsg('Pick a server/DM or enter an ID first.')
			return
		}
		const parsed = parseEmojiInput(cleanEmoji)
		if (!parsed) {
			setStatusMsg('Enter a valid emoji (💙, <:name:id>, or :name:).')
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
		setPickerMode('none')
		setStatusMsg(`Saved ${entry.label} → ${formatEmojiDisplay(normalizedEmoji)}`)
	}

	const editOverride = (item: TargetOverride) => {
		setTargetId(item.id)
		setTargetKind(item.kind)
		setTargetLabel(item.label)
		setOverrideEmoji(item.emoji)
		setStatusMsg(`Editing ${item.label} — change emoji and tap Save Override.`)
	}

	const removeOverride = (id: string) => {
		const next = { ...settings.overrides }
		delete next[id]
		update({ overrides: next })
		setStatusMsg('Removed override.')
	}

	const overrideList = Object.values(settings.overrides)
	const servers = pickerMode === 'servers' ? listJoinedServers(searchQuery) : []
	const dms = pickerMode === 'dms' ? listRecentDms(searchQuery) : []
	const scopedGuildId =
		!allServerEmojis && emojiField === 'override' && targetKind === 'server' && targetId
			? targetId
			: undefined
	const customEmojis =
		pickerMode === 'emojis' ? listCustomEmojis(searchQuery, scopedGuildId) : []

	const nitro = hasNitro()

	return (
		<ScrollView
			contentContainerStyle={{ padding: 16, paddingBottom: 64 }}
			keyboardShouldPersistTaps="handled"
		>
			<Stack spacing={20}>
				<Card>
					<Stack spacing={6}>
						<Text variant="heading-sm/semibold" color="text-strong">
							Status • {nitro ? 'Nitro Account' : 'Standard Account'}
						</Text>
						<Text variant="text-sm/normal" color="text-default">
							{describeCurrentChatStatus(settings)}
						</Text>
						<Text variant="text-xs/normal" color="text-muted">
							Fallback: {getFallbackEmoji(settings).name} • Overrides: {overrideList.length}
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
						subLabel="Uses your fallback emoji if external emojis or Nitro are unavailable"
						value={settings.autoFallback}
						onValueChange={(autoFallback: boolean) => update({ autoFallback })}
					/>
				</TableRowGroup>

				<TableRowGroup title="Fallback Emoji (Standard Discord Emoji)">
					<View style={{ padding: 12 }}>
						<Stack spacing={10}>
							<TextInput
								label="Fallback emoji"
								placeholder="❤️"
								value={fallbackDraft}
								onChange={(text: string) => {
									setFallbackDraft(text)
									const parsed = parseEmojiInput(text)
									if (parsed && !parsed.id) {
										update({ fallbackEmoji: text.trim() })
									}
								}}
							/>
							<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
								{FALLBACK_PRESETS.map(em => (
									<Button
										key={em}
										size="sm"
										variant={settings.fallbackEmoji === em ? 'primary' : 'secondary'}
										text={em}
										onPress={() => {
											setFallbackDraft(em)
											update({ fallbackEmoji: em })
										}}
									/>
								))}
							</View>
						</Stack>
					</View>
				</TableRowGroup>

				<TableRowGroup title="Global & DM Defaults (Optional)">
					<View style={{ padding: 12 }}>
						<Stack spacing={12}>
							<TextInput
								label="Global double-tap emoji (leave blank for Discord's setting)"
								placeholder="e.g. 💙, <:transheart:123>, or :transheart:"
								value={globalDraft}
								onChange={(text: string) => {
									setGlobalDraft(text)
									const trimmed = text.trim()
									if (!trimmed) {
										update({ globalEmoji: '' })
										return
									}
									const parsed = parseEmojiInput(trimmed)
									if (parsed) update({ globalEmoji: toEmojiMarkup(parsed) })
								}}
							/>
							<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
								<Button
									size="sm"
									variant="secondary"
									text="Pick Custom for Global"
									onPress={() => openEmojiPicker('global')}
								/>
								{settings.globalEmoji ? (
									<Button
										size="sm"
										variant="secondary"
										text="Clear Global"
										onPress={() => {
											setGlobalDraft('')
											update({ globalEmoji: '' })
										}}
									/>
								) : null}
							</View>
							{globalDraft.trim() ? (
								<Text variant="text-xs/normal" color="text-muted">
									Global preview: {formatEmojiDisplay(globalDraft)}
								</Text>
							) : null}

							<TextInput
								label="Default emoji for all DMs"
								placeholder="e.g. ❤️, <:name:123>, or :name:"
								value={dmDraft}
								onChange={(text: string) => {
									setDmDraft(text)
									const trimmed = text.trim()
									if (!trimmed) {
										update({ dmDefaultEmoji: '' })
										return
									}
									const parsed = parseEmojiInput(trimmed)
									if (parsed) update({ dmDefaultEmoji: toEmojiMarkup(parsed) })
								}}
							/>
							<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
								<Button
									size="sm"
									variant="secondary"
									text="Pick Custom for DMs"
									onPress={() => openEmojiPicker('dm')}
								/>
								{settings.dmDefaultEmoji ? (
									<Button
										size="sm"
										variant="secondary"
										text="Clear DM Default"
										onPress={() => {
											setDmDraft('')
											update({ dmDefaultEmoji: '' })
										}}
									/>
								) : null}
							</View>
							{dmDraft.trim() ? (
								<Text variant="text-xs/normal" color="text-muted">
									DM default preview: {formatEmojiDisplay(dmDraft)}
								</Text>
							) : null}
						</Stack>
					</View>
				</TableRowGroup>

				<Card>
					<Stack spacing={12}>
						<Text variant="heading-md/semibold" color="text-strong">
							Add or Edit Override
						</Text>

						<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
							<Button
								size="sm"
								variant="secondary"
								text="Current Server / DM"
								onPress={() => {
									const cur = getCurrentTarget(false)
									if (!cur) {
										setStatusMsg('Open a server or DM first, or pick one below.')
										return
									}
									setTargetId(cur.id)
									setTargetKind(cur.kind)
									setTargetLabel(cur.label)
									setPickerMode('none')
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
										setStatusMsg('Open a channel first.')
										return
									}
									setTargetId(cur.id)
									setTargetKind(cur.kind)
									setTargetLabel(cur.label)
									setPickerMode('none')
									setStatusMsg(`Selected ${cur.label}`)
								}}
							/>
							<Button
								size="sm"
								variant="secondary"
								text={pickerMode === 'servers' ? 'Hide Servers' : 'Pick Server'}
								onPress={() => {
									setSearchQuery('')
									setPickerMode(m => (m === 'servers' ? 'none' : 'servers'))
								}}
							/>
							<Button
								size="sm"
								variant="secondary"
								text={pickerMode === 'dms' ? 'Hide DMs' : 'Pick DM'}
								onPress={() => {
									setSearchQuery('')
									setPickerMode(m => (m === 'dms' ? 'none' : 'dms'))
								}}
							/>
							<Button
								size="sm"
								variant="secondary"
								text={
									pickerMode === 'emojis' && emojiField === 'override'
										? 'Hide Emojis'
										: 'Pick Custom Emoji'
								}
								onPress={() => openEmojiPicker('override')}
							/>
						</View>

						{pickerMode !== 'none' && (
							<Stack spacing={8}>
								<TextInput
									label={
										pickerMode === 'servers'
											? 'Search servers'
											: pickerMode === 'dms'
												? 'Search DMs'
												: 'Search custom emojis'
									}
									placeholder="Type a name..."
									value={searchQuery}
									onChange={setSearchQuery}
								/>
								{pickerMode === 'emojis' &&
									emojiField === 'override' &&
									targetKind === 'server' &&
									targetId ? (
									<Button
										size="sm"
										variant="secondary"
										text={allServerEmojis ? 'Showing: All Servers (tap for This Server)' : 'Showing: This Server (tap for All Servers)'}
										onPress={() => setAllServerEmojis(v => !v)}
									/>
								) : null}
							</Stack>
						)}

						{pickerMode === 'servers' && (
							<TableRadioGroup
								title={`Servers (${servers.length})`}
								value={targetId}
								onChange={(id: string) => {
									const found = servers.find(s => s.id === id)
									if (found) {
										setTargetId(found.id)
										setTargetKind('server')
										setTargetLabel(found.name)
										setPickerMode('none')
										setSearchQuery('')
									}
								}}
							>
								{servers.length === 0 ? (
									<TableRow label="No matching servers" />
								) : (
									servers.map(s => (
										<TableRadioRow key={s.id} label={s.name} subLabel={s.sub} value={s.id} />
									))
								)}
							</TableRadioGroup>
						)}

						{pickerMode === 'dms' && (
							<TableRadioGroup
								title={`Recent DMs (${dms.length})`}
								value={targetId}
								onChange={(id: string) => {
									const found = dms.find(d => d.id === id)
									if (found) {
										setTargetId(found.id)
										setTargetKind('dm')
										setTargetLabel(`DM: ${found.name}`)
										setPickerMode('none')
										setSearchQuery('')
									}
								}}
							>
								{dms.length === 0 ? (
									<TableRow label="No matching DMs" />
								) : (
									dms.map(d => (
										<TableRadioRow key={d.id} label={d.name} subLabel={d.sub} value={d.id} />
									))
								)}
							</TableRadioGroup>
						)}

						{pickerMode === 'emojis' && (
							<TableRadioGroup
								title={`Custom Emojis (${customEmojis.length})`}
								value={
									emojiField === 'global'
										? globalDraft
										: emojiField === 'dm'
											? dmDraft
											: overrideEmoji
								}
								onChange={applyPickedEmoji}
							>
								{customEmojis.length === 0 ? (
									<TableRow label="No matching custom emojis" />
								) : (
									customEmojis.map(em => (
										<TableRadioRow
											key={em.markup}
											label={em.label}
											subLabel={em.markup}
											value={em.markup}
										/>
									))
								)}
							</TableRadioGroup>
						)}

						<TextInput
							label="Server, Channel, or DM ID"
							placeholder="Paste ID or use a picker button above"
							value={targetId}
							onChange={setTargetId}
						/>

						<TextInput
							label="Emoji (Unicode, <:name:id>, or :name:)"
							placeholder="e.g. 💙, <:transheart:123>, or :transheart:"
							value={overrideEmoji}
							onChange={setOverrideEmoji}
						/>

						{overrideEmoji.trim() ? (
							<Text variant="text-xs/normal" color="text-muted">
								Parsed: {formatEmojiDisplay(overrideEmoji)}
							</Text>
						) : null}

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
							<View key={item.id} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
								<Stack spacing={6}>
									<Text variant="text-md/semibold" color="text-strong">
										{item.label}
									</Text>
									<Text variant="text-sm/normal" color="text-muted">
										{item.kind} • {formatEmojiDisplay(item.emoji)}
									</Text>
									<View style={{ flexDirection: 'row', gap: 8 }}>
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
								</Stack>
							</View>
						))
					)}
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}
