import { Design } from '@valenced/discord/design'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { useState } from 'react'
import { onSend } from '../../../shared/send'
import { Note, Screen } from '../../../shared/ui'

// Each character of the secret becomes 16 zero-width bits between two markers.
const MARK = '\u2063'
const ZERO = '\u200B'
const ONE = '\u200C'

function hide(secret: string): string {
	let bits = ''
	for (let i = 0; i < secret.length; i++) bits += secret.charCodeAt(i).toString(2).padStart(16, '0')
	return MARK + bits.replace(/0/g, ZERO).replace(/1/g, ONE) + MARK
}

function reveal(text: string): string[] {
	const found = text.match(/\u2063[\u200B\u200C]+\u2063/g) ?? []
	return found.map(block => {
		const bits = block.slice(1, -1).split('').map(c => (c === ONE ? '1' : '0')).join('')
		return String.fromCharCode(...(bits.match(/.{16}/g) ?? []).map(b => Number.parseInt(b, 2)))
	})
}

function Reader() {
	const { Button } = Design
	const [result, setResult] = useState('')

	async function read() {
		try {
			const found = reveal(await Clipboard.getString())
			setResult(found.join('\n') || 'No hidden message in the copied text.')
		} catch {
			setResult('Could not read the clipboard.')
		}
	}

	return (
		<Screen>
			<Note>To hide: send "see you {'{{at midnight}}'}". To read: copy a message, then tap below.</Note>
			<Button text="Reveal copied message" onPress={read} />
			{result ? <Note>{result}</Note> : null}
			<Note>This hides text but does not encrypt it.</Note>
		</Screen>
	)
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, text => {
			if (!/\{\{[\s\S]+?\}\}/.test(text)) return null
			const hidden = text.replace(/\{\{([\s\S]+?)\}\}/g, (_m, secret) => hide(secret))
			if (hidden.length <= 2000) return hidden
			// Never fall back to sending the secret in plain text.
			return text.replace(/\{\{[\s\S]+?\}\}/g, '[secret too long to hide]')
		})
	},
	SettingsComponent() {
		return <Reader />
	},
})
