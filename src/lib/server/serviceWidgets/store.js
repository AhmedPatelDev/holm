import { randomUUID } from 'node:crypto';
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
	serviceWidgetIcon,
	validateWidgetConfig
} from './registry.js';

const aadFor = (id) => `service-widget:${id}`;

export function normalizeServiceWidgetLabel(value, definition) {
	const label = String(value || '').trim().slice(0, 80);
	return label || definition?.name || 'Service widget';
}

export function newServiceWidgetId(type) {
	return `${String(type || 'widget').replace(/[^a-z0-9-]/gi, '-')}-${randomUUID()}`;
}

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
	const config = decryptBlob(aadFor(row.id), row.config_blob);
	if (!config) return null;
	return {
		id: row.id,
		label: normalizeServiceWidgetLabel(row.label, definition),
		type: row.widget_type,
		icon: serviceWidgetIcon(row.widget_type),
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

export async function getServiceWidgetConfig(id) {
	const row = await getServiceWidgetRow(id);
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

export async function saveServiceWidget(id, type, label, config, fields, enabled) {
	const definition = getServiceWidgetDefinition(type);
	if (!definition) throw new Error('Unknown service widget type');
	const existing = await getServiceWidgetConfig(id);
	const merged = mergeWidgetSecrets(definition, config, existing?.config);
	const clean = validateWidgetConfig(definition, merged);
	const visible = normalizeVisibleFields(definition, fields);
	const nextLabel = String(label || '').trim().slice(0, 80);
	const nextEnabled = typeof enabled === 'boolean' ? enabled : existing?.enabled !== false;
	await upsertServiceWidgetRow(
		id,
		type,
		nextLabel,
		encryptBlob(aadFor(id), clean),
		JSON.stringify(visible),
		nextEnabled ? 1 : 0
	);
	return {
		id,
		label: normalizeServiceWidgetLabel(nextLabel, definition),
		type,
		icon: serviceWidgetIcon(type),
		fields: visible,
		enabled: nextEnabled
	};
}

export async function createServiceWidget({ type, label, config, fields, enabled }) {
	const definition = getServiceWidgetDefinition(type);
	if (!definition) throw new Error('Unknown service widget type');
	return saveServiceWidget(newServiceWidgetId(type), type, label, config, fields, enabled);
}

export async function setServiceWidgetEnabled(id, enabled) {
	return setServiceWidgetEnabledRow(id, enabled);
}

export async function removeServiceWidget(id) {
	return deleteServiceWidgetRow(id);
}

export { REDACTED };
