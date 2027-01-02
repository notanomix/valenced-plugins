import { getAssetIdByName } from '@valenced/assets'
import { SheetHeader, TableRowAssetIcon } from '@valenced/components'
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { React } from '@valenced/react'
import { lookupGeneratedIconComponent } from '@valenced/utils/discord'
import { ScrollView, View } from 'react-native'
import {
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
	VIEW_CHANNEL_BIT_STR,
} from './api'

export const SPOILER_SHEET_KEY = 'spoiler-channel-creation-sheet'

export interface SpoilerSheetProps {
	guildId: string
	channelId?: string
	initialParentId?: string | null
	initialTab?: 'create' | 'edit'
}

const NATIVE_CHANNEL_TYPES = [
	{
		value: '0',
		type: 0,
		label: 'Text',
		subLabel: 'Post images, GIFs, stickers, opinions, and puns',
		icons: ['TextIcon', 'ChannelListIcon', 'ChatIcon', 'HashtagIcon'],
	},
	{
		value: '2',
		type: 2,
		label: 'Voice',
		subLabel: 'Hang out together with voice, video, and screen share',
		icons: ['VoiceNormalIcon', 'SpeakerIcon', 'VolumeUpIcon'],
	},
	{
		value: '15',
		type: 15,
		label: 'Forum',
		subLabel: 'Create a space for organized discussions',
		icons: ['ForumIcon', 'ChatIcon', 'ListViewIcon'],
	},
	{
		value: '5',
		type: 5,
		label: 'Announcement',
		subLabel: 'Important updates for people in and out of the server',
		icons: ['AnnouncementsIcon', 'MegaphoneIcon', 'BellIcon'],
	},
	{
		value: '16',
		type: 16,
		label: 'Media',
		subLabel: 'Share images, videos, and files in posts',
		icons: ['ImageIcon', 'GalleryIcon', 'MediaChannelIcon', 'AttachmentIcon'],
	},
] as const

