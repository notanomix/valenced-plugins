import { onSend } from '../../../shared/send'

const ANSWERS = ['Yes.', 'No.', 'Definitely.', 'Ask again later.', 'Very doubtful.', 'Signs point to yes.', 'Not a chance.', 'Without a doubt.']

const random = (n: number) => Math.floor(Math.random() * n)

function play(text: string): string | null {
	const roll = text.match(/^;roll(?:\s+(\d{0,2})d(\d{1,4}))?$/i)
	if (roll) {
		const count = Math.min(Math.max(Number(roll[1] || 1), 1), 20)
		const sides = Math.max(Number(roll[2] || 6), 2)
		const results = Array.from({ length: count }, () => random(sides) + 1)
		const total = results.reduce((a, b) => a + b, 0)
		return `🎲 ${count}d${sides}: ${results.join(', ')}${count > 1 ? ` (total ${total})` : ''}`
	}
	if (/^;coin$/i.test(text)) return `🪙 ${random(2) ? 'Heads' : 'Tails'}`
	const ball = text.match(/^;8ball\s+([\s\S]+)$/i)
	if (ball) return `> ${ball[1]}\n🎱 ${ANSWERS[random(ANSWERS.length)]}`
	return null
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, play)
	},
})
