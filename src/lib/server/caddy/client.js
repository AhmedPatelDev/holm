// Server-side Caddy Admin API client.
// Supports both TCP HTTP(S) endpoints (e.g. http://127.0.0.1:2019,
// http://host.docker.internal:2019) and Unix domain sockets
// (e.g. unix:///run/caddy/admin.sock) via Node's native http/https modules.

import http from 'http';
import https from 'https';
import { DEFAULT_CADDY_ADMIN_URL, parseCaddyErrors } from '../../caddy.js';

const DEFAULT_TIMEOUT_MS = 10_000;

export class CaddyApiError extends Error {
	constructor(message, { status = 502, code = 'CADDY_API_ERROR', errors = [], warnings = [], raw = '' } = {}) {
		super(message);
		this.name = 'CaddyApiError';
		this.status = status;
		this.code = code;
		this.errors = errors;
		this.warnings = warnings;
		this.raw = raw;
	}
}

/**
 * Parse and validate an Admin API endpoint string.
 * Accepts `http://...`, `https://...`, `unix:///path/to.sock`, or `unix:/path/to.sock`.
 */
export function parseAdminEndpoint(rawUrl) {
	const value = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : DEFAULT_CADDY_ADMIN_URL;

	if (/^unix:/i.test(value)) {
		let socketPath = value.replace(/^unix:\/\//i, '');
		if (socketPath === value) socketPath = value.replace(/^unix:/i, '');
		socketPath = socketPath.trim();
		if (!socketPath) {
			throw new CaddyApiError('Caddy Unix socket path is empty.', {
				status: 400,
				code: 'INVALID_ENDPOINT'
			});
		}
		return {
			kind: 'unix',
			socketPath,
			origin: 'http://localhost',
			origins: ['http://localhost'],
			display: `unix://${socketPath}`
		};
	}

	let parsed;
	try {
		parsed = new URL(value);
	} catch {
		throw new CaddyApiError(
			`Invalid Caddy Admin API endpoint "${value}". Use http(s)://host:port or unix:///path/to/admin.sock.`,
			{ status: 400, code: 'INVALID_ENDPOINT' }
		);
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new CaddyApiError(
			`Unsupported Caddy endpoint scheme "${parsed.protocol}". Use http://, https://, or unix://.`,
			{ status: 400, code: 'INVALID_ENDPOINT' }
		);
	}

	const basePath = parsed.pathname.replace(/\/+$/, '');
	const host = parsed.hostname.toLowerCase();
	const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
	const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
	// Caddy's `admin 0.0.0.0:2019` binds to the wildcard address and accepts
	// `Origin: http://0.0.0.0:2019` (just like caddy-ui), whereas a Docker DNS
	// hostname like `http://caddy:2019` is rejected with 403 unless listed in
	// `origins`. Keep fallback candidates for custom origin configs.
	const wildcardOrigin = `${parsed.protocol}//0.0.0.0:${port}`;
	const localhostOrigin = `${parsed.protocol}//localhost:${port}`;
	const origins = isLoopback
		? [parsed.origin, localhostOrigin, wildcardOrigin]
		: [wildcardOrigin, parsed.origin, localhostOrigin];

	return {
		kind: 'http',
		url: parsed,
		basePath,
		origin: origins[0],
		origins: [...new Set(origins)],
		display: parsed.origin + basePath
	};
}

function sendOnce(endpoint, { method = 'GET', path = '/', headers = {}, body = null, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	return new Promise((resolve, reject) => {
		const isHttps = endpoint.kind === 'http' && endpoint.url.protocol === 'https:';
		const transport = isHttps ? https : http;
		const payload = body !== null && body !== undefined ? Buffer.from(String(body), 'utf8') : null;

		const requestHeaders = {
			Origin: endpoint.origin,
			...headers,
			...(payload ? { 'Content-Length': String(payload.byteLength) } : {})
		};

		const options =
			endpoint.kind === 'unix'
				? {
						socketPath: endpoint.socketPath,
						path,
						method,
						headers: { Host: 'localhost', ...requestHeaders },
						timeout: timeoutMs
					}
				: {
						hostname: endpoint.url.hostname,
						port: endpoint.url.port || (isHttps ? 443 : 80),
						path: `${endpoint.basePath}${path}`,
						method,
						headers: requestHeaders,
						timeout: timeoutMs
					};

		let settled = false;
		const done = (fn, value) => {
			if (settled) return;
			settled = true;
			fn(value);
		};

		const req = transport.request(options, (res) => {
			const chunks = [];
			res.on('data', (chunk) => chunks.push(chunk));
			res.on('error', (err) => done(reject, err));
			res.on('end', () => {
				const text = Buffer.concat(chunks).toString('utf8');
				done(resolve, {
					status: res.statusCode || 0,
					headers: res.headers,
					text
				});
			});
		});

		req.on('timeout', () => {
			req.destroy();
			done(
				reject,
				new CaddyApiError(`Caddy Admin API timed out after ${timeoutMs}ms (${method} ${path}).`, {
					status: 504,
					code: 'CADDY_TIMEOUT'
				})
			);
		});

		req.on('error', (err) => {
			done(reject, err);
		});

		if (payload) req.write(payload);
		req.end();
	});
}

function formatTransportError(err, endpoint) {
	if (err instanceof CaddyApiError) return err;
	const code = err?.code || '';
	if (code === 'ECONNREFUSED') {
		return new CaddyApiError(`Could not connect to Caddy Admin API at ${endpoint.display} (connection refused).`, {
			status: 502,
			code: 'ECONNREFUSED'
		});
	}
	if (code === 'ENOENT' && endpoint.kind === 'unix') {
		return new CaddyApiError(`Caddy Admin socket not found at ${endpoint.socketPath}.`, {
			status: 502,
			code: 'ENOENT'
		});
	}
	if (code === 'EACCES' && endpoint.kind === 'unix') {
		return new CaddyApiError(`Permission denied connecting to Caddy Admin socket ${endpoint.socketPath}.`, {
			status: 502,
			code: 'EACCES'
		});
	}
	if (code === 'ENOTFOUND') {
		return new CaddyApiError(`Could not resolve Caddy Admin host at ${endpoint.display}.`, {
			status: 502,
			code: 'ENOTFOUND'
		});
	}
	return new CaddyApiError(
		`Caddy Admin API request failed (${endpoint.display}): ${err?.message || 'network error'}.`,
		{ status: 502, code: code || 'NETWORK_ERROR' }
	);
}

function isOriginRejected(res) {
	return res.status === 403 && /not allowed to access from origin/i.test(res.text || '');
}

// Caddy restarts its admin listener on config loads and closes idle keep-alive
// connections. Retry once on ECONNRESET for read-only calls (GET /config/, POST /adapt).
// On a 403 origin rejection (which aborts before Caddy processes the request),
// try the remaining candidate Origin headers (wildcard / endpoint / localhost).
async function requestCaddy(adminUrl, requestOptions, { idempotent = false } = {}) {
	const endpoint = parseAdminEndpoint(adminUrl);
	const originCandidates = endpoint.origins || [endpoint.origin];
	let lastResponse = null;

	for (let i = 0; i < originCandidates.length; i += 1) {
		const options = {
			...requestOptions,
			headers: {
				Origin: originCandidates[i],
				...(requestOptions.headers || {})
			}
		};
		try {
			lastResponse = await sendOnce(endpoint, options);
		} catch (err) {
			if (idempotent && (err?.code === 'ECONNRESET' || err?.code === 'EPIPE')) {
				try {
					lastResponse = await sendOnce(endpoint, options);
				} catch (retryErr) {
					throw formatTransportError(retryErr, endpoint);
				}
			} else {
				throw formatTransportError(err, endpoint);
			}
		}
		if (!isOriginRejected(lastResponse)) return lastResponse;
	}

	return lastResponse;
}

/**
 * Test connectivity to Caddy's Admin API (`GET /config/`).
 */
export async function caddyTestConnection(adminUrl, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
	const res = await requestCaddy(
		adminUrl,
		{
			method: 'GET',
			path: '/config/',
			headers: { Accept: 'application/json' },
			timeoutMs
		},
		{ idempotent: true }
	);

	if (res.status < 200 || res.status >= 300) {
		const { errors, warnings } = parseCaddyErrors(res.text);
		const detail = errors[0]?.message || `HTTP ${res.status}`;
		throw new CaddyApiError(`Caddy Admin API returned HTTP ${res.status}: ${detail}`, {
			status: res.status >= 400 && res.status < 500 ? res.status : 502,
			code: 'CADDY_HTTP_ERROR',
			errors,
			warnings,
			raw: res.text
		});
	}

	let config = null;
	try {
		config = res.text ? JSON.parse(res.text) : null;
	} catch {
		config = null;
	}

	const servers = config?.apps?.http?.servers && typeof config.apps.http.servers === 'object'
		? Object.keys(config.apps.http.servers)
		: [];
	const serversCount = servers.length;

	return {
		ok: true,
		serversCount,
		message: serversCount
			? `Connected to Caddy Admin API (${serversCount} HTTP ${serversCount === 1 ? 'server' : 'servers'} active).`
			: 'Connected to Caddy Admin API.'
	};
}

/**
 * Validate a Caddyfile via `POST /adapt` (`Content-Type: text/caddyfile`)
 * without touching Caddy's running config.
 */
export async function caddyAdapt(caddyfileContent, adminUrl, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
	const res = await requestCaddy(
		adminUrl,
		{
			method: 'POST',
			path: '/adapt',
			headers: {
				'Content-Type': 'text/caddyfile',
				Accept: 'application/json'
			},
			body: caddyfileContent,
			timeoutMs
		},
		{ idempotent: true }
	);

	if (res.status < 200 || res.status >= 300) {
		const { errors, warnings } = parseCaddyErrors(res.text);
		const summary = errors[0]?.message || `Caddyfile validation failed (HTTP ${res.status}).`;
		throw new CaddyApiError(summary, {
			status: 422,
			code: 'CADDY_ADAPT_FAILED',
			errors: errors.length ? errors : [{ message: summary }],
			warnings,
			raw: res.text
		});
	}

	let parsed = null;
	try {
		parsed = res.text ? JSON.parse(res.text) : null;
	} catch {
		parsed = null;
	}

	const { warnings } = parseCaddyErrors(res.text);
	return {
		ok: true,
		result: parsed?.result ?? parsed,
		warnings
	};
}

/**
 * Apply and live-reload a Caddyfile via `POST /load`
 * (`Content-Type: text/caddyfile`, `Cache-Control: must-revalidate`).
 */
export async function caddyLoad(caddyfileContent, adminUrl, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
	const res = await requestCaddy(
		adminUrl,
		{
			method: 'POST',
			path: '/load',
			headers: {
				'Content-Type': 'text/caddyfile',
				'Cache-Control': 'must-revalidate',
				Accept: 'application/json'
			},
			body: caddyfileContent,
			timeoutMs
		},
		{ idempotent: false }
	);

	if (res.status < 200 || res.status >= 300) {
		const { errors, warnings } = parseCaddyErrors(res.text);
		const summary = errors[0]?.message || `Caddy reload failed (HTTP ${res.status}).`;
		throw new CaddyApiError(summary, {
			status: res.status === 400 ? 422 : 502,
			code: 'CADDY_LOAD_FAILED',
			errors: errors.length ? errors : [{ message: summary }],
			warnings,
			raw: res.text
		});
	}

	return { ok: true };
}
