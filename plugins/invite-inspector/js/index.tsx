import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { errorText, getJson, Note, Screen } from '../../../shared/ui'

function parseCode(input: string): string | null {
	const match = input.trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:discord\.gg\/|discord(?:app)?\.com\/invite\/)?([A-Za-z0-9-]{2,64})\/?(?:\?.*)?$/)
	return match ? match[1]! : null
}

function createdAt(id: string): string {
	return new Date(Number(BigInt(id) >> BigInt(22)) + 1420070400000).toDateString()
}

function Inspector() {
	const { TextInput, Button, TableRow, TableRowGroup } = Design
	const [input, setInput] = useState('')
	const [data, setData] = useState<any>(null)
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)

	async function inspect() {
		const code = parseCode(input)
		setData(null)
		if (!code) return setError('Paste an invite link or code.')
		setBusy(true)
		setError('')
		try {
			setData(await getJson(`https://discord.com/api/v10/invites/${code}?with_counts=true&with_expiration=true`))
		} catch (e) {
			setError(errorText(e))
		}
		setBusy(false)
	}

	const guild = data?.guild
	return (
		<Screen>
			<TextInput label="Invite" placeholder="discord.gg/..." value={input} onChange={setInput} />
			<Button text="Inspect" loading={busy} onPress={inspect} />
			{error ? <Note>{error}</Note> : null}
			{data ? (
				<TableRowGroup title={guild?.name ?? data.channel?.name ?? 'Group invite'}>
					<TableRow label="Members" subLabel={`${data.approximate_member_count ?? '?'} total, ${data.approximate_presence_count ?? '?'} online`} />
					<TableRow label="Server created" subLabel={guild ? createdAt(guild.id) : 'Not a server'} />
					<TableRow label="Boosts" subLabel={String(guild?.premium_subscription_count ?? 0)} />
					<TableRow label="Invite channel" subLabel={data.channel?.name ?? 'Unknown'} />
					<TableRow label="Invited by" subLabel={data.inviter?.username ?? 'Unknown'} />
					<TableRow label="Expires" subLabel={data.expires_at ? new Date(data.expires_at).toLocaleString() : 'Never'} />
					<TableRow label="Description" subLabel={guild?.description ?? 'None'} />
				</TableRowGroup>
			) : null}
		</Screen>
	)
}

export default plugin({
	start() {},
	SettingsComponent() {
		return <Inspector />
	},
})
