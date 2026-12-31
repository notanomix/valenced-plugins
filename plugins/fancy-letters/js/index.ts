import { onSend } from '../../../shared/send'

// Offset from ASCII into a Unicode alphabet: [capital A, small a, digit 0].
const STYLES: Record<string, [number, number, number?]> = {
	script: [0x1d4d0, 0x1d4ea],
	gothic: [0x1d56c, 0x1d586],
	mono: [0x1d670, 0x1d68a, 0x1d7f6],
	bubble: [0x24b6, 0x24d0],
	wide: [0xff21, 0xff41, 0xff10],
}

function convert(text: string, style: [number, number, number?]): string {
	// Links, mentions and custom emoji stay as they are.
	return text.split(/(https?:\/\/\S+|<[^>]+>)/).map((part, i) => {
		if (i % 2) return part
		return part.replace(/[A-Za-z0-9]/g, c => {
			const code = c.charCodeAt(0)
			if (code >= 97) return String.fromCodePoint(style[1] + code - 97)
			if (code >= 65) return String.fromCodePoint(style[0] + code - 65)
			return style[2] === undefined ? c : String.fromCodePoint(style[2] + code - 48)
		})
	}).join('')
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, text => {
			const match = text.match(/^;(script|gothic|mono|bubble|wide)\s+([\s\S]+)$/i)
			return match ? convert(match[2]!, STYLES[match[1]!.toLowerCase()]!) : null
		})
	},
})
