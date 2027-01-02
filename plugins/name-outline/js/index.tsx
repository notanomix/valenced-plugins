import { Design } from '@valenced/discord/design'
import { getModules } from '@valenced/modules/finders'
import { withName } from '@valenced/modules/finders/filters'
import { after } from '@valenced/patcher'
import { useState } from 'react'
import { processColor, ScrollView } from 'react-native'
import { putNameColor, putReplyName, setOutlineStyle } from './native'

const Widths = { thin: 1, medium: 1.5, thick: 2 }

interface Settings {
	width: keyof typeof Widths
	color: 'auto' | 'black' | 'white' | 'custom'
	custom: string
	all: boolean
	fit: boolean
	outside: boolean
}

const Defaults: Settings = { width: 'thin', color: 'auto', custom: '#000000', all: false, fit: true, outside: false }
const isHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value)

// A name's role color (0 when it isn't shown in one) and its normal color (white if unknown).
// Native gets both, so "all names" works no matter when the setting loads
function colorsOf(message: any): [role: number, plain: number] {
	const role = message.shouldShowRoleOnName && typeof message.roleColor === 'number' ? message.roleColor : 0
	const plain = typeof message.usernameColor === 'number' ? message.usernameColor : -1
	return [role, plain || -1]
}

const nameOf = (message: any): string => (typeof message?.username === 'string' ? message.username.replace(/^@/, '') : '')

// 0 tells native to use a shade of the name's own color
function sendStyle(settings: Settings) {
	const picked = { auto: '', black: '#000000', white: '#ffffff', custom: settings.custom }[settings.color]
	const color = picked && isHex(picked) ? Number(processColor(picked)) : 0
	setOutlineStyle(Widths[settings.width] ?? Widths.thin, color, settings.all, settings.fit, settings.outside)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: Defaults },
	start({ cleanup, jsonStorage, plugin }) {
		// Enabled while Discord is running: ask for a restart so every chat picks it up
		if (plugin.startedLate) plugin.requireReload()

		// Settings are read from disk in the background: send them once they arrive, and on every change
		const apply = () => sendStyle({ ...Defaults, ...(jsonStorage.cache as Partial<Settings> | undefined) })
		const unsubscribe = jsonStorage.subscribe(apply)
		jsonStorage.get().then(apply, error => plugin.reportError(`Failed to load settings: ${error}`))

		// What native was last told, so it's only told about changes
		const sent = new Map<string, string>()
		const tell = (key: string, send: typeof putNameColor, id: string, message: any) => {
			const name = nameOf(message)
			const [role, plain] = colorsOf(message)
			const value = `${name}|${role}|${plain}`
			if (sent.get(key) === value) return
			send(id, name, role, plain)
			sent.set(key, value)
		}

		cleanup(
			unsubscribe,
			() => sent.clear(),
			getModules(withName<any>('RowManager'), ({ prototype }: any) => {
				cleanup(
					after(prototype, 'generate', (row: any) => {
						const message = row?.type === 1 ? row.message : undefined
						if (!message?.id) return row
						try {
							tell(message.id, putNameColor, message.id, message)
							const reply = message.referencedMessage?.message
							if (reply) tell(`reply:${message.id}`, putReplyName, message.id, reply)
						} catch (error) {
							plugin.reportError(`Failed to outline a name: ${error}`)
						}
						return row
					}),
				)
			}),
		)
	},
	stop({ plugin }) {
		plugin.requireReload()
	},
	SettingsComponent({ api }) {
		const { TableRadioGroup, TableRadioRow, TableRowGroup, TableSwitchRow, TextInput, Stack } = Design
		const stored = api.jsonStorage.use() as Partial<Settings> | undefined
		const values = { ...Defaults, ...stored }
		const [invalid, setInvalid] = useState(false)
		// Saving sends the new style through the subscription in start
		const set = (patch: Partial<Settings>) => api.jsonStorage.set(patch)

		return (
			<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 64 }} keyboardShouldPersistTaps="handled">
				<Stack spacing={24}>
					<TableRowGroup title="Names">
						<TableSwitchRow
							label="Outline all names"
							subLabel="Also names without a color, and in DMs"
							value={values.all}
							onValueChange={(all: boolean) => set({ all })}
						/>
						<TableSwitchRow
							label="Keep names on screen"
							subLabel="Shortens long names so icons, tags and the time fit"
							value={values.fit}
							onValueChange={(fit: boolean) => set({ fit })}
						/>
						<TableSwitchRow
							label="Outline outside chat (beta)"
							subLabel="Member list and profiles, for role colors seen in chat"
							value={values.outside}
							onValueChange={(outside: boolean) => set({ outside })}
						/>
					</TableRowGroup>
					<TableRadioGroup title="Thickness" defaultValue={values.width} onChange={(width: Settings['width']) => set({ width })}>
						<TableRadioRow label="Thin" value="thin" />
						<TableRadioRow label="Medium" value="medium" />
						<TableRadioRow label="Thick" value="thick" />
					</TableRadioGroup>
					<TableRadioGroup title="Color" defaultValue={values.color} onChange={(color: Settings['color']) => set({ color })}>
						<TableRadioRow label="Automatic" value="auto" />
						<TableRadioRow label="Black" value="black" />
						<TableRadioRow label="White" value="white" />
						<TableRadioRow label="Custom" value="custom" />
					</TableRadioGroup>
					{values.color === 'custom' && (
						<TextInput
							label="Custom color"
							placeholder="#000000"
							defaultValue={values.custom}
							status={invalid ? 'error' : 'default'}
							errorMessage={invalid ? 'Use a color like #ff8800' : undefined}
							onChange={(text: string) => {
								const value = text.trim()
								setInvalid(!isHex(value))
								if (isHex(value)) set({ custom: value })
							}}
						/>
					)}
				</Stack>
			</ScrollView>
		)
	},
})
