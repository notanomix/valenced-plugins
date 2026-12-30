import { Design } from '@valenced/discord/design'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { useState } from 'react'
import { errorText, getJson, Note, Screen } from '../../../shared/ui'

interface Settings {
	servers: string[]
}

function Ping(props: { servers: string[]; save(servers: string[]): void }) {
	const { TextInput, Button, TableRow, TableRowGroup } = Design
	const [input, setInput] = useState('')
	const [data, setData] = useState<any>(null)
	const [address, setAddress] = useState('')
	const [error, setError] = useState('')

	async function ping(target: string) {
		const clean = target.trim().toLowerCase()
		setData(null)
		if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(clean)) return setError('Enter an address like mc.example.net')
		setError('Pinging...')
		try {
			setData(await getJson(`https://api.mcsrvstat.us/3/${clean}`))
			setAddress(clean)
			setError('')
		} catch (e) {
			setError(errorText(e))
		}
	}

	return (
		<Screen>
			<TextInput label="Server address" placeholder="mc.hypixel.net" value={input} onChange={setInput} />
			<Button text="Ping" onPress={() => ping(input)} />
			{error ? <Note>{error}</Note> : null}
			{data ? (
				<TableRowGroup title={address}>
					<TableRow label="Status" subLabel={data.online ? 'Online' : 'Offline'} />
					<TableRow label="Players" subLabel={data.online ? `${data.players?.online ?? '?'} / ${data.players?.max ?? '?'}` : '-'} />
					<TableRow label="Version" subLabel={data.version ?? 'Unknown'} />
					<TableRow label="Message of the day" subLabel={data.motd?.clean?.join('\n') ?? 'None'} />
					<TableRow label="Copy address" onPress={() => Clipboard.setString(address)} />
					{props.servers.includes(address) ? (
						<TableRow label="Remove favourite" onPress={() => props.save(props.servers.filter(s => s !== address))} />
					) : (
						<TableRow label="Add favourite" onPress={() => props.save([...props.servers, address])} />
					)}
				</TableRowGroup>
			) : null}
			{props.servers.length ? (
				<TableRowGroup title="Favourites">
					{props.servers.map(s => (
						<TableRow key={s} label={s} arrow onPress={() => ping(s)} />
					))}
				</TableRowGroup>
			) : null}
		</Screen>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: { servers: [] } },
	start() {},
	SettingsComponent({ api }) {
		const settings = api.jsonStorage.use()
		return <Ping servers={[...(settings?.servers ?? [])]} save={(servers: string[]) => api.jsonStorage.set({ servers })} />
	},
})
