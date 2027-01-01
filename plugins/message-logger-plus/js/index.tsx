// Based on Message Logger by PalmDevs and hieuxyz (GPL-3.0), from valenced-community-plugins.
// Dismiss note approach follows Adv. Message Logger by dariussbezy.
import { Dispatcher } from '@valenced/discord/common/flux'
import { Tokens } from '@valenced/discord/common/tokens'
import { Design } from '@valenced/discord/design'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withName } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { processColor, ScrollView } from 'react-native'

interface Settings {
	logDeletes: boolean
	logEdits: boolean
	ignoreSelf: boolean
	ignoreBots: boolean
}

const Defaults: Settings = { logDeletes: true, logEdits: true, ignoreSelf: false, ignoreBots: false }

interface Log {
	deleted: boolean
	/** Previous versions, oldest first */
	edits: any[]
}

const EphemeralFlag = 1 << 6
let askReload = () => {}
const logs = new Map<string, Log>()
// Messages whose row must be drawn again
const changed = new Set<string>()

const getMessage = (channelId: string, id: string): any => (Stores.MessageStore as any).getMessage(channelId, id)

function logOf(id: string) {
	let log = logs.get(id)
	if (!log) {
		log = { deleted: false, edits: [] }
		logs.set(id, log)
	}
	return log
}

function ignored(record: any, settings: Settings) {
	if (settings.ignoreBots && record.author?.bot) return true
	return settings.ignoreSelf && record.author?.id === (Stores.AuthenticationStore as any).getId()
}

// An empty update makes Discord draw the row again
const redraw = (channelId: string, id: string, guildId?: string) => ({
	type: 'MESSAGE_UPDATE',
	guildId,
	message: { id, channel_id: channelId },
})

function keepDeleted(channelId: string, id: string, settings: Settings) {
	const record = getMessage(channelId, id)
	if (!record) return false
	// Your own deletes arrive a second time when the server confirms them
	if (logs.get(id)?.deleted) return true
	if (!settings.logDeletes || record.state !== 'SENT' || record.flags & EphemeralFlag) return false
	if (ignored(record, settings)) return false
	logOf(id).deleted = true
	changed.add(id)
	return true
}

function intercept(settings: () => Settings) {
	return [
		onFluxEventDispatched<any>('MESSAGE_DELETE', (payload: any) => {
			const { id, channelId, guildId } = payload
			const log = logs.get(id)
			// A local delete is a tap on "Dismiss message"
			if (payload.local && log) {
				logs.delete(id)
				changed.add(id)
				// A deleted message leaves the chat, an edited one only loses its history
				return log.deleted ? payload : (redraw(channelId, id, guildId) as any)
			}
			return keepDeleted(channelId, id, settings()) ? (redraw(channelId, id, guildId) as any) : payload
		}),
		onFluxEventDispatched<any>('MESSAGE_DELETE_BULK', (payload: any) => {
			const { ids, channelId, guildId } = payload
			const kept = new Set<string>(ids.filter((id: string) => keepDeleted(channelId, id, settings())))
			if (!kept.size) return payload
			// Can't dispatch in the middle of a dispatch
			Promise.resolve().then(() => {
				for (const id of kept) Dispatcher.dispatch(redraw(channelId, id, guildId))
			})
			const rest = ids.filter((id: string) => !kept.has(id))
			return rest.length ? { ...payload, ids: rest } : (undefined as any)
		}),
		onFluxEventDispatched<any>('MESSAGE_UPDATE', (payload: any) => {
			const update = payload.message
			if (!update?.id || typeof update.content !== 'string') return payload
			const record = getMessage(update.channel_id, update.id)
			const current = settings()
			if (!record?.content || update.content === record.content) return payload
			if (!current.logEdits || record.flags & EphemeralFlag || ignored(record, current)) return payload
			const log = logOf(update.id)
			log.edits = [...log.edits, record].slice(-10)
			changed.add(update.id)
			return payload
		}),
	]
}

