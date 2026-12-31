import { onSend } from '../../../shared/send'

function letter(c: string): string {
	if (c >= 'a' && c <= 'z') return String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 97)
	if (c >= '0' && c <= '9') return `${c}\uFE0F\u20E3`
	if (c === ' ') return '   '
	if (c === '!') return '\u2757'
	if (c === '?') return '\u2753'
	return c
}

// Links, mentions and custom emoji stay as they are.
function toEmoji(text: string): string {
	return text
		.split(/(https?:\/\/\S+|<[^>]+>)/)
		.map((part, i) => (i % 2 ? part : Array.from(part.toLowerCase(), letter).join(' ')))
		.join('')
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, text => {
			const match = text.match(/^;big\s+([\s\S]+)$/i)
			return match ? toEmoji(match[1]!) : null
		})
	},
})
