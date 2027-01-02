import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { React } from '@valenced/react'
import { ScrollView, View } from 'react-native'
import {
	CHANNEL_TYPES,
	createGuildChannel,
	FLAG_HIDE_MEDIA_DOWNLOAD,
	FLAG_IS_SPOILER_CHANNEL,
	formatChannelNameForType,
	getChannel,
	hasFlag,
	listGuildCategories,
	patchChannel,
	showToast,
	SPOILER_SUPPORTED_TYPES,
} from './api'

export const SPOILER_SHEET_KEY = 'spoiler-channel-creation-sheet'

export interface SpoilerSheetProps {
	guildId: string
	channelId?: string
	initialParentId?: string | null
	initialTab?: 'create' | 'edit'
}

export function SpoilerChannelSheet({
	guildId,
	channelId,
	initialParentId,
	initialTab,
}: SpoilerSheetProps) {
	const initialChannel = channelId ? getChannel(channelId) : undefined
	const [channel, setChannel] = React.useState<any>(initialChannel)
	const [busy, setBusy] = React.useState(false)

	const hasExistingEditable = Boolean(
		channel &&
			(SPOILER_SUPPORTED_TYPES.has(Number(channel.type)) ||
				Number(channel.type) === 0 ||
				Number(channel.type) === 5),
	)

	const [mode, setMode] = React.useState<'create' | 'edit'>(
		initialTab ?? (hasExistingEditable ? 'edit' : 'create'),
	)

	const [name, setName] = React.useState('')
	const [typeValue, setTypeValue] = React.useState<string>('0')
	const [markSpoiler, setMarkSpoiler] = React.useState<boolean>(true)
	const [hideDownload, setHideDownload] = React.useState<boolean>(false)
	const [nsfw, setNsfw] = React.useState<boolean>(false)
	const [showCategories, setShowCategories] = React.useState<boolean>(false)
	const [parentId, setParentId] = React.useState<string>(
		initialParentId ??
			(channel
				? Number(channel.type) === 4
					? String(channel.id)
					: String(channel.parent_id ?? '')
				: ''),
	)

	const categories = React.useMemo(() => listGuildCategories(guildId), [guildId])
	const selectedTypeNum = Number(typeValue)
	const selectedCategoryName =
		categories.find(c => c.id === parentId)?.name ?? 'No Category'

	const {
		ActionSheet,
		BottomSheetTitleHeader,
		TableRowGroup,
		TableRadioGroup,
		TableRadioRow,
		TableSwitchRow,
		TableRow,
		TextInput,
		Button,
		Stack,
		Text,
	} = Design as any

	const isSpoiler = hasFlag(channel, FLAG_IS_SPOILER_CHANNEL)
	const isHideDownload = hasFlag(channel, FLAG_HIDE_MEDIA_DOWNLOAD)
	const canSpoilerExisting = channel && SPOILER_SUPPORTED_TYPES.has(Number(channel.type))
	const isMediaExisting = channel && Number(channel.type) === 16
	const canSwitchTextAnnouncement =
		channel && (Number(channel.type) === 0 || Number(channel.type) === 5)

	const handleToggleExistingFlag = async (flag: number, enabled: boolean, label: string) => {
		if (!channel || busy) return
		setBusy(true)
		const currentFlags = Number(channel.flags ?? 0)
		const nextFlags = enabled ? currentFlags | flag : currentFlags & ~flag
		const res = await patchChannel(channel.id, { flags: nextFlags })
		setBusy(false)
		if (res.ok) {
			setChannel(res.channel ?? { ...channel, flags: nextFlags })
			showToast(`${label} ${enabled ? 'enabled' : 'disabled'}`, 'success')
		} else {
			showToast(res.error ?? `Failed to update ${label}`, 'critical')
		}
	}

	const handleSwitchType = async (targetType: number) => {
		if (!channel || busy) return
		setBusy(true)
		const res = await patchChannel(channel.id, { type: targetType })
		setBusy(false)
		if (res.ok) {
			setChannel(res.channel ?? { ...channel, type: targetType })
			showToast(
				targetType === 5 ? 'Changed to Announcement Channel' : 'Changed to Text Channel',
				'success',
			)
		} else {
			showToast(res.error ?? 'Could not change channel type', 'critical')
		}
	}

	const handleCreate = async () => {
		const formatted = formatChannelNameForType(name, selectedTypeNum)
		if (!formatted || busy) {
			showToast('Enter a valid channel name', 'critical')
			return
		}
		setBusy(true)
		let flags = 0
		if (markSpoiler && SPOILER_SUPPORTED_TYPES.has(selectedTypeNum)) {
			flags |= FLAG_IS_SPOILER_CHANNEL
		}
		if (selectedTypeNum === 16 && hideDownload) {
			flags |= FLAG_HIDE_MEDIA_DOWNLOAD
		}

		const res = await createGuildChannel(guildId, {
			name: formatted,
			type: selectedTypeNum,
			parent_id: parentId || null,
			flags,
			nsfw,
		})
		setBusy(false)

		if (res.ok) {
			showToast(`Created #${res.channel?.name ?? formatted}`, 'success')
			ActionSheetActionCreators.hideActionSheet(SPOILER_SHEET_KEY)
		} else {
			showToast(res.error ?? 'Failed to create channel', 'critical')
		}
	}

	const title =
		mode === 'edit' && channel?.name ? `#${channel.name}` : 'Create Spoiler Channel'

	const content = (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 36, gap: 16 }}>
			{BottomSheetTitleHeader ? (
				<BottomSheetTitleHeader title={title} />
			) : (
				<Text variant="heading-lg/semibold">{title}</Text>
			)}

			{hasExistingEditable && (
				<Stack direction="horizontal" spacing={8}>
					<View style={{ flex: 1 }}>
						<Button
							text="Current Channel"
							size="sm"
							variant={mode === 'edit' ? 'primary' : 'secondary'}
							onPress={() => setMode('edit')}
						/>
					</View>
					<View style={{ flex: 1 }}>
						<Button
							text="Create Channel"
							size="sm"
							variant={mode === 'create' ? 'primary' : 'secondary'}
							onPress={() => setMode('create')}
						/>
					</View>
				</Stack>
			)}

			{mode === 'edit' && channel && (
				<>
					<TableRowGroup title="Content Visibility">
						{canSpoilerExisting && (
							<TableSwitchRow
								label="Spoiler Channel"
								subLabel="Hides channel content behind a spoiler notice until members opt in"
								value={isSpoiler}
								disabled={busy}
								onValueChange={(v: boolean) =>
									handleToggleExistingFlag(FLAG_IS_SPOILER_CHANNEL, v, 'Spoiler Channel')
								}
							/>
						)}
						{isMediaExisting && (
							<TableSwitchRow
								label="Hide Media Download Options"
								subLabel="Hides embedded media download buttons in this Media channel"
								value={isHideDownload}
								disabled={busy}
								onValueChange={(v: boolean) =>
									handleToggleExistingFlag(
										FLAG_HIDE_MEDIA_DOWNLOAD,
										v,
										'Hide Media Download',
									)
								}
							/>
						)}
					</TableRowGroup>

					{canSwitchTextAnnouncement && (
						<TableRowGroup title="Channel Type">
							<TableRow
								label={
									Number(channel.type) === 0
										? 'Change to Announcement Channel'
										: 'Change to Text Channel'
								}
								subLabel="Requires Community enabled in this server"
								disabled={busy}
								onPress={() => handleSwitchType(Number(channel.type) === 0 ? 5 : 0)}
							/>
						</TableRowGroup>
					)}
				</>
			)}

			{mode === 'create' && (
				<>
					<View>
						<TextInput
							label="Channel Name"
							placeholder="new-channel"
							value={name}
							onChange={setName}
						/>
					</View>

					{TableRadioGroup && TableRadioRow ? (
						<TableRadioGroup
							title="Channel Type"
							value={typeValue}
							onChange={(v: string) => setTypeValue(String(v))}
						>
							{CHANNEL_TYPES.map(item => (
								<TableRadioRow
									key={item.value}
									label={item.label}
									subLabel={item.subLabel}
									value={item.value}
								/>
							))}
						</TableRadioGroup>
					) : (
						<TableRowGroup title="Channel Type">
							{CHANNEL_TYPES.map(item => (
								<TableRow
									key={item.value}
									label={item.label}
									subLabel={item.subLabel}
									trailing={
										typeValue === item.value ? (
											<Text variant="text-sm/semibold">Selected</Text>
										) : undefined
									}
									onPress={() => setTypeValue(item.value)}
								/>
							))}
						</TableRowGroup>
					)}

					<TableRowGroup title="Channel Options">
						<TableSwitchRow
							label="Spoiler Channel"
							subLabel="Hides channel content behind a spoiler notice until members opt in"
							value={markSpoiler}
							disabled={busy}
							onValueChange={(v: boolean) => setMarkSpoiler(v)}
						/>
						{selectedTypeNum === 16 && (
							<TableSwitchRow
								label="Hide Media Download Options"
								subLabel="Hides embedded media download buttons in this Media channel"
								value={hideDownload}
								disabled={busy}
								onValueChange={(v: boolean) => setHideDownload(v)}
							/>
						)}
						<TableSwitchRow
							label="Age-Restricted Channel"
							subLabel="Users must confirm they are of over legal age to view content"
							value={nsfw}
							disabled={busy}
							onValueChange={(v: boolean) => setNsfw(v)}
						/>
						{categories.length > 0 && (
							<TableRow
								label="Category"
								subLabel={selectedCategoryName}
								onPress={() => setShowCategories(s => !s)}
							/>
						)}
					</TableRowGroup>

					{showCategories && categories.length > 0 && TableRadioGroup && TableRadioRow && (
						<TableRadioGroup
							title="Select Category"
							value={parentId}
							onChange={(v: string) => {
								setParentId(String(v))
								setShowCategories(false)
							}}
						>
							<TableRadioRow label="No Category" value="" />
							{categories.map(cat => (
								<TableRadioRow key={cat.id} label={cat.name} value={cat.id} />
							))}
						</TableRadioGroup>
					)}

					<Button
						text={busy ? 'Creating...' : 'Create'}
						variant="primary"
						disabled={busy || !name.trim()}
						onPress={handleCreate}
					/>
				</>
			)}
		</ScrollView>
	)

	return ActionSheet ? <ActionSheet>{content}</ActionSheet> : content
}

export function openSpoilerChannelSheet(props: SpoilerSheetProps) {
	ActionSheetActionCreators.openLazy(
		Promise.resolve({ default: SpoilerChannelSheet }),
		SPOILER_SHEET_KEY,
		props,
	)
}
