import { Design } from '@valenced/discord/design'
import { onFluxEventDispatched, Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { ScrollView } from 'react-native'

interface Settings {
	hideAnimations: boolean
}

// Time between two Super Reactions, so Discord doesn't rate limit quick ones
const Gap = 1000
const RetryAfter = 2000

let nextAt = 0
let lastError = ''
let askReload = () => {}

// Super Reactions you sent, so only their animations are hidden
const mine = new Set<string>()
const keyOf = (messageId: string, emoji: any) => `${messageId}:${emoji?.id ?? emoji?.name}`

function isMine({ channelId, messageId, emoji, userId }: any) {
	if (userId) return userId === (Stores.UserStore as any).getCurrentUser()?.id
	if (mine.has(keyOf(messageId, emoji))) return true
	// Sent before the last reload
	const reactions = (Stores.MessageStore as any).getMessage(channelId, messageId)?.reactions
	return Boolean(reactions?.some((r: any) => r.me_burst && keyOf(messageId, r.emoji) === keyOf(messageId, emoji)))
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// premiumType: 1 Nitro Classic, 2 Nitro, 3 Nitro Basic. All have unlimited Super Reactions.
function hasNitro() {
	try {
		return (Stores.UserStore as any).getCurrentUser()?.premiumType > 0
	} catch {
		return false
	}
}

// Never falls back to a normal reaction: others would see something you didn't
async function superReact(send: () => any, delay: number) {
	if (delay) await wait(delay)
	try {
		return await send()
	} catch {
		await wait(RetryAfter)
		try {
			return await send()
		} catch (error: any) {
			lastError = String(error?.body?.message ?? error?.message ?? error)
			throw error
		}
	}
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: { hideAnimations: false } },
	start({ cleanup, jsonStorage, plugin }) {
		askReload = () => plugin.requireReload()
		// Enabled while Discord is running: ask for a reload so every reaction button picks it up
		if (plugin.startedLate) askReload()

		cleanup(
			// Returning nothing stops the event, so the animation never plays
			onFluxEventDispatched<any>('BURST_REACTION_EFFECT_PLAY', (payload: any) =>
				(jsonStorage.cache as Settings | undefined)?.hideAnimations && isMine(payload) ? (undefined as any) : payload,
			),
			getModules(withProps('addReaction', 'getReactors'), (actions: any) => {
				cleanup(
					// addReaction(channelId, messageId, emoji, location, options)
					instead(actions, 'addReaction', function (this: any, args: any[], original: any) {
						// Super Reactions you pick by hand count as yours too
						if (args[4]?.burst) mine.add(keyOf(args[1], args[2]))
						if (args[4]?.burst || !hasNitro()) return original.apply(this, args)
						mine.add(keyOf(args[1], args[2]))

						const boosted = [args[0], args[1], args[2], args[3], { ...args[4], burst: true }]
						const now = Date.now()
						const delay = Math.max(0, nextAt - now)
						nextAt = now + delay + Gap
						return superReact(() => original.apply(this, boosted), delay)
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
		const stored = api.jsonStorage.use() as Partial<Settings> | undefined
		const { TableRowGroup, TableRow, TableSwitchRow, Stack } = Design

		return (
			<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 64 }}>
				<Stack spacing={24}>
					<TableRowGroup title="Animations">
						<TableSwitchRow
							label="Hide my Super Reaction animations"
							subLabel="Other people's animations still play"
							value={stored?.hideAnimations ?? false}
							onValueChange={async (on: boolean) => {
								await api.jsonStorage.set({ hideAnimations: on })
								askReload()
							}}
						/>
					</TableRowGroup>
					{lastError ? (
						<TableRowGroup title="Last failed Super Reaction">
							<TableRow label={lastError} />
						</TableRowGroup>
					) : null}
				</Stack>
			</ScrollView>
		)
	},
})
