import { getServiceWidgetDefinition, metricsFromResult, safeErrorMessage } from './registry.js';

const SUCCESS_TTL_MS = 30_000;
const ERROR_TTL_MS = 15_000;
const cache = new Map();

export function invalidateServiceWidget(appId) {
	if (appId) cache.delete(appId);
	else cache.clear();
}

export async function metricsForWidget(widget, fetchImpl) {
	const definition = getServiceWidgetDefinition(widget.type);
	if (!definition) return { metrics: [], error: 'Unknown widget type' };
	const cached = cache.get(widget.appId);
	if (cached && cached.updatedAt === widget.updatedAt && cached.expires > Date.now()) {
		return { metrics: cached.metrics, error: cached.error };
	}
	try {
		const result = await definition.fetch({ config: widget.config, fetch: fetchImpl });
		const metrics = metricsFromResult(definition, widget.fields, result);
		cache.set(widget.appId, {
			updatedAt: widget.updatedAt,
			expires: Date.now() + SUCCESS_TTL_MS,
			metrics,
			error: null
		});
		return { metrics, error: null };
	} catch (error) {
		const message = safeErrorMessage(error);
		if (!(error?.message || '').startsWith('Widget request failed')) {
			console.warn(`[holm] service widget ${widget.appId}: ${message}`);
		}
		cache.set(widget.appId, {
			updatedAt: widget.updatedAt,
			expires: Date.now() + ERROR_TTL_MS,
			metrics: [],
			error: message
		});
		return { metrics: [], error: message };
	}
}
