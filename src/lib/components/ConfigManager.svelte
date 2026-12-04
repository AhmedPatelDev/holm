<script>
	import { onDestroy, onMount, tick } from 'svelte';
	import { browser } from '$app/environment';
	import { invalidateAll } from '$app/navigation';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import TagInput from '$lib/components/TagInput.svelte';
	import AppCaddyEditor from '$lib/components/AppCaddyEditor.svelte';
	import { resolveIcon } from '$lib/apps.js';
	import { healthCheckError, parseHealthCheck } from '$lib/healthCheck.js';
	import { CONFIG_CARD_SIZE_CHOICES, configCardSize } from '$lib/cardSizes.js';
	import { normalizeAccentColor } from '$lib/cardPresentation.js';
	import {
		configToYaml,
		flattenApps,
		isLegacyApps,
		parseConfigText,
		slugifyId,
		uniqueAppId
	} from '$lib/adminConfig.js';

	const SERVER_SECTIONS = [
		{ key: 'customization', label: 'Configure panel', hint: 'Per-user appearance, layout and app visibility.' },
		{ key: 'wallpapers', label: 'Wallpapers', hint: 'Daily wallpaper picker and rotation.' },
		{ key: 'weather', label: 'Weather', hint: 'Weather pill and location picker.' },
		{ key: 'onboarding', label: 'Onboarding', hint: 'First-login slides. Needs auth.enabled.' },
		{ key: 'privacy', label: 'Privacy notice', hint: 'Privacy dialog and its footer link.' },
		{ key: 'changelog', label: "What's new", hint: 'Release notes after an update.' },
		{ key: 'update_check', label: 'Update notice', hint: 'Ask GitHub for a newer release.' }
	];

	const FILTERS = [
		{ id: 'all', label: 'All' },
		{ id: 'portal', label: 'Portal' },
		{ id: 'service', label: 'Services' }
	];

	// Renders one of the three dedicated admin config tabs ('apps' | 'server' | 'yaml')
	// while keeping a single shared config.yml draft alive across tab switches.
	let { section = 'apps', onstate = null } = $props();

	let loading = $state(true);
	let loadError = $state('');
	let status = $state(null);
	let raw = $state('');
	let savedRaw = $state('');
	let config = $state(null);
	let rawErrors = $state([]);
	let toast = $state(null);
	let toastTimer = null;
	let saving = $state(false);
	let editorSaving = $state(false);
	let search = $state('');
	let filter = $state('all');
	let editor = $state(null);
	let formError = $state('');
	let textareaEl = $state(null);
	let gutterEl = $state(null);

	// Caddy reverse-proxy integration state (loaded when admin has Caddy enabled).
	let caddyEnabled = $state(false);
	let caddyAllRoutes = $state([]);

	// Local Docker containers for `docker://` health-check autocomplete.
	let dockerContainers = $state([]);
	let dockerAvailable = $state(false);

	const dirty = $derived(raw !== savedRaw);
	const appFieldsDirty = $derived.by(() => {
		if (!editor) return false;
		return JSON.stringify(editor.form) !== JSON.stringify(editor.initialForm);
	});
	const caddyRouteDirty = $derived.by(() => {
		if (!editor || !caddyEnabled) return false;
		return JSON.stringify(editor.caddyRoute) !== JSON.stringify(editor.initialCaddyRoute);
	});
	const formDirty = $derived(appFieldsDirty || caddyRouteDirty);
	const hasChanges = $derived(dirty || formDirty);
	const readOnly = $derived(status ? status.writable === false : false);
	const apps = $derived(flattenApps(config?.apps || []));
	const legacy = $derived(isLegacyApps(config?.apps));

	const portalCount = $derived(apps.filter((app) => app?.service !== true).length);
	const serviceCount = $derived(apps.filter((app) => app?.service === true).length);

	const caddyRoutesByAppId = $derived(
		new Map(caddyAllRoutes.map((route) => [route.appId, route]))
	);

	const filteredApps = $derived.by(() => {
		const term = search.trim().toLowerCase();
		return apps
			.map((app, index) => ({ app, index, key: `${app?.id || 'app'}:${index}` }))
			.filter(({ app }) => {
				if (filter === 'service' && app?.service !== true) return false;
				if (filter === 'portal' && app?.service === true) return false;
				if (!term) return true;
				const haystack = [
					app?.name,
					app?.id,
					app?.url,
					app?.health_check,
					...(Array.isArray(app?.tags) ? app.tags : []),
					...(Array.isArray(app?.groups) ? app.groups : [])
				];
				return haystack.some((value) => String(value ?? '').toLowerCase().includes(term));
			});
	});

	const groupsSuggestions = $derived.by(() => {
		const set = new Set(['admins']);
		for (const app of apps) {
			for (const group of Array.isArray(app?.groups) ? app.groups : []) {
				if (typeof group === 'string' && group.trim()) set.add(group);
			}
		}
		for (const key of ['onboarding', 'privacy', 'changelog', 'update_check']) {
			const groups = config?.[key]?.groups;
			if (Array.isArray(groups)) {
				for (const group of groups) if (typeof group === 'string' && group.trim()) set.add(group);
			}
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	});

	const tagSuggestions = $derived.by(() => {
		const set = new Set();
		for (const app of apps) {
			for (const tag of Array.isArray(app?.tags) ? app.tags : []) {
				if (typeof tag === 'string' && tag.trim()) set.add(tag);
			}
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	});

	const matchingDockerContainers = $derived.by(() => {
		if (!dockerContainers.length || !editor) return [];
		const value = (editor.form.health_check || '').trim().toLowerCase();
		const query = value.startsWith('docker://') ? value.slice('docker://'.length) : '';
		return dockerContainers
			.filter((c) => !query || c.name.toLowerCase().includes(query))
			.slice(0, 8);
	});

	const lineCount = $derived(Math.max(1, raw.split('\n').length));
	const lineNumbers = $derived(Array.from({ length: lineCount }, (_, index) => index + 1));
	const errorLines = $derived(new Set(rawErrors.filter((err) => err?.line).map((err) => err.line)));

	const visualErrors = $derived.by(() => {
		if (!config || section === 'yaml') return [];
		return parseConfigText(configToYaml(config)).errors;
	});
	const errors = $derived(section === 'yaml' ? rawErrors : visualErrors);
	const canSave = $derived(!!config && hasChanges && !errors.length && !readOnly && !saving && !loading);
	const previewIcon = $derived(
		editor
			? resolveIcon(editor.form.icon.trim() || (editor.iconIsObject ? editor.originalIcon : ''))
			: null
	);

	onMount(() => {
		load();
		loadCaddy();
		loadDockerContainers();
		if (!browser) return;
		const onCaddyChanged = () => loadCaddy();
		window.addEventListener('holm:caddy-changed', onCaddyChanged);
		return () => window.removeEventListener('holm:caddy-changed', onCaddyChanged);
	});
	onDestroy(() => clearTimeout(toastTimer));

	$effect(() => {
		if (!onstate) return;
		onstate({
			hasChanges,
			dirty,
			formDirty,
			drawerOpen: !!editor,
			canSave,
			saving,
			readOnly,
			section,
			appsCount: apps.length,
			save: saveConfig,
			discard,
			startNew,
			closeDrawer
		});
	});

	// When leaving Apps & Services while a clean drawer is open, close it cleanly.
	$effect(() => {
		if (section !== 'apps' && editor && !formDirty) {
			editor = null;
			formError = '';
		}
	});

	function caddyRouteForApp(appId) {
		const found = appId ? caddyAllRoutes.find((route) => route.appId === appId) : null;
		return {
			caddy_enabled: found?.caddy_enabled === true,
			caddy_config: found?.caddy_config || ''
		};
	}

	async function loadCaddy() {
		try {
			const response = await fetch('/api/admin/caddy', { headers: { accept: 'application/json' } });
			if (!response.ok) return;
			const data = await response.json().catch(() => ({}));
			caddyEnabled = data.database !== false && data.settings?.enabled === true;
			caddyAllRoutes = Array.isArray(data.routes) ? data.routes : [];
			if (editor && !caddyRouteDirty) {
				const targetId = editor.originalAppId || editor.form.id;
				const fresh = caddyRouteForApp(targetId);
				editor.caddyRoute = snapshot(fresh);
				editor.initialCaddyRoute = snapshot(fresh);
			}
		} catch {
			/* Caddy state is optional */
		}
	}

	async function loadDockerContainers() {
		try {
			const response = await fetch('/api/admin/docker-containers', {
				headers: { accept: 'application/json' }
			});
			if (!response.ok) return;
			const data = await response.json().catch(() => ({}));
			dockerAvailable = data.available === true;
			dockerContainers = Array.isArray(data.containers) ? data.containers : [];
		} catch {
			dockerAvailable = false;
			dockerContainers = [];
		}
	}

	async function load() {
		loading = true;
		loadError = '';
		try {
			const response = await fetch('/api/admin/config', { headers: { accept: 'application/json' } });
			const data = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(data.error || `Could not load config.yml (HTTP ${response.status}).`);
			status = data;
			raw = data.raw || '';
			savedRaw = raw;
			config = data.config || null;
			rawErrors = Array.isArray(data.errors) ? data.errors : [];
		} catch (err) {
			loadError = err?.message || 'Could not load config.yml.';
		} finally {
			loading = false;
		}
	}

	function showToast(kind, text, sticky = false) {
		toast = { kind, text };
		clearTimeout(toastTimer);
		if (!sticky) toastTimer = setTimeout(() => (toast = null), 5000);
	}

	function syncRaw() {
		if (!config) return;
		raw = configToYaml(config);
		rawErrors = [];
	}

	function onRawInput(event) {
		if (event?.currentTarget) raw = event.currentTarget.value;
		const result = parseConfigText(raw);
		rawErrors = result.errors;
		if (result.config) config = result.config;
	}

	function ensureFlatApps() {
		if (!config) return;
		if (isLegacyApps(config.apps)) config.apps = flattenApps(config.apps);
		if (!Array.isArray(config.apps)) config.apps = [];
	}

	function snapshot(value) {
		return JSON.parse(JSON.stringify(value));
	}

	function buildForm(app) {
		return {
			id: app.id || '',
			name: app.name || '',
			url: app.url || '',
			icon: typeof app.icon === 'string' ? app.icon : '',
			description: typeof app.description === 'string' ? app.description : '',
			service: app.service === true,
			self_hosted: app.self_hosted === true,
			default_visible: app.default_visible !== false,
			groups: Array.isArray(app.groups) ? [...app.groups] : [],
			tags: Array.isArray(app.tags) ? [...app.tags] : [],
			health_check: typeof app.health_check === 'string' ? app.health_check : '',
			icon_style: app.icon_style === 'bare' ? 'bare' : 'boxed',
			accent_color: typeof app.accent_color === 'string' ? app.accent_color : '',
			card_size: configCardSize(app.card_size),
			app_store: {
				ios: typeof app.app_store?.ios === 'string' ? app.app_store.ios : '',
				android: typeof app.app_store?.android === 'string' ? app.app_store.android : ''
			},
			browser_extension: typeof app.browser_extension === 'string' ? app.browser_extension : ''
		};
	}

	function openEditor(index) {
		ensureFlatApps();
		const app = config?.apps?.[index];
		if (!app) return;
		const iconIsObject = !!app.icon && typeof app.icon === 'object';
		const form = buildForm(app);
		const appRoute = caddyRouteForApp(app.id);
		editor = {
			index,
			originalAppId: app.id || '',
			idTouched: true,
			iconIsObject,
			originalIcon: iconIsObject ? app.icon : null,
			initialForm: snapshot(form),
			form,
			caddyRoute: snapshot(appRoute),
			initialCaddyRoute: snapshot(appRoute),
			caddyErrors: [],
			caddyWarnings: [],
			optionalOpen: !!(form.app_store.ios || form.app_store.android || form.browser_extension)
		};
		formError = '';
	}

	function confirmLeaveEditor() {
		if (!editor || !formDirty) return true;
		return confirm('Discard the unsaved changes to this entry?');
	}

	function selectApp(index) {
		if (editor?.index === index) return;
		if (!confirmLeaveEditor()) return;
		openEditor(index);
	}

	export function closeDrawer() {
		if (!editor) return true;
		if (!confirmLeaveEditor()) return false;
		editor = null;
		formError = '';
		return true;
	}

	export function startNew() {
		if (!confirmLeaveEditor()) return;
		ensureFlatApps();
		const form = {
			id: '',
			name: '',
			url: '',
			icon: '',
			description: '',
			service: filter === 'service',
			self_hosted: false,
			default_visible: true,
			groups: [],
			tags: [],
			health_check: '',
			icon_style: 'boxed',
			accent_color: '',
			card_size: 'default',
			app_store: { ios: '', android: '' },
			browser_extension: ''
		};
		formError = '';
		editor = {
			index: null,
			originalAppId: '',
			idTouched: false,
			iconIsObject: false,
			originalIcon: null,
			initialForm: snapshot(form),
			form,
			caddyRoute: { caddy_enabled: false, caddy_config: '' },
			initialCaddyRoute: { caddy_enabled: false, caddy_config: '' },
			caddyErrors: [],
			caddyWarnings: [],
			optionalOpen: false
		};
	}

	function discardEditor() {
		if (!editor) return;
		if (!confirm('Discard the changes to this entry?')) return;
		editor.form = snapshot(editor.initialForm);
		editor.caddyRoute = snapshot(editor.initialCaddyRoute || { caddy_enabled: false, caddy_config: '' });
		editor.caddyErrors = [];
		editor.caddyWarnings = [];
		editor.idTouched = true;
		formError = '';
	}

	function onNameInput(value) {
		if (!editor) return;
		editor.form.name = value;
		if (editor.index === null && !editor.idTouched) {
			editor.form.id = uniqueAppId(
				value,
				apps.map((app) => app.id).filter(Boolean)
			);
		}
	}

	function onIdInput(value) {
		if (!editor) return;
		editor.idTouched = true;
		editor.form.id = value;
	}

	async function saveEditor() {
		if (!editor || editorSaving) return true;
		const form = editor.form;
		const id = form.id.trim();
		const name = form.name.trim();
		const url = form.url.trim();
		const fieldsChanged = appFieldsDirty;
		const routeChanged = caddyRouteDirty;
		const idRenamed = Boolean(editor.originalAppId && editor.originalAppId !== id);

		if (!name) {
			formError = 'Name is required.';
			return false;
		}
		if (!id) {
			formError = 'ID is required.';
			return false;
		}
		if (/\s/.test(id)) {
			formError = `ID must not contain spaces. Try "${slugifyId(id)}".`;
			return false;
		}
		if (!url) {
			formError = 'URL is required.';
			return false;
		}
		const healthCheck = form.health_check.trim();
		const healthCheckProblem = healthCheckError(healthCheck);
		if (healthCheckProblem) {
			formError = `Health Check Target ${healthCheckProblem}.`;
			return false;
		}
		const accentColor = form.accent_color.trim();
		if (accentColor && !normalizeAccentColor(accentColor)) {
			formError = 'Accent colour must be a hex value, colour name, or var(--token).';
			return false;
		}
		const cardSizeValue = form.card_size || 'default';
		if (!CONFIG_CARD_SIZE_CHOICES.some((choice) => choice.id === cardSizeValue)) {
			formError = 'Card size must be default, small, module, medium, or wide.';
			return false;
		}
		if (apps.some((app, index) => index !== editor.index && app.id === id)) {
			formError = `Another app already uses the id "${id}".`;
			return false;
		}

		// Sync Caddy route (Compile → /adapt → Write single Caddyfile → /load).
		let caddyReloaded = false;
		let caddyWarnings = [];
		const currentRoute = editor.caddyRoute || { caddy_enabled: false, caddy_config: '' };
		const hadRoute = Boolean(
			editor.initialCaddyRoute?.caddy_enabled || editor.initialCaddyRoute?.caddy_config?.trim()
		);
		const shouldSyncCaddy =
			caddyEnabled &&
			(routeChanged ||
				(idRenamed && (hadRoute || currentRoute.caddy_enabled || currentRoute.caddy_config?.trim())));

		if (shouldSyncCaddy) {
			editor.caddyErrors = [];
			editor.caddyWarnings = [];
			editorSaving = true;
			try {
				const res = await fetch(`/api/admin/caddy/routes/${encodeURIComponent(id)}`, {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						caddy_enabled: currentRoute.caddy_enabled === true,
						caddy_config: currentRoute.caddy_config || '',
						previousAppId: idRenamed ? editor.originalAppId : null
					})
				});
				const data = await res.json().catch(() => ({}));
				if (!res.ok || !data.ok) {
					editor.caddyErrors =
						Array.isArray(data.errors) && data.errors.length
							? data.errors
							: [{ message: data.error || `Caddy reload failed (HTTP ${res.status}).` }];
					editor.caddyWarnings = Array.isArray(data.warnings) ? data.warnings : [];
					formError = data.error || editor.caddyErrors[0]?.message || 'Caddy validation failed.';
					showToast('error', `Caddy: ${formError}`, true);
					return false;
				}
				caddyAllRoutes = Array.isArray(data.routes) ? data.routes : caddyAllRoutes;
				caddyReloaded = data.reloaded === true;
				caddyWarnings = Array.isArray(data.warnings) ? data.warnings : [];
			} catch (err) {
				const message = err?.message || 'Could not save Caddy route.';
				editor.caddyErrors = [{ message }];
				formError = message;
				showToast('error', `Caddy: ${message}`, true);
				return false;
			} finally {
				editorSaving = false;
			}
		}

		const wasNew = editor.index === null;
		if (wasNew || fieldsChanged) {
			ensureFlatApps();
			const original = editor.index !== null ? { ...config.apps[editor.index] } : {};
			const app = { ...original };
			app.id = id;
			app.name = name;
			app.url = url;

			if (form.icon.trim()) app.icon = form.icon.trim();
			else if (!editor.iconIsObject) delete app.icon;

			if (form.description.trim()) app.description = form.description.trim();
			else delete app.description;

			if (form.service) app.service = true;
			else delete app.service;
			if (form.self_hosted) app.self_hosted = true;
			else delete app.self_hosted;
			if (!form.default_visible) app.default_visible = false;
			else delete app.default_visible;

			if (form.groups.length) app.groups = [...form.groups];
			else delete app.groups;
			if (form.tags.length) app.tags = [...form.tags];
			else delete app.tags;

			if (healthCheck) app.health_check = healthCheck;
			else delete app.health_check;

			if (form.icon_style === 'bare') app.icon_style = 'bare';
			else delete app.icon_style;
			const normalizedAccent = accentColor ? normalizeAccentColor(accentColor) : null;
			if (normalizedAccent) app.accent_color = normalizedAccent;
			else delete app.accent_color;
			if (cardSizeValue === 'default') delete app.card_size;
			else app.card_size = cardSizeValue;

			const store = { ...(original.app_store || {}) };
			const ios = form.app_store.ios.trim();
			const android = form.app_store.android.trim();
			if (ios) store.ios = ios;
			else delete store.ios;
			if (android) store.android = android;
			else delete store.android;
			if (Object.keys(store).length) app.app_store = store;
			else delete app.app_store;

			if (form.browser_extension.trim()) app.browser_extension = form.browser_extension.trim();
			else delete app.browser_extension;

			if (wasNew) config.apps.push(app);
			else config.apps[editor.index] = app;

			const target = wasNew ? config.apps.length - 1 : editor.index;
			syncRaw();
			openEditor(target);
			if (editor) editor.caddyWarnings = caddyWarnings;
			showToast(
				'ok',
				wasNew
					? caddyReloaded
						? 'Added to draft and reloaded Caddy. Click Save Changes to write config.yml.'
						: 'Added to draft. Click Save Changes to write config.yml.'
					: caddyReloaded
						? 'Updated draft and reloaded Caddy. Click Save Changes to write config.yml.'
						: 'Updated draft. Click Save Changes to write config.yml.'
			);
		} else if (shouldSyncCaddy) {
			openEditor(editor.index);
			if (editor) editor.caddyWarnings = caddyWarnings;
			showToast('ok', caddyReloaded ? 'Caddy route validated and reloaded.' : 'Caddy route saved.');
		}

		return true;
	}

	async function deleteApp(index) {
		ensureFlatApps();
		const app = config?.apps?.[index];
		if (!app) return;
		if (!confirm(`Delete "${app.name || app.id}"? It is removed from config.yml when you save.`)) return;
		if (caddyEnabled && app.id) {
			try {
				const res = await fetch(`/api/admin/caddy/routes/${encodeURIComponent(app.id)}`, {
					method: 'DELETE'
				});
				const data = await res.json().catch(() => ({}));
				if (res.ok && Array.isArray(data.routes)) caddyAllRoutes = data.routes;
			} catch {
				/* proceed with config draft removal */
			}
		}
		config.apps.splice(index, 1);
		if (editor) {
			if (editor.index === index) editor = null;
			else if (editor.index !== null && editor.index > index) editor.index -= 1;
		}
		syncRaw();
		showToast('ok', `Removed ${app.name || app.id} from the draft. Click Save Changes to write config.yml.`);
	}

	function moveApp(index, delta) {
		ensureFlatApps();
		const target = index + delta;
		if (!config?.apps || target < 0 || target >= config.apps.length) return;
		const [item] = config.apps.splice(index, 1);
		config.apps.splice(target, 0, item);
		if (editor) {
			if (editor.index === index) editor.index = target;
			else if (editor.index === target) editor.index = index;
		}
		syncRaw();
	}

	function sectionOn(key) {
		const defaults = { search: true, changelog: true, update_check: true };
		const block = config?.[key];
		if (!block || typeof block !== 'object' || Array.isArray(block)) return defaults[key] === true;
		return block.enabled !== undefined ? block.enabled === true : defaults[key] === true;
	}

	function setSectionEnabled(key, value) {
		if (!config) return;
		const block = config[key];
		const current = block && typeof block === 'object' && !Array.isArray(block) ? block : {};
		config[key] = { ...current, enabled: value };
		syncRaw();
	}

	function setSearchField(field, value) {
		if (!config) return;
		const block = config.search;
		const current = block && typeof block === 'object' && !Array.isArray(block) ? block : {};
		const next = { ...current };
		if (value === '') delete next[field];
		else next[field] = value;
		config.search = next;
		syncRaw();
	}

	function healthBadge(app) {
		const parsed = parseHealthCheck(app?.health_check);
		if (!parsed) return null;
		if (parsed.kind === 'docker') return { kind: 'docker', label: `docker://${parsed.name}` };
		if (parsed.kind === 'http') return { kind: 'http', label: 'HTTP' };
		if (parsed.kind === 'tcp') return { kind: 'tcp', label: `TCP :${parsed.port}` };
		return { kind: 'icmp', label: 'ICMP' };
	}

	function caddyBadge(app) {
		if (!app?.id) return { state: 'off', label: 'Off' };
		const route = caddyRoutesByAppId.get(app.id);
		if (route?.caddy_enabled && route?.caddy_config?.trim()) return { state: 'active', label: 'Active' };
		if (route?.caddy_config?.trim()) return { state: 'disabled', label: 'Disabled' };
		return { state: 'off', label: 'Off' };
	}

	function hostOf(rawUrl) {
		try {
			return new URL(rawUrl).host;
		} catch {
			return rawUrl || '';
		}
	}

	function backupLabel(backup) {
		if (!backup?.exists) return 'No backup written yet (created beside holm.db before each save).';
		const when = backup.modified ? new Date(backup.modified).toLocaleString() : '';
		return `${backup.path}${when ? ` · ${when}` : ''}`;
	}

	async function focusError(err) {
		if (!err?.line || !textareaEl) return;
		const lines = raw.split('\n');
		const index = Math.max(0, Math.min(lines.length - 1, err.line - 1));
		let offset = 0;
		for (let i = 0; i < index; i++) offset += lines[i].length + 1;
		const column = Math.max(0, (err.column || 1) - 1);
		const start = offset + column;
		const end = offset + (lines[index]?.length || 0);
		textareaEl.focus();
		textareaEl.setSelectionRange(start, Math.max(start, end));
		const lineHeight = parseFloat(getComputedStyle(textareaEl).lineHeight) || 19;
		textareaEl.scrollTop = Math.max(0, (index - 2) * lineHeight);
		syncScroll();
	}

	function syncScroll() {
		if (gutterEl && textareaEl) gutterEl.scrollTop = textareaEl.scrollTop;
	}

	function onRawKeydown(event) {
		if (event.key !== 'Tab') return;
		event.preventDefault();
		const element = event.currentTarget;
		const start = element.selectionStart;
		const end = element.selectionEnd;
		raw = `${raw.slice(0, start)}  ${raw.slice(end)}`;
		onRawInput();
		tick().then(() => {
			element.selectionStart = element.selectionEnd = start + 2;
		});
	}

	export function discard() {
		if (!hasChanges) return;
		if (!confirm('Discard unsaved changes to config.yml?')) return;
		raw = savedRaw;
		const result = parseConfigText(raw);
		config = result.config;
		rawErrors = result.errors;
		editor = null;
		formError = '';
		showToast('ok', 'Unsaved changes discarded.');
	}

	export async function saveConfig() {
		if (!config || saving) return;
		if (editor && formDirty && !(await saveEditor())) return;
		if (!dirty) return;

		const text = section === 'yaml' ? raw : configToYaml(config);
		if (section !== 'yaml') raw = text;

		const check = parseConfigText(text);
		if (!check.ok) {
			raw = text;
			rawErrors = check.errors;
			showToast('error', 'Fix the YAML errors before saving.', true);
			return;
		}

		saving = true;
		try {
			const response = await fetch('/api/admin/config', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ yaml: text })
			});
			const data = await response.json().catch(() => ({}));
			if (!response.ok) {
				if (Array.isArray(data.errors)) rawErrors = data.errors;
				if (data.readOnly) status = { ...status, writable: false };
				showToast('error', data.error || `Could not save config.yml (HTTP ${response.status}).`, true);
				return;
			}

			raw = data.raw ?? text;
			savedRaw = raw;
			config = data.config ?? check.config;
			rawErrors = [];
			status = {
				...status,
				path: data.path || status?.path,
				writable: data.writable !== false,
				backup: data.backup || status?.backup
			};
			if (editor && editor.index !== null) openEditor(editor.index);
			showToast(
				data.caddyWarning ? 'error' : 'ok',
				data.caddyWarning || 'Saved config.yml. Reloading so the dashboard picks up the new config…',
				Boolean(data.caddyWarning)
			);
			try {
				await invalidateAll();
			} catch {
				/* the reload below still applies it */
			}
			setTimeout(() => {
				if (browser) window.location.reload();
			}, 1200);
		} catch (err) {
			showToast('error', `Could not save config.yml: ${err?.message || err}`, true);
		} finally {
			saving = false;
		}
	}
