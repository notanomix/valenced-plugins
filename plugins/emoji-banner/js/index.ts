import { onSend } from '../../../shared/send'

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

function banner(text: string): string {
	return Array.from(text.toLowerCase(), c => {
		if (c >= 'a' && c <= 'z') return `:regional_indicator_${c}:`
		if (c >= '0' && c <= '9') return `:${DIGITS[Number(c)]}:`
		if (c === ' ') return '   '
		if (c === '!') return ':exclamation:'
		if (c === '?') return ':question:'
		return c
	}).join(' ')
}

// Real emoji characters, so no shortcode conversion is needed.
function toEmoji(text: string): string {
	return banner(text)
		.replace(/:regional_indicator_([a-z]):/g, (_m, c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 97))
		.replace(new RegExp(`:(${DIGITS.join('|')}):`, 'g'), (_m, name) => `${DIGITS.indexOf(name)}\uFE0F\u20E3`)
		.replace(/:exclamation:/g, '\u2757')
		.replace(/:question:/g, '\u2753')
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, text => {
			const match = text.match(/^;big\s+([\s\S]+)$/)
			return match ? toEmoji(match[1]!) : null
		})
	},
})
