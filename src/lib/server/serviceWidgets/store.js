import {
	deleteServiceWidgetRow,
	getServiceWidgetRow,
	isDatabaseEnabled,
	listServiceWidgetRows,
	setServiceWidgetEnabledRow,
	upsertServiceWidgetRow
} from '../db.js';
import { decryptBlob, encryptBlob } from '../secrets.js';
import {
	REDACTED,
	getServiceWidgetDefinition,
	mergeWidgetSecrets,
	normalizeVisibleFields,
	redactWidgetConfig,
	validateWidgetConfig
} from './registry.js';

const aadFor = (appId) => `service-widget:${appId}`;

function parseFields(value) {
	try {
		const parsed = JSON.parse(value || '[]');
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

function decodeRow(row) {
	if (!row) return null;
	const definition = getServiceWidgetDefinition(row.widget_type);
	if (!definition) return null;
	const config = decryptBlob(aadFor(row.app_id), row.config_blob);
	if (!config) return null;
	return {
		appId: row.app_id,
		type: row.widget_type,
		config,
		fields: parseFields(row.fields_json),
		enabled: Number(row.enabled) !== 0,
		updatedAt: row.updated_at
	};
}

export async function databaseReady() {
	return isDatabaseEnabled();
}

/** Full configs for the server-side metric fetcher. Never send to a client. */
export async function listServiceWidgetConfigs() {
	const rows = await listServiceWidgetRows();
	return rows.map(decodeRow).filter(Boolean);
}

export async function getServiceWidgetConfig(appId) {
	const row = await getServiceWidgetRow(appId);
	return decodeRow(row);
}

/** Admin-facing rows with secret values replaced by a sentinel. */
export async function listServiceWidgetsForAdmin() {
	const rows = await listServiceWidgetConfigs();
	return rows.map((widget) => {
		const definition = getServiceWidgetDefinition(widget.type);
		return {
			...widget,
			config: definition ? redactWidgetConfig(definition, widget.config) : {}
		};
	});
}

export async function saveServiceWidget(appId, type, config, fields, enabled) {
	const definition = getServiceWidgetDefinition(type);
	if (!definition) throw new Error('Unknown service widget type');
	const existing = await getServiceWidgetConfig(appId);
	const merged = mergeWidgetSecrets(definition, config, existing?.config);
	const clean = validateWidgetConfig(definition, merged);
	const visible = normalizeVisibleFields(definition, fields);
	const nextEnabled = typeof enabled === 'boolean' ? enabled : existing?.enabled !== false;
	await upsertServiceWidgetRow(
		appId,
		type,
		encryptBlob(aadFor(appId), clean),
		JSON.stringify(visible),
		nextEnabled ? 1 : 0
	);
	return { appId, type, fields: visible, enabled: nextEnabled };
}

export async function setServiceWidgetEnabled(appId, enabled) {
	return setServiceWidgetEnabledRow(appId, enabled);
}

export async function removeServiceWidget(appId) {
	return deleteServiceWidgetRow(appId);
}

export { REDACTED };
