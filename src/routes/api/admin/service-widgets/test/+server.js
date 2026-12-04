import { json } from '@sveltejs/kit';
import { isAdmin } from '$lib/server/appAccess.js';
import { getAppsConfig } from '$lib/server/config.js';
import { getSessionUser } from '$lib/server/session.js';
import {
	getServiceWidgetDefinition,
	mergeWidgetSecrets,
	safeErrorMessage,
	testServiceWidget,
	validateWidgetConfig
} from '$lib/server/serviceWidgets/registry.js';
import { databaseReady, getServiceWidgetConfig } from '$lib/server/serviceWidgets/store.js';

function gate({ cookies, url }) {
	const user = getSessionUser(cookies, url);
	if (!user) return { response: json({ error: 'Unauthorized' }, { status: 401 }) };
	if (!isAdmin(user)) return { response: json({ error: 'Forbidden' }, { status: 403 }) };
	return { user };
}

export async function POST(event) {
	const { response } = gate(event);
	if (response) return response;
	if (!(await databaseReady())) {
		return json({ error: 'Service widgets need database.enabled: true' }, { status: 503 });
	}

	let body;
	try {
		body = await event.request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const appId = String(body?.appId || '');
	const type = String(body?.type || '');
	const app = getAppsConfig().find((entry) => entry.id === appId);
	if (!app) return json({ error: 'Unknown app' }, { status: 404 });
	const definition = getServiceWidgetDefinition(type);
	if (!definition) return json({ error: 'Unknown service widget type' }, { status: 400 });

	try {
		const existing = body?.config ? await getServiceWidgetConfig(appId) : null;
		const config = mergeWidgetSecrets(definition, body.config || {}, existing?.config);
		const clean = validateWidgetConfig(definition, config);
		const result = await testServiceWidget(definition, clean, event.fetch);
		return json({ ok: true, message: result?.message || 'Connection succeeded.' });
	} catch (error) {
		return json({ ok: false, error: safeErrorMessage(error) }, { status: 400 });
	}
}
