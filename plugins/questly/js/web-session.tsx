// Questly — Isolated Discord WebView session manager.
// Based on Questify by Wolfie (https://github.com/WolfPlugs/valenced-plugins)
// and Questify+ by dxckie (https://github.com/dxckie-cell/valenced-plugins).
// Licensed under GNU GPL-3.0. Modified and maintained by Not Anomix (https://github.com/notanomix).

import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { lookupModule } from '@valenced/modules/finders'
import {
	withDependencies,
	withName,
	withProps,
} from '@valenced/modules/finders/filters'
import {
	ReactJSXRuntimeModuleId,
	ReactModuleId,
	ReactNativeModuleId,
} from '@valenced/react'
import { afterJSX } from '@valenced/react/jsx-runtime'
import {
	cloneElement,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { Text, View } from 'react-native'
import * as ReactNative from 'react-native'
import { isWebSessionValid, normalizeSettings } from './config'
import { currentAccount } from './quests'
import type { JsonStorage } from '@valenced/json-storage'
import type { Settings } from './config'

const DESKTOP_UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Discord/1.0.0 Chrome/120.0.0.0 Electron/28.0.0 Safari/537.36'

const BASE_INJECT =
	"Object.defineProperty(navigator,'platform',{get:function(){return 'Win32'},configurable:true});(function(){var want='width=1100,user-scalable=yes';function fit(){var root=document.head||document.documentElement;if(!root)return;var m=document.querySelector('meta[name=viewport]');if(!m){m=document.createElement('meta');m.name='viewport';root.appendChild(m)}if(m.content!==want)m.content=want}fit();document.addEventListener('DOMContentLoaded',fit)})();true;"

const CLEAR_SESSION_INJECT =
	"(function(){try{localStorage.clear()}catch{}try{sessionStorage.clear()}catch{}try{document.cookie.split(';').forEach(function(c){var n=c.split('=')[0].trim();if(n){document.cookie=n+'=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';document.cookie=n+'=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;domain=.discord.com'}})}catch{}try{if(window.indexedDB&&indexedDB.databases){indexedDB.databases().then(function(dbs){dbs.forEach(function(d){try{if(d.name)indexedDB.deleteDatabase(d.name)}catch{}})})}}catch{}})();"

const VERIFY_ACCOUNT_SCRIPT =
	"(async function(){function send(o){try{window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({type:'qwhoami'},o)))}catch{}}try{if(/\\/login\\b/i.test(location.pathname)){send({ok:false,needLogin:true});return}var api=null;for(var tries=0;tries<20;tries++){try{if(window.webpackChunkdiscord_app&&window.webpackChunkdiscord_app.length){var orig=window.$;delete window.$;var req=window.webpackChunkdiscord_app.push([[Symbol()],{},function(r){return r}]);window.webpackChunkdiscord_app.pop();if(orig)window.$=orig;if(req&&req.c&&Object.keys(req.c).length>=10){var mods=Object.values(req.c);for(var i=0;i<mods.length;i++){var ex=mods[i]&&mods[i].exports;if(!ex)continue;var cand=null;var keys=['A','Ay','ZP'];for(var k=0;k<keys.length;k++){var v=ex[keys[k]];if(v&&((v.Bo&&v.Bo.get)||(v.tn&&v.tn.get))){cand=v.Bo||v.tn;break}}if(!cand&&((ex.Bo&&ex.Bo.get)||(ex.tn&&ex.tn.get)))cand=ex.Bo||ex.tn;if(cand){api=cand;break}}}}}catch{}if(api)break;await new Promise(function(r){setTimeout(r,350)})}if(!api){send({ok:true,userId:null});return}var res=await api.get({url:'/users/@me'});var id=res&&res.body&&typeof res.body.id==='string'?res.body.id:null;send({ok:true,userId:id})}catch(e){var st=e&&(e.status||e.statusCode)||0;send({ok:false,needLogin:st===401})}})();true;"

// Idle timeout before unmounting the hidden WebView to save RAM and prevent UI lag.
const IDLE_UNMOUNT_MS = 60_000

let storageRef: JsonStorage<Settings> | null = null
let onStopAllRef: (() => void) | null = null
let cachedWebView: any = undefined
let cachedSafeArea: any = undefined

const hostDepth = new Map<object, number>()
const hostListeners = new Set<() => void>()
let hostRev = 0
let hostEnabled = false
let loginOpen = false
let hostUnpatch: (() => void) | undefined
let webRef: any = null
let webNonce = 0
let idleTimer: ReturnType<typeof setTimeout> | undefined
let reqSeq = 0

interface PendingRequest {
	resolve: (msg: any) => void
	reject: (err: Error) => void
	timer: ReturnType<typeof setTimeout>
}

const pendingHb = new Map<string, PendingRequest>()

export function setWebSessionStorage(
	storage: JsonStorage<Settings> | null,
	onStopAll?: () => void,
) {
	storageRef = storage
	onStopAllRef = onStopAll ?? null
}

export function isAuthedDiscordUrl(url: unknown): boolean {
	return (
		typeof url === 'string' &&
		/^https:\/\/(?:www\.|ptb\.|canary\.)?discord\.com\/(quest-home|channels|app|discovery|store|activit)/i.test(
			url,
		) &&
		!/\/(login|register|oauth2|verify)\b/i.test(url)
	)
}

export function isCurrentWebSessionReady(settings?: Settings): boolean {
	const cfg = settings ?? normalizeSettings(storageRef?.cache)
	return isWebSessionValid(cfg, currentAccount())
}

export function markWebSessionConnected(accountId: string): void {
	if (!storageRef) return
	const prev = normalizeSettings(storageRef.cache)
	if (
		prev.webSessionReady &&
		prev.webSessionAccountId === accountId &&
		!prev.webSessionNeedsClear
	)
		return
	void storageRef.set({
		webSessionReady: true,
		webSessionAccountId: accountId,
		webSessionNeedsClear: false,
	})
}

export function resetWebSession(reason?: string): void {
	try {
		onStopAllRef?.()
	} catch {}
	stopWebHost()
	webNonce++
	if (storageRef) {
		const prev = normalizeSettings(storageRef.cache)
		if (
			prev.webSessionReady ||
			prev.webSessionAccountId !== null ||
			!prev.webSessionNeedsClear
		) {
			void storageRef.set({
				webSessionReady: false,
				webSessionAccountId: null,
				webSessionNeedsClear: true,
			})
		}
	}
	if (reason) {
		try {
			ToastActionCreators.open('QUESTLY_WEB_RESET', { text: reason })
		} catch {}
	}
}

function fiberOf(node: any): any {
	if (!node) return undefined
	for (const key of [
		'_internalFiberInstanceHandleDEV',
		'__internalInstanceHandle',
		'_internalInstanceHandle',
	]) {
		if (node[key]) return node[key]
	}
	const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'))
	return key ? node[key] : undefined
}

function typeName(value: any): string | undefined {
	if (typeof value === 'string') return value
	if (typeof value === 'function') return value.displayName || value.name
	if (typeof value === 'object' && value) {
		return value.displayName || typeName(value.type) || typeName(value.render)
	}
	return undefined
}

function ancestorsOf(node: any): { name: string; type: any }[] {
	const out: { name: string; type: any }[] = []
	let fiber = fiberOf(node)
	for (let i = 0; fiber && i < 400; i++, fiber = fiber.return ?? undefined) {
		const ty = fiber.elementType ?? fiber.type
		const name = typeName(ty)
		if (name) out.push({ name, type: ty })
	}
	return out
}

export function findWebView(): any {
	if (cachedWebView !== undefined) return cachedWebView
	const [direct] = lookupModule<any>(withProps('isFileUploadSupported'))
	if (direct) {
		cachedWebView = direct
		return direct
	}
	if (typeof (ReactNative as any).codegenNativeCommands === 'function') {
		const [, codegenId] = lookupModule(withName('codegenNativeCommands'))
		if (
			ReactModuleId !== undefined &&
			ReactNativeModuleId !== undefined &&
			ReactJSXRuntimeModuleId !== undefined &&
			codegenId !== undefined
		) {
			const { relative } = withDependencies
			const [ns] = lookupModule<any>(
				withDependencies([
					ReactModuleId,
					ReactNativeModuleId,
					ReactJSXRuntimeModuleId,
					codegenId,
					relative(1),
					null,
					null,
					relative(3),
					relative(4),
				]),
				{ returnNamespace: true },
			)
			const candidate = ns?.default
			if (candidate && 'isFileUploadSupported' in candidate) {
				cachedWebView = candidate
				return candidate
			}
		}
	}
	cachedWebView = null
	return null
}

function findSafeArea(ref?: any): any {
	if (cachedSafeArea) return cachedSafeArea
	for (const filter of [
		withProps('SafeAreaProviderCompat'),
		withName('SafeAreaProviderCompat'),
	]) {
		const [mod] = lookupModule<any>(filter)
		if (typeof mod === 'function') {
			cachedSafeArea = mod
			return mod
		}
		const candidate = mod?.SafeAreaProviderCompat ?? mod?.default
		if (typeof candidate === 'function') {
			cachedSafeArea = candidate
			return candidate
		}
	}
	const found = ref
		? ancestorsOf(ref).find(x => x.name === 'SafeAreaProviderCompat')?.type
		: undefined
	if (found) cachedSafeArea = found
	return found
}

function emitHost() {
	hostRev++
	for (const fn of hostListeners) fn()
}

function subscribeHost(fn: () => void) {
	hostListeners.add(fn)
	return () => {
		hostListeners.delete(fn)
	}
}

function topHost(): object | undefined {
	let best: object | undefined
	for (const [key, depth] of hostDepth) {
		if (best === undefined || depth < (hostDepth.get(best) ?? Infinity)) {
			best = key
		}
	}
	return best
}

function scheduleIdleUnmount() {
	if (idleTimer) clearTimeout(idleTimer)
	idleTimer = setTimeout(() => {
		if (pendingHb.size === 0 && !loginOpen) {
			stopWebHost()
		}
	}, IDLE_UNMOUNT_MS)
}

function HiddenWebHost() {
	const WV = useMemo(findWebView, [])
	const wRef = useRef<any>(null)
	const vRef = useRef<any>(null)
	const tok = useRef({}).current

	useSyncExternalStore(subscribeHost, () => hostRev)

	useEffect(() => {
		hostDepth.set(tok, ancestorsOf(vRef.current).length)
		emitHost()
		return () => {
			hostDepth.delete(tok)
			emitHost()
		}
	}, [tok])

	const active = hostEnabled && !loginOpen && Boolean(WV) && topHost() === tok

	useEffect(() => {
		if (active) {
			webRef = wRef.current
			return () => {
				if (webRef === wRef.current) webRef = null
			}
		}
		if (webRef === wRef.current) webRef = null
	}, [active, webNonce])

	return (
		<View
			ref={vRef}
			collapsable={false}
			pointerEvents="none"
			style={{ position: 'absolute', width: 1, height: 1, opacity: 0.01 }}
		>
			{active && WV && (
				<WV
					key={webNonce}
					ref={(el: any) => {
						wRef.current = el
						if (active) webRef = el
					}}
					source={{ uri: 'https://discord.com/quest-home' }}
					style={{ flex: 1 }}
					containerStyle={{ flex: 1 }}
					userAgent={DESKTOP_UA}
					injectedJavaScriptBeforeContentLoaded={BASE_INJECT}
					javaScriptEnabled={true}
					domStorageEnabled={true}
					sharedCookiesEnabled={true}
					thirdPartyCookiesEnabled={true}
					scalesPageToFit={false}
					setBuiltInZoomControls={false}
					setDisplayZoomControls={false}
					originWhitelist={['https://*']}
					onMessage={(ev: any) => {
						try {
							const msg = JSON.parse(ev.nativeEvent.data)
							if (msg && msg.type === 'qhb' && pendingHb.has(msg.id)) {
								const handle = pendingHb.get(msg.id)!
								pendingHb.delete(msg.id)
								clearTimeout(handle.timer)
								handle.resolve(msg)
							}
						} catch {}
					}}
				/>
			)}
		</View>
	)
}

export function ensureWebHost(ref?: any): void {
	hostEnabled = true
	if (!hostUnpatch) {
		const SafeArea = findSafeArea(ref)
		if (SafeArea) {
			hostUnpatch = afterJSX(SafeArea, (el: any) =>
				cloneElement(
					el,
					{},
					el.props.children,
					<HiddenWebHost key="questly-web-session" />,
				),
			)
		}
	}
	emitHost()
	scheduleIdleUnmount()
}

export function stopWebHost(): void {
	if (idleTimer) {
		clearTimeout(idleTimer)
		idleTimer = undefined
	}
	hostEnabled = false
	webRef = null
	if (hostUnpatch) {
		try {
			hostUnpatch()
		} catch {}
		hostUnpatch = undefined
	}
	for (const [, handle] of pendingHb) {
		clearTimeout(handle.timer)
		handle.reject(
			Object.assign(new Error('Questly stopped.'), { _qSilent: true }),
		)
	}
	pendingHb.clear()
	emitHost()
}

function buildWebHeartbeatScript(
	reqId: string,
	questId: string,
	applicationId: string,
	terminal: boolean,
	expectedAccountId: string,
	streamKey?: string,
): string {
	const payload = streamKey
		? { stream_key: streamKey, terminal: Boolean(terminal) }
		: { application_id: applicationId, terminal: Boolean(terminal) }

	return `(async function(){function send(o){try{window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({type:'qhb',id:${JSON.stringify(reqId)}},o)))}catch{}}try{if(/\\/login\\b/i.test(location.pathname)){send({ok:false,needLogin:true});return}var api=null;for(var tries=0;tries<25;tries++){try{if(window.webpackChunkdiscord_app&&window.webpackChunkdiscord_app.length){var orig=window.$;delete window.$;var req=window.webpackChunkdiscord_app.push([[Symbol()],{},function(r){return r}]);window.webpackChunkdiscord_app.pop();if(orig)window.$=orig;if(req&&req.c&&Object.keys(req.c).length>=10){var mods=Object.values(req.c);for(var i=0;i<mods.length;i++){var ex=mods[i]&&mods[i].exports;if(!ex)continue;var cand=null;var keys=['A','Ay','ZP'];for(var k=0;k<keys.length;k++){var v=ex[keys[k]];if(v&&((v.Bo&&v.Bo.post)||(v.tn&&v.tn.post))){cand=v.Bo||v.tn;break}}if(!cand&&((ex.Bo&&ex.Bo.post)||(ex.tn&&ex.tn.post)))cand=ex.Bo||ex.tn;if(cand){api=cand;break}}}}}catch{}if(api)break;if(/\\/login\\b/i.test(location.pathname)){send({ok:false,needLogin:true});return}await new Promise(function(r){setTimeout(r,400)})}if(!api){send({ok:false,error:'Discord web session is still loading. Wait a moment and retry.'});return}try{if(api.get){var me=await api.get({url:'/users/@me'});var webId=me&&me.body&&typeof me.body.id==='string'?me.body.id:null;if(webId&&webId!==${JSON.stringify(expectedAccountId)}){send({ok:false,wrongAccount:true,needLogin:true});return}}}catch{}var res=await api.post({url:'/quests/'+${JSON.stringify(questId)}+'/heartbeat',body:${JSON.stringify(payload)}});send({ok:true,status:res&&res.status?res.status:200,body:res&&res.body?res.body:{}})}catch(e){var st=e&&(e.status||e.statusCode)||0;send({ok:false,status:st,needLogin:st===401,body:e&&e.body?e.body:void 0,error:(e&&e.body&&e.body.message)||(e&&e.message)||String(e)})}})();true;`
}

export async function sendWebHeartbeat(
	questId: string,
	applicationId: string,
	terminal: boolean,
	streamKey?: string,
): Promise<void> {
	const accountId = currentAccount()
	if (!accountId || !isCurrentWebSessionReady()) {
		throw Object.assign(
			new Error('Sign in to the web session in Questly settings first.'),
			{ _qSilent: true },
		)
	}

	ensureWebHost()
	for (let i = 0; i < 25 && !webRef; i++) {
		await new Promise(resolve => setTimeout(resolve, 300))
	}
	if (!webRef) {
		throw Object.assign(
			new Error('Web session is starting up. Wait a moment and retry.'),
			{ _qSilent: true },
		)
	}

	const reqId = `hb_${++reqSeq}_${Date.now()}`
	const msg = await new Promise<any>((resolve, reject) => {
		const timer = setTimeout(() => {
			pendingHb.delete(reqId)
			reject(
				Object.assign(
					new Error(
						'Web session heartbeat timed out. Check your WebView login in Questly settings.',
					),
					{ _qSilent: true },
				),
			)
		}, 16_000)

		pendingHb.set(reqId, { resolve, reject, timer })
		try {
			webRef.injectJavaScript(
				buildWebHeartbeatScript(
					reqId,
					questId,
					applicationId,
					terminal,
					accountId,
					streamKey,
				),
			)
		} catch (error) {
			clearTimeout(timer)
			pendingHb.delete(reqId)
			reject(error instanceof Error ? error : new Error(String(error)))
		}
	})

	scheduleIdleUnmount()

	if (!msg.ok) {
		if (msg.wrongAccount) {
			resetWebSession(
				'Web session is signed into a different Discord account. Sign in again in Questly settings.',
			)
			throw Object.assign(
				new Error(
					'Web session account mismatch. Sign in with your current account in Questly settings.',
				),
				{ _qSilent: true },
			)
		}
		if (msg.needLogin || msg.status === 401) {
			resetWebSession(
				'Web session expired. Open Questly settings and sign in again.',
			)
			throw Object.assign(
				new Error('Sign in to the web session in Questly settings first.'),
				{ _qSilent: true },
			)
		}
		throw new Error(
			msg.error ||
				`Web session heartbeat failed${msg.status ? ` (HTTP ${msg.status})` : ''}.`,
		)
	}
}

export function WebLoginScreen({
	needsClear,
	onClose,
	onLoggedIn,
}: {
	needsClear: boolean
	onClose: (didLogin: boolean) => void
	onLoggedIn: (accountId: string) => void
}) {
	const WV = useMemo(findWebView, [])
	const [err, setErr] = useState('')
	const [connected, setConnected] = useState(false)
	const [checking, setChecking] = useState(false)
	const loginWebRef = useRef<any>(null)
	const clearedOnceRef = useRef(!needsClear)
	const verifiedRef = useRef(false)

	useEffect(() => {
		loginOpen = true
		emitHost()
		return () => {
			loginOpen = false
			emitHost()
		}
	}, [])

	const initialUrl = needsClear
		? 'https://discord.com/login'
		: 'https://discord.com/quest-home'

	const beforeLoadScript = needsClear
		? `${CLEAR_SESSION_INJECT}${BASE_INJECT}`
		: BASE_INJECT

	function handleAuthedUrl(url: unknown) {
		if (verifiedRef.current || !isAuthedDiscordUrl(url)) return
		if (needsClear && !clearedOnceRef.current) return
		const accountId = currentAccount()
		if (!accountId) {
			setErr('Sign in to Discord first, then connect the web session.')
			return
		}
		setChecking(true)
		try {
			loginWebRef.current?.injectJavaScript(VERIFY_ACCOUNT_SCRIPT)
		} catch {
			verifiedRef.current = true
			setChecking(false)
			setConnected(true)
			onLoggedIn(accountId)
		}
	}

	return (
		<View style={{ flex: 1 }}>
			<View
				style={{
					flexDirection: 'row',
					alignItems: 'center',
					justifyContent: 'space-between',
					gap: 8,
					padding: 12,
				}}
			>
				<Design.Button
					text={connected ? 'Done' : 'Back'}
					size="sm"
					onPress={() => onClose(connected)}
				/>
				{connected ? (
					<Text style={{ color: '#23a55a', fontWeight: '600' }}>
						Web session connected
					</Text>
				) : checking ? (
					<Text style={{ color: '#b5bac1', fontWeight: '500' }}>
						Verifying account...
					</Text>
				) : null}
			</View>

			<View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
				{!WV && (
					<Text style={{ color: '#f23f43' }}>
						Android System WebView is unavailable on this device.
					</Text>
				)}
				<Text style={{ color: '#dbdee1' }}>
					{connected
						? 'You are signed in. Tap Done to start using Questly.'
						: needsClear
							? 'Your previous web session was cleared. Sign in to discord.com with your current Discord account.'
							: 'Sign in to discord.com below. Questly uses this isolated web session so your Discord app never logs out.'}
				</Text>
				{Boolean(err) && <Text style={{ color: '#f23f43', marginTop: 4 }}>{err}</Text>}
			</View>

			{WV && (
				<WV
					ref={(el: any) => {
						loginWebRef.current = el
						if (el && needsClear && !clearedOnceRef.current) {
							try {
								el.clearCache?.(true)
								el.clearHistory?.()
							} catch {}
							clearedOnceRef.current = true
						}
					}}
					source={{ uri: initialUrl }}
					style={{ flex: 1 }}
					containerStyle={{ flex: 1 }}
					userAgent={DESKTOP_UA}
					injectedJavaScriptBeforeContentLoaded={beforeLoadScript}
					javaScriptEnabled={true}
					domStorageEnabled={true}
					sharedCookiesEnabled={true}
					thirdPartyCookiesEnabled={true}
					scalesPageToFit={true}
					setBuiltInZoomControls={true}
					setDisplayZoomControls={false}
					originWhitelist={['https://*']}
					onNavigationStateChange={(st: any) => handleAuthedUrl(st?.url)}
					onLoadEnd={(ev: any) => handleAuthedUrl(ev?.nativeEvent?.url)}
					onMessage={(ev: any) => {
						try {
							const msg = JSON.parse(ev.nativeEvent.data)
							if (!msg || msg.type !== 'qwhoami') return
							setChecking(false)
							if (!msg.ok) return
							const accountId = currentAccount()
							if (!accountId) return
							if (msg.userId && msg.userId !== accountId) {
								setErr(
									'This web session is signed into a different Discord account. Log out and sign in with your current account.',
								)
								setConnected(false)
								verifiedRef.current = false
								return
							}
							verifiedRef.current = true
							setErr('')
							setConnected(true)
							onLoggedIn(accountId)
						} catch {}
					}}
					onError={() => setErr('Could not load discord.com.')}
				/>
			)}
		</View>
	)
}
