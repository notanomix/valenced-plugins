import { Design } from '@valenced/discord/design'
import { getModules } from '@valenced/modules/finders'
import { withName } from '@valenced/modules/finders/filters'
import { after } from '@valenced/patcher'
import { useState } from 'react'
import { processColor, ScrollView } from 'react-native'
import { putNameColor, setOutlineStyle } from './native'

const Widths = { thin: 1, medium: 1.5, thick: 2 }

interface Settings {
	width: keyof typeof Widths
	color: 'auto' | 'black' | 'white' | 'custom'
	custom: string
}

const Defaults: Settings = { width: 'thin', color: 'auto', custom: '#000000' }
const isHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value)

let askReload = () => {}

// 0 tells native to use a shade of the name's own color
function sendStyle(settings: Settings) {
	const picked = { auto: '', black: '#000000', white: '#ffffff', custom: settings.custom }[settings.color]
	const color = picked && isHex(picked) ? Number(processColor(picked)) : 0
	setOutlineStyle(Widths[settings.width] ?? Widths.thin, color)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: Defaults },
	start({ cleanup, jsonStorage, plugin }) {
		// Enabled while Discord is running: ask for a restart so every chat picks it up
		askReload = () => plugin.requireReload()
		if (plugin.startedLate) askReload()

		sendStyle({ ...Defaults, ...(jsonStorage.cache as Partial<Settings> | undefined) })

		// What native was last told, so it's only told about changes
		const sent = new Map<string, number>()

		cleanup(
			() => sent.clear(),
			getModules(withName<any>('RowManager'), ({ prototype }: any) => {
				cleanup(
					after(prototype, 'generate', (row: any) => {
						const message = row?.type === 1 ? row.message : undefined
						if (!message?.id) return row
						try {
							// Only names that are actually shown in a role color
							const color = message.shouldShowRoleOnName && typeof message.roleColor === 'number' ? message.roleColor : 0
							if ((sent.get(message.id) ?? 0) !== color) {
								putNameColor(message.id, color)
								sent.set(message.id, color)
							}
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
		askReload = () => {}
		plugin.requireReload()
	},
	SettingsComponent({ api }) {
		const { TableRadioGroup, TableRadioRow, TextInput, Stack } = Design
		const stored = api.jsonStorage.use() as Partial<Settings> | undefined
		const values = { ...Defaults, ...stored }
		const [invalid, setInvalid] = useState(false)
		const set = async (patch: Partial<Settings>) => {
			await api.jsonStorage.set(patch)
			sendStyle({ ...values, ...patch })
		}

		return (
			<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 64 }} keyboardShouldPersistTaps="handled">
				<Stack spacing={24}>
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
