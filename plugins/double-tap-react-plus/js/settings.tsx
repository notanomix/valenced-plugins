import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { React } from '@valenced/react'
import { ScrollView, View } from 'react-native'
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

function listJoinedServers(): PickerOption[] {
	try {
		const raw = (Stores as any).GuildStore?.getGuilds?.() ?? {}
		return Object.values(raw)
			.filter((g: any) => g?.id && g?.name)
			.map((g: any) => ({ id: String(g.id), name: String(g.name), sub: String(g.id) }))
			.sort((a, b) => a.name.localeCompare(b.name))
	} catch {
		return []
	}
}

function listRecentDms(): PickerOption[] {
	try {
		const ids: string[] =
			(Stores as any).PrivateChannelSortStore?.getPrivateChannelIds?.() ?? []
		const channelStore = (Stores as any).ChannelStore
		const userStore = (Stores as any).UserStore
		const out: PickerOption[] = []
		for (const id of ids.slice(0, 25)) {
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
			out.push({ id: String(id), name: label || `DM ${id}`, sub: String(id) })
		}
		return out
	} catch {
		return []
	}
}

function listCustomEmojis(guildId?: string): Array<{ label: string; markup: string }> {
	try {
		const emojiStore = (Stores as any).EmojiStore
		const list: any[] = guildId
			? (emojiStore?.getGuildEmoji?.(guildId) ?? [])
			: (emojiStore?.getGuilds?.()
					? Object.values(emojiStore.getGuilds()).flatMap((g: any) => g?.emojis ?? [])
					: [])
		return list
			.filter((e: any) => e?.id && e?.name && e?.available !== false)
			.slice(0, 30)
			.map((e: any) => ({
				label: `:${e.name}:${e.animated ? ' (animated)' : ''}`,
				markup: toEmojiMarkup({
					id: String(e.id),
					name: String(e.name),
					animated: Boolean(e.animated),
				}),
			}))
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
			return { id: String(channelId), kind: 'dm', label: label ? `DM: ${label}` : `DM ${channelId}` }
		}
	} catch {
		// ignore
	}
	return null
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

	const saveOverride = () => {
		const cleanId = targetId.trim()
		const cleanEmoji = overrideEmoji.trim()
		if (!cleanId) {
			setStatusMsg('Pick a server/DM or enter an ID first.')
			return
		}
		if (!parseEmojiInput(cleanEmoji)) {
			setStatusMsg('Enter a valid emoji (e.g. 💙 or <:name:id>).')
			return
		}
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
			emoji: cleanEmoji,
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
		setStatusMsg(`Saved ${entry.label} → ${formatEmojiDisplay(cleanEmoji)}`)
	}

	const removeOverride = (id: string) => {
		const next = { ...settings.overrides }
		delete next[id]
		update({ overrides: next })
	}

	const overrideList = Object.values(settings.overrides)
	const servers = pickerMode === 'servers' ? listJoinedServers() : []
	const dms = pickerMode === 'dms' ? listRecentDms() : []
	const customEmojis =
		pickerMode === 'emojis'
			? listCustomEmojis(targetKind === 'server' && targetId ? targetId : undefined)
			: []

	return (
		<ScrollView
			contentContainerStyle={{ padding: 16, paddingBottom: 64 }}
			keyboardShouldPersistTaps="handled"
		>
			<Stack spacing={20}>
				<TableRowGroup title="General">
					<TableSwitchRow
						label="Enable Double Tap React+"
						subLabel="Works for both Nitro and non-Nitro accounts"
						value={settings.enabled}
						onValueChange={(enabled: boolean) => update({ enabled })}
					/>
					<TableSwitchRow
						label="Auto-fallback when custom emoji is blocked"
						subLabel="Falls back to a standard emoji if external emojis or Nitro are unavailable"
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
								placeholder="e.g. 💙 or <:transheart:1234567890>"
								value={globalDraft}
								onChange={(text: string) => {
									setGlobalDraft(text)
									update({ globalEmoji: text.trim() })
								}}
							/>
							<TextInput
								label="Default emoji for all DMs"
								placeholder="e.g. ❤️ or <:name:1234567890>"
								value={dmDraft}
								onChange={(text: string) => {
									setDmDraft(text)
									update({ dmDefaultEmoji: text.trim() })
								}}
							/>
						</Stack>
					</View>
				</TableRowGroup>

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
								onPress={() => setPickerMode(m => (m === 'servers' ? 'none' : 'servers'))}
							/>
							<Button
								size="sm"
								variant="secondary"
								text={pickerMode === 'dms' ? 'Hide DMs' : 'Pick DM'}
								onPress={() => setPickerMode(m => (m === 'dms' ? 'none' : 'dms'))}
							/>
							<Button
								size="sm"
								variant="secondary"
								text={pickerMode === 'emojis' ? 'Hide Emojis' : 'Pick Custom Emoji'}
								onPress={() => setPickerMode(m => (m === 'emojis' ? 'none' : 'emojis'))}
							/>
						</View>

						{pickerMode === 'servers' && (
							<TableRadioGroup
								title="Your Servers"
								value={targetId}
								onChange={(id: string) => {
									const found = servers.find(s => s.id === id)
									if (found) {
										setTargetId(found.id)
										setTargetKind('server')
										setTargetLabel(found.name)
										setPickerMode('none')
									}
								}}
							>
								{servers.map(s => (
									<TableRadioRow key={s.id} label={s.name} subLabel={s.sub} value={s.id} />
								))}
							</TableRadioGroup>
						)}

						{pickerMode === 'dms' && (
							<TableRadioGroup
								title="Recent DMs"
								value={targetId}
								onChange={(id: string) => {
									const found = dms.find(d => d.id === id)
									if (found) {
										setTargetId(found.id)
										setTargetKind('dm')
										setTargetLabel(`DM: ${found.name}`)
										setPickerMode('none')
									}
								}}
							>
								{dms.map(d => (
									<TableRadioRow key={d.id} label={d.name} subLabel={d.sub} value={d.id} />
								))}
							</TableRadioGroup>
						)}

						{pickerMode === 'emojis' && (
							<TableRadioGroup
								title={
									targetKind === 'server' && targetId
										? 'Server Custom Emojis'
										: 'Your Custom Emojis'
								}
								value={overrideEmoji}
								onChange={(markup: string) => {
									setOverrideEmoji(markup)
									setPickerMode('none')
								}}
							>
								{customEmojis.length === 0 ? (
									<TableRow label="No custom emojis found" />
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
							label="Emoji (Unicode or <:name:id>)"
							placeholder="e.g. 💙 or <:transheart:1234567890>"
							value={overrideEmoji}
							onChange={setOverrideEmoji}
						/>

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
							<TableRow
								key={item.id}
								label={item.label}
								subLabel={`${item.kind} • ${formatEmojiDisplay(item.emoji)} (tap to remove)`}
								onPress={() => removeOverride(item.id)}
							/>
						))
					)}
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}
