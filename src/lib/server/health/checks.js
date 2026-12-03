// Admin-only per-app `health_check` polling.
//
// One lightweight loop checks every configured target and keeps the last
// answer in memory. Nothing here is exposed to non-admin requests: the admin
// endpoint returns only state and latency, never the target itself.
//
//   health_check: 10.0.0.4          → ICMP ping, with TCP 80/443 fallback
//   health_check: 10.0.0.4:8080     → TCP connect
//   health_check: https://app/ping  → HTTP HEAD, then GET if HEAD is refused
//   health_check: docker://name     → Docker inspect over the local socket

import { execFile } from 'child_process';
import http from 'http';
import net from 'net';
import { getAppsConfig } from '../config.js';
import { parseHealthCheck } from '../../healthCheck.js';

export const CHECK_INTERVAL = 45_000;
export const CHECK_TIMEOUT = 2_500;
const FALLBACK_TIMEOUT = 1_200;
const DOCKER_SOCKET = '/var/run/docker.sock';

const cache = new Map();
const pending = new Map();
let timer = null;
let pollPromise = null;

const signature = (app) => (typeof app?.health_check === 'string' ? app.health_check.trim() : '');

function checkHttp(fetch, url) {
	const attempt = async (method) => {
		const started = Date.now();
		const res = await fetch(url, {
			method,
			redirect: 'manual',
			headers: { 'user-agent': 'Holm' },
			signal: AbortSignal.timeout(CHECK_TIMEOUT)
		});
		await res.body?.cancel?.();
		return { status: res.status, latency: Date.now() - started };
	};

	return (async () => {
		try {
			const head = await attempt('HEAD');
			// A server that refuses HEAD may still answer GET.
			if (head.status !== 405 && head.status !== 501) {
				return { state: head.status < 500 ? 'online' : 'offline', latency: head.latency };
			}
		} catch {
			/* fall through to GET */
		}
		try {
			const get = await attempt('GET');
			return { state: get.status < 500 ? 'online' : 'offline', latency: get.latency };
		} catch {
			return { state: 'offline', latency: null };
		}
	})();
}

function checkTcp(host, port, timeout = CHECK_TIMEOUT) {
	return new Promise((resolve) => {
		const started = Date.now();
		const socket = net.connect({ host, port });
		let done = false;
		const finish = (state) => {
			if (done) return;
			done = true;
			socket.destroy();
			resolve({ state, latency: Date.now() - started });
		};
		socket.setTimeout(timeout);
		socket.once('connect', () => finish('online'));
		socket.once('timeout', () => finish('offline'));
		socket.once('error', () => finish('offline'));
	});
}

function checkDocker(name) {
	return new Promise((resolve) => {
		const started = Date.now();
		let done = false;
		const finish = (result) => {
			if (done) return;
			done = true;
			resolve(result);
		};

		const req = http.request(
			{
				socketPath: DOCKER_SOCKET,
				path: `/containers/${encodeURIComponent(name)}/json`,
				method: 'GET',
				timeout: CHECK_TIMEOUT,
				headers: { accept: 'application/json' }
			},
			(res) => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', (chunk) => {
					if (body.length < 1_000_000) body += chunk;
				});
				res.on('error', () =>
					finish({ state: 'offline', latency: null, detail: 'Socket unavailable' })
				);
				res.on('end', () => {
					const latency = Date.now() - started;
					if (res.statusCode === 404) {
						return finish({ state: 'offline', latency, detail: 'Not found' });
					}
					if (res.statusCode !== 200) {
						return finish({ state: 'offline', latency, detail: `HTTP ${res.statusCode}` });
					}

					let data;
					try {
						data = JSON.parse(body);
					} catch {
						return finish({ state: 'offline', latency, detail: 'Invalid response' });
					}

					const state = data?.State || {};
					const health = state.Health?.Status;
					if (state.Running !== true) {
						return finish({ state: 'offline', latency, detail: 'Stopped' });
					}
					if (health === 'unhealthy') {
						return finish({ state: 'offline', latency, detail: 'Unhealthy' });
					}
					return finish({
						state: 'online',
						latency,
						detail: health === 'starting' ? 'Starting' : 'Running'
					});
				});
			}
		);

		req.on('timeout', () => {
			req.destroy();
			finish({ state: 'offline', latency: null, detail: 'Timed out' });
		});
		req.on('error', () =>
			finish({ state: 'offline', latency: null, detail: 'Socket unavailable' })
		);
		req.end();
	});
}

