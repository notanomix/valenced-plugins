// Questly — Lag-free Settings screen with isolated live progress updates and web session controls.
// Based on Questify by Wolfie (https://github.com/WolfPlugs/valenced-plugins)
// and Questify+ by dxckie (https://github.com/dxckie-cell/valenced-plugins).
// Licensed under GNU GPL-3.0. Modified and maintained by Not Anomix (https://github.com/notanomix).

import { Design } from '@valenced/discord/design'
import {
	memo,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import {
	AppState,
	InteractionManager,
	Linking,
	ScrollView,
	View,
} from 'react-native'
import { completion, completionTask } from './completion'
import {
	completionAllowed,
	displayOnlySettings,
	isWebSessionValid,
	normalizeSettings,
	PolicyUrl,
	QuestTypes,
} from './config'
import { showUsageWarning, warnBeforeSetting } from './patches'
import {
	currentAccount,
	questVisible,
	readQuests,
	refreshQuests,
} from './quests'
import {
	markWebSessionConnected,
	resetWebSession,
	WebLoginScreen,
} from './web-session'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps } from 'react'
import type { Settings } from './config'
import type { Quest, QuestSnapshot } from './quests'

const { Stack, TableRow, TableRowGroup, TableSwitchRow } = Design

type Props = ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>

function snapshotSignature(snapshot: QuestSnapshot): string {
	return `${snapshot.available ? '1' : '0'}|${snapshot.quests
		.map(
			q =>
				`${q.id}:${q.status}:${q.tasks
					.map(t => `${t.name}=${Math.floor(t.progress)}`)
					.join('/')}`,
		)
		.join(',')}`
}

function formatStatus(status: string): string {
	return status.charAt(0).toUpperCase() + status.slice(1)
}

function formatTaskName(name: string): string {
	return name
		.split('_')
		.map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
		.join(' ')
}

// Isolated child component so live quest progress ticks only re-render these rows,
// preventing lag across the rest of the settings screen.
const ActiveQuestsRows = memo(function ActiveQuestsRows({
	quests,
	onError,
}: {
	quests: Quest[]
	onError: (msg: string) => void
}) {
	useSyncExternalStore(completion.subscribe, completion.getSnapshot)

	const actionable = quests.filter(
		quest => completionTask(quest) || completion.state(quest.id),
	)

	if (actionable.length === 0) return null

	return (
		<>
			{actionable.map(quest => {
				const state = completion.state(quest.id)
				const running =
					state?.kind === 'running' || state?.kind === 'queued'
				const subLabel = state
					? 'message' in state
						? state.message
						: `${formatStatus(state.kind)}: ${Math.floor(state.progress)} / ${state.target}`
					: 'Tap to start this quest.'

				return (
					<TableRow
						key={quest.id}
						label={`${running ? 'Stop' : 'Complete'} ${quest.name}`}
						subLabel={subLabel}
						onPress={() => {
							try {
								if (running) completion.stop(quest.id)
								else completion.queue(quest)
								onError('')
							} catch (error) {
								onError(
									error instanceof Error
										? error.message
										: 'Could not start quest.',
								)
							}
						}}
					/>
				)
			})}
		</>
	)
})

const AUTO_TOGGLES: [
	keyof Pick<
		Settings,
		| 'hideNonCompletable'
		| 'accelerateVideo'
		| 'preventVideoPausing'
		| 'simultaneous'
		| 'resumeInterrupted'
	>,
	string,
	string,
][] = [
	[
		'hideNonCompletable',
		'Hide Non-Completable Quests',
		"Applies to Discord's quest list and this page.",
	],
	[
		'accelerateVideo',
		'Accelerate Video Quest Completion',
		'Counts elapsed time since you accepted a video quest.',
	],
	[
		'preventVideoPausing',
		'Prevent Video Quests From Pausing',
		'Keeps the quest player from pausing on focus changes. Android may still pause background playback.',
	],
	[
		'simultaneous',
		'Complete Quests Simultaneously',
		'Runs queued quests together instead of one at a time.',
	],
	[
		'resumeInterrupted',
		'Resume Interrupted Auto-Completions',
		'Restores saved progress for this account after a reload or restart.',
	],
]

