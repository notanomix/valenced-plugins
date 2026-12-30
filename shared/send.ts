import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { before } from '@valenced/patcher'

// Rewrites your own outgoing message. `change` returns null to leave it alone.
export function onSend(cleanup: (...fns: any[]) => void, change: (text: string) => string | null) {
	cleanup(
		getModules(withProps('sendMessage', 'receiveMessage'), (actions: any) => {
			cleanup(
				before(actions, 'sendMessage', (args: any[]) => {
					const message = args[1]
					if (typeof message?.content !== 'string') return args
					const next = change(message.content)
					if (next !== null && next.length <= 2000) message.content = next
					return args
				}),
			)
		}),
	)
}
