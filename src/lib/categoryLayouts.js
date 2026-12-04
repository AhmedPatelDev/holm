// Optional config.yml default card layout per Portal category. A person's
// choice in Configure → Appearance overrides these; both override the global
// card size.

import { normalizeCardSize } from './cardSizes.js';

const isMapping = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

export function categoryLayoutsError(layouts) {
	if (layouts === undefined) return null;
	if (!isMapping(layouts)) {
		return 'category_layouts must be a mapping of category names to layout sizes';
	}
	for (const [name, value] of Object.entries(layouts)) {
		if (!String(name).trim()) {
			return 'category_layouts keys must be non-empty category names';
		}
		const size = String(value ?? '').trim().toLowerCase();
		if (size !== 'default' && !normalizeCardSize(size)) {
			return `category_layouts."${name}" must be default, small, module, medium, or wide`;
		}
	}
	return null;
}

/** Internal card size per category, dropping defaults and invalid values. */
export function normalizeCategoryLayouts(layouts) {
	const out = {};
	if (!isMapping(layouts)) return out;
	for (const [name, value] of Object.entries(layouts)) {
		const key = String(name).trim();
		const size = normalizeCardSize(value);
		if (key && size) out[key] = size;
	}
	return out;
}
