import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { React } from '@valenced/react'
import { Image, Pressable, Text as RNText, View } from 'react-native'
import {
	STANDARD_EMOJI_CATEGORIES,
	getCustomEmojiUrl,
	parseEmojiInput,
	toEmojiMarkup,
} from './state'

export interface CustomEmojiItem {
	id: string
	name: string
	animated: boolean
	markup: string
}

const PAGE_SIZE = 36

function collectCustomEmojis(guildId?: string): CustomEmojiItem[] {
	try {
		const emojiStore = (Stores as any).EmojiStore
		const raw: any[] = guildId
			? (emojiStore?.getGuildEmoji?.(guildId) ?? [])
			: emojiStore?.getGuilds?.()
				? Object.values(emojiStore.getGuilds()).flatMap((g: any) => g?.emojis ?? [])
				: []
		const seen = new Set<string>()
		const out: CustomEmojiItem[] = []
		for (const e of raw) {
			if (!e?.id || !e?.name || e?.available === false) continue
			const id = String(e.id)
			if (seen.has(id)) continue
			seen.add(id)
			const name = String(e.name)
			const animated = Boolean(e.animated)
			out.push({
				id,
				name,
				animated,
				markup: toEmojiMarkup({ id, name, animated }),
			})
		}
		return out
	} catch {
		return []
	}
}

export function EmojiBadge({ raw, size = 24 }: { raw: string; size?: number }) {
	const parsed = parseEmojiInput(raw)
	if (!parsed) {
		return <RNText style={{ fontSize: size * 0.7, color: '#949BA4' }}>—</RNText>
	}
	if (parsed.id) {
		return (
			<Image
				source={{ uri: getCustomEmojiUrl(parsed.id) }}
				style={{ width: size, height: size, borderRadius: 4 }}
			/>
		)
	}
	return <RNText style={{ fontSize: size * 0.9, lineHeight: size * 1.15 }}>{parsed.name}</RNText>
}

interface EmojiPickerProps {
	title: string
	allowCustom: boolean
	scopedGuildId?: string
	selectedValue: string
	onSelect: (value: string) => void
	onClose: () => void
}

