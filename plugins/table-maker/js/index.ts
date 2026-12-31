import { onSend } from '../../../shared/send'

function table(text: string): string | null {
	const match = text.match(/^;table\s+([\s\S]+)$/i)
	if (!match) return null
	const rows = match[1]!
		.replace(/`/g, "'")
		.split('\n')
		.filter(line => line.trim())
		.map(line => line.split('|').map(cell => cell.trim()))
	const columns = Math.max(...rows.map(row => row.length))
	const widths = Array.from({ length: columns }, (_, c) => Math.max(...rows.map(row => (row[c] ?? '').length)))
	const lines = rows.map(row => widths.map((w, c) => (row[c] ?? '').padEnd(w)).join(' | ').trimEnd())
	if (lines.length > 1) lines.splice(1, 0, widths.map(w => '-'.repeat(w)).join('-+-'))
	return `\`\`\`\n${lines.join('\n')}\n\`\`\``
}

export default plugin({
	start({ cleanup }) {
		onSend(cleanup, table)
	},
})
