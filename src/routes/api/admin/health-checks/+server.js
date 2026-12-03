import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getHealthChecks } from '$lib/server/health/checks.js';

// GET /api/admin/health-checks → { checks: { [app id]: { state, latency?, detail?, checkedAt? } } }
// Admin-only. The response deliberately never contains the configured target,
// so internal IPs and hostnames stay on the server.
function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export function GET(event) {
	const { response } = gate(event);
	if (response) return response;
	return json({ checks: getHealthChecks() }, { headers: { 'cache-control': 'no-store' } });
}