</script>

{#snippet toggleSwitch(on, onToggle, label)}
	<button
		type="button"
		class="cfg-switch"
		role="switch"
		aria-checked={on}
		aria-label={label}
		onclick={onToggle}
	>
		<span class="cfg-switch-track" class:is-on={on}>
			<span class="cfg-switch-knob"></span>
		</span>
	</button>
{/snippet}

{#if loading}
	<div class="py-10 text-center font-mono text-[0.76rem] text-content-dim">Loading config.yml…</div>
{:else if loadError}
	<div class="rounded-xl border border-red-500/35 bg-red-500/8 px-4 py-3 text-[0.76rem] text-red-300" role="alert">
		{loadError}
	</div>
{:else}
	<div class="flex flex-col gap-5" data-unsaved={hasChanges ? '' : undefined}>
		{#if readOnly}
			<div class="rounded-xl border border-amber-500/35 bg-amber-500/8 px-4 py-3 text-[0.74rem] text-amber-200 leading-relaxed" role="status">
				<strong class="font-semibold">Read-only mount:</strong> <span class="font-mono">{status?.path || 'config.yml'}</span> cannot be written. Change its Docker volume from <span class="font-mono">:ro</span> to <span class="font-mono">:rw</span> and restart Holm to save config changes.
			</div>
		{/if}

		{#if toast}
			<div
				class={`rounded-xl border px-4 py-3 text-[0.74rem] leading-relaxed ${toast.kind === 'error' ? 'border-red-500/35 bg-red-500/8 text-red-300' : 'border-emerald-500/35 bg-emerald-500/8 text-emerald-300'}`}
				role="status"
			>{toast.text}</div>
		{/if}

		{#if errors.length}
			<div class="rounded-xl border border-red-500/35 bg-red-500/8 p-3.5" role="alert">
				<div class="text-[0.68rem] font-semibold uppercase tracking-wider text-red-400 mb-1.5">
					{errors.length === 1 ? '1 config error' : `${errors.length} config errors`}
				</div>
				<div class="flex flex-col gap-1">
					{#each errors as err, idx (idx)}
						{#if err.line && section === 'yaml'}
							<button
								type="button"
								class="text-left font-mono text-[0.72rem] text-red-300 bg-transparent border-none p-0 cursor-pointer hover:underline"
								onclick={() => focusError(err)}
							>
								<span class="font-semibold text-red-400">Line {err.line}:</span> {err.message}
							</button>
						{:else}
							<div class="font-mono text-[0.72rem] text-red-300">
								{#if err.line}<span class="font-semibold text-red-400">Line {err.line}:</span> {/if}{err.message}
							</div>
						{/if}
					{/each}
				</div>
			</div>
		{/if}

		{#if section === 'apps'}
			<!-- ═══ APPS & SERVICES INVENTORY TABLE ═══ -->
			{#if !config}
				<div class="rounded-xl border border-red-500/35 bg-red-500/8 px-4 py-3.5 text-[0.76rem] text-red-300">
					<code>config.yml</code> has YAML syntax errors. Open the <strong>Raw YAML</strong> tab to repair it before managing apps.
				</div>
			{:else}
				{#if legacy}
					<div class="rounded-xl border border-border-card bg-surface-input/40 px-4 py-3 text-[0.72rem] text-content-dim leading-relaxed">
						This file uses the older category-grouped <code>apps:</code> layout. Saving any edit flattens it into a single ordered list while keeping each app's category as its first tag.
					</div>
				{/if}

				<!-- Search & Filter Toolbar -->
				<div class="flex items-center justify-between gap-3 flex-wrap">
					<div class="flex items-center gap-3 flex-wrap flex-1 min-w-[16rem]">
						<input
							type="search"
							class="flex-1 min-w-[14rem] max-w-md rounded-xl border border-border-card bg-surface-input text-content text-[0.78rem] px-3.5 py-2.5 outline-none focus:border-[var(--accent)] transition"
							bind:value={search}
							placeholder="Search by name, ID, URL, tag, group, or health check…"
							aria-label="Search apps and services"
						/>
						<div class="segmented" role="tablist" aria-label="Filter entries">
							{#each FILTERS as item (item.id)}
								{@const count = item.id === 'all' ? apps.length : item.id === 'portal' ? portalCount : serviceCount}
								<button
									type="button"
									role="tab"
									aria-selected={filter === item.id}
									class="segmented-item"
									class:is-active={filter === item.id}
									onclick={() => (filter = item.id)}
								>{item.label} <span class="opacity-65 ml-0.5">{count}</span></button>
							{/each}
						</div>
					</div>
				</div>

				<!-- Full-Width Scannable Inventory Table -->
				<div class="rounded-xl border border-border-card bg-surface-input/25 overflow-hidden">
					<div class="overflow-x-auto">
						<table class="apps-table">
							<thead>
								<tr>
									<th>App / Service</th>
									<th>Category &amp; Groups</th>
									<th>Health Check</th>
									{#if caddyEnabled}
										<th>Caddy Route</th>
									{/if}
									<th class="text-right">Actions</th>
								</tr>
							</thead>
							<tbody>
								{#each filteredApps as row (row.key)}
									{@const hc = healthBadge(row.app)}
									{@const caddy = caddyBadge(row.app)}
									<tr
										class="apps-row"
										class:is-selected={editor?.index === row.index}
										onclick={() => selectApp(row.index)}
									>
										<td>
											<div class="flex items-center gap-3 min-w-[13rem]">
												<AppIcon
													icon={resolveIcon(row.app.icon)}
													name={row.app.name}
													size="w-5 h-5"
													wrapSize="w-9 h-9"
													wrap
												/>
												<div class="min-w-0">
													<div class="flex items-center gap-2 flex-wrap">
														<span class="text-[0.8rem] font-semibold text-content truncate max-w-[14rem]">
															{row.app.name || row.app.id || 'Untitled'}
														</span>
														<span class="type-badge" class:is-service={row.app.service === true}>
															{row.app.service === true ? 'Service' : 'Portal'}
														</span>
													</div>
													<div class="text-[0.68rem] text-content-dim font-mono truncate max-w-[18rem] mt-0.5">
														{hostOf(row.app.url) || row.app.id}
													</div>
												</div>
											</div>
										</td>
										<td>
											<div class="flex items-center gap-1.5 flex-wrap">
												{#if row.app.tags?.[0]}
													<span class="meta-chip">{row.app.tags[0]}</span>
												{:else}
													<span class="meta-chip is-muted">Uncategorized</span>
												{/if}
												{#if row.app.groups?.length}
													<span class="meta-chip is-group" title={`Groups: ${row.app.groups.join(', ')}`}>
														{row.app.groups.length === 1 ? row.app.groups[0] : `${row.app.groups.length} groups`}
													</span>
												{/if}
											</div>
										</td>
										<td>
											{#if hc}
												<span class="hc-chip is-{hc.kind}" title={row.app.health_check}>{hc.label}</span>
											{:else}
												<span class="text-[0.68rem] text-content-dim opacity-60">None</span>
											{/if}
										</td>
										{#if caddyEnabled}
											<td>
												<span class="caddy-chip is-{caddy.state}">{caddy.label}</span>
											</td>
										{/if}
										<td class="text-right" onclick={(e) => e.stopPropagation()}>
											<div class="inline-flex items-center gap-1 justify-end">
												<button
													type="button"
													class="row-icon-btn"
													disabled={row.index === 0 || readOnly}
													onclick={() => moveApp(row.index, -1)}
													title="Move up"
													aria-label="Move {row.app.name || row.app.id} up"
												>↑</button>
												<button
													type="button"
													class="row-icon-btn"
													disabled={row.index >= apps.length - 1 || readOnly}
													onclick={() => moveApp(row.index, 1)}
													title="Move down"
													aria-label="Move {row.app.name || row.app.id} down"
												>↓</button>
												<button
													type="button"
													class="row-edit-btn"
													onclick={() => selectApp(row.index)}
												>Edit</button>
											</div>
										</td>
									</tr>
								{/each}
								{#if !filteredApps.length}
									<tr>
										<td colspan={caddyEnabled ? 5 : 4} class="py-10 text-center text-[0.76rem] text-content-dim">
											{apps.length ? 'No apps or services match your search or filter.' : 'No apps configured yet. Click + Add App / Service to create one.'}
										</td>
									</tr>
								{/if}
							</tbody>
						</table>
					</div>
				</div>
			{/if}

		{:else if section === 'server'}
			<!-- ═══ SERVER & FEATURES TAB ═══ -->
			{#if !config}
				<div class="rounded-xl border border-red-500/35 bg-red-500/8 px-4 py-3.5 text-[0.76rem] text-red-300">
					<code>config.yml</code> has YAML syntax errors. Open the <strong>Raw YAML</strong> tab to repair it first.
				</div>
			{:else}
				<div class="flex flex-col gap-6 max-w-4xl">
					<section class="rounded-xl border border-border-card bg-surface-input/30 p-5 flex flex-col gap-4">
						<div class="flex items-start justify-between gap-4">
							<div>
								<h4 class="text-[0.86rem] font-semibold text-content m-0">Web Search</h4>
								<p class="text-[0.72rem] text-content-dim mt-1 leading-relaxed">
									Default server-side web search bar behavior and fallback engine when users haven't chosen a personal override.
								</p>
							</div>
							{@render toggleSwitch(sectionOn('search'), () => setSectionEnabled('search', !sectionOn('search')), 'Web search')}
						</div>

						<div class="grid gap-4 md:grid-cols-2">
							<label class="cfg-field md:col-span-2">
								<span>Search URL</span>
								<input
									class="cfg-input mono"
									type="text"
									inputmode="url"
									value={config.search?.url ?? ''}
									oninput={(event) => setSearchField('url', event.currentTarget.value)}
									placeholder="https://www.google.com/search"
								/>
							</label>
							<label class="cfg-field">
								<span>Query parameter</span>
								<input
									class="cfg-input mono"
									type="text"
									value={config.search?.param ?? ''}
									oninput={(event) => setSearchField('param', event.currentTarget.value)}
									placeholder="q"
								/>
							</label>
							<label class="cfg-field">
								<span>Display name</span>
								<input
									class="cfg-input"
									type="text"
									value={config.search?.name ?? ''}
									oninput={(event) => setSearchField('name', event.currentTarget.value)}
									placeholder="Google"
								/>
							</label>
							<label class="cfg-field md:col-span-2">
								<span>Icon</span>
								<input
									class="cfg-input mono"
									type="text"
									value={config.search?.icon ?? ''}
									oninput={(event) => setSearchField('icon', event.currentTarget.value)}
									placeholder="di:google"
								/>
							</label>
						</div>
					</section>

					<section class="rounded-xl border border-border-card bg-surface-input/30 p-5 flex flex-col gap-1">
						<div class="mb-3">
							<h4 class="text-[0.86rem] font-semibold text-content m-0">Global Feature Switches</h4>
							<p class="text-[0.72rem] text-content-dim mt-1 leading-relaxed">
								Enable or disable server-wide Holm modules across all users.
							</p>
						</div>
						<div class="divide-y divide-border-card/60">
							{#each SERVER_SECTIONS as item (item.key)}
								<div class="flex items-center justify-between gap-4 py-3.5 first:pt-1 last:pb-1">
									<div class="min-w-0">
										<div class="text-[0.8rem] font-medium text-content">{item.label}</div>
										<div class="text-[0.7rem] text-content-dim mt-0.5">{item.hint}</div>
									</div>
									{@render toggleSwitch(sectionOn(item.key), () => setSectionEnabled(item.key, !sectionOn(item.key)), item.label)}
								</div>
							{/each}
						</div>
					</section>
				</div>
			{/if}

		{:else if section === 'yaml'}
			<!-- ═══ RAW YAML TAB ═══ -->
			<div class="flex flex-col gap-4">
				<div class="rounded-xl border border-border-card bg-surface-input/30 px-4 py-3 flex items-center justify-between gap-4 flex-wrap">
					<div class="flex items-center gap-2.5 flex-wrap text-[0.72rem]">
						<span class="font-mono text-content">{status?.path || '/app/config.yml'}</span>
						<span class={`text-[0.62rem] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full border ${readOnly ? 'border-amber-500/35 bg-amber-500/10 text-amber-300' : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'}`}>
							{readOnly ? 'Read-only' : 'Writable'}
						</span>
						<span class="text-content-dim font-mono text-[0.68rem]">· {lineCount} lines</span>
					</div>
					<div class="text-[0.68rem] text-content-dim font-mono" title="Rolling backup written before every save">
						Backup: {backupLabel(status?.backup)}
					</div>
				</div>

				<div class="raw-editor-frame">
					<div class="raw-gutter" bind:this={gutterEl} aria-hidden="true">
						{#each lineNumbers as line (line)}
							<div class="raw-line-num" class:is-error={errorLines.has(line)}>{line}</div>
						{/each}
					</div>
					<textarea
						class="raw-textarea"
						bind:this={textareaEl}
						bind:value={raw}
						oninput={onRawInput}
						onscroll={syncScroll}
						onkeydown={onRawKeydown}
						spellcheck="false"
						autocapitalize="off"
						autocomplete="off"
						wrap="off"
						aria-label="config.yml in YAML"
					></textarea>
				</div>
			</div>
		{/if}
	</div>

	<!-- ═══ SPACIOUS SLIDE-OVER DRAWER FOR APP / SERVICE DETAIL EDITOR ═══ -->
	{#if section === 'apps' && editor}
		<div
			class="drawer-backdrop"
			role="presentation"
			onclick={(e) => {
				if (e.target === e.currentTarget) closeDrawer();
			}}
		>
			<div
				class="drawer-panel"
				role="dialog"
				aria-modal="true"
				aria-label={editor.index === null ? 'Add App or Service' : `Edit ${editor.form.name || editor.form.id}`}
			>
				<!-- Sticky Drawer Header -->
				<div class="drawer-head">
					<div class="flex items-center gap-3 min-w-0">
						<AppIcon
							icon={previewIcon}
							name={editor.form.name || editor.form.id || 'App'}
							size="w-6 h-6"
							wrapSize="w-10 h-10"
							wrap
						/>
						<div class="min-w-0">
							<div class="text-[0.62rem] font-mono uppercase tracking-[0.16em] text-content-dim">
								{editor.index === null ? 'New entry' : editor.form.service ? 'Editing Service' : 'Editing Portal App'}
							</div>
							<div class="text-[0.95rem] font-semibold text-content truncate">
								{editor.form.name || editor.form.id || 'Untitled'}
							</div>
						</div>
					</div>
					<div class="flex items-center gap-1.5 shrink-0">
						{#if editor.index !== null}
							<button
								type="button"
								class="row-icon-btn"
								onclick={() => editor?.index !== null && moveApp(editor.index, -1)}
								disabled={editor.index === 0 || readOnly}
								title="Move up"
								aria-label="Move entry up"
							>↑</button>
							<button
								type="button"
								class="row-icon-btn"
								onclick={() => editor?.index !== null && moveApp(editor.index, 1)}
								disabled={editor.index >= apps.length - 1 || readOnly}
								title="Move down"
								aria-label="Move entry down"
							>↓</button>
						{/if}
						<button
							type="button"
							class="w-8 h-8 rounded-lg border-none bg-transparent text-content-dim hover:text-content text-xl leading-none cursor-pointer flex items-center justify-center"
							onclick={closeDrawer}
							aria-label="Close drawer"
						>&times;</button>
					</div>
				</div>

				<!-- Single-Scroll Drawer Body -->
				<div class="drawer-body">
					{#if formError}
						<div class="rounded-xl border border-red-500/35 bg-red-500/8 px-3.5 py-2.5 text-[0.74rem] text-red-300" role="alert">
							{formError}
						</div>
					{/if}

					<!-- SECTION 1: Identity & Appearance -->
					<section class="drawer-section">
						<div class="drawer-section-head">1. Identity &amp; Appearance</div>
						<div class="grid gap-4 sm:grid-cols-2">
							<label class="cfg-field">
								<span>Name</span>
								<input
									class="cfg-input"
									type="text"
									value={editor.form.name}
									oninput={(event) => onNameInput(event.currentTarget.value)}
									placeholder="Jellyfin"
								/>
							</label>
							<label class="cfg-field">
								<span>ID</span>
								<input
									class="cfg-input mono"
									type="text"
									value={editor.form.id}
									oninput={(event) => onIdInput(event.currentTarget.value)}
									placeholder="jellyfin"
								/>
								<span class="cfg-hint">Stable key used by preferences &amp; Caddy routes.</span>
							</label>
							<label class="cfg-field sm:col-span-2">
								<span>Description</span>
								<textarea
									class="cfg-input"
									rows="2"
									bind:value={editor.form.description}
									placeholder="Short description shown under the card title on Portal and Services."
								></textarea>
							</label>

							<div class="cfg-field sm:col-span-2">
								<span>Tab Placement</span>
								<div class="segmented" role="radiogroup" aria-label="Entry type">
									<button
										type="button"
										role="radio"
										aria-checked={!editor.form.service}
										class="segmented-item"
										class:is-active={!editor.form.service}
										onclick={() => (editor.form.service = false)}
									>Portal (Apps)</button>
									<button
										type="button"
										role="radio"
										aria-checked={editor.form.service}
										class="segmented-item"
										class:is-active={editor.form.service}
										onclick={() => (editor.form.service = true)}
									>Services (Admin-only)</button>
								</div>
							</div>

							<div class="cfg-field">
								<span>Category / Tags</span>
								<TagInput
									bind:values={editor.form.tags}
									suggestions={tagSuggestions}
									placeholder="Add a category or tag…"
									label="App tags"
								/>
								<span class="cfg-hint">First tag is the category used for grouping.</span>
							</div>
							<div class="cfg-field">
								<span>OIDC Groups</span>
								<TagInput
									bind:values={editor.form.groups}
									suggestions={groupsSuggestions}
									placeholder="Add an OIDC group…"
									label="App groups"
								/>
								<span class="cfg-hint">Empty means visible to all users.</span>
							</div>

							<div class="cfg-field sm:col-span-2">
								<span>Icon</span>
								<div class="flex items-center gap-3">
									<input
										class="cfg-input mono flex-1"
										type="text"
										bind:value={editor.form.icon}
										placeholder="di:jellyfin, si:jellyfin, or https://…"
									/>
									<AppIcon
										icon={previewIcon}
										name={editor.form.name || editor.form.id}
										size="w-6 h-6"
										wrapSize="w-10 h-10"
										wrap
									/>
								</div>
								<span class="cfg-hint">
									{#if editor.iconIsObject}
										Uses a <code>&#123;colored, mono&#125;</code> icon mapping. Leave blank to keep it.
									{:else}
										Dashboard Icons (<code>di:</code>), Simple Icons (<code>si:</code>), a URL, or blank for a letter tile.
									{/if}
								</span>
							</div>

							<div class="cfg-field">
								<span>Icon Style</span>
								<div class="segmented" role="radiogroup" aria-label="Icon style">
									<button
										type="button"
										role="radio"
										aria-checked={editor.form.icon_style !== 'bare'}
										class="segmented-item"
										class:is-active={editor.form.icon_style !== 'bare'}
										onclick={() => (editor.form.icon_style = 'boxed')}
									>Boxed</button>
									<button
										type="button"
										role="radio"
										aria-checked={editor.form.icon_style === 'bare'}
										class="segmented-item"
										class:is-active={editor.form.icon_style === 'bare'}
										onclick={() => (editor.form.icon_style = 'bare')}
									>Bare</button>
								</div>
							</div>

							<label class="cfg-field">
								<span>Card Size</span>
								<select class="cfg-input" bind:value={editor.form.card_size}>
									{#each CONFIG_CARD_SIZE_CHOICES as option (option.id)}
										<option value={option.id}>{option.label}</option>
									{/each}
								</select>
							</label>

							<label class="cfg-field sm:col-span-2">
								<span>Accent Colour</span>
								<div class="flex items-center gap-2.5">
									<input
										class="cfg-input mono flex-1"
										type="text"
										bind:value={editor.form.accent_color}
										placeholder="#a855f7 or purple"
									/>
									{#if normalizeAccentColor(editor.form.accent_color)}
										<span
											class="w-7 h-7 rounded-lg border border-border-card shrink-0"
											style={`background: ${normalizeAccentColor(editor.form.accent_color)}`}
										></span>
									{/if}
								</div>
							</label>
						</div>

						<div class="flex flex-col gap-3 pt-2 border-t border-border-card/60">
							<div class="flex items-center justify-between gap-4">
								<div>
									<div class="text-[0.76rem] font-medium text-content">Default visible</div>
									<div class="cfg-hint">Place on a new user's dashboard automatically.</div>
								</div>
								{@render toggleSwitch(editor.form.default_visible, () => (editor.form.default_visible = !editor.form.default_visible), 'Default visible')}
							</div>
							<div class="flex items-center justify-between gap-4">
								<div>
									<div class="text-[0.76rem] font-medium text-content">Self-hosted</div>
									<div class="cfg-hint">Include in onboarding's self-hosted services list.</div>
								</div>
								{@render toggleSwitch(editor.form.self_hosted, () => (editor.form.self_hosted = !editor.form.self_hosted), 'Self-hosted')}
							</div>
						</div>

						<div class="pt-1">
							<button
								type="button"
								class="flex items-center justify-between w-full text-left bg-transparent border-none p-0 cursor-pointer text-[0.72rem] text-content-dim hover:text-content transition"
								aria-expanded={editor.optionalOpen}
								onclick={() => (editor.optionalOpen = !editor.optionalOpen)}
							>
								<span>Optional app store &amp; browser extension links</span>
								<span aria-hidden="true">{editor.optionalOpen ? '▴' : '▾'}</span>
							</button>
							{#if editor.optionalOpen}
								<div class="grid gap-3 sm:grid-cols-2 mt-3">
									<label class="cfg-field">
										<span>iOS App Store</span>
										<input class="cfg-input" type="text" inputmode="url" bind:value={editor.form.app_store.ios} placeholder="https://apps.apple.com/…" />
									</label>
									<label class="cfg-field">
										<span>Android Play Store</span>
										<input class="cfg-input" type="text" inputmode="url" bind:value={editor.form.app_store.android} placeholder="https://play.google.com/…" />
									</label>
									<label class="cfg-field sm:col-span-2">
										<span>Browser extension</span>
										<input class="cfg-input" type="text" inputmode="url" bind:value={editor.form.browser_extension} placeholder="https://…" />
									</label>
								</div>
							{/if}
						</div>
					</section>

					<!-- SECTION 2: Routing & Health Check -->
					<section class="drawer-section">
						<div class="drawer-section-head">2. Routing &amp; Health Check</div>
						<div class="grid gap-4">
							<label class="cfg-field">
								<span>Target URL</span>
								<input
									class="cfg-input mono"
									type="text"
									inputmode="url"
									bind:value={editor.form.url}
									placeholder="https://jellyfin.example.com"
								/>
							</label>

							<label class="cfg-field">
								<span>Health Check Target (IP / Host:Port / HTTP / Docker)</span>
								<input
									class="cfg-input mono"
									type="text"
									list="holm-docker-containers"
									bind:value={editor.form.health_check}
									placeholder="e.g. 10.0.0.4:8080, https://..., or docker://jellyfin"
								/>
								<datalist id="holm-docker-containers">
									{#each dockerContainers as container (container.name)}
										<option value={`docker://${container.name}`}>{container.state ? `${container.name} (${container.state})` : container.name}</option>
									{/each}
								</datalist>
								<span class="cfg-hint">
									Admin-only health check polled every 45s. Leave blank to disable.
								</span>
							</label>

							{#if dockerAvailable && matchingDockerContainers.length}
								<div class="flex flex-col gap-1.5">
									<span class="text-[0.64rem] font-medium uppercase tracking-wider text-content-dim">
										Quick-fill Docker container
									</span>
									<div class="flex flex-wrap gap-1.5">
										{#each matchingDockerContainers as container (container.name)}
											<button
												type="button"
												class="docker-pill"
												class:is-running={container.state === 'running'}
												onclick={() => (editor.form.health_check = `docker://${container.name}`)}
												title={container.image || container.state}
											>
												<span class="docker-dot" aria-hidden="true"></span>
												<span>docker://{container.name}</span>
											</button>
										{/each}
									</div>
								</div>
							{/if}
						</div>
					</section>

					<!-- SECTION 3: Caddy Reverse Proxy -->
					{#if caddyEnabled}
						<section class="drawer-section">
							<div class="drawer-section-head">3. Caddy Reverse Proxy</div>
							<AppCaddyEditor
								bind:route={editor.caddyRoute}
								caddyErrors={editor.caddyErrors || []}
								caddyWarnings={editor.caddyWarnings || []}
								disabled={editorSaving}
							/>
						</section>
					{/if}
				</div>

				<!-- Sticky Drawer Footer -->
				<div class="drawer-foot">
					<div>
						{#if editor.index !== null}
							<button
								type="button"
								class="px-3 py-2 rounded-lg border border-red-500/30 bg-transparent text-red-400 text-[0.74rem] font-medium cursor-pointer hover:border-red-500/60 hover:bg-red-500/8 disabled:opacity-40 transition"
								disabled={readOnly || editorSaving}
								onclick={() => editor && deleteApp(editor.index)}
							>Delete</button>
						{/if}
					</div>
					<div class="flex items-center gap-2.5">
						{#if formDirty}
							<span class="text-[0.68rem] font-mono text-amber-300">Unsaved</span>
						{/if}
						<button
							type="button"
							class="px-3 py-2 rounded-lg border border-border-card bg-transparent text-content-dim text-[0.74rem] font-medium cursor-pointer hover:text-content disabled:opacity-35 transition"
							disabled={!formDirty || editorSaving}
							onclick={discardEditor}
						>Discard</button>
						<button
							type="button"
							class="px-4 py-2 rounded-lg border border-border-card bg-surface-card-strong text-content text-[0.74rem] font-semibold cursor-pointer hover:brightness-110 disabled:opacity-35 transition"
							disabled={!formDirty || editorSaving}
							onclick={saveEditor}
						>{editorSaving ? 'Saving…' : editor.index === null ? 'Add to Draft' : 'Save Changes'}</button>
					</div>
				</div>
			</div>
		</div>
	{/if}
{/if}

<style>
	.apps-table {
		width: 100%;
		border-collapse: collapse;
		text-align: left;
	}
	.apps-table th {
		padding: 0.7rem 1rem;
		border-bottom: 1px solid var(--card-border);
		background: color-mix(in srgb, var(--input-bg) 70%, transparent);
		color: var(--text-dim);
		font-size: 0.64rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.12em;
		white-space: nowrap;
	}
	.apps-table td {
		padding: 0.78rem 1rem;
		border-bottom: 1px solid color-mix(in srgb, var(--card-border) 60%, transparent);
		vertical-align: middle;
	}
	.apps-table tbody tr:last-child td {
		border-bottom: 0;
	}
	.apps-row {
		cursor: pointer;
		transition: background 140ms ease;
	}
	.apps-row:hover {
		background: var(--card-hover);
	}
	.apps-row.is-selected {
		background: color-mix(in srgb, var(--accent) 10%, transparent);
	}
	.type-badge {
		padding: 0.1rem 0.45rem;
		border-radius: 9999px;
		border: 1px solid var(--card-border);
		background: var(--input-bg);
		color: var(--text-dim);
		font-size: 0.6rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}
	.type-badge.is-service {
		border-color: color-mix(in srgb, var(--accent) 42%, var(--card-border));
		background: color-mix(in srgb, var(--accent) 12%, transparent);
		color: var(--accent);
	}
	.meta-chip {
		display: inline-flex;
		align-items: center;
		padding: 0.16rem 0.5rem;
		border-radius: 9999px;
		border: 1px solid var(--card-border);
		background: var(--input-bg);
		color: var(--text-muted);
		font-size: 0.66rem;
	}
	.meta-chip.is-muted {
		color: var(--text-dim);
		opacity: 0.7;
	}
	.meta-chip.is-group {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.62rem;
	}
	.hc-chip {
		display: inline-flex;
		align-items: center;
		max-width: 14rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 0.18rem 0.55rem;
		border-radius: 9999px;
		border: 1px solid var(--card-border);
		background: var(--input-bg);
		color: var(--text-muted);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.64rem;
	}
	.hc-chip.is-docker {
		border-color: rgba(56, 189, 248, 0.35);
		background: rgba(56, 189, 248, 0.09);
		color: #7dd3fc;
	}
	.hc-chip.is-http {
		border-color: rgba(16, 185, 129, 0.35);
		background: rgba(16, 185, 129, 0.09);
		color: #6ee7b7;
	}
	.caddy-chip {
		display: inline-flex;
		align-items: center;
		padding: 0.16rem 0.55rem;
		border-radius: 9999px;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.62rem;
		font-weight: 600;
	}
	.caddy-chip.is-active {
		border: 1px solid rgba(16, 185, 129, 0.38);
		background: rgba(16, 185, 129, 0.12);
		color: #6ee7b7;
	}
	.caddy-chip.is-disabled {
		border: 1px solid rgba(245, 158, 11, 0.35);
		background: rgba(245, 158, 11, 0.1);
		color: #fcd34d;
	}
	.caddy-chip.is-off {
		border: 1px solid var(--card-border);
		background: var(--input-bg);
		color: var(--text-dim);
		opacity: 0.7;
	}
	.row-icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.75rem;
		height: 1.75rem;
		border: 1px solid var(--card-border);
		border-radius: 0.45rem;
		background: transparent;
		color: var(--text-dim);
		font-size: 0.7rem;
		cursor: pointer;
		transition: background 140ms ease, color 140ms ease;
	}
	.row-icon-btn:hover:not(:disabled) {
		background: var(--input-bg);
		color: var(--text);
	}
	.row-icon-btn:disabled {
		opacity: 0.3;
		cursor: default;
	}
	.row-edit-btn {
		padding: 0.3rem 0.65rem;
		border: 1px solid var(--card-border);
		border-radius: 0.45rem;
		background: var(--input-bg);
		color: var(--text);
		font-size: 0.68rem;
		font-weight: 500;
		cursor: pointer;
		transition: filter 140ms ease;
	}
	.row-edit-btn:hover {
		filter: brightness(1.12);
	}

	/* Slide-over Drawer */
	.drawer-backdrop {
		position: fixed;
		inset: 0;
		z-index: 120;
		display: flex;
		justify-content: flex-end;
		background: rgba(0, 0, 0, 0.45);
		backdrop-filter: blur(4px);
	}
	.drawer-panel {
		display: flex;
		flex-direction: column;
		width: 100%;
		max-width: 44rem;
		height: 100%;
		background: var(--modal-bg);
		border-left: 1px solid var(--card-border);
		box-shadow: -20px 0 60px rgba(0, 0, 0, 0.45);
	}
	.drawer-head {
		flex: 0 0 auto;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		padding: 1rem 1.5rem;
		border-bottom: 1px solid var(--card-border);
	}
	.drawer-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 1.5rem;
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
	}
	.drawer-section {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 1.15rem;
		border: 1px solid var(--card-border);
		border-radius: 0.85rem;
		background: color-mix(in srgb, var(--input-bg) 35%, transparent);
	}
	.drawer-section-head {
		font-size: 0.7rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.14em;
		color: var(--text-dim);
	}
	.drawer-foot {
		flex: 0 0 auto;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.9rem 1.5rem;
		border-top: 1px solid var(--card-border);
		background: color-mix(in srgb, var(--modal-bg) 96%, transparent);
	}

	/* Form controls */
	.cfg-field {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.cfg-field > span:first-child {
		font-size: 0.7rem;
		font-weight: 500;
		color: var(--text-muted);
	}
	.cfg-input {
		width: 100%;
		padding: 0.55rem 0.75rem;
		border: 1px solid var(--input-border, var(--card-border));
		border-radius: 0.6rem;
		background: var(--input-bg);
		color: var(--text);
		font-size: 0.78rem;
		line-height: 1.4;
		outline: none;
		transition: border-color 140ms ease;
	}
	.cfg-input:focus {
		border-color: var(--accent);
	}
	.cfg-hint {
		font-size: 0.66rem;
		color: var(--text-dim);
		line-height: 1.4;
	}
	.mono {
		font-family: var(--font-mono, ui-monospace, monospace);
	}

	.docker-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.24rem 0.55rem;
		border: 1px solid var(--card-border);
		border-radius: 9999px;
		background: var(--input-bg);
		color: var(--text-muted);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.64rem;
		cursor: pointer;
		transition: border-color 140ms ease, color 140ms ease;
	}
	.docker-pill:hover {
		border-color: var(--accent);
		color: var(--text);
	}
	.docker-dot {
		width: 0.4rem;
		height: 0.4rem;
		border-radius: 9999px;
		background: #64748b;
	}
	.docker-pill.is-running .docker-dot {
		background: #10b981;
	}

	.cfg-switch {
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
		flex: 0 0 auto;
	}
	.cfg-switch-track {
		position: relative;
		display: block;
		width: 2.25rem;
		height: 1.25rem;
		border-radius: 9999px;
		background: var(--toggle-off);
		transition: background 180ms ease;
	}
	.cfg-switch-track.is-on {
		background: var(--toggle-on);
	}
	.cfg-switch-knob {
		position: absolute;
		top: 0.125rem;
		left: 0.125rem;
		width: 1rem;
		height: 1rem;
		border-radius: 9999px;
		background: var(--toggle-knob);
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
		transition: transform 180ms ease;
	}
	.cfg-switch-track.is-on .cfg-switch-knob {
		transform: translateX(1rem);
	}

	/* Raw YAML editor */
	.raw-editor-frame {
		display: flex;
		width: 100%;
		min-height: 62vh;
		border: 1px solid var(--card-border);
		border-radius: 0.85rem;
		background: color-mix(in srgb, var(--input-bg) 80%, transparent);
		overflow: hidden;
	}
	.raw-gutter {
		flex: 0 0 auto;
		min-width: 3rem;
		padding: 0.8rem 0.55rem;
		border-right: 1px solid var(--card-border);
		background: color-mix(in srgb, var(--input-bg) 60%, transparent);
		color: var(--text-dim);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.74rem;
		line-height: 1.6;
		text-align: right;
		user-select: none;
		overflow: hidden;
	}
	.raw-line-num.is-error {
		color: #f87171;
		font-weight: 700;
	}
	.raw-textarea {
		flex: 1 1 auto;
		min-width: 0;
		width: 100%;
		min-height: 62vh;
		padding: 0.8rem 1rem;
		border: 0;
		background: transparent;
		color: var(--text);
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.74rem;
		line-height: 1.6;
		tab-size: 2;
		resize: vertical;
		outline: none;
		overflow: auto;
	}
</style>
