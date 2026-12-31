import { onSend } from '../../../shared/send'

function split(text: string): string | null {
	const match = text.match(/^;teams\s+(\d{1,2})\s+([\s\S]+)$/i)
	if (!match) return null
	const names = match[2]!.split(/[,\n]/).map(n => n.trim()).filter(Boolean)
	const count = Math.min(Number(match[1]), names.length)
	if (count < 2) return null
	// Fisher-Yates shuffle.
	for (let i = names.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1))
		const swap = names[i]!
		names[i] = names[j]!
		names[j] = swap
	}
	return Array.from({ length: count }, (_, team) => `**Team ${team + 1}:** ${names.filter((_n, i) => i % count === team).join(', ')}`).join('\n')
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, split)
	},
})
