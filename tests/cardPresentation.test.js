// Unit tests for the composable card layout/presentation helpers.
// Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	CARD_SIZE_CHOICES,
	CONFIG_CARD_SIZE_CHOICES,
	configCardSize,
	DEFAULT_CARD_SIZE,
	effectiveCardSize,
	normalizeCardSize
} from '../src/lib/cardSizes.js';
import {
	ICON_STYLES,
	normalizeAccentColor,
	normalizeIconStyle,
	presentationAppsError
} from '../src/lib/cardPresentation.js';
import {
	categoryLayoutsError,
	normalizeCategoryLayouts
} from '../src/lib/categoryLayouts.js';

test('card sizes keep the legacy names and add the compact module', () => {
	assert.equal(DEFAULT_CARD_SIZE, 'medium');
	assert.deepEqual(
		CARD_SIZE_CHOICES.map((choice) => choice.label),
		['Default', 'Small', 'Compact Module', 'Medium', 'Wide']
	);
	assert.deepEqual(
		CONFIG_CARD_SIZE_CHOICES.map((choice) => choice.id),
		['default', 'small', 'module', 'medium', 'wide']
	);
	assert.equal(normalizeCardSize('small'), 'compact');
	assert.equal(normalizeCardSize('compact'), 'compact');
	assert.equal(normalizeCardSize('module'), 'module');
	assert.equal(normalizeCardSize('default'), null);
	assert.equal(normalizeCardSize('nonsense'), null);
	assert.equal(configCardSize('compact'), 'small');
	assert.equal(configCardSize('module'), 'module');
	assert.equal(configCardSize('nonsense'), 'default');
});

test('card size precedence is item, category, global, default', () => {
	assert.equal(effectiveCardSize('wide', 'compact', 'module'), 'wide');
	assert.equal(effectiveCardSize('', 'compact', 'module'), 'module');
	assert.equal(effectiveCardSize('', 'compact', ''), 'compact');
	assert.equal(effectiveCardSize('', '', ''), DEFAULT_CARD_SIZE);
});

test('icon style is bare only when explicitly set', () => {
	assert.deepEqual(ICON_STYLES, ['boxed', 'bare']);
	assert.equal(normalizeIconStyle('bare'), 'bare');
	assert.equal(normalizeIconStyle(' BARE '), 'bare');
	assert.equal(normalizeIconStyle('boxed'), 'boxed');
	assert.equal(normalizeIconStyle(undefined), 'boxed');
	assert.equal(normalizeIconStyle('rounded'), 'boxed');
});

test('accent colours accept hex, names and theme tokens but not CSS injections', () => {
	assert.equal(normalizeAccentColor('#a855f7'), '#a855f7');
	assert.equal(normalizeAccentColor('#0ff'), '#0ff');
	assert.equal(normalizeAccentColor('purple'), 'purple');
	assert.equal(normalizeAccentColor('var(--accent)'), 'var(--accent)');
	assert.equal(normalizeAccentColor('red; background: url(x)'), null);
	assert.equal(normalizeAccentColor('var(--x); color: red'), null);
	assert.equal(normalizeAccentColor(''), null);
});

test('presentation validation names the app and field', () => {
	assert.equal(presentationAppsError([{ id: 'a', icon_style: 'bare', accent_color: '#fff', card_size: 'small' }]), null);
	assert.match(presentationAppsError([{ id: 'a', icon_style: 'rounded' }]), /apps\.a: icon_style/);
	assert.match(presentationAppsError([{ id: 'a', accent_color: 'nope;' }]), /apps\.a: accent_color/);
	assert.match(presentationAppsError([{ id: 'a', card_size: 'huge' }]), /apps\.a: card_size/);
	// The legacy compact spelling is still accepted by the loader.
	assert.equal(presentationAppsError([{ id: 'a', card_size: 'compact' }]), null);
});

test('category layouts validate and normalize to internal sizes', () => {
	assert.equal(categoryLayoutsError(undefined), null);
	assert.equal(categoryLayoutsError({ media: 'small', work: 'module', home: 'default' }), null);
	assert.match(categoryLayoutsError([]), /category_layouts must be a mapping/);
	assert.match(categoryLayoutsError({ media: 'huge' }), /category_layouts\."media"/);
	assert.match(categoryLayoutsError({ '': 'wide' }), /non-empty/);
	assert.deepEqual(normalizeCategoryLayouts({ media: 'small', work: 'module', home: 'default', bad: 'huge' }), {
		media: 'compact',
		work: 'module'
	});
});
