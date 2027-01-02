import { callNativeMethodSync } from '@valenced/modules/native'

// Synchronous so native knows a name's colors before its row is drawn
export function putNameColor(messageId: string, name: string, role: number, plain: number) {
	callNativeMethodSync('notanomix.nameoutline.put', [messageId, name, role, plain])
}

// The small preview above a reply has its own name
export function putReplyName(messageId: string, name: string, role: number, plain: number) {
	callNativeMethodSync('notanomix.nameoutline.reply', [messageId, name, role, plain])
}

export function setOutlineStyle(width: number, color: number, all: boolean, fit: boolean, outside: boolean) {
	callNativeMethodSync('notanomix.nameoutline.style', [width, color, all, fit, outside])
}

declare module '@valenced/modules/native' {
	interface NativeMethods {
		'notanomix.nameoutline.put': [[messageId: string, name: string, role: number, plain: number], null]
		'notanomix.nameoutline.reply': [[messageId: string, name: string, role: number, plain: number], null]
		'notanomix.nameoutline.style': [
			[width: number, color: number, all: boolean, fit: boolean, outside: boolean],
			null,
		]
	}
}
