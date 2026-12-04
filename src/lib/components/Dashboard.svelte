<script>
	import { onMount, untrack, getContext, setContext } from 'svelte';
	import { browser } from '$app/environment';
	import { prefs } from '$lib/stores/prefs.js';
	import { serviceWidgets } from '$lib/stores/serviceWidgets.js';
	import { buildAppsFromConfig, resolveIcon } from '$lib/apps.js';
	import { getBrandBgStyle } from '$lib/iconHelpers.js';
	import Header from '$lib/components/Header.svelte';
	import SearchBar from '$lib/components/SearchBar.svelte';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import TileContextMenu from '$lib/components/TileContextMenu.svelte';
	import SetupGuideModal from '$lib/components/SetupGuideModal.svelte';
	import BookmarkEditor from '$lib/components/BookmarkEditor.svelte';
	import DashboardGrid from '$lib/dashboard/widgets/DashboardGrid.svelte';
	import ServiceWidgetTile from '$lib/dashboard/widgets/ServiceWidgetTile.svelte';
	import {
		DASHBOARD_WIDGETS,
		enabledDashboardWidgets,
		moveDashboardWidget,
		moveDashboardWidgetBefore,
		setDashboardWidgetSpan
	} from '$lib/dashboard/widgets/registry.js';
	import { SERVICE_WIDGET_ID_PREFIX } from '$lib/dashboard/widgets/layout.js';
	import { createTelemetryHistory } from '$lib/telemetryHistory.js';
	import { recordOpen } from '$lib/launcher/frecency.js';
	import { healthLine, healthLabel } from '$lib/health.js';
	import {
		CARD_SIZES,
		DEFAULT_CARD_SIZE,
		GENERAL,
		bookmarkIcon,
		bookmarkToApp,
		effectiveCardSize,
		groupBookmarks,
		groupPortalApps,
		portalCategory,
		reorderVisibleCategories,
		urlHost
	} from '$lib/bookmarks.js';

	let {
		guideApp = $bindable(null),
		editMode = $bindable(false),
		searchEnabled = false,
		customizationEnabled = false,
		onSettingsOpen = () => {},
		initialBookmarks = [],
		initialCategories = [],
		serverPrefs = {},
		lat = null,
		lon = null,
		placeName = '',
		locationSource = null,
		showWeather = false
	} = $props();

	const siteConfig = getContext('config');

	// The prefs store is empty during SSR, so use the prefs the server rendered
	// with. Otherwise the first client render regroups cards and can bind an
	// existing icon slot to the wrong app during hydration.
	const viewPrefs = $derived(browser ? $prefs : serverPrefs || {});

	// ── Apps ────────────────────────────────────────────────────────────────
	// Portal and Services are two views of the same authorized catalog: apps
	// with `service: true` go to the admin-only Services subtab; everything
	// else stays on Apps.
	const adminEnabled = $derived(siteConfig?.admin?.enabled === true);
	const builtApps = $derived(buildAppsFromConfig(siteConfig?.apps));
	const setupGuides = $derived(builtApps.setupGuides);
	const clickActions = $derived(Object.fromEntries(builtApps.apps.map((a) => [a.id, a.onClick])));

	// Group once, then split each category into the two tabs so they share the
	// same category order and per-app overrides.
	const appGroups = $derived(
		groupPortalApps(builtApps.apps, {
			order: viewPrefs.portalCategoryOrder || [],
			overrides: viewPrefs.portalAppCategories || {}
		})
	);
	const portalGroups = $derived(
		appGroups
			.map((group) => ({ ...group, items: group.items.filter((app) => !app.service) }))
			.filter((group) => group.items.length)
	);
	const serviceGroups = $derived(
		appGroups
			.map((group) => ({ ...group, items: group.items.filter((app) => app.service) }))
			.filter((group) => group.items.length)
	);

	// ── Tabs ────────────────────────────────────────────────────────────────
	// Bookmarks and Portal are the top-level views for everyone. Admins also get
	// Dashboard, which holds host telemetry. Apps and Services are admin-only
	// subtabs of Portal. Services used to be a top-level tab, so old saved
	// choices migrate into the matching Portal subtab.
	const availableTabs = $derived(
		adminEnabled ? ['bookmarks', 'portal', 'dashboard'] : ['bookmarks', 'portal']
	);
	const landingTab = $derived.by(() => {
		const pref =
			$prefs.defaultLandingTab === 'services'
				? 'portal'
				: $prefs.defaultLandingTab === 'dashboard' && !adminEnabled
					? 'portal'
					: $prefs.defaultLandingTab;
		return availableTabs.includes(pref) ? pref : null;
	});
	let activeTab = $state('portal');
	let portalView = $state('apps');
	// Widget arranging is its own Dashboard mode. The portal/bookmark Edit mode
	// still closes when Dashboard is selected, keeping the two surfaces clear.
	let dashboardEdit = $state(false);

	function selectTab(tab) {
		if (!availableTabs.includes(tab)) return;
		if (tab === 'dashboard' && editMode) exitEditMode();
		if (tab !== 'dashboard' && dashboardEdit) dashboardEdit = false;
		activeTab = tab;
		prefs.update((p) => ({ ...p, dashboardTab: tab }));
	}

	function selectPortalView(view) {
		if (view === 'services' && !adminEnabled) return;
		portalView = view === 'services' ? 'services' : 'apps';
	}

	function arrangeDashboardWidget(id, direction) {
		prefs.update((p) => ({
			...p,
			dashboardWidgets: moveDashboardWidget(
				p.dashboardWidgets,
				id,
				direction,
				dashboardWidgetDefinitions
			)
		}));
	}

	function reorderDashboardWidget(fromId, toId) {
		prefs.update((p) => ({
			...p,
			dashboardWidgets: moveDashboardWidgetBefore(
				p.dashboardWidgets,
				fromId,
				toId,
				dashboardWidgetDefinitions
			)
		}));
	}

	function resizeDashboardWidget(id, span) {
		prefs.update((p) => ({
			...p,
			dashboardWidgets: setDashboardWidgetSpan(
				p.dashboardWidgets,
				id,
				span,
				dashboardWidgetDefinitions
			)
		}));
	}

	// Migrate a saved top-level Services tab into Portal → Services once. The
	// old key is rewritten so later preference updates cannot re-open it.
	$effect(() => {
		if ($prefs.dashboardTab !== 'services') return;
		const nextView = adminEnabled ? 'services' : 'apps';
		if (untrack(() => portalView) !== nextView) portalView = nextView;
		prefs.update((p) => (p.dashboardTab === 'services' ? { ...p, dashboardTab: 'portal' } : p));
	});

	// A saved Dashboard tab belongs to an admin. If the session is no longer an
	// admin, fall back to Portal and rewrite the stale preference.
	$effect(() => {
		if (adminEnabled || $prefs.dashboardTab !== 'dashboard') return;
		if (untrack(() => activeTab) !== 'portal') activeTab = 'portal';
		prefs.update((p) => (p.dashboardTab === 'dashboard' ? { ...p, dashboardTab: 'portal' } : p));
	});

	$effect(() => {
		if (!adminEnabled && untrack(() => portalView) !== 'apps') portalView = 'apps';
	});

	// Server prefs arrive after hydration; follow them unless the user has
	// already clicked (in which case the click wrote the same value back).
	// Clicking stays free while a landing tab is pinned, because that effect
	// only re-runs when the pref itself changes.
	$effect(() => {
		const fixed = landingTab;
		if (!fixed) return;
		if (untrack(() => activeTab) !== fixed) activeTab = fixed;
	});
	$effect(() => {
		if (landingTab) return;
		const saved = $prefs.dashboardTab;
		if (availableTabs.includes(saved) && untrack(() => activeTab) !== saved) activeTab = saved;
	});

	const cardSize = $derived(CARD_SIZES.includes($prefs.cardSize) ? $prefs.cardSize : DEFAULT_CARD_SIZE);
	const containerWidth = $derived(
		['standard', 'wide', 'full'].includes($prefs.containerWidth) ? $prefs.containerWidth : 'wide'
	);
	const iconStyle = $derived($prefs.iconStyle || 'colored');
	const openInNewTab = $derived($prefs.openInNewTab ?? false);
	const serviceWidgetDefinitions = $derived.by(() => {
		if (!adminEnabled) return [];
		return Object.entries($serviceWidgets.widgets || {}).map(([widgetId, widget]) => {
			const label = widget.label || 'Service widget';
			return {
				id: `${SERVICE_WIDGET_ID_PREFIX}${widgetId}`,
				title: label,
				description: 'Live service metrics',
				defaultSpan: 4,
				defaultEnabled: true,
				component: ServiceWidgetTile,
				variant: 'card',
				defaultConfig: {
					widgetId,
					label,
					icon: resolveIcon(widget.icon),
					iconStyle: 'colored'
				},
				icon: widget.icon
			};
		});
	});
	// Service widgets join the same ordered layout as registry widgets, so the
	// Dashboard can drag, reorder and resize them and persist the result.
	const dashboardWidgetDefinitions = $derived([
		...DASHBOARD_WIDGETS,
		...serviceWidgetDefinitions
	]);
	const serviceWidgetsById = $derived(
		new Map(serviceWidgetDefinitions.map((definition) => [definition.id, definition]))
	);
	const activeDashboardWidgets = $derived(
		enabledDashboardWidgets($prefs.dashboardWidgets, dashboardWidgetDefinitions).map((widget) => {
			const definition = serviceWidgetsById.get(widget.id);
			if (!definition) return widget;
			// Labels and icons can change in Integrations. Always render the
			// current definition instead of an older config saved with the layout.
			return {
				...widget,
				title: definition.title,
				config: definition.defaultConfig
			};
		})
	);
	// The telemetry widget unmounts when Portal is selected. Keep its last
	// reading and rolling sparkline history above the widget mount so Dashboard
	// returns intact. The context is also available to future widget modules.
	const telemetry = $state({ stats: null, history: createTelemetryHistory() });
	setContext('dashboard-telemetry', telemetry);
	setContext('dashboard-service-health', {
		get apps() {
			return builtApps.apps;
		},
		get healthChecks() {
			return healthChecks;
		},
		get health() {
			return health;
		}
	});
	const inlineHealthLabels = $derived(adminEnabled && $prefs.inlineHealthLabels === true);
	const categoryCardSizes = $derived($prefs.categoryCardSizes || {});
	const categoryLayoutDefaults = $derived(siteConfig?.category_layouts || {});

	function categorySize(name) {
		const key = String(name || '');
		return categoryCardSizes[key] || categoryLayoutDefaults[key] || null;
	}
	function sizeOf(item, categoryName = '') {
		return effectiveCardSize(item?.size, cardSize, categorySize(categoryName));
	}
	function portalSizeOf(app, categoryName = '') {
		const userSize = ($prefs.portalCardSizes || {})[app.id];
		return effectiveCardSize(userSize || app.cardSize, cardSize, categorySize(categoryName));
	}

	// ── Bookmarks ───────────────────────────────────────────────────────────
	let bookmarks = $state(untrack(() => (Array.isArray(initialBookmarks) ? [...initialBookmarks] : [])));
	let categories = $state(untrack(() => (Array.isArray(initialCategories) ? [...initialCategories] : [])));
	let apiError = $state('');
	let editorOpen = $state(false);
	let editingBookmark = $state(null);
	let editorCategory = $state('');
	let categoryEdit = $state(null);
	let addingCategory = $state(false);
	let newCategoryName = $state('');
	let savingCategory = $state(false);

	const bookmarkGroups = $derived(groupBookmarks(bookmarks, categories));
	const visibleBookmarkGroups = $derived(
		bookmarkGroups.filter((group) => group.items.length || (editMode && group.name))
	);
	const bookmarkApps = $derived(bookmarks.map(bookmarkToApp));
	const searchApps = $derived([
		...builtApps.apps.filter((app) => adminEnabled || !app.service),
		...bookmarkApps
	]);

	async function api(path, options = {}) {
		const res = await fetch(path, {
			headers: { 'content-type': 'application/json', ...(options.headers || {}) },
			...options
		});
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
		return data;
	}

	async function loadBookmarks() {
		try {
			const data = await api('/api/bookmarks');
			bookmarks = data.bookmarks || [];
			categories = data.categories || [];
			apiError = '';
		} catch (err) {
			apiError = err.message || 'Could not load bookmarks';
		}
	}

	function ensureCategoryLocal(name) {
		if (!name) return;
		if (categories.some((c) => c.name === name)) return;
		categories = [...categories, { name, position: categories.length }];
	}

	function openAdd(category = '') {
		editingBookmark = null;
		editorCategory = category;
		editorOpen = true;
	}
	function openEdit(bookmark) {
		editingBookmark = bookmark;
		editorCategory = bookmark.category || '';
		editorOpen = true;
	}

	async function saveBookmark(value) {
		try {
			if (editingBookmark) {
				const data = await api(`/api/bookmarks/${editingBookmark.id}`, {
					method: 'PATCH',
					body: JSON.stringify(value)
				});
				bookmarks = bookmarks.map((b) => (b.id === editingBookmark.id ? data.bookmark : b));
			} else {
				const data = await api('/api/bookmarks', { method: 'POST', body: JSON.stringify(value) });
				bookmarks = [...bookmarks, data.bookmark];
			}
			ensureCategoryLocal(value.category);
			apiError = '';
			editorOpen = false;
		} catch (err) {
			apiError = err.message || 'Could not save bookmark';
			throw err;
		}
	}

	async function deleteBookmark(bookmark) {
		try {
			await api(`/api/bookmarks/${bookmark.id}`, { method: 'DELETE' });
			bookmarks = bookmarks.filter((b) => b.id !== bookmark.id);
			apiError = '';
			editorOpen = false;
		} catch (err) {
			apiError = err.message || 'Could not delete bookmark';
			throw err;
		}
	}

	// ── Reorder bookmarks ───────────────────────────────────────────────────
	let dragBookmarkId = $state(null);

	function beginBookmarkDrag(e, bookmark) {
		if (!editMode) return;
		dragBookmarkId = bookmark.id;
		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = 'move';
			try {
				e.dataTransfer.setData('text/plain', String(bookmark.id));
			} catch {}
		}
	}
	function endBookmarkDrag() {
		dragBookmarkId = null;
	}
	function bookmarkDragOver(e) {
		if (dragBookmarkId == null) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
	}

	async function persistOrder(next) {
		const previous = bookmarks;
		bookmarks = next;
		try {
			const data = await api('/api/bookmarks/reorder', {
				method: 'PUT',
				body: JSON.stringify({
					items: next.map((b) => ({ id: b.id, category: b.category || '' }))
				})
			});
			bookmarks = data.bookmarks || next;
			categories = (await api('/api/bookmarks/categories')).categories || categories;
			apiError = '';
		} catch (err) {
			bookmarks = previous;
			apiError = err.message || 'Could not save the new order';
		}
	}

	function moveBookmarkBefore(sourceId, targetId, category) {
		if (sourceId === targetId) return;
		const moving = bookmarks.find((b) => b.id === sourceId);
		if (!moving) return;
		const next = bookmarks.filter((b) => b.id !== sourceId);
		const moved = { ...moving, category: category || '' };
		let at = next.findIndex((b) => b.id === targetId);
		if (at < 0) at = next.length;
		next.splice(at, 0, moved);
		persistOrder(next);
	}

	function moveBookmarkToEnd(sourceId, category) {
		const moving = bookmarks.find((b) => b.id === sourceId);
		if (!moving) return;
		const next = bookmarks.filter((b) => b.id !== sourceId);
		next.push({ ...moving, category: category || '' });
		persistOrder(next);
	}

	function dropOnBookmark(e, target, category) {
		if (dragBookmarkId == null) return;
		e.preventDefault();
		e.stopPropagation();
		const id = dragBookmarkId;
		dragBookmarkId = null;
		moveBookmarkBefore(id, target.id, category);
	}

	function dropOnCategory(e, category) {
		if (dragBookmarkId == null) return;
		e.preventDefault();
		const id = dragBookmarkId;
		dragBookmarkId = null;
		moveBookmarkToEnd(id, category);
	}

	function moveWithinGroup(group, bookmark, delta) {
		const items = [...group.items];
		const i = items.findIndex((b) => b.id === bookmark.id);
		const j = i + delta;
		if (i < 0 || j < 0 || j >= items.length) return;
		[items[i], items[j]] = [items[j], items[i]];
		const next = bookmarkGroups.flatMap((g) => (g.key === group.key ? items : g.items));
		persistOrder(next);
	}

	// ── Bookmark categories ─────────────────────────────────────────────────
	function beginCategoryRename(group) {
		categoryEdit = { from: group.name, value: group.name };
	}

	async function saveCategoryRename() {
		if (!categoryEdit) return;
		const from = categoryEdit.from;
		const to = categoryEdit.value.trim();
		categoryEdit = null;
		if (!to || to === from) return;
		savingCategory = true;
		try {
			const data = await api('/api/bookmarks/categories', {
				method: 'PATCH',
				body: JSON.stringify({ from, to })
			});
			categories = data.categories || categories;
			bookmarks = bookmarks.map((b) => (b.category === from ? { ...b, category: to } : b));
			apiError = '';
		} catch (err) {
			apiError = err.message || 'Could not rename the category';
		} finally {
			savingCategory = false;
		}
	}

	async function removeCategory(group) {
		if (!group.name) return;
		if (!confirm(`Delete “${group.label}”? Its bookmarks move to Uncategorized.`)) return;
		try {
			const data = await api(`/api/bookmarks/categories?name=${encodeURIComponent(group.name)}`, {
				method: 'DELETE'
			});
			categories = data.categories || categories;
			await loadBookmarks();
		} catch (err) {
			apiError = err.message || 'Could not delete the category';
		}
	}

	async function addCategory() {
		const name = newCategoryName.trim();
		if (!name || savingCategory) return;
		savingCategory = true;
		try {
			const data = await api('/api/bookmarks/categories', {
				method: 'POST',
				body: JSON.stringify({ name })
			});
			categories = data.categories || categories;
			newCategoryName = '';
			addingCategory = false;
			apiError = '';
		} catch (err) {
			apiError = err.message || 'Could not add the category';
		} finally {
			savingCategory = false;
		}
	}

	async function moveCategory(name, delta) {
		const names = bookmarkGroups.filter((g) => g.name).map((g) => g.name);
		const i = names.indexOf(name);
		const j = i + delta;
		if (i < 0 || j < 0 || j >= names.length) return;
		[names[i], names[j]] = [names[j], names[i]];
		const previous = categories;
		// Optimistic: reorder the category rows the same way.
		const byName = new Map(categories.map((c) => [c.name, c]));
		categories = names.filter((n) => byName.has(n)).map((n, index) => ({ ...byName.get(n), position: index }));
		try {
			const data = await api('/api/bookmarks/categories', {
				method: 'PUT',
				body: JSON.stringify({ names })
			});
			categories = data.categories || categories;
			apiError = '';
		} catch (err) {
			categories = previous;
			apiError = err.message || 'Could not reorder categories';
		}
	}

	// ── Portal order and per-app overrides ──────────────────────────────────
	let dragPortalId = $state(null);

	function beginPortalDrag(e, app) {
		if (!editMode) return;
		dragPortalId = app.id;
		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = 'move';
			try {
				e.dataTransfer.setData('text/plain', app.id);
			} catch {}
		}
	}
	function endPortalDrag() {
		dragPortalId = null;
	}
	function portalDragOver(e) {
		if (dragPortalId == null) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
	}
	function dropPortalOnCategory(e, category) {
		if (dragPortalId == null) return;
		e.preventDefault();
		const id = dragPortalId;
		dragPortalId = null;
		const app = builtApps.apps.find((a) => a.id === id);
		if (!app) return;
		const fallback = portalCategory(app);
		const map = { ...($prefs.portalAppCategories || {}) };
		if (category === fallback) delete map[id];
		else map[id] = category;
		prefs.update((p) => ({ ...p, portalAppCategories: map }));
	}

	function movePortalCategory(name, delta, groups = portalGroups) {
		const names = reorderVisibleCategories(
			appGroups.map((g) => g.name),
			groups.map((g) => g.name),
			name,
			delta
		);
		if (!names) return;
		prefs.update((p) => ({ ...p, portalCategoryOrder: names }));
	}

	function cyclePortalSize(app) {
		const order = ['', 'compact', 'module', 'medium', 'wide'];
		const current = ($prefs.portalCardSizes || {})[app.id] || '';
		const next = order[(order.indexOf(current) + 1) % order.length];
		const map = { ...($prefs.portalCardSizes || {}) };
		if (next) map[app.id] = next;
		else delete map[app.id];
		prefs.update((p) => ({ ...p, portalCardSizes: map }));
	}

	function portalSizeLabel(app) {
		const own = ($prefs.portalCardSizes || {})[app.id];
		return { compact: 'S', module: 'C', medium: 'M', wide: 'W' }[own] || 'A';
	}

	// ── Portal links, menus and health ──────────────────────────────────────
	function recordAppOpen(appId) {
		recordOpen(`app:${appId}`);
	}

	let contextApp = $state(null);
	let contextAnchor = $state(null);

	function showContext(app, e) {
		e.preventDefault();
		e.stopPropagation();
		contextAnchor = e.currentTarget;
		contextApp = app;
	}

	function openGuide(app) {
		contextApp = null;
		guideApp = app;
	}

	function guideClickable(app) {
		return clickActions[app.id] === 'getting_started' && !!setupGuides[app.name];
	}
	function guideOnClick(app) {
		return guideClickable(app) && !($prefs.guidesDismissed || []).includes(app.id);
	}
	function dismissGuide(app, dismissed) {
		const rest = ($prefs.guidesDismissed || []).filter((id) => id !== app.id);
		prefs.update((p) => ({ ...p, guidesDismissed: dismissed ? [...rest, app.id] : rest }));
	}

	function onPortalClick(e, app) {
		if (editMode) {
			e.preventDefault();
			return;
		}
		if (!e.metaKey && !e.ctrlKey && guideOnClick(app)) {
			e.preventDefault();
			guideApp = app;
			return;
		}
		if (!e.metaKey && !e.ctrlKey && clickActions[app.id] === 'menu') {
			showContext(app, e);
			return;
		}
		recordAppOpen(app.id);
	}

	let health = $state({});
	let healthNow = $state(Date.now());
	async function loadHealth() {
		try {
			const res = await fetch('/api/health');
			if (res.ok) health = (await res.json()).apps || {};
		} catch {}
		healthNow = Date.now();
	}
	const showHealthDots = $derived(siteConfig?.health?.enabled && $prefs.healthDots !== false);
	const serviceHealthActive = $derived(
		adminEnabled && activeDashboardWidgets.some((widget) => widget.id === 'service-health')
	);
	const healthOn = $derived(siteConfig?.health?.enabled && (showHealthDots || serviceHealthActive));
	const portalHealth = $derived(showHealthDots ? health : {});
	$effect(() => {
		if (!healthOn) health = {};
		if (!browser || !builtApps.apps.length || !healthOn) return;
		loadHealth();
		const soon = setTimeout(loadHealth, 5000);
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') loadHealth();
		}, 30_000);
		const onVisible = () => document.visibilityState === 'visible' && loadHealth();
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearTimeout(soon);
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	// Admin-only health_check targets: the server polls them; this asks for
	// the last answer. Non-admins never receive `healthCheck` or this endpoint.
	let healthChecks = $state({});
	const healthChecksOn = $derived(adminEnabled && builtApps.apps.some((app) => app.healthCheck));

	async function loadHealthChecks() {
		try {
			const res = await fetch('/api/admin/health-checks', { headers: { accept: 'application/json' } });
			if (res.ok) healthChecks = (await res.json()).checks || {};
		} catch {
			/* keep the last answers */
		}
	}

	$effect(() => {
		if (!healthChecksOn) {
			healthChecks = {};
			return;
		}
		if (!browser) return;
		loadHealthChecks();
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') loadHealthChecks();
		}, 15_000);
		const onVisible = () => document.visibilityState === 'visible' && loadHealthChecks();
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	function pingState(app) {
		if (!app.healthCheck) return null;
		const status = healthChecks[app.id];
		if (!status || status.state === 'pending') return 'pending';
		return status.state === 'online' ? 'online' : 'offline';
	}

	function pingTitle(app) {
		const state = pingState(app);
		if (!state) return '';
		const status = healthChecks[app.id];
		if (state === 'pending') return status?.detail || 'Checking health…';
		if (status?.detail) return status.detail;
		if (state === 'online') {
			return Number.isFinite(status?.latency) ? `Online (${status.latency}ms)` : 'Online';
		}
		return 'Offline';
	}

	function pingInlineLabel(app) {
		const state = pingState(app);
		if (!state) return '';
		if (state === 'pending') return 'PENDING';
		if (state === 'online') {
			const latency = healthChecks[app.id]?.latency;
			return Number.isFinite(latency) ? `ONLINE ${Math.round(latency)}MS` : 'ONLINE';
		}
		return 'OFFLINE';
	}

	// ── Search ──────────────────────────────────────────────────────────────
	let searchInput = $state('');

	// Existing custom bookmarks lived in prefs; move them into SQLite once so
	// nobody loses the links they added before this layout.
	let migrationStarted = false;

	// Dashboard is the only surface that renders service widgets now. Poll
	// while it is open (and for admins only), then stop when another tab takes
	// over so the portal stays a static launch pad.
	$effect(() => {
		if (!browser || !adminEnabled || activeTab !== 'dashboard') return;
		const stop = serviceWidgets.startPolling();
		return () => stop?.();
	});

	onMount(() => {
		if (!browser || migrationStarted) return;
		migrationStarted = true;
		untrack(async () => {
			const p = $prefs;
			if (p.bookmarksMigrated) return;
			const legacy = Array.isArray(p.customApps) ? p.customApps : [];
			if (!legacy.length || bookmarks.length) return;
			let created = 0;
			for (const item of legacy) {
				if (!item?.name || !item?.url) continue;
				try {
					const data = await api('/api/bookmarks', {
						method: 'POST',
						body: JSON.stringify({
							title: item.name,
							url: item.url,
							category: '',
							iconUrl: /^https?:\/\//i.test(item.icon || '') ? item.icon : ''
						})
					});
					bookmarks = [...bookmarks, data.bookmark];
					created++;
				} catch {
					// Try again next visit; the prefs flag stays unset.
				}
			}
			if (created) prefs.update((next) => ({ ...next, bookmarksMigrated: true }));
		});
	});

	// If customization is turned off, leave edit mode rather than showing
	// controls that can't be used.
	$effect(() => {
		if (!customizationEnabled && editMode) editMode = false;
	});

	function exitEditMode() {
		editMode = false;
		categoryEdit = null;
		addingCategory = false;
		newCategoryName = '';
	}

	// Escape leaves edit mode, as does the Done button. Open dialogs, menus
	// and the search palette handle their own Escape first, so only act when
	// none of them is up.
	$effect(() => {
		if (!browser || !editMode) return;
		function onKey(e) {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			if (document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]')) return;
			exitEditMode();
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	// Dashboard widget arranging follows the tab and closes on Escape, but is
	// intentionally separate from the portal/bookmark edit mode.
	$effect(() => {
		if (activeTab !== 'dashboard' && dashboardEdit) dashboardEdit = false;
	});
	$effect(() => {
		if (!browser || !dashboardEdit) return;
		function onKey(e) {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			if (document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]')) return;
			dashboardEdit = false;
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	if (browser && $prefs && !$prefs.dashboardTab) {
		// First visit: Portal is the primary surface.
		prefs.update((p) => (p.dashboardTab ? p : { ...p, dashboardTab: 'portal' }));
	}
</script>

<div class="dashboard-header-wrap">
	<Header
		{lat}
		{lon}
		{placeName}
		{locationSource}
		{showWeather}
		showSearch={searchEnabled}
	>
		{#snippet search()}
			<SearchBar bind:query={searchInput} apps={searchApps} {onSettingsOpen} />
		{/snippet}
	</Header>
</div>

<div class="dash-toolbar">
	<div class="tab-nav" role="tablist" aria-label="Dashboard sections">
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === 'bookmarks'}
			class="tab-link"
			class:is-active={activeTab === 'bookmarks'}
			onclick={() => selectTab('bookmarks')}
		>Bookmarks</button>
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === 'portal'}
			class="tab-link"
			class:is-active={activeTab === 'portal'}
			onclick={() => selectTab('portal')}
		>Portal</button>
		{#if adminEnabled}
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'dashboard'}
				class="tab-link"
				class:is-active={activeTab === 'dashboard'}
				onclick={() => selectTab('dashboard')}
			>Dashboard</button>
		{/if}
	</div>
	{#if customizationEnabled && editMode && activeTab !== 'dashboard'}
		<button
			type="button"
			class="done-btn"
			onclick={exitEditMode}
			title="Exit edit mode (Esc)"
			aria-label="Done editing"
		>Done</button>
	{/if}
	{#if activeTab === 'dashboard' && adminEnabled}
		<button
			type="button"
			class="done-btn"
			class:is-ghost={!dashboardEdit}
			onclick={() => (dashboardEdit = !dashboardEdit)}
			title={dashboardEdit ? 'Finish arranging widgets (Esc)' : 'Arrange dashboard widgets'}
			aria-label={dashboardEdit ? 'Done arranging widgets' : 'Arrange dashboard widgets'}
		>{dashboardEdit ? 'Done' : 'Edit widgets'}</button>
	{/if}
</div>

{#if apiError}
	<div class="dash-error" role="alert">{apiError}</div>
{/if}

{#snippet appPanel(groups, label, emptyText)}
	<div class="tab-panel portal-panel" role="tabpanel" aria-label={label}>
		{#if adminEnabled}
			<div class="portal-subtabs" role="tablist" aria-label="Portal view">
				<button
					type="button"
					role="tab"
					aria-selected={portalView === 'apps'}
					class="subtab-link"
					class:is-active={portalView === 'apps'}
					onclick={() => selectPortalView('apps')}
				>Apps</button>
				<span class="subtab-slash" aria-hidden="true">/</span>
				<button
					type="button"
					role="tab"
					aria-selected={portalView === 'services'}
					class="subtab-link"
					class:is-active={portalView === 'services'}
					onclick={() => selectPortalView('services')}
				>Services</button>
			</div>
		{/if}
		<div class="portal-content">
			{#if groups.length === 0}
				<div class="empty-state"><p>{emptyText}</p></div>
			{/if}

			{#each groups as group (group.key)}
				{@const groupCardSize = categorySize(group.name) || cardSize}
				<section
					class="category-section"
					aria-label={group.label}
					class:is-drop-target={dragPortalId != null}
					ondragover={portalDragOver}
					ondrop={(e) => dropPortalOnCategory(e, group.name)}
				>
					<div class="category-head">
						<h2 class="category-title">{group.label}</h2>
						{#if editMode}
							<div class="category-actions">
								<button type="button" class="mini-btn" onclick={() => movePortalCategory(group.name, -1, groups)} title="Move category up" aria-label="Move {group.label} up">↑</button>
								<button type="button" class="mini-btn" onclick={() => movePortalCategory(group.name, 1, groups)} title="Move category down" aria-label="Move {group.label} down">↓</button>
							</div>
						{/if}
					</div>
					<div class="card-grid size-{groupCardSize} width-{containerWidth}">
						{#each group.items as app (app.id)}
							{@const size = portalSizeOf(app, group.name)}
							{@const healthEntry = healthLine(app, portalHealth[app.id], healthNow)}
							{@const ping = pingState(app)}
							<div
								class="card-wrap span-{size}"
								role="group"
								aria-label={app.name}
								class:is-dragging={dragPortalId === app.id}
								draggable={editMode}
								ondragstart={(e) => beginPortalDrag(e, app)}
								ondragend={endPortalDrag}
							>
								<a
									class="dash-card card-{size}"
									class:health-faded={portalHealth[app.id]?.state === 'down'}
									class:has-ping={!!ping && !editMode}
									class:has-health-label={!!ping && inlineHealthLabels && !editMode}
									class:icon-bare={app.iconStyle === 'bare'}
									class:has-accent={!!app.accentColor}
									style={app.accentColor ? `--card-accent: ${app.accentColor}` : undefined}
									href={editMode ? undefined : app.url}
									target={editMode ? undefined : openInNewTab ? '_blank' : undefined}
									rel={editMode ? undefined : openInNewTab ? 'noopener noreferrer' : undefined}
									title={healthEntry ? undefined : app.name}
									aria-label={healthLabel(app, portalHealth[app.id])}
									onclick={(e) => onPortalClick(e, app)}
									oncontextmenu={editMode ? undefined : (e) => showContext(app, e)}
								>
									<span class="dash-icon" style={iconStyle === 'colored' && size !== 'medium' && app.iconStyle !== 'bare' ? getBrandBgStyle(app.icon) : ''}>
										<!-- Moving a card between categories can reuse this slot for another app.
										     Key the icon so a reused slot can never keep the previous app's icon. -->
										{#key app.id}
											<AppIcon icon={app.icon} name={app.name} size={size === 'medium' ? 'w-7 h-7' : 'w-6 h-6'} {iconStyle} />
										{/key}
										{#if healthEntry}
											<span class="health-dot health-{healthEntry.tone}" aria-hidden="true"></span>
										{/if}
									</span>
									<span class="dash-text">
										<span class="dash-title">{app.name}</span>
										{#if size !== 'compact'}
											<span class="dash-sub" class:is-description={!!app.description}>{app.description || app.subtitle || urlHost(app.url)}</span>
										{/if}
									</span>
									{#if ping && !editMode}
										<span
											class="ping-badge ping-{ping}"
											title={pingTitle(app)}
											aria-label={pingTitle(app)}
											role="img"
										></span>
									{/if}
									{#if ping && inlineHealthLabels && !editMode}
										<span class="inline-health-label inline-health-{ping}" title={pingTitle(app)} aria-hidden="true">
											{pingInlineLabel(app)}
										</span>
									{/if}
								</a>
								{#if editMode}
									<div class="card-controls">
										<button
											type="button"
											class="card-btn size-btn"
											title="Cycle card size"
											aria-label="Card size for {app.name}: {portalSizeLabel(app)}"
											onclick={() => cyclePortalSize(app)}
											onpointerdown={(e) => e.stopPropagation()}
										>{portalSizeLabel(app)}</button>
									</div>
								{/if}
							</div>
						{/each}
					</div>
				</section>
			{/each}
		</div>
	</div>
{/snippet}

{#if activeTab === 'bookmarks'}
	<div class="tab-panel" role="tabpanel" aria-label="Bookmarks">
		{#if visibleBookmarkGroups.length === 0}
			<div class="empty-state">
				<p>No bookmarks yet.</p>
				{#if customizationEnabled}
					<button type="button" class="add-chip" onclick={() => openAdd('')}>Add your first bookmark</button>
				{/if}
			</div>
		{/if}

		{#each visibleBookmarkGroups as group (group.key)}
			{@const groupCardSize = categorySize(group.name) || cardSize}
			<section
				class="category-section"
				aria-label={group.label}
				class:is-drop-target={dragBookmarkId != null}
				ondragover={bookmarkDragOver}
				ondrop={(e) => dropOnCategory(e, group.name)}
			>
				<div class="category-head">
					<h2 class="category-title">{group.label}</h2>
					{#if categoryEdit?.from === group.name}
						<form
							class="category-rename"
							onsubmit={(e) => {
								e.preventDefault();
								saveCategoryRename();
							}}
						>
							<input
								class="category-input"
								bind:value={categoryEdit.value}
								aria-label="Category name"
							/>
							<button type="submit" class="mini-btn" disabled={savingCategory}>Save</button>
							<button type="button" class="mini-btn" onclick={() => (categoryEdit = null)}>Cancel</button>
						</form>
					{:else if editMode && group.name}
						<div class="category-actions">
							<button type="button" class="mini-btn" onclick={() => beginCategoryRename(group)} title="Rename category" aria-label="Rename {group.label}">Rename</button>
							<button type="button" class="mini-btn" onclick={() => moveCategory(group.name, -1)} title="Move category up" aria-label="Move {group.label} up">↑</button>
							<button type="button" class="mini-btn" onclick={() => moveCategory(group.name, 1)} title="Move category down" aria-label="Move {group.label} down">↓</button>
							<button type="button" class="mini-btn is-danger" onclick={() => removeCategory(group)} title="Delete category" aria-label="Delete {group.label}">Delete</button>
						</div>
					{/if}
					{#if editMode}
						<button type="button" class="mini-btn add-inline" onclick={() => openAdd(group.name)}>+ Add</button>
					{/if}
				</div>

				{#if group.items.length === 0}
					<div class="category-empty">Drop a bookmark here</div>
				{:else}
					<div class="card-grid size-{groupCardSize} width-{containerWidth}">
						{#each group.items as bookmark (bookmark.id)}
							{@const size = sizeOf(bookmark, group.name)}
							<div
								class="card-wrap span-{size}"
								role="group"
								aria-label={bookmark.title}
								class:is-dragging={dragBookmarkId === bookmark.id}
								draggable={editMode}
								ondragstart={(e) => beginBookmarkDrag(e, bookmark)}
								ondragend={endBookmarkDrag}
								ondragover={bookmarkDragOver}
								ondrop={(e) => dropOnBookmark(e, bookmark, group.name)}
							>
								<a
									class="dash-card card-{size}"
									href={editMode ? undefined : bookmark.url}
									target={editMode ? undefined : openInNewTab ? '_blank' : undefined}
									rel={editMode ? undefined : openInNewTab ? 'noopener noreferrer' : undefined}
									title={bookmark.title}
									onclick={(e) => {
										if (editMode) {
											e.preventDefault();
											return;
										}
										recordOpen(`app:bookmark-${bookmark.id}`);
									}}
								>
									<span class="dash-icon" style={iconStyle === 'colored' && size !== 'medium' ? getBrandBgStyle(bookmarkIcon(bookmark)) : ''}>
										<!-- Key the icon so a reused card slot cannot keep another bookmark's icon. -->
										{#key bookmark.id}
											<AppIcon icon={bookmarkIcon(bookmark)} name={bookmark.title} size={size === 'medium' ? 'w-7 h-7' : 'w-6 h-6'} {iconStyle} />
										{/key}
									</span>
									<span class="dash-text">
										<span class="dash-title">{bookmark.title}</span>
										{#if size !== 'compact'}
											<span class="dash-sub">{bookmark.subtitle || urlHost(bookmark.url)}</span>
										{/if}
									</span>
								</a>
								{#if editMode}
									<div class="card-controls">
										<button type="button" class="card-btn" title="Move up" aria-label="Move {bookmark.title} up" onclick={() => moveWithinGroup(group, bookmark, -1)}>↑</button>
										<button type="button" class="card-btn" title="Move down" aria-label="Move {bookmark.title} down" onclick={() => moveWithinGroup(group, bookmark, 1)}>↓</button>
										<button type="button" class="card-btn" title="Edit" aria-label="Edit {bookmark.title}" onclick={() => openEdit(bookmark)}>✎</button>
										<button type="button" class="card-btn is-danger" title="Delete" aria-label="Delete {bookmark.title}" onclick={() => deleteBookmark(bookmark)}>×</button>
									</div>
								{/if}
							</div>
						{/each}
					</div>
				{/if}
			</section>
		{/each}

		{#if editMode}
			<div class="bookmark-admin">
				{#if addingCategory}
					<form
						class="category-rename"
						onsubmit={(e) => {
							e.preventDefault();
							addCategory();
						}}
					>
						<input
							class="category-input"
							bind:value={newCategoryName}
							placeholder="New category"
							aria-label="New category name"
						/>
						<button type="submit" class="mini-btn" disabled={savingCategory}>Add</button>
						<button type="button" class="mini-btn" onclick={() => (addingCategory = false)}>Cancel</button>
					</form>
				{:else}
					<button type="button" class="add-chip" onclick={() => (addingCategory = true)}>New category</button>
					<button type="button" class="add-chip" onclick={() => openAdd('')}>Add bookmark</button>
				{/if}
			</div>
		{/if}
	</div>
{:else if activeTab === 'portal'}
	{#if adminEnabled && portalView === 'services'}
		{@render appPanel(serviceGroups, 'Portal services', 'No services are configured for your account.')}
	{:else}
		{@render appPanel(portalGroups, 'Portal apps', 'No apps are configured for your account.')}
	{/if}
{:else if activeTab === 'dashboard' && adminEnabled}
	<div class="tab-panel dashboard-panel" role="tabpanel" aria-label="Dashboard">
		{#if activeDashboardWidgets.length}
			<DashboardGrid
				widgets={activeDashboardWidgets}
				editing={dashboardEdit}
				onmove={arrangeDashboardWidget}
				onreorder={reorderDashboardWidget}
				onspan={resizeDashboardWidget}
			/>
		{:else}
			<div class="empty-state">
				<p>No dashboard widgets are turned on. Enable built-in widgets or add a service widget in Configure → Dashboard &amp; Integrations.</p>
			</div>
		{/if}
	</div>
	{#if dashboardEdit}
		<div class="edit-hint" role="status">
			Drag widgets to reorder · choose a width · Configure → Dashboard &amp; Integrations manages widgets · Done or Esc finishes
		</div>
	{/if}
{/if}

{#if customizationEnabled && activeTab !== 'dashboard'}
	{#if editMode}
		<div class="edit-hint" role="status">
			Drag cards to reorder · drop on a category to move them · Done or Esc finishes · Configure sets the card size
		</div>
	{:else}
		<div class="surface-footer">
			<button type="button" class="edit-chip" onclick={() => (editMode = true)} aria-label="Edit layout" title="Edit layout">Edit</button>
		</div>
	{/if}
{/if}

{#if contextApp}
	<TileContextMenu
		app={contextApp}
		anchor={contextAnchor}
		hasGuide={!!setupGuides[contextApp.name]}
		health={healthLine(contextApp, portalHealth[contextApp.id], healthNow)}
		onopen={(app) => recordAppOpen(app.id)}
		onguide={openGuide}
		onclose={() => (contextApp = null)}
	/>
{/if}

{#if guideApp && setupGuides[guideApp.name]}
	<SetupGuideModal
		app={guideApp}
		guide={setupGuides[guideApp.name]}
		{iconStyle}
		dismissible={guideClickable(guideApp)}
		{openInNewTab}
		dismissed={($prefs.guidesDismissed || []).includes(guideApp.id)}
		ondismiss={(d) => dismissGuide(guideApp, d)}
		onopenapp={() => recordAppOpen(guideApp.id)}
		onclose={() => (guideApp = null)}
	/>
{/if}

<BookmarkEditor
	bind:open={editorOpen}
	bookmark={editingBookmark}
	{categories}
	defaultCategory={editorCategory}
	onsave={saveBookmark}
	ondelete={deleteBookmark}
/>

<style>
	/* Frameless tab navigation sits centred under the clock/search/weather row,
	   with the edit-mode Done control on the right so leaving edit mode is
	   obvious. */
	.dash-toolbar {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.75rem;
		margin: 0 auto 1.75rem;
		min-height: 2rem;
	}
	.tab-nav {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 1.45rem;
	}
	.tab-link {
		position: relative;
		appearance: none;
		border: 0;
		background: none;
		color: var(--text);
		font: inherit;
		font-size: 0.875rem;
		font-weight: 500;
		line-height: 1.2;
		letter-spacing: 0.01em;
		padding: 0.1rem 0.08rem 0.62rem;
		opacity: 0.5;
		cursor: pointer;
		transition: opacity 160ms ease, color 160ms ease;
	}
	.tab-link:hover {
		opacity: 0.85;
	}
	.tab-link:focus-visible {
		opacity: 1;
		outline: 2px solid color-mix(in srgb, var(--accent) 72%, transparent);
		outline-offset: 4px;
		border-radius: 2px;
	}
	.tab-link.is-active {
		opacity: 1;
		color: var(--text);
	}
	.tab-link.is-active::after {
		content: '';
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 2px;
		border-radius: 9999px;
		background: var(--accent);
		box-shadow: 0 0 8px var(--accent);
	}
	.portal-subtabs {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 0.3rem;
		padding: 0;
	}
	.subtab-link {
		position: relative;
		appearance: none;
		border: 0;
		background: none;
		color: var(--text);
		font: inherit;
		font-size: 11px;
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		padding: 0.05rem 0.1rem 0.5rem;
		opacity: 0.45;
		cursor: pointer;
		transition: opacity 150ms ease, color 150ms ease;
	}
	.subtab-link:hover {
		opacity: 0.8;
	}
	.subtab-link:focus-visible {
		opacity: 1;
		outline: 2px solid color-mix(in srgb, var(--accent) 72%, transparent);
		outline-offset: 3px;
		border-radius: 2px;
	}
	.subtab-link.is-active {
		opacity: 1;
		color: var(--text);
	}
	.subtab-link.is-active::after {
		content: '';
		position: absolute;
		left: 50%;
		bottom: 0;
		width: 3px;
		height: 3px;
		border-radius: 9999px;
		background: var(--accent);
		box-shadow: 0 0 6px var(--accent);
		transform: translateX(-50%);
	}
	.subtab-slash {
		color: var(--text-dim);
		font-size: 0.68rem;
		font-weight: 500;
		line-height: 1;
		opacity: 0.35;
		user-select: none;
	}
	.done-btn {
		position: absolute;
		right: 0;
		top: 1rem;
		transform: translateY(-50%);
		font: inherit;
		font-size: 0.72rem;
		font-weight: 650;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		padding: 0.42rem 1.1rem;
		border-radius: 9999px;
		border: 1px solid transparent;
		background: var(--accent, #f5b942);
		color: #09090b;
		cursor: pointer;
		box-shadow: 0 2px 10px -2px rgba(0, 0, 0, 0.45);
		transition: filter 150ms ease, transform 150ms ease;
	}
	.done-btn:hover,
	.done-btn:focus-visible {
		filter: brightness(1.08);
		outline: none;
	}
	.done-btn:active {
		filter: brightness(0.95);
	}
	.done-btn.is-ghost {
		border-color: var(--glass-border);
		background: transparent;
		color: var(--text-dim);
		box-shadow: none;
	}
	.done-btn.is-ghost:hover,
	.done-btn.is-ghost:focus-visible {
		border-color: var(--text-dim);
		background: var(--input-bg);
		color: var(--text);
		filter: none;
	}
	@media (max-width: 767px) {
		.dash-toolbar {
			flex-wrap: wrap;
			row-gap: 0.6rem;
		}
		.done-btn {
			position: static;
			transform: none;
			order: 2;
		}
	}

	.dash-error {
		margin: 0 auto 1rem;
		max-width: 640px;
		padding: 0.55rem 0.8rem;
		border-radius: 0.6rem;
		font-size: 0.74rem;
		color: #fecaca;
		background: rgba(220, 38, 38, 0.16);
		border: 1px solid rgba(220, 38, 38, 0.35);
	}
	:global(.theme-light) .dash-error {
		color: #991b1b;
		background: rgba(220, 38, 38, 0.08);
	}

	.tab-panel {
		display: flex;
		flex-direction: column;
		gap: 1.9rem;
		padding-bottom: 0.5rem;
	}
	.portal-panel {
		gap: 1.15rem;
	}
	.portal-content {
		display: flex;
		flex-direction: column;
		gap: 1.9rem;
	}
	.dashboard-panel {
		padding-top: 0.35rem;
		padding-bottom: 2rem;
	}

	.category-section {
		border-radius: 0.8rem;
		transition: background 160ms ease, box-shadow 160ms ease;
	}
	.category-section.is-drop-target {
		background: rgba(255, 255, 255, 0.025);
		box-shadow: 0 0 0 1px var(--glass-border);
	}
	:global(.theme-light) .category-section.is-drop-target {
		background: rgba(0, 0, 0, 0.02);
	}
	.category-head {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		flex-wrap: wrap;
		min-height: 1.7rem;
		margin-bottom: 0.7rem;
		padding: 0 0.15rem;
	}
	.category-title {
		margin: 0;
		font-size: 0.64rem;
		font-weight: 700;
		letter-spacing: 0.19em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.category-actions {
		display: flex;
		gap: 0.25rem;
		margin-left: auto;
	}
	.add-inline {
		margin-left: auto;
	}
	.mini-btn {
		font: inherit;
		font-size: 0.65rem;
		line-height: 1;
		padding: 0.28rem 0.45rem;
		border-radius: 9999px;
		border: 1px solid var(--glass-border);
		background: transparent;
		color: var(--text-dim);
		cursor: pointer;
		transition: color 150ms ease, border-color 150ms ease, background 150ms ease;
	}
	.mini-btn:hover {
		color: var(--text);
		border-color: var(--text-dim);
		background: var(--input-bg);
	}
	.mini-btn.is-danger:hover {
		color: #fca5a5;
		border-color: rgba(248, 113, 113, 0.5);
	}
	.mini-btn:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.category-rename {
		display: flex;
		align-items: center;
		gap: 0.3rem;
	}
	.category-input {
		font: inherit;
		font-size: 0.72rem;
		padding: 0.28rem 0.5rem;
		border-radius: 0.45rem;
		border: 1px solid var(--glass-border);
		background: var(--input-bg);
		color: var(--text);
		outline: none;
		min-width: 10rem;
	}
	.category-input:focus {
		border-color: var(--text-dim);
	}
	.category-empty {
		font-size: 0.68rem;
		color: var(--text-dim);
		font-family: var(--font-mono, ui-monospace, monospace);
		padding: 0.85rem;
		border: 1px dashed var(--glass-border);
		border-radius: 0.65rem;
		text-align: center;
	}

	/* Responsive multi-column grids, three densities. */
	.card-grid {
		display: grid;
		gap: 0.65rem;
	}
	.card-grid.size-compact {
		grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
	}
	.card-grid.size-module {
		grid-template-columns: repeat(auto-fill, minmax(116px, 1fr));
	}
	.card-grid.size-medium {
		grid-template-columns: 1fr;
	}
	@media (min-width: 640px) {
		.card-grid.size-medium {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (min-width: 768px) {
		.card-grid.size-medium.width-wide,
		.card-grid.size-medium.width-full {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@media (min-width: 1024px) {
		.card-grid.size-medium {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.card-grid.size-medium.width-full {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	@media (min-width: 1280px) {
		.card-grid.size-medium.width-wide {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	@media (min-width: 1536px) {
		.card-grid.size-medium.width-full {
			grid-template-columns: repeat(5, minmax(0, 1fr));
		}
	}
	.card-grid.size-wide {
		grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
	}
	.card-wrap {
		position: relative;
		min-width: 0;
	}
	.card-wrap.span-wide {
		grid-column: span 2;
	}
	@media (max-width: 520px) {
		.card-wrap.span-wide {
			grid-column: span 1;
		}
	}
	.card-wrap.is-dragging {
		opacity: 0.45;
	}

	.dash-card {
		position: relative;
		overflow: hidden;
		display: flex;
		align-items: center;
		gap: 0.7rem;
		width: 100%;
		height: 100%;
		min-height: 58px;
		padding: 0.65rem 0.7rem;
		border: 1px solid transparent;
		border-radius: 0.75rem;
		text-decoration: none;
		color: var(--text);
		background: var(--card-bg, transparent);
		transition: background 180ms ease, border-color 180ms ease, transform 180ms ease;
		-webkit-user-select: none;
		user-select: none;
	}
	.dash-card:hover {
		background: var(--input-bg);
		border-color: var(--glass-border);
	}
	.dash-card.health-faded {
		opacity: 0.55;
	}
	/* Medium cards keep the horizontal shape but give the text more room: a
	   direct 28px icon, tighter padding and a two-line description. */
	.dash-card.card-medium {
		gap: 0.75rem;
		padding: 0.75rem 0.875rem;
		min-height: 76px;
	}
	.dash-card.card-medium .dash-icon {
		width: 30px;
		height: 30px;
		border-radius: 0;
		background: transparent;
	}
	.dash-card.card-medium .dash-icon :global(img) {
		max-width: 30px;
		max-height: 30px;
	}
	.dash-card.card-compact {
		flex-direction: column;
		justify-content: center;
		text-align: center;
		gap: 0.35rem;
		padding: 0.7rem 0.3rem;
		min-height: 84px;
	}
	.dash-card.card-compact .dash-text {
		width: 100%;
	}
	.dash-card.card-compact .dash-title {
		font-size: 0.68rem;
		text-align: center;
	}
	/* Compact Module: a vertical tile with a centred icon and one truncated
	   description line, distinct from the smaller icon-only Small card. */
	.dash-card.card-module {
		flex-direction: column;
		justify-content: center;
		text-align: center;
		gap: 0.3rem;
		padding: 0.7rem 0.45rem;
		min-height: 106px;
	}
	.dash-card.card-module .dash-text {
		width: 100%;
		align-items: center;
	}
	.dash-card.card-module .dash-title {
		width: 100%;
		font-size: 0.7rem;
		text-align: center;
	}
	.dash-card.card-module .dash-sub,
	.dash-card.card-module .dash-sub.is-description {
		display: block;
		width: 100%;
		-webkit-line-clamp: unset;
		line-clamp: unset;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: 0.62rem;
		line-height: 1.3;
		text-align: center;
	}
	.dash-card.card-wide {
		gap: 0.95rem;
		padding: 0.85rem 0.95rem;
		min-height: 82px;
	}
	.dash-card.card-wide .dash-icon {
		width: 48px;
		height: 48px;
		border-radius: 13px;
	}
	.dash-icon {
		position: relative;
		width: 38px;
		height: 38px;
		border-radius: 10px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		overflow: visible;
		background: var(--tile-bg-default, rgba(255, 255, 255, 0.06));
	}
	.dash-icon :global(img) {
		max-width: 24px;
		max-height: 24px;
		object-fit: contain;
	}
	/* Bare icons keep their footprint but drop the surrounding tile. */
	.dash-card.icon-bare .dash-icon {
		background: transparent;
	}
	.dash-card.card-wide .dash-icon :global(img) {
		max-width: 30px;
		max-height: 30px;
	}
	.dash-text {
		display: flex;
		flex-direction: column;
		gap: 0.12rem;
		min-width: 0;
		flex: 1;
	}
	/* The admin-only status wedge sits in the card's top-right corner, so its
	   place never depends on how long the app name is. */
	.dash-card.has-ping .dash-text {
		padding-right: 1.1rem;
	}
	.dash-card.card-compact.has-ping .dash-text,
	.dash-card.card-module.has-ping .dash-text {
		padding-right: 0;
	}
	.dash-title {
		min-width: 0;
		font-size: 0.76rem;
		font-weight: 500;
		line-height: 1.25;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--text);
	}
	/* Admin-only health_check corner wedge: green online, red offline, slate pending. */
	.ping-badge {
		position: absolute;
		top: 0;
		right: 0;
		z-index: 1;
		width: 16px;
		height: 16px;
		clip-path: polygon(100% 0, 0 0, 100% 100%);
		background: #64748b;
		box-shadow: inset 0 0 6px rgba(255, 255, 255, 0.16);
	}
	.ping-badge.ping-online {
		background: #10b981;
		box-shadow: inset 0 0 7px rgba(255, 255, 255, 0.4);
	}
	.ping-badge.ping-offline {
		background: #ef4444;
		box-shadow: inset 0 0 7px rgba(255, 255, 255, 0.36);
	}
	.ping-badge.ping-pending {
		background: #64748b;
	}
	/* Optional per-item accent: a soft border trim and a top keyline. */
	.dash-card.has-accent {
		border-color: color-mix(in srgb, var(--card-accent) 40%, transparent);
	}
	.dash-card.has-accent::before {
		content: '';
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		height: 2px;
		background: var(--card-accent);
		opacity: 0.85;
		pointer-events: none;
	}
	/* Admin-only micro-label, bottom-right, only when the option is on. */
	.inline-health-label {
		position: absolute;
		right: 0.45rem;
		bottom: 2px;
		z-index: 1;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 9px;
		line-height: 1;
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		pointer-events: none;
		white-space: nowrap;
		text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55);
	}
	.inline-health-online {
		color: #34d399;
	}
	.inline-health-offline {
		color: #f87171;
	}
	.inline-health-pending {
		color: #94a3b8;
	}
	.dash-sub {
		font-size: 0.65rem;
		line-height: 1.3;
		color: var(--text-dim);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* Medium cards trade a little density for readability: descriptions and
	   subtitles wrap to two lines at text-xs/leading-snug. */
	.dash-card.card-medium .dash-sub {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		font-size: 0.75rem;
		line-height: 1.35;
		white-space: normal;
	}
	/* Configured descriptions wrap instead of scrolling off the card; clamp
	   them so every row keeps the same height. */
	.dash-sub.is-description {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 1;
		line-clamp: 1;
		white-space: normal;
	}
	.dash-card.card-wide .dash-sub.is-description {
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}
	.dash-card.card-wide .dash-title {
		font-size: 0.83rem;
	}
	.health-dot {
		position: absolute;
		top: -2px;
		right: -2px;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		box-shadow: 0 0 0 2px var(--health-ring, rgba(20, 20, 22, 0.85));
		pointer-events: none;
	}
	:global(body.theme-light) .health-dot {
		--health-ring: #fff;
	}
	.health-dot.health-down {
		background: #ef4444;
	}
	.health-dot.health-slow {
		background: #f59e0b;
	}
	.health-dot.health-failed {
		background: transparent;
		box-shadow: inset 0 0 0 2px #a1a1aa, 0 0 0 2px var(--health-ring, rgba(20, 20, 22, 0.85));
	}

	.card-controls {
		position: absolute;
		top: 2px;
		right: 2px;
		display: flex;
		gap: 2px;
		opacity: 0;
		transition: opacity 140ms ease;
		z-index: 4;
	}
	.card-wrap:hover .card-controls,
	.card-wrap:focus-within .card-controls {
		opacity: 1;
	}
	@media (pointer: coarse) {
		.card-controls {
			opacity: 1;
		}
	}
	.card-btn {
		font: inherit;
		font-size: 0.68rem;
		line-height: 1;
		width: 21px;
		height: 21px;
		padding: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-radius: 9999px;
		border: 1px solid var(--glass-border);
		background: var(--surface-card-strong, rgba(20, 20, 22, 0.8));
		color: var(--text-muted);
		cursor: pointer;
	}
	.card-btn:hover {
		color: var(--text);
	}
	.card-btn.is-danger:hover {
		color: #fca5a5;
		border-color: rgba(248, 113, 113, 0.5);
	}
	.card-btn.size-btn {
		width: auto;
		padding: 0 0.35rem;
		font-size: 0.58rem;
		letter-spacing: 0.06em;
	}

	.empty-state {
		text-align: center;
		padding: 2.5rem 1rem;
		color: var(--text-dim);
		font-size: 0.78rem;
	}
	.empty-state p {
		margin: 0 0 0.9rem;
	}
	.add-chip {
		font: inherit;
		font-size: 0.7rem;
		padding: 0.35rem 0.75rem;
		border-radius: 9999px;
		border: 1px dashed var(--glass-border);
		background: transparent;
		color: var(--text-dim);
		cursor: pointer;
	}
	.add-chip:hover {
		color: var(--text);
		border-style: solid;
		border-color: var(--text-dim);
	}
	.bookmark-admin {
		display: flex;
		gap: 0.5rem;
		justify-content: center;
		flex-wrap: wrap;
		padding-top: 0.25rem;
	}

	.surface-footer {
		display: flex;
		justify-content: center;
		margin-top: 1.25rem;
		margin-bottom: 1rem;
	}
	.edit-chip {
		font-size: 0.7rem;
		letter-spacing: 0.06em;
		padding: 0.2rem 0.6rem;
		border-radius: 9999px;
		background: transparent;
		border: 1px solid rgba(255, 255, 255, 0.1);
		color: var(--text-dim);
		opacity: 0.85;
		cursor: pointer;
		transition: background 180ms ease, border-color 180ms ease, color 180ms ease;
	}
	.edit-chip:hover,
	.edit-chip:focus-visible {
		background: rgba(255, 255, 255, 0.06);
		border-color: rgba(255, 255, 255, 0.28);
		color: var(--text);
		opacity: 1;
		outline: none;
	}
	:global(.theme-light) .edit-chip {
		border-color: rgba(0, 0, 0, 0.14);
	}
	:global(.theme-light) .edit-chip:hover {
		background: rgba(0, 0, 0, 0.05);
		border-color: rgba(0, 0, 0, 0.3);
	}
	.edit-hint {
		font-size: 0.7rem;
		letter-spacing: 0.04em;
		color: var(--text-dim);
		opacity: 0.7;
		text-align: center;
		margin-top: 1rem;
		margin-bottom: 1rem;
	}

	/* The search palette dims the rest of the page; these blocks are part of
	   the dashboard and should step back with it. */
	:global(body.search-active) .dash-toolbar,
	:global(body.search-active) .tab-panel,
	:global(body.search-active) .surface-footer,
	:global(body.search-active) .edit-hint {
		opacity: 0.25;
		filter: blur(1.5px);
		pointer-events: none;
		transition: opacity 180ms ease-out, filter 180ms ease-out;
	}
</style>
