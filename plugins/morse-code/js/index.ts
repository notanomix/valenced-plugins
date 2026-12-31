import { onSend } from '../../../shared/send'

const CODES = '.- -... -.-. -.. . ..-. --. .... .. .--- -.- .-.. -- -. --- .--. --.- .-. ... - ..- ...- .-- -..- -.-- --.. ----- .---- ..--- ...-- ....- ..... -.... --... ---.. ----.'.split(' ')
const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789'

function morse(text: string): string | null {
	const encode = text.match(/^;morse\s+([\s\S]+)$/i)
	if (encode) {
		const words = encode[1]!.toLowerCase().split(/\s+/)
		const code = words.map(word => Array.from(word, c => CODES[LETTERS.indexOf(c)]).filter(Boolean).join(' ')).filter(Boolean)
		return code.length ? `\`${code.join(' / ')}\`` : null
	}
	const decode = text.match(/^;unmorse\s+`?([.\-\s/]+?)`?$/i)
	if (!decode) return null
	return decode[1]!
		.trim()
		.split(/\s*\/\s*/)
		.map(word => word.split(/\s+/).map(code => LETTERS[CODES.indexOf(code)] ?? '?').join(''))
		.join(' ')
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, morse)
	},
})
