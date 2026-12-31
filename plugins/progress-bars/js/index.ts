import { onSend } from '../../../shared/send'

function bar(label: string, percent: number): string {
	const filled = Math.floor(percent / 5)
	return `${label}\n\`${'▓'.repeat(filled)}${'░'.repeat(20 - filled)}\` ${percent.toFixed(1)}%`
}

const between = (start: Date, end: Date) => ((Date.now() - start.getTime()) / (end.getTime() - start.getTime())) * 100

function build(text: string): string | null {
	const command = text.toLowerCase()
	const now = new Date()
	const y = now.getFullYear()
	const m = now.getMonth()
	const d = now.getDate()
	if (command === ';year') return bar(`${y} progress`, between(new Date(y, 0, 1), new Date(y + 1, 0, 1)))
	if (command === ';month') return bar('This month', between(new Date(y, m, 1), new Date(y, m + 1, 1)))
	if (command === ';day') return bar('Today', between(new Date(y, m, d), new Date(y, m, d + 1)))
	const custom = text.match(/^;bar\s+(\d{1,3})(?:\s+([\s\S]+))?$/i)
	if (custom) return bar(custom[2] ?? 'Progress', Math.min(Number(custom[1]), 100))
	return null
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, build)
	},
})