// Builds Discord's own "Only you can see this" note, then replaces its words
function dismissNote(args: any, generate: (args: any) => any, label: string) {
	const record = args.message?.merge?.({ flags: Number(args.message.flags ?? 0) | EphemeralFlag })
	if (!record) return
	const marked = generate({ ...args, message: record })
	const note = marked?.message?.ephemeralIndication
	if (!Array.isArray(note?.content)) return
	const links = note.content.filter((part: any) => part?.type && part.type !== 'text')
	if (!links.length) return
	return {
		note: { ...note, content: [{ type: 'text', content: `${label} • ` }, ...links] },
		backgroundHighlight: marked.backgroundHighlight,
	}
}

const text = (content: string) => ({ type: 'text', content })

function styleRow(row: any, args: any, generate: (args: any) => any) {
	const message = row?.type === 1 ? row.message : undefined
	if (!message) return

	// Discord sees the same record, so tell it the row changed
	if (changed.delete(message.id)) row.changeType = 2

	const log = logs.get(message.id)
	if (!log) return

	// Old versions sit above the message in Discord's small grey text
	if (log.edits.length)
		message.content = [
			...log.edits.map(record => {
				const nodes: any[] = generate({ ...args, message: record })?.message?.content ?? []
				return {
					type: 'subtext',
					content: nodes.flatMap(node => (node.type === 'subtext' ? node.content : [node])),
				}
			}),
			...(message.content ?? []),
		]

	const dismiss = dismissNote(args, generate, log.deleted ? 'This message was deleted' : 'This message was edited')
	if (dismiss) {
		message.ephemeralIndication = dismiss.note
		if (dismiss.backgroundHighlight) row.backgroundHighlight = dismiss.backgroundHighlight
	}

	if (log.deleted) {
		const { colors, internal } = Tokens.default as any
		const color = processColor(
			internal.resolveSemanticColor((Stores.ThemeStore as any).theme, colors.TEXT_FEEDBACK_CRITICAL),
		) as number
		message.textColor = color
		message.timestampColor = color
	}
}

function Toggles(props: { values: Settings; set(patch: Partial<Settings>): void }) {
	const { TableRowGroup, TableSwitchRow, Stack } = Design
	const row = (key: keyof Settings, label: string) => (
		<TableSwitchRow label={label} value={props.values[key]} onValueChange={(on: boolean) => props.set({ [key]: on })} />
	)
	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 64 }}>
			<Stack spacing={24}>
				<TableRowGroup title="Log">
					{row('logDeletes', 'Deleted messages')}
					{row('logEdits', 'Edited messages')}
				</TableRowGroup>
				<TableRowGroup title="Ignore">
					{row('ignoreSelf', 'Your messages')}
					{row('ignoreBots', 'Bots')}
				</TableRowGroup>
			</Stack>
		</ScrollView>
	)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: Defaults },
	start({ cleanup, jsonStorage, plugin }) {
		// Enabled while Discord is running: ask for a restart so every chat picks it up
		askReload = () => plugin.requireReload()
		if (plugin.startedLate) askReload()
		const settings = (): Settings => ({ ...Defaults, ...(jsonStorage.cache as Partial<Settings> | undefined) })

		cleanup(
			...intercept(settings),
			() => {
				logs.clear()
				changed.clear()
			},
			getModules(withName<any>('RowManager'), ({ prototype }: any) => {
				cleanup(
					instead(prototype, 'generate', function (this: any, args: any[], original: any) {
						const row = original.apply(this, args)
						try {
							styleRow(row, args[0], value => original.call(this, value))
						} catch (error) {
							plugin.reportError(`Failed to style logged message: ${error}`)
						}
						return row
					}),
				)
			}),
		)
	},
	stop({ plugin }) {
		// Clears the kept messages from the chat
		askReload = () => {}
		plugin.requireReload()
	},
	SettingsComponent({ api }) {
		const stored = api.jsonStorage.use() as Partial<Settings> | undefined
		return <Toggles values={{ ...Defaults, ...stored }} set={async patch => {
					await api.jsonStorage.set(patch)
					askReload()
				}} />
	},
})
