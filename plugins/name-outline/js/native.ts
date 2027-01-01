import { callNativeMethodSync } from '@valenced/modules/native'

// Synchronous so native knows a name's color before its row is drawn
export function putNameColor(messageId: string, color: number) {
	callNativeMethodSync('notanomix.nameoutline.put', [messageId, color])
}

export function setOutlineStyle(width: number, color: number) {
	callNativeMethodSync('notanomix.nameoutline.style', [width, color])
}

declare module '@valenced/modules/native' {
	interface NativeMethods {
		'notanomix.nameoutline.put': [[messageId: string, color: number], null]
		'notanomix.nameoutline.style': [[width: number, color: number], null]
	}
}