function pingOnce(host) {
	return new Promise((resolve) => {
		const started = Date.now();
		const args =
			process.platform === 'win32'
				? ['-n', '1', '-w', String(CHECK_TIMEOUT), host]
				: ['-c', '1', '-W', String(Math.ceil(CHECK_TIMEOUT / 1000)), host];
		execFile(
			'ping',
			args,
			{ timeout: CHECK_TIMEOUT + 1_500, windowsHide: true, maxBuffer: 1024 * 1024 },
			(err, stdout) => {
				if (err) return resolve({ ok: false, latency: null });
				const match = String(stdout).match(/time[=<]\s*([\d.]+)\s*ms/i);
				resolve({
					ok: true,
					latency: match ? Math.round(Number(match[1])) : Date.now() - started
				});
			}
		);
	});
}

async function checkIcmp(host) {
	const ping = await pingOnce(host);
	if (ping.ok) return { state: 'online', latency: ping.latency };
	// Docker often drops raw ICMP without CAP_NET_RAW. A TCP probe on the
	// usual web ports is a harmless fallback, and a closed host still fails.
	for (const port of [80, 443]) {
		const tcp = await checkTcp(host, port, FALLBACK_TIMEOUT);
		if (tcp.state === 'online') return tcp;
	}
	return { state: 'offline', latency: null };
}

/** Check one parsed target. Exported for tests. */
export function checkTarget(target, { fetch = globalThis.fetch } = {}) {
	if (!target) return Promise.resolve({ state: 'offline', latency: null });
	if (target.kind === 'http') return checkHttp(fetch, target.url);
	if (target.kind === 'tcp') return checkTcp(target.host, target.port);
	if (target.kind === 'docker') return checkDocker(target.name);
	return checkIcmp(target.host);
}

function configuredApps(apps = getAppsConfig()) {
	return (Array.isArray(apps) ? apps : []).filter(
		(app) => app?.id && parseHealthCheck(app.health_check)
	);
}

function checkApp(app) {
	const target = parseHealthCheck(app.health_check);
	if (!target || !app.id) return Promise.resolve();
	const targetSignature = signature(app);
	const current = cache.get(app.id);
	if (!current || current.target !== targetSignature) {
		cache.set(app.id, {
			target: targetSignature,
			state: 'pending',
			latency: null,
			detail: null,
			checkedAt: 0
		});
	}
	if (pending.has(app.id)) return pending.get(app.id);

	const promise = checkTarget(target)
		.then((result) => {
			cache.set(app.id, {
				target: targetSignature,
				state: result.state,
				latency: Number.isFinite(result.latency) ? result.latency : null,
				detail: typeof result.detail === 'string' ? result.detail : null,
				checkedAt: Date.now()
			});
		})
		.catch(() => {
			cache.set(app.id, {
				target: targetSignature,
				state: 'offline',
				latency: null,
				detail: null,
				checkedAt: Date.now()
			});
		})
		.finally(() => pending.delete(app.id));

	pending.set(app.id, promise);
	return promise;
}

async function poll() {
	const wanted = new Map(configuredApps().map((app) => [app.id, app]));
	// Drop answers for apps whose check was removed or whose id changed.
	for (const id of [...cache.keys()]) {
		if (!wanted.has(id)) cache.delete(id);
	}
	await Promise.allSettled([...wanted.values()].map(checkApp));
}

function pollAll() {
	if (pollPromise) return pollPromise;
	pollPromise = poll()
		.catch((err) => console.warn(`[holm] health check: ${err?.message || err}`))
		.finally(() => {
			pollPromise = null;
		});
	return pollPromise;
}

/** Start the background loop once. The timer is unref'd so it never holds the process open. */
export function startHealthCheckLoop() {
	if (timer) return;
	pollAll();
	timer = setInterval(pollAll, CHECK_INTERVAL);
	timer.unref?.();
}

/**
 * `{ [app id]: { state, latency?, detail?, checkedAt? } }` for configured
 * apps. Never includes the target, so the admin API can't leak internal
 * addresses or container names.
 */
export function getHealthChecks() {
	startHealthCheckLoop();
	const apps = configuredApps();
	const now = Date.now();
	const needsWork = apps.some((app) => {
		const entry = cache.get(app.id);
		if (!entry || entry.target !== signature(app)) return true;
		return entry.state === 'pending' && !pending.has(app.id) && now - entry.checkedAt > 5_000;
	});
	if (needsWork && !pollPromise) pollAll();

	const out = {};
	for (const app of apps) {
		const entry = cache.get(app.id);
		if (!entry) continue;
		out[app.id] = {
			state: entry.state,
			...(Number.isFinite(entry.latency) ? { latency: entry.latency } : {}),
			...(entry.detail ? { detail: entry.detail } : {}),
			...(entry.checkedAt ? { checkedAt: entry.checkedAt } : {})
		};
	}
	return out;
}

/** For tests: forget every answer and stop the loop. */
export function resetHealthChecks() {
	cache.clear();
	pending.clear();
	if (timer) clearInterval(timer);
	timer = null;
	pollPromise = null;
}