export default function SettingsComponent({ api: { jsonStorage } }: Props) {
	const settings = normalizeSettings(jsonStorage.use())
	const accountId = currentAccount()
	const webReady = isWebSessionValid(settings, accountId)

	const [snapshot, setSnapshot] = useState<QuestSnapshot>(() => {
		try {
			return readQuests()
		} catch {
			return { available: false, quests: [] }
		}
	})
	const [error, setError] = useState('')
	const [showLogin, setShowLogin] = useState(false)
	const [showHideList, setShowHideList] = useState(false)
	const sigRef = useRef(snapshotSignature(snapshot))

	// If account changed or logged out while settings is open, clear stale session state.
	useEffect(() => {
		if (
			settings.webSessionReady &&
			(!accountId ||
				(settings.webSessionAccountId &&
					settings.webSessionAccountId !== accountId))
		) {
			resetWebSession()
		}
	}, [accountId, settings.webSessionReady, settings.webSessionAccountId])

	useEffect(() => {
		if (!webReady) return
		let disposed = false

		const sync = () => {
			if (disposed || AppState.currentState !== 'active') return
			try {
				const next = readQuests()
				const nextSig = snapshotSignature(next)
				if (nextSig !== sigRef.current) {
					sigRef.current = nextSig
					setSnapshot(next)
				}
			} catch {
				setError('Could not read quests on this Discord version.')
			}
		}

		// Defer initial network refresh until after the gear screen animation finishes.
		const interactionTask = InteractionManager.runAfterInteractions(() => {
			if (disposed) return
			refreshQuests()
				.then(sync)
				.catch(err => {
					if (!disposed) {
						setError(
							err instanceof Error ? err.message : 'Could not load quests.',
						)
					}
				})
		})

		const timer = setInterval(sync, 8000)
		return () => {
			disposed = true
			interactionTask.cancel()
			clearInterval(timer)
		}
	}, [webReady])

	const quests = useMemo(() => {
		const list = snapshot.quests.filter(quest =>
			questVisible(quest, settings, completion.canComplete),
		)
		if (settings.expiringFirst) {
			list.sort(
				(a, b) =>
					(Number.isFinite(a.expiresAt) ? a.expiresAt : Infinity) -
					(Number.isFinite(b.expiresAt) ? b.expiresAt : Infinity),
			)
		}
		return list
	}, [
		snapshot,
		settings.hideFinished,
		settings.hideNonCompletable,
		settings.ignored,
		settings.expiringFirst,
	])

	if (showLogin) {
		return (
			<WebLoginScreen
				needsClear={
					settings.webSessionNeedsClear ||
					(Boolean(settings.webSessionAccountId) &&
						settings.webSessionAccountId !== accountId)
				}
				onLoggedIn={connectedAccountId => {
					markWebSessionConnected(connectedAccountId)
				}}
				onClose={didLogin => {
					setShowLogin(false)
					if (didLogin && accountId) {
						markWebSessionConnected(accountId)
					}
				}}
			/>
		)
	}

	if (!webReady) {
		return (
			<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 64 }}>
				<Stack spacing={24}>
					<TableRowGroup title="Web Session Required">
						<TableRow
							label="Sign in to Web Session"
							subLabel={
								settings.webSessionNeedsClear
									? 'Your previous web session was reset after an account switch or logout. Sign in with your current Discord account.'
									: 'Required to use Questly. Signs into an isolated discord.com session so your Discord app never logs out.'
							}
							onPress={() => setShowLogin(true)}
						/>
					</TableRowGroup>
				</Stack>
			</ScrollView>
		)
	}

	return (
		<ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 64 }}>
			<Stack spacing={24}>
				<TableRowGroup title="Usage Warnings">
					<TableRow
						label="Auto-completion can lead to quest restrictions and account action"
						subLabel="No completion setting guarantees safety or avoids detection."
					/>
					<TableRow
						label="Read Discord's Policy"
						onPress={() => Linking.openURL(PolicyUrl)}
					/>
					<TableSwitchRow
						label="Allow Auto-Completion"
						value={completionAllowed(settings)}
						onValueChange={value => {
							if (value) void showUsageWarning(jsonStorage)
							else void jsonStorage.set(displayOnlySettings(settings), true)
						}}
					/>
					<TableRow
						label="Disable Completion Settings"
						subLabel="Stops active work and clears automatic types and saved resumptions. Keeps quest browsing and filters."
						onPress={() =>
							jsonStorage.set(displayOnlySettings(settings), true)
						}
					/>
				</TableRowGroup>

				<TableRowGroup title="Questly">
					<TableSwitchRow
						label="Notify When a Quest Completes"
						value={settings.notifyCompletion}
						onValueChange={notifyCompletion =>
							jsonStorage.set({ notifyCompletion })
						}
					/>
					<TableSwitchRow
						label="Hide Claimed and Expired Quests"
						value={settings.hideFinished}
						onValueChange={hideFinished =>
							jsonStorage.set({ hideFinished })
						}
					/>
					<TableSwitchRow
						label="Show Expiring Quests First"
						value={settings.expiringFirst}
						onValueChange={expiringFirst =>
							jsonStorage.set({ expiringFirst })
						}
					/>
					<TableRow
						label="Refresh Quest List"
						subLabel="Fetch current quests from Discord."
						onPress={async () => {
							try {
								await refreshQuests()
								const next = readQuests()
								sigRef.current = snapshotSignature(next)
								setSnapshot(next)
								setError('')
							} catch (err) {
								setError(
									err instanceof Error
										? err.message
										: 'Could not load quests.',
								)
							}
						}}
					/>
					{settings.ignored.length > 0 && (
						<TableRow
							label={`Restore Hidden Quests (${settings.ignored.length})`}
							onPress={() => jsonStorage.set({ ignored: [] })}
						/>
					)}
				</TableRowGroup>

				<TableRowGroup title="Auto-Completion">
					<TableRow
						label="Web Session: Connected"
						subLabel="Tap to open your isolated discord.com web session."
						onPress={() => setShowLogin(true)}
					/>
					<TableRow
						label="Reset Web Session"
						subLabel="Clears the saved web session and requires signing in again."
						onPress={() => {
							resetWebSession('Web session cleared. Sign in again to continue.')
						}}
					/>
					{AUTO_TOGGLES.map(([key, label, subLabel]) => (
						<TableSwitchRow
							key={key}
							label={label}
							subLabel={subLabel}
							value={settings[key]}
							onValueChange={value => {
								if (key === 'hideNonCompletable') {
									void jsonStorage.set({ [key]: value })
								} else {
									warnBeforeSetting(jsonStorage, value, () =>
										jsonStorage.set({ [key]: value }),
									)
								}
							}}
						/>
					))}
					<TableRow
						label="Complete All Supported Quests"
						subLabel="Accept quests in Discord first. Video and play quests run while Discord stays open. Claim rewards manually."
						onPress={() => {
							try {
								for (const quest of quests) {
									if (
										completionTask(quest)?.name !==
											'ACHIEVEMENT_IN_ACTIVITY' &&
										completion.canQueue(quest)
									) {
										completion.queue(quest)
									}
								}
								setError('')
							} catch (err) {
								setError(
									err instanceof Error
										? err.message
										: 'Could not queue quests.',
								)
							}
						}}
					/>
					<TableRow
						label="Stop All Quests"
						onPress={() => completion.stopAll()}
					/>
					<ActiveQuestsRows quests={quests} onError={setError} />
				</TableRowGroup>

				<TableRowGroup title="Auto-Complete Quest Types">
					<TableRow
						label="Automatically Queue Selected Types"
						subLabel="Manual completion stays available for other supported types. Activity achievements can be started individually. Game achievements, stream, and console quests are unsupported."
					/>
					{Object.entries(QuestTypes).map(([type, label]) => (
						<TableSwitchRow
							key={type}
							label={label}
							value={settings.autoTypes[type] ?? false}
							onValueChange={value =>
								warnBeforeSetting(jsonStorage, value, () =>
									jsonStorage.set({ autoTypes: { [type]: value } }),
								)
							}
						/>
					))}
				</TableRowGroup>

				<TableRowGroup title="Quests">
					{Boolean(error) && <TableRow label={error} />}
					{!snapshot.available && (
						<TableRow
							label="Quest Store Not Available Yet"
							subLabel="Open Discord's Quests screen, then return here. This Discord version may not expose the required store."
						/>
					)}
					{snapshot.available && quests.length === 0 && (
						<TableRow label="No Matching Quests Loaded" />
					)}
					{quests.map(quest => (
						<TableRow
							key={quest.id}
							label={quest.name}
							subLabel={[
								formatStatus(quest.status),
								...quest.tasks.map(
									task =>
										`${formatTaskName(task.name)}: ${Math.min(100, Math.floor((task.progress / task.target) * 100))}%`,
								),
								Number.isFinite(quest.expiresAt)
									? `Expires ${new Date(quest.expiresAt).toLocaleString()}`
									: '',
							]
								.filter(Boolean)
								.join(' · ')}
							onPress={() =>
								Linking.openURL(
									`https://discord.com/quests/${encodeURIComponent(quest.id)}`,
								)
							}
						/>
					))}
				</TableRowGroup>

				{quests.length > 0 && (
					<TableRowGroup title="Hide Individual Quests">
						<TableRow
							label={
								showHideList
									? 'Hide Quest Picker'
									: `Choose Quests to Hide (${quests.length})`
							}
							subLabel="Tap to expand or collapse the list."
							onPress={() => setShowHideList(prev => !prev)}
						/>
						{showHideList &&
							quests.map(quest => (
								<TableRow
									key={quest.id}
									label={`Hide ${quest.name}`}
									onPress={() =>
										jsonStorage.set({
											ignored: [...settings.ignored, quest.id],
										})
									}
								/>
							))}
					</TableRowGroup>
				)}
				<View collapsable={false} />
			</Stack>
		</ScrollView>
	)
}
