import { Design } from '@valenced/discord/design'
import { useEffect, useState } from 'react'
import { Alert } from 'react-native'
import { errorText, getJson, Note, Screen } from '../../../shared/ui'

interface Settings {
	alertOnStart: boolean
}

const URL_SUMMARY = 'https://discordstatus.com/api/v2/summary.json'

function Radar(props: { alertOnStart: boolean; setAlert(value: boolean): void }) {
	const { Button, TableRow, TableRowGroup, TableSwitchRow } = Design
	const [data, setData] = useState<any>(null)
	const [error, setError] = useState('')

	async function refresh() {
		setError('')
		try {
			setData(await getJson(URL_SUMMARY))
		} catch (e) {
			setError(errorText(e))
		}
	}

	useEffect(() => {
		refresh()
	}, [])

	return (
		<Screen>
			<TableRowGroup>
				<TableSwitchRow label="Warn me at startup" value={props.alertOnStart} onValueChange={props.setAlert} />
			</TableRowGroup>
			<Note>{error || data?.status?.description || 'Loading...'}</Note>
			{data?.components ? (
				<TableRowGroup title="Services">
					{data.components.filter((c: any) => !c.group_id).map((c: any) => (
						<TableRow key={c.id} label={c.name} subLabel={c.status.replace(/_/g, ' ')} />
					))}
				</TableRowGroup>
			) : null}
			{data?.incidents?.length ? (
				<TableRowGroup title="Open incidents">
					{data.incidents.map((i: any) => (
						<TableRow key={i.id} label={i.name} subLabel={i.incident_updates?.[0]?.body ?? i.status} />
					))}
				</TableRowGroup>
			) : null}
			<Button text="Refresh" onPress={refresh} />
		</Screen>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: { alertOnStart: true } },
	start({ jsonStorage }) {
		// Runs in the background so startup is never delayed.
		const run = async () => {
			try {
			const settings = await jsonStorage.get()
				if (!settings.alertOnStart) return
				const data = await getJson(URL_SUMMARY)
				if (data.status.indicator !== 'none') Alert.alert('Discord status', data.status.description)
			} catch {
				// Offline at startup: stay quiet.
			}
		}
		run()
	},
	SettingsComponent({ api }) {
		const settings = api.jsonStorage.use()
		return (
			<Radar
				alertOnStart={settings?.alertOnStart ?? true}
				setAlert={(value: boolean) => api.jsonStorage.set({ alertOnStart: value })}
			/>
		)
	},
})