export function VisualEmojiPicker({
	title,
	allowCustom,
	scopedGuildId,
	selectedValue,
	onSelect,
	onClose,
}: EmojiPickerProps) {
	const [tab, setTab] = React.useState<'standard' | 'custom'>(allowCustom ? 'custom' : 'standard')
	const [category, setCategory] = React.useState('popular')
	const [query, setQuery] = React.useState('')
	const [onlyThisServer, setOnlyThisServer] = React.useState(Boolean(scopedGuildId))
	const [limit, setLimit] = React.useState(PAGE_SIZE)
	const [showManual, setShowManual] = React.useState(false)
	const [manualDraft, setManualDraft] = React.useState('')

	const { Button, Card, Stack, Text, TextInput } = Design

	const allCustom = React.useMemo(() => {
		if (!allowCustom) return []
		return collectCustomEmojis(onlyThisServer && scopedGuildId ? scopedGuildId : undefined)
	}, [allowCustom, onlyThisServer, scopedGuildId])

	const filteredCustom = React.useMemo(() => {
		const q = query.trim().toLowerCase().replace(/^:|:$/g, '')
		if (!q) return allCustom
		return allCustom.filter(e => e.name.toLowerCase().includes(q))
	}, [allCustom, query])

	const visibleCustom = filteredCustom.slice(0, limit)
	const activeCat =
		STANDARD_EMOJI_CATEGORIES.find(c => c.id === category) ?? STANDARD_EMOJI_CATEGORIES[0]

	return (
		<Card>
			<Stack spacing={12}>
				<View
					style={{
						flexDirection: 'row',
						justifyContent: 'space-between',
						alignItems: 'center',
					}}
				>
					<Text variant="heading-md/semibold" color="text-strong">
						{title}
					</Text>
					<Button size="sm" variant="secondary" text="Close" onPress={onClose} />
				</View>

				{allowCustom && (
					<View style={{ flexDirection: 'row', gap: 8 }}>
						<Button
							size="sm"
							variant={tab === 'custom' ? 'primary' : 'secondary'}
							text={`Custom (${allCustom.length})`}
							onPress={() => {
								setTab('custom')
								setLimit(PAGE_SIZE)
							}}
						/>
						<Button
							size="sm"
							variant={tab === 'standard' ? 'primary' : 'secondary'}
							text="Discord Emojis"
							onPress={() => setTab('standard')}
						/>
					</View>
				)}

				{tab === 'standard' ? (
					<Stack spacing={10}>
						<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
							{STANDARD_EMOJI_CATEGORIES.map(cat => (
								<Button
									key={cat.id}
									size="sm"
									variant={category === cat.id ? 'primary' : 'secondary'}
									text={cat.label}
									onPress={() => setCategory(cat.id)}
								/>
							))}
						</View>

						<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
							{activeCat.emojis.map(em => {
								const active = selectedValue === em
								return (
									<Pressable
										key={em}
										onPress={() => onSelect(em)}
										style={{
											width: 44,
											height: 44,
											borderRadius: 10,
											alignItems: 'center',
											justifyContent: 'center',
											backgroundColor: active ? '#5865F2' : '#2B2D31',
										}}
									>
										<RNText style={{ fontSize: 24 }}>{em}</RNText>
									</Pressable>
								)
							})}
						</View>
					</Stack>
				) : (
					<Stack spacing={10}>
						<TextInput
							label="Search custom emojis"
							placeholder="Search by name..."
							value={query}
							onChange={(text: string) => {
								setQuery(text)
								setLimit(PAGE_SIZE)
							}}
						/>

						{scopedGuildId ? (
							<View style={{ flexDirection: 'row', gap: 8 }}>
								<Button
									size="sm"
									variant={onlyThisServer ? 'primary' : 'secondary'}
									text="This Server"
									onPress={() => {
										setOnlyThisServer(true)
										setLimit(PAGE_SIZE)
									}}
								/>
								<Button
									size="sm"
									variant={!onlyThisServer ? 'primary' : 'secondary'}
									text="All Servers"
									onPress={() => {
										setOnlyThisServer(false)
										setLimit(PAGE_SIZE)
									}}
								/>
							</View>
						) : null}

						{visibleCustom.length === 0 ? (
							<Text variant="text-sm/normal" color="text-muted">
								No custom emojis found. Try switching to All Servers or Discord Emojis.
							</Text>
						) : (
							<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
								{visibleCustom.map(em => {
									const active = selectedValue === em.markup
									return (
										<Pressable
											key={em.id}
											onPress={() => onSelect(em.markup)}
											style={{
												width: 46,
												height: 46,
												borderRadius: 10,
												alignItems: 'center',
												justifyContent: 'center',
												backgroundColor: active ? '#5865F2' : '#2B2D31',
											}}
										>
											<Image
												source={{ uri: getCustomEmojiUrl(em.id) }}
												style={{ width: 32, height: 32, borderRadius: 4 }}
											/>
										</Pressable>
									)
								})}
							</View>
						)}

						{filteredCustom.length > limit ? (
							<Button
								size="sm"
								variant="secondary"
								text={`Show more (${filteredCustom.length - limit} left)`}
								onPress={() => setLimit(l => l + PAGE_SIZE)}
							/>
						) : null}
					</Stack>
				)}

				<View style={{ flexDirection: 'row', gap: 8 }}>
					<Button
						size="sm"
						variant="secondary"
						text={showManual ? 'Hide Keyboard Input' : 'Use Keyboard / Paste'}
						onPress={() => setShowManual(v => !v)}
					/>
				</View>

				{showManual && (
					<Stack spacing={8}>
						<TextInput
							label={allowCustom ? 'Type emoji or <:name:id>' : 'Type any standard emoji'}
							placeholder={allowCustom ? '💙 or <:name:123>' : '💙'}
							value={manualDraft}
							onChange={setManualDraft}
						/>
						<Button
							size="sm"
							variant="primary"
							text="Use This Emoji"
							onPress={() => {
								const parsed = parseEmojiInput(manualDraft)
								if (!parsed) return
								if (!allowCustom && parsed.id) return
								onSelect(toEmojiMarkup(parsed))
								setManualDraft('')
								setShowManual(false)
							}}
						/>
					</Stack>
				)}
			</Stack>
		</Card>
	)
}
