import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getSessionUser } from '$lib/server/session.js';
import { getSystemStats } from '$lib/server/systemStats.js';

// GET /api/admin/system-stats → CPU, RAM and NVIDIA GPU telemetry.
// Admin-only: this describes the host Holm runs on, not the visitor.
function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export async function GET(event) {
	const { response } = gate(event);
	if (response) return response;
	try {
		return json(await getSystemStats(), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return json({ error: `Could not read system stats: ${err.message}` }, { status: 500 });
	}
}
