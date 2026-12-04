// Per-app card presentation fields from config.yml: icon_style,
// accent_color and card_size. Kept free of server imports so the Config
// editor, the loader and the dashboard all use the same rules.

import { CONFIG_CARD_SIZE_CHOICES, normalizeCardSize } from './cardSizes.js';

export const ICON_STYLES = ['boxed', 'bare'];

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_NAME = /^[a-z]{3,24}$/i;
const CSS_VAR = /^var\(--[a-z0-9-]{1,64}\)$/i;

/** "bare" or the default "boxed"; anything else becomes boxed. */
export function normalizeIconStyle(value) {
	return String(value ?? '').trim().toLowerCase() === 'bare' ? 'bare' : 'boxed';
}

/**
 * A safe CSS colour for an app accent: #rgb/#rgba/#rrggbb/#rrggbbaa, a plain
 * colour name such as purple, or var(--token). Returns null for anything else
 * so a stray semicolon can never reach a style attribute.
 */
export function normalizeAccentColor(value) {
	const raw = String(value ?? '').trim();
	if (!raw) return null;
	if (HEX.test(raw)) return raw;
	if (COLOR_NAME.test(raw)) return raw.toLowerCase();
	if (CSS_VAR.test(raw)) return raw;
	return null;
}

/** Config validation for one app, with messages that name the app. */
export function presentationAppsError(apps = []) {
	for (const app of apps || []) {
		if (!app || typeof app !== 'object') continue;
		const label = app.id ? `apps.${app.id}` : 'apps item';
		if (app.icon_style !== undefined && !ICON_STYLES.includes(app.icon_style)) {
			return `${label}: icon_style must be boxed or bare`;
		}
		if (app.accent_color !== undefined && !normalizeAccentColor(app.accent_color)) {
			return `${label}: accent_color must be a hex colour, colour name, or var(--token)`;
		}
		if (app.card_size !== undefined) {
			const size = String(app.card_size).trim().toLowerCase();
			const valid =
				size === 'default' ||
				CONFIG_CARD_SIZE_CHOICES.some((choice) => choice.id === size) ||
				normalizeCardSize(size) !== null;
			if (!valid) {
				return `${label}: card_size must be default, small, module, medium, or wide`;
			}
		}
	}
	return null;
}
