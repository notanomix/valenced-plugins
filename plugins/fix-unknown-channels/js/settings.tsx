import { Design } from '@valenced/discord/design'
import { React } from '@valenced/react'
import { ScrollView, View } from 'react-native'
import { clearFailedCache } from './patch'
import { DEFAULT_SETTINGS } from './state'
import type { Settings } from './state'

export function SettingsComponent({ api }: { api: any }) {
	const stored = (api?.jsonStorage?.use?.() as Partial<Settings> | undefined) ?? {}
	const settings: Settings = { ...DEFAULT_SETTINGS, ...stored }
	const [cleared, setCleared] = React.useState(false)

	const update = (patch: Partial<Settings>) => {
		api?.jsonStorage?.set?.({ ...settings, ...patch })
	}

	const { TableRowGroup, TableSwitchRow, Button } = Design as any

	return (
		<ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
			<TableRowGroup title="General">
				<TableSwitchRow
					label="Fix Unknown Mentions"
					subLabel="Automatically fetch uncached channels, threads, and forum posts"
					value={settings.enabled}
					onValueChange={(v: boolean) => update({ enabled: v })}
				/>
				<TableSwitchRow
					label="Also Resolve Channel Links"
					subLabel="Fetch uncached channels and threads from discord.com/channels links"
					value={settings.resolveLinks}
					disabled={!settings.enabled}
					onValueChange={(v: boolean) => update({ resolveLinks: v })}
				/>
			</TableRowGroup>

			<View style={{ paddingHorizontal: 4 }}>
				<Button
					text={cleared ? 'Retry Cache Cleared' : 'Clear Retry Cache'}
					variant="secondary"
					onPress={() => {
						clearFailedCache()
						setCleared(true)
						setTimeout(() => setCleared(false), 1800)
					}}
				/>
			</View>
		</ScrollView>
	)
}
