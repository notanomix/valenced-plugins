import { Design } from '@valenced/discord/design'
import { useRef, useState } from 'react'
import { Alert, Linking } from 'react-native'
import { errorText, getJson, Note, Screen } from '../../../shared/ui'

interface Repo {
	name: string
	tag: string
}

interface Settings {
	repos: Repo[]
	lastCheck: number
}

async function latestTag(name: string): Promise<string> {
	const release = await getJson(`https://api.github.com/repos/${name}/releases/latest`)
	return release.tag_name
}

async function checkAll(repos: Repo[]) {
	const next: Repo[] = []
	const news: string[] = []
	let failed = 0
	for (const repo of repos) {
		try {
			const tag = await latestTag(repo.name)
			if (tag !== repo.tag) news.push(`${repo.name}: ${tag}`)
			next.push({ name: repo.name, tag })
		} catch {
			failed++
			next.push(repo)
		}
	}
	return { next, news, failed }
}

function Watcher(props: { repos: Repo[]; save(repos: Repo[]): void }) {
	const { TextInput, Button, TableRow, TableRowGroup } = Design
	const [input, setInput] = useState('')
	const [status, setStatus] = useState('')

	const busy = useRef(false)

	async function add() {
		if (busy.current) return
		const name = input.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '')
		if (!/^[\w.-]+\/[\w.-]+$/.test(name)) return setStatus('Use the form owner/repo.')
		if (props.repos.some(r => r.name.toLowerCase() === name.toLowerCase())) return setStatus('Already watching it.')
		busy.current = true
		try {
			const tag = await latestTag(name)
			props.save([...props.repos, { name, tag }])
			setInput('')
			setStatus(`Watching ${name}.`)
		} catch (e) {
			setStatus(errorText(e))
		} finally {
			busy.current = false
		}
	}

	async function check() {
		if (busy.current) return
		busy.current = true
		setStatus('Checking...')
		const result = await checkAll(props.repos)
		props.save(result.next)
		const failed = result.failed ? ` ${result.failed} could not be checked.` : ''
		setStatus((result.news.join('\n') || 'No new releases.') + failed)
		busy.current = false
	}

	return (
		<Screen>
			<TextInput label="Repository" placeholder="Valenced/valenced" value={input} onChange={setInput} />
			<Button text="Watch" onPress={add} />
			<Button text="Check now" variant="secondary" onPress={check} />
			{status ? <Note>{status}</Note> : null}
			<TableRowGroup title="Watching (tap to open)">
				{props.repos.map(r => (
					<TableRow key={r.name} label={r.name} subLabel={r.tag} arrow onPress={() => Linking.openURL(`https://github.com/${r.name}/releases/latest`)} />
				))}
			</TableRowGroup>
			{props.repos.length ? (
				<Button text="Remove last" variant="destructive" onPress={() => props.save(props.repos.slice(0, -1))} />
			) : null}
		</Screen>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: { repos: [], lastCheck: 0 } },
	start({ jsonStorage }) {
		// Runs in the background so startup is never delayed.
		const run = async () => {
			try {
				const settings = await jsonStorage.get()
				// GitHub allows few anonymous requests, so check at most every 6 hours.
				if (!settings?.repos?.length || Date.now() - settings.lastCheck < 21600000) return
				const result = await checkAll([...settings.repos])
				await jsonStorage.set({ repos: result.next, lastCheck: Date.now() })
				if (result.news.length) Alert.alert('New releases', result.news.join('\n'))
			} catch {
				// A failed check must not disable the plugin.
			}
		}
		run()
	},
	SettingsComponent({ api }) {
		const settings = api.jsonStorage.use()
		return <Watcher repos={[...(settings?.repos ?? [])]} save={(repos: Repo[]) => api.jsonStorage.set({ repos })} />
	},
})
