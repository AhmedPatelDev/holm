import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getCaddySettings, isDatabaseEnabled } from '$lib/server/db.js';
import { DEFAULT_CADDY_ADMIN_URL } from '$lib/caddy.js';
import { caddyTestConnection } from '$lib/server/caddy/client.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export async function POST(event) {
	const { response } = gate(event);
	if (response) return response;

	let body = {};
	try {
		body = (await event.request.json()) || {};
	} catch {
		body = {};
	}

	let adminUrl = typeof body?.adminUrl === 'string' && body.adminUrl.trim() ? body.adminUrl.trim() : '';
	if (!adminUrl) {
		const saved = (await isDatabaseEnabled()) ? await getCaddySettings() : null;
		adminUrl = saved?.adminUrl || DEFAULT_CADDY_ADMIN_URL;
	}

	try {
		const result = await caddyTestConnection(adminUrl);
		return json(result, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return json(
			{
				ok: false,
				error: err?.message || 'Could not reach Caddy Admin API.',
				errors: err?.errors || []
			},
			{ status: err?.status || 502, headers: { 'cache-control': 'no-store' } }
		);
	}
}
