import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getCaddySettings, isDatabaseEnabled } from '$lib/server/db.js';
import { DEFAULT_CADDYFILE_PATH } from '$lib/caddy.js';
import { importExistingCaddyfile } from '$lib/server/caddy/service.js';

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

	let caddyfilePath =
		typeof body?.caddyfilePath === 'string' && body.caddyfilePath.trim()
			? body.caddyfilePath.trim()
			: '';
	if (!caddyfilePath) {
		const saved = (await isDatabaseEnabled()) ? await getCaddySettings() : null;
		caddyfilePath = saved?.caddyfilePath || DEFAULT_CADDYFILE_PATH;
	}

	const result = importExistingCaddyfile(caddyfilePath);
	if (!result.ok) {
		return json({ ok: false, error: result.error }, { status: result.status || 404 });
	}
	return json(result, { headers: { 'cache-control': 'no-store' } });
}
