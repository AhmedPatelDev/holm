// Shared card-size vocabulary. "compact" is the internal name for the
// user-facing Small card; "module" is the vertical tile introduced for
// per-category layouts. Config files may also say "small", which normalizes
// to "compact" before it reaches the dashboard.

export const CARD_SIZES = ['compact', 'module', 'medium', 'wide'];
export const DEFAULT_CARD_SIZE = 'medium';

// Per-category dropdown choices. An empty id means "follow the config default
// for this category, then the global card size".
export const CARD_SIZE_CHOICES = [
	{ id: '', label: 'Default' },
	{ id: 'compact', label: 'Small' },
	{ id: 'module', label: 'Compact Module' },
	{ id: 'medium', label: 'Medium' },
	{ id: 'wide', label: 'Wide' }
];

// Per-item config.yml choices. "default" is stored as the absence of a value.
export const CONFIG_CARD_SIZE_CHOICES = [
	{ id: 'default', label: 'Default' },
	{ id: 'small', label: 'Small' },
	{ id: 'module', label: 'Compact Module' },
	{ id: 'medium', label: 'Medium' },
	{ id: 'wide', label: 'Wide' }
];

/** Internal card size for a config/prefs value, or null when unset/invalid. */
export function normalizeCardSize(value) {
	const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
	if (!raw || raw === 'default') return null;
	if (raw === 'small') return 'compact';
	return CARD_SIZES.includes(raw) ? raw : null;
}

/** The config.yml spelling for a card size, or "default". */
export function configCardSize(value) {
	const size = normalizeCardSize(value);
	if (size === 'compact') return 'small';
	return size || 'default';
}

/**
 * The item override, then the category layout, then the global setting.
 * The optional third argument keeps the old two-argument call working.
 */
export function effectiveCardSize(itemSize, globalSize, categorySize = null) {
	return (
		normalizeCardSize(itemSize) ||
		normalizeCardSize(categorySize) ||
		normalizeCardSize(globalSize) ||
		DEFAULT_CARD_SIZE
	);
}
