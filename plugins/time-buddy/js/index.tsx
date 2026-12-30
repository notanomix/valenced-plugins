import { Design } from '@valenced/discord/design'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { useState } from 'react'
import { errorText, getJson, Note, Screen } from '../../../shared/ui'

interface Buddy {
	name: string
	city: string
	lat: number
	lon: number
}

interface Settings {
	buddies: Buddy[]
}

async function findCity(city: string) {
	const found = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`)
	if (!found.results?.length) throw new Error('City not found.')
	return found.results[0]
}

async function report(buddy: Buddy): Promise<string> {
	const data = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${buddy.lat}&longitude=${buddy.lon}&current=temperature_2m&timezone=auto`)
	// Shift by the city's offset, then read as UTC. This needs no time zone support on the device.
	const local = new Date(Date.now() + data.utc_offset_seconds * 1000).toISOString().slice(11, 16)
	return `${local} in ${buddy.city}, ${data.current.temperature_2m}°C`
}

function Buddies(props: { buddies: Buddy[]; save(buddies: Buddy[]): void }) {
	const { TextInput, Button, TableRow, TableRowGroup } = Design
	const [name, setName] = useState('')
	const [city, setCity] = useState('')
	const [reports, setReports] = useState<string[]>([])
	const [hours, setHours] = useState('1')
	const [status, setStatus] = useState('')

	async function add() {
		if (!name.trim() || !city.trim()) return setStatus('Enter a name and a city.')
		try {
			const place = await findCity(city.trim())
			props.save([...props.buddies, { name: name.trim(), city: place.name, lat: place.latitude, lon: place.longitude }])
			setName('')
			setCity('')
			setReports([])
			setStatus(`Added: ${place.name}, ${place.country}`)
		} catch (e) {
			setStatus(errorText(e))
		}
	}

	async function refresh() {
		setStatus('Loading...')
		try {
			setReports(await Promise.all(props.buddies.map(report)))
			setStatus('')
		} catch (e) {
			setStatus(errorText(e))
		}
	}

	function copyStamp() {
		const offset = Number(hours)
		if (!hours.trim() || !Number.isFinite(offset)) return setStatus('Enter a number of hours.')
		const unix = Math.floor(Date.now() / 1000 + offset * 3600)
		Clipboard.setString(`<t:${unix}:F> (<t:${unix}:R>)`)
		setStatus('Timestamp copied. Paste it in chat.')
	}

	return (
		<Screen>
			<TextInput label="Friend" value={name} onChange={setName} />
			<TextInput label="City" placeholder="Tokyo" value={city} onChange={setCity} />
			<Button text="Add friend" onPress={add} />
			<Button text="Refresh times" variant="secondary" onPress={refresh} />
			{props.buddies.length ? (
				<TableRowGroup title="Friends">
					{props.buddies.map((b, i) => (
						<TableRow key={`${b.name}-${i}`} label={b.name} subLabel={reports[i] ?? b.city} />
					))}
				</TableRowGroup>
			) : null}
			{props.buddies.length ? (
				<Button text="Remove last friend" variant="destructive" onPress={() => { setReports([]); props.save(props.buddies.slice(0, -1)) }} />
			) : null}
			<TextInput label="Meet in how many hours?" value={hours} onChange={setHours} />
			<Button text="Copy Discord timestamp" onPress={copyStamp} />
			{status ? <Note>{status}</Note> : null}
			<Note>Weather data by Open-Meteo.com</Note>
		</Screen>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: { buddies: [] } },
	start() {},
	SettingsComponent({ api }) {
		const settings = api.jsonStorage.use()
		return <Buddies buddies={[...(settings?.buddies ?? [])]} save={(buddies: Buddy[]) => api.jsonStorage.set({ buddies })} />
	},
})
