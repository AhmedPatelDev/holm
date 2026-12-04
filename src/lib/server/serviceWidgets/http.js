// Small HTTP helpers shared by the server-side service widget fetchers.
// These never send credentials to the browser and never put query strings in
// error messages, because several APIs carry keys in their query string.

export class WidgetError extends Error {}

export function normalizeBaseUrl(raw) {
	const value = String(raw || '').trim();
	if (!value) throw new WidgetError('URL is required');
	let url;
	try {
		url = new URL(value);
	} catch {
		throw new WidgetError('URL must be a valid http(s) address');
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new WidgetError('URL must start with http:// or https://');
	}
	return url.toString().replace(/\/+$/, '');
}

export function describeUrl(url) {
	try {
		const u = new URL(url);
		return `${u.origin}${u.pathname}`;
	} catch {
		return 'upstream';
	}
}

export function basicAuth(username, password) {
	return `Basic ${Buffer.from(`${username || ''}:${password || ''}`).toString('base64')}`;
}

export function bearer(token) {
	return `Bearer ${String(token || '')}`;
}

export function parseExtraHeaders(raw) {
	if (!raw) return {};
	let parsed = raw;
	if (typeof raw === 'string') {
		try {
			parsed = JSON.parse(raw);
		} catch {
			throw new WidgetError('Extra headers must be a JSON object');
		}
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new WidgetError('Extra headers must be a JSON object');
	}
	const entries = Object.entries(parsed);
	if (entries.some(([key, value]) => !key || typeof value !== 'string')) {
		throw new WidgetError('Extra headers must map header names to string values');
	}
	return Object.fromEntries(entries);
}

export async function request(fetchImpl, url, options = {}) {
	const {
		method = 'GET',
		headers = {},
		body,
		timeoutMs = 8000,
		expect = 'json'
	} = options;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		let res;
		try {
			res = await fetchImpl(url, { method, headers, body, signal: controller.signal, redirect: 'follow' });
		} catch (err) {
			if (err?.name === 'AbortError') {
				throw new WidgetError(`${describeUrl(url)} timed out after ${Math.round(timeoutMs / 1000)}s`);
			}
			throw new WidgetError(`Could not reach ${describeUrl(url)}`);
		}
		if (!res.ok) {
			let detail = '';
			if (res.status === 401 || res.status === 403) detail = ' (check the credentials)';
			throw new WidgetError(`${describeUrl(url)} returned ${res.status}${detail}`);
		}
		if (expect === 'response') return res;
		const text = await res.text();
		if (expect === 'text') return text;
		if (!text) return null;
		try {
			return JSON.parse(text);
		} catch {
			throw new WidgetError(`${describeUrl(url)} did not return JSON`);
		}
	} finally {
		clearTimeout(timer);
	}
}

export function joinUrl(base, path) {
	return `${String(base || '').replace(/\/+$/, '')}/${String(path || '').replace(/^\/+/, '')}`;
}

export function withQuery(url, params = {}) {
	const u = new URL(url);
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && value !== null && value !== '') u.searchParams.set(key, String(value));
	}
	return u.toString();
}