export function renderNativeIcon(names: readonly string[]): any {
	for (const name of names) {
		try {
			const Comp = lookupGeneratedIconComponent(name)
			if (Comp) {
				if (TableRowAssetIcon) {
					return <TableRowAssetIcon IconComponent={Comp} />
				}
				const Icon = (Design as any)?.TableRow?.Icon ?? (Design as any)?.ActionSheetRow?.Icon
				if (Icon) return <Icon source={Comp} />
			}
		} catch {
			// Try asset ID fallback
		}
		try {
			const id = getAssetIdByName(name)
			if (id) {
				if (TableRowAssetIcon) {
					return <TableRowAssetIcon name={name} />
				}
				const Icon = (Design as any)?.TableRow?.Icon ?? (Design as any)?.ActionSheetRow?.Icon
				if (Icon) return <Icon source={id} />
			}
		} catch {
			// Continue to next candidate name
		}
	}
	return undefined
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
	const [isPrivate, setIsPrivate] = React.useState<boolean>(false)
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
	const isChannelNsfw = Boolean(channel?.nsfw)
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

	const handleToggleExistingNsfw = async (enabled: boolean) => {
		if (!channel || busy) return
		setBusy(true)
		const res = await patchChannel(channel.id, { nsfw: enabled })
		setBusy(false)
		if (res.ok) {
			setChannel(res.channel ?? { ...channel, nsfw: enabled })
			showToast(
				enabled ? 'Age-Restricted Channel enabled' : 'Age-Restricted Channel disabled',
				'success',
			)
		} else {
			showToast(res.error ?? 'Failed to update Age-Restricted setting', 'critical')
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

		const payload: any = {
			name: formatted,
			type: selectedTypeNum,
			parent_id: parentId || null,
			flags,
			nsfw,
		}

		if (isPrivate) {
			payload.permission_overwrites = [
				{
					id: guildId,
					type: 0,
					deny: VIEW_CHANNEL_BIT_STR,
				},
			]
		}

		const res = await createGuildChannel(guildId, payload)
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

	const header =
		mode === 'create' && SheetHeader ? (
			<SheetHeader
				title={title}
				action={
					<Button
						text={busy ? 'Creating...' : 'Create'}
						size="sm"
						variant="primary"
						disabled={busy || !name.trim()}
						onPress={handleCreate}
					/>
				}
			/>
		) : BottomSheetTitleHeader ? (
			<BottomSheetTitleHeader title={title} />
		) : (
			<Text variant="heading-lg/semibold">{title}</Text>
		)

	const content = (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 36, gap: 16 }}>
			{header}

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
								subLabel="Hides channel content behind a spoiler gate until members opt in"
								icon={renderNativeIcon(['EyeSlashIcon', 'EyeIcon'])}
								value={isSpoiler}
								disabled={busy}
								onValueChange={(v: boolean) =>
									handleToggleExistingFlag(FLAG_IS_SPOILER_CHANNEL, v, 'Spoiler Channel')
								}
							/>
						)}
						<TableSwitchRow
							label="Age-Restricted Channel"
							subLabel="Users must confirm they are of legal age to view content"
							icon={renderNativeIcon(['WarningIcon', 'CircleWarningIcon'])}
							value={isChannelNsfw}
							disabled={busy}
							onValueChange={(v: boolean) => handleToggleExistingNsfw(v)}
						/>
						{isMediaExisting && (
							<TableSwitchRow
								label="Hide Media Download Options"
								subLabel="Hides embedded media download buttons in this Media channel"
								icon={renderNativeIcon(['ImageIcon', 'GalleryIcon'])}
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
							<TableSwitchRow
								label="Announcement Channel"
								subLabel="Users can follow this channel in their own servers"
								icon={renderNativeIcon(['AnnouncementsIcon', 'MegaphoneIcon', 'BellIcon'])}
								value={Number(channel.type) === 5}
								disabled={busy}
								onValueChange={(v: boolean) => handleSwitchType(v ? 5 : 0)}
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
							{NATIVE_CHANNEL_TYPES.map(item => (
								<TableRadioRow
									key={item.value}
									label={item.label}
									subLabel={item.subLabel}
									icon={renderNativeIcon(item.icons)}
									value={item.value}
								/>
							))}
						</TableRadioGroup>
					) : (
						<TableRowGroup title="Channel Type">
							{NATIVE_CHANNEL_TYPES.map(item => (
								<TableRow
									key={item.value}
									label={item.label}
									subLabel={item.subLabel}
									icon={renderNativeIcon(item.icons)}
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
							subLabel="Hides channel content behind a spoiler gate until members opt in"
							icon={renderNativeIcon(['EyeSlashIcon', 'EyeIcon'])}
							value={markSpoiler}
							disabled={busy}
							onValueChange={(v: boolean) => setMarkSpoiler(v)}
						/>
						<TableSwitchRow
							label="Private Channel"
							subLabel="Only select members and roles will be able to view this channel"
							icon={renderNativeIcon(['LockIcon', 'LockClosedIcon'])}
							value={isPrivate}
							disabled={busy}
							onValueChange={(v: boolean) => setIsPrivate(v)}
						/>
						{selectedTypeNum === 16 && (
							<TableSwitchRow
								label="Hide Media Download Options"
								subLabel="Hides embedded media download buttons in this Media channel"
								icon={renderNativeIcon(['ImageIcon', 'GalleryIcon'])}
								value={hideDownload}
								disabled={busy}
								onValueChange={(v: boolean) => setHideDownload(v)}
							/>
						)}
						<TableSwitchRow
							label="Age-Restricted Channel"
							subLabel="Users must confirm they are of legal age to view content"
							icon={renderNativeIcon(['WarningIcon', 'CircleWarningIcon'])}
							value={nsfw}
							disabled={busy}
							onValueChange={(v: boolean) => setNsfw(v)}
						/>
						{categories.length > 0 && (
							<TableRow
								label="Category"
								subLabel={selectedCategoryName}
								icon={renderNativeIcon(['FolderIcon', 'ListViewIcon'])}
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
						text={busy ? 'Creating...' : 'Create Spoiler Channel'}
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
