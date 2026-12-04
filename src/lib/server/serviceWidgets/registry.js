import definitions from './definitions.js';
import { WidgetError, normalizeBaseUrl, parseExtraHeaders } from './http.js';

const byId = new Map(Object.entries(definitions));

export const REDACTED = '••••••••';

export function getServiceWidgetDefinition(id) {
	return byId.get(String(id || '')) || null;
}

/** Client-safe metadata: no fetch functions, no runtime state. */
export function listServiceWidgetTypes() {
	return Object.values(definitions).map((definition) => ({
		id: definition.id,
		name: definition.name,
		description: definition.description,
		fields: definition.fields.map((field) => ({ ...field })),
		metrics: definition.metrics.map((metric) => ({ ...metric })),
		defaultFields: [...(definition.defaultFields || [])]
	}));
}

export function normalizeVisibleFields(definition, fields) {
	const allowed = new Set(definition.metrics.map((metric) => metric.key));
	const requested = Array.isArray(fields) ? fields.filter((key) => allowed.has(key)) : [];
	if (!requested.length) return [...(definition.defaultFields || definition.metrics.map((metric) => metric.key))];
	return [...new Set(requested)];
}

export function validateWidgetConfig(definition, input) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		throw new WidgetError('Widget configuration must be an object');
	}
	const clean = {};
	for (const field of definition.fields) {
		let value = input[field.key];
		if (field.type === 'boolean') {
			clean[field.key] = value === true || value === 'true' || value === 'on' || value === 1;
			continue;
		}
		if (value == null) value = '';
		value = String(value);
		if (field.type === 'select') {
			const allowed = new Set((field.options || []).map((option) => option.value));
			if (!allowed.has(value)) value = field.default ?? [...allowed][0] ?? '';
		}
		if (field.type === 'url' && value.trim()) value = normalizeBaseUrl(value);
		if (field.type === 'textarea' && field.key === 'headers' && value.trim()) {
			parseExtraHeaders(value);
		}
		if (field.required && !value.trim()) {
			throw new WidgetError(`${field.label || field.key} is required`);
		}
		clean[field.key] = value;
	}
	return clean;
}

export function redactWidgetConfig(definition, config) {
	const result = { ...(config || {}) };
	for (const field of definition.fields) {
		if (field.secret && result[field.key]) result[field.key] = REDACTED;
	}
	return result;
}

export function mergeWidgetSecrets(definition, incoming, existing) {
	const result = { ...(incoming || {}) };
	for (const field of definition.fields) {
		if (field.secret && result[field.key] === REDACTED) {
			result[field.key] = existing?.[field.key] ?? '';
		}
	}
	return result;
}

export function metricsFromResult(definition, visibleFields, result) {
	const values = result?.values || {};
	const labels = result?.labels || {};
	const visible = normalizeVisibleFields(definition, visibleFields);
	const metrics = [];
	for (const metric of definition.metrics) {
		if (!visible.includes(metric.key)) continue;
		const value = values[metric.key];
		if (value === undefined || value === null || value === '') continue;
		metrics.push({
			key: metric.key,
			label: labels[metric.key] || metric.label,
			value: String(value)
		});
	}
	return metrics;
}

export function safeErrorMessage(error) {
	if (error instanceof WidgetError) return error.message;
	return 'Widget request failed';
}

export async function testServiceWidget(definition, config, fetchImpl) {
	if (typeof definition.test === 'function') {
		return definition.test({ config, fetch: fetchImpl });
	}
	const result = await definition.fetch({ config, fetch: fetchImpl });
	const metrics = metricsFromResult(definition, definition.defaultFields, result);
	return {
		message: metrics.length
			? `Connected. Found ${metrics.length} metric${metrics.length === 1 ? '' : 's'}.`
			: 'Connected.'
	};
}
