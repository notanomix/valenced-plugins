import { Design } from '@valenced/discord/design'
import { ScrollView } from 'react-native'

export function Screen(props: { children?: any }) {
	const { Stack } = Design
	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 64 }} keyboardShouldPersistTaps="handled">
			<Stack spacing={12}>{props.children}</Stack>
		</ScrollView>
	)
}

export function Note(props: { children?: any }) {
	const { Text } = Design
	return <Text variant="body-md/medium" color="text-default">{props.children}</Text>
}

export async function getJson(url: string): Promise<any> {
	const res = await fetch(url, {
		credentials: 'omit',
		headers: { Accept: 'application/json' },
	})
	if (!res.ok) {
		if (res.status === 404) throw new Error('Not found.')
		if (res.status === 403 || res.status === 429) throw new Error('Rate limited. Try again later.')
		throw new Error(`Request failed (${res.status}).`)
	}
	return res.json()
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
