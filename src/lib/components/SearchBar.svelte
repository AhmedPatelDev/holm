<script>
	import { onMount, getContext, untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { prefs } from '$lib/stores/prefs.js';
	import { resolveIcon } from '$lib/apps.js';
	import SearchResults from './SearchResults.svelte';
	import { isMac } from './Keys.svelte';
	import { bestScore } from '$lib/launcher/match.js';
	import { buildActions, matchBang } from '$lib/launcher/actions.js';
	import { cycleHints } from '$lib/launcher/typedHints.js';
	import { recordOpen, frecencyScores } from '$lib/launcher/frecency.js';
	import { instantAnswer } from '$lib/launcher/instant.js';
	import { searchOnFocus } from '$lib/searchOnFocus.js';
	import { searchTransparency, searchGlassLevel, searchHints } from '$lib/searchLook.js';
	import { effectiveSearchEngine, buildSearchUrl } from '$lib/searchEngine.js';

	const siteConfig = getContext('config');
	const searchConfig = siteConfig?.search || { enabled: true, url: 'https://www.google.com/search', param: 'q' };
	// The person's pick from Configure → General, or the server's search:
	// entry. Both the placeholder/icon and the web fallback read this.
	const engine = $derived(effectiveSearchEngine($prefs, searchConfig));

	let { query = $bindable(''), apps = [], onSettingsOpen = () => {} } = $props();
	let inputEl;
	let containerEl;
	// Available pixel height for the results dropdown — computed from the bar's
	// bottom edge to the viewport bottom minus a breathing gap. Recomputed on
	// open + window resize so the panel never spills past the visible area.
	let resultsMaxHeight = $state(420);
	// On desktop the open palette slides up toward the top of the viewport,
	// Spotlight-style, so short screens (a 14" laptop) give the results most
	// of the height instead of the strip under a mid-page bar, unless the
	// person (or search.on_focus in config.yml) chose to open it in place. On
	// phones it always pins to the top, just under the status bar, above the
	// keyboard. `lift` is the px the bar is raised by.
	let lift = $state(0);
	const onFocus = $derived(searchOnFocus($prefs.searchOnFocus, searchConfig.on_focus));
	// The bar's glass level: the page's, or the one this person pinned it to.
	const glassLevel = $derived(searchGlassLevel(searchTransparency($prefs.searchTransparency, searchConfig.transparency), $prefs.glass));
	const hintsRotate = $derived(searchHints($prefs.searchHints, searchConfig.hints) === 'rotating');
	// env(safe-area-inset-top) in px: the status bar in an installed app.
	// Measured on mount and on resize (which covers rotation), not per scroll.
	let safeTop = 0;
	function safeAreaTop() {
		const probe = document.createElement('div');
		probe.style.cssText = 'position:absolute;visibility:hidden;padding-top:env(safe-area-inset-top, 0px)';
		document.body.appendChild(probe);
		const px = parseFloat(getComputedStyle(probe).paddingTop) || 0;
		probe.remove();
		return px;
	}
	function recomputeResultsMaxHeight() {
		if (!containerEl || typeof window === 'undefined') return;
		const rect = containerEl.getBoundingClientRect();
		// Measure from where the bar rests: undo the translate actually
		// applied right now, which mid-slide is not yet `lift`.
		const shift = new DOMMatrixReadOnly(getComputedStyle(containerEl).transform).m42;
		const restTop = rect.top - shift;
		const restBottom = rect.bottom - shift;
		// The visible part of the page: iOS covers it with the keyboard
		// without resizing it, and may scroll it underneath.
		const vv = window.visualViewport;
		const desktop = window.matchMedia('(min-width: 768px)').matches;
		const targetTop = desktop ? Math.max(48, window.innerHeight * 0.1) : (vv?.offsetTop ?? 0) + safeTop + 12;
		lift = inlineOpen && (!desktop || onFocus === 'top') ? Math.max(0, Math.round(restTop - targetTop)) : 0;
		const gap = 24;
		const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
		const available = visibleBottom - (restBottom - lift) - gap;
		resultsMaxHeight = Math.max(220, available);
	}

	// ── Quick-action registry ───────────────────────────────────
	const ACTIONS = buildActions({ wallpapers: siteConfig?.wallpapers?.enabled ? siteConfig.wallpapers.count || 0 : 0, onSettingsOpen: () => onSettingsOpen() });
	const matchedActions = $derived(matchBang(ACTIONS, query));

	function runAction(action) {
		try { action.exec(); } catch (err) { console.error('Action failed:', err); }
		query = '';
		inlineOpen = false;
		inputEl?.blur();
	}

	let inlineOpen = $state(false);

	// ── Rotating typed placeholder ────────────────────────────────
	// Cycles through hints so the placeholder advertises what the palette
	// can do (bangs, actions, shortcuts) without a static wall of text.
	// Pauses while the user is focused or typing — those are
	// states where a moving placeholder would distract. With Hints set to Still
	// (Configure → Widgets → Search) the first hint just stays.
	// The server render assumes Mac; swap to Ctrl after hydration so the
	// two renders agree.
	let macKeys = $state(true);
	onMount(() => { macKeys = isMac; });
	const DEFAULT_HINT = 'Search apps and commands…';
	// The web engine leads: it is what Enter runs when no app or result
	// matches, so the bar should say whose results those are.
	const engineHint = $derived(engine ? `Search ${engine.name} or filter apps…` : DEFAULT_HINT);
	const PLACEHOLDER_HINTS = $derived([
		engineHint,
		'Type a command, like “dark” or “wallpaper”',
		'Do quick maths, like “12 * 7” or “5 km in mi”',
		`Press / or ${isMac ? '⌘K' : 'Ctrl K'} anywhere to search`
	]);
	let placeholderText = $state(DEFAULT_HINT);

	$effect(() => {
		if (typeof document === 'undefined') return;
		const hint = engineHint;
		if (!hintsRotate) {
			placeholderText = hint;
			return;
		}
		if (inlineOpen || query) return;
		return cycleHints(PLACEHOLDER_HINTS, (text) => (placeholderText = text), () => prefersReducedMotion.current);
	});

	// The engine's mark, drawn as a mask so it takes the bar's text colour
	// like the magnifier it replaces. A missing Simple Icons slug falls back
	// to the magnifier instead of a broken image.
	const engineIcon = $derived.by(() => {
		if (!engine?.icon) return null;
		const resolved = resolveIcon(engine.icon);
		return resolved?.mono || resolved?.colored || null;
	});
	let engineIconFailed = $state(false);
	$effect(() => {
		const url = engineIcon;
		engineIconFailed = false;
		if (!url || typeof Image === 'undefined') return;
		const probe = new Image();
		probe.onerror = () => {
			if (engineIcon === url) engineIconFailed = true;
		};
		probe.src = url;
	});

	// ── Launcher model ────────────────────────────────────────────
	// Everything the list shows is built here as sections of items. Each item
	// carries its own actions; actions[0] is what Enter does, actions[1] is
	// ⌘↵, and the ⌘K panel lists them all.
	const openAppsInNewTab = $derived($prefs.openInNewTab ?? false);

	// Only follow http(s) links, so a malformed app or bookmark URL can never
	// run as Holm itself.
	function safeUrl(url) {
		try {
			const u = new URL(url, window.location.href);
			return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
		} catch {
			return null;
		}
	}

	function openUrl(raw, newTab) {
		const url = raw && safeUrl(raw);
		if (!url) return;
		if (newTab) window.open(url, '_blank', 'noopener,noreferrer');
		else window.location.href = url;
	}

	async function copyText(text) {
		try { await navigator.clipboard.writeText(text); } catch {}
	}

	// Which value of the answer card was just copied, for its "Copied" label.
	// Tied to the query, so typing on clears it.
	let answerCopied = $state(null);
	let answerCopiedTimer;
	function copyAnswer(value, index) {
		copyText(value.copy);
		answerCopied = { index, query };
		clearTimeout(answerCopiedTimer);
		answerCopiedTimer = setTimeout(() => (answerCopied = null), 1500);
		inputEl?.focus();
	}

	function finish() {
		query = '';
		inlineOpen = false;
		panelOpen = false;
		inputEl?.blur();
	}

	// Only app opens feed frecency: they're the only keys it ranks, and
	// one-off result opens would otherwise evict app history.
	const noteOpen = (key) => { if (key.startsWith('app:')) recordOpen(key); };

	// A single result opens and leaves the list where it was, so the next one
	// is a click away; launching an app, "More in …" and the web search close it.
	function linkActions(key, url, newTabFirst, openLabel = 'Open', close = true) {
		const done = close ? finish : () => {};
		const open = { label: openLabel, run: () => { noteOpen(key); openUrl(url, newTabFirst); done(); } };
		const other = {
			label: newTabFirst ? 'Open in this tab' : 'Open in new tab',
			hint: '⌘ ↵',
			run: () => { noteOpen(key); openUrl(url, !newTabFirst); done(); }
		};
		const copy = { label: 'Copy link', hint: '⌘ ⇧ C', run: () => { copyText(url); done(); } };
		return [open, other, copy];
	}

	function appItem(app) {
		const key = `app:${app.id}`;
		let host = '';
		try { host = new URL(app.url).host; } catch {}
		return {
			key,
			title: app.name,
			subtitle: app.subtitle || host,
			appIcon: app.icon ?? null,
			accessory: 'App',
			url: app.url,
			actions: linkActions(key, app.url, openAppsInNewTab)
		};
	}

	function commandItem(a) {
		return {
			key: `cmd:${a.id}`,
			title: a.label,
			subtitle: a.bang ? `!${a.bang}${a.arg ? ' ' + a.arg : ''}` : '',
			svg: a.icon,
			accessory: 'Command',
			actions: [{ label: 'Run command', run: () => runAction(a) }]
		};
	}

	let frecency = $state({});
	$effect(() => {
		if (inlineOpen) frecency = frecencyScores();
	});

	const sections = $derived.by(() => {
		const q = (query || '').trim();
		const out = [];

		// Bang mode: only the matching commands.
		if (matchedActions.length) {
			out.push({ id: 'commands', label: 'Commands', items: matchedActions.map(commandItem) });
			return out;
		}
		// A bare or partial bang ("!", "!th"): list the commands it could
		// still become, so "!" doubles as the command list.
		if (q.startsWith('!')) {
			const m = q.match(/^!([a-zA-Z0-9_-]*)$/);
			if (!m) return out;
			const prefix = m[1].toLowerCase();
			const cmds = ACTIONS.filter((a) => a.bang.startsWith(prefix));
			if (cmds.length) out.push({ id: 'commands', label: 'Commands', items: cmds.map(commandItem) });
			return out;
		}

		// Nothing typed yet: recents first, then a few commands.
		if (!q) {
			const ranked = apps
				.map((a) => ({ a, f: frecency[`app:${a.id}`] || 0 }))
				.filter((x) => x.f > 0)
				.sort((x, y) => y.f - x.f)
				.slice(0, 6)
				.map((x) => x.a);
			const recent = ranked.length ? ranked : apps.slice(0, 6);
			out.push({ id: 'recent', label: ranked.length ? 'Recent' : 'Apps', items: recent.map(appItem) });
			const suggested = ['settings', 'wall', $prefs.theme === 'light' ? 'theme-dark' : 'theme-light'];
			out.push({
				id: 'commands',
				label: 'Commands',
				items: suggested.map((id) => ACTIONS.find((a) => a.id === id)).filter(Boolean).map(commandItem)
			});
			return out;
		}

		// Maths, conversions and times answer in place, above everything,
		// so Enter copies the answer.
		const answer = instantAnswer(q);
		if (answer) {
			// A bare "2ft" answers in more than one unit: Enter copies the
			// first, the actions panel offers each. Copying keeps the search
			// open, so it works as a calculator.
			const values = [{ ...answer.to, copy: answer.copy }, ...(answer.also || [])];
			out.push({
				id: 'answer',
				label: { math: 'Calculator', unit: 'Conversion', time: 'Time' }[answer.kind],
				layout: 'answer',
				items: [{
					key: 'answer',
					title: answer.to.value,
					subtitle: answer.from.value,
					answer,
					actions: values.map((v, i) => ({
						label: values.length > 1 ? `Copy ${v.value}` : 'Copy answer',
						run: () => copyAnswer(v, i)
					}))
				}]
			});
		}

		const scoredApps = apps
			.map((a) => ({
				a,
				s: bestScore(q, a.name, [a.subtitle, ...(a.tags || [])].filter(Boolean)) + Math.min(frecency[`app:${a.id}`] || 0, 10)
			}))
			// 45+ = substring or better; a letters-in-order match alone would
			// put a weak app above the web fallback that Enter should hit.
			.filter((x) => x.s >= 45)
			.sort((x, y) => y.s - x.s)
			.slice(0, 6);
		if (scoredApps.length) out.push({ id: 'apps', label: 'Apps', items: scoredApps.map((x) => appItem(x.a)) });

		const scoredCmds = ACTIONS
			.map((a) => ({ a, s: bestScore(q, a.label, a.keywords || []) }))
			.filter((x) => x.s >= 45)
			.sort((x, y) => y.s - x.s)
			.slice(0, 3);
		if (scoredCmds.length) out.push({ id: 'commands', label: 'Commands', items: scoredCmds.map((x) => commandItem(x.a)) });

		// Fallback: the web search, always last. The icon is grey so it does
		// not pull the eye away from apps and commands.
		if (q) {
			const fb = [];
			const webUrl = buildSearchUrl(engine, q);
			if (webUrl) {
				fb.push({
					key: 'web',
					title: `Search the web for “${q}”`,
					subtitle: engine?.name || 'Web',
					appIcon: engine?.icon ? resolveIcon(engine.icon) : undefined,
					iconStyle: 'grayed',
					svg: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>',
					url: webUrl,
					actions: linkActions('web', webUrl, true)
				});
			}
			if (fb.length) out.push({ id: 'fallbacks', label: 'Use “' + (q.length > 24 ? q.slice(0, 24) + '…' : q) + '” with…', items: fb });
		}
		return out;
	});

	const flatItems = $derived(sections.flatMap((s) => s.items));
	let selectedKey = $state(null);
	let panelOpen = $state(false);
	let panelIndex = $state(0);
	let resultsEl = $state();

	// Keep a valid selection. Until the user arrows away, it tracks the top
	// row, so results that arrive late (and sort above the fallbacks) take it.
	let userMoved = false;
	$effect(() => {
		const keys = flatItems.map((i) => i.key);
		const cur = untrack(() => selectedKey);
		if (!userMoved || !keys.includes(cur)) selectedKey = keys[0] ?? null;
	});
	$effect(() => {
		query;
		panelOpen = false;
		userMoved = false;
	});

	function moveSelection(delta) {
		const keys = flatItems.map((i) => i.key);
		if (!keys.length) return;
		const i = keys.indexOf(selectedKey);
		selectedKey = keys[(i + delta + keys.length) % keys.length];
		userMoved = true;
	}

	function runItem(item, e) {
		if (!item) return;
		const mod = e && (e.metaKey || e.ctrlKey);
		// Mouse: Cmd/Ctrl-click and middle-click mean "new tab", as on a link.
		if (item.url && e && 'button' in e && (mod || e.button === 1)) {
			noteOpen(item.key);
			openUrl(item.url, true);
			if (item.more || item.key === 'web' || item.key.startsWith('app:')) finish();
			return;
		}
		const action = mod && item.actions[1] ? item.actions[1] : item.actions[0];
		action?.run();
	}

	const isPaletteOpen = $derived(inlineOpen);

	// Desktop landing page: the first keystroke anywhere starts a search.
	function typeAnywhere(e) {
		if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key.length !== 1 || e.key === ' ' || e.key === '/') return;
		const el = document.activeElement;
		if (el && el !== document.body && el.tagName !== 'A' && el.tagName !== 'BUTTON') return;
		if (document.querySelector('[aria-modal="true"]')) return;
		if (window.matchMedia('(pointer: coarse)').matches) return;
		e.preventDefault();
		query = e.key;
		inputEl?.focus();
		inlineOpen = true;
		handleInput();
	}

	onMount(() => {
		safeTop = safeAreaTop();
		recomputeResultsMaxHeight();
		const onResize = () => {
			safeTop = safeAreaTop();
			recomputeResultsMaxHeight();
		};
		window.addEventListener('resize', onResize);

		// ?q= deep link (browser search engine / OpenSearch): open the
		// launcher pre-filled, then drop the parameter from the address bar.
		const params = new URLSearchParams(window.location.search);
		const q0 = params.get('q');
		if (q0) {
			query = q0;
			inlineOpen = true;
			inputEl?.focus();
			params.delete('q');
			const rest = params.toString();
			history.replaceState(history.state, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash);
		}

		function onClickOutside(e) {
			if (inlineOpen && containerEl && !containerEl.contains(e.target)) {
				inlineOpen = false;
				panelOpen = false;
			}
		}
		function onKeydown(e) {
			// ⌘K / Ctrl+K — open search from anywhere; inside the open
			// launcher it toggles the action panel instead.
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault();
				if (inlineOpen && document.activeElement === inputEl && selectedKey) {
					panelOpen = !panelOpen;
					return;
				}
				inputEl?.focus();
				inputEl?.select();
				inlineOpen = true;
				return;
			}
			if (e.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName) && !document.activeElement.isContentEditable) {
				e.preventDefault();
				inputEl?.focus();
				return;
			}
			typeAnywhere(e);
		}
		document.addEventListener('keydown', onKeydown);
		document.addEventListener('mousedown', onClickOutside);

		// The keyboard opening or closing changes how much room the results
		// have below the bar.
		const vv = window.visualViewport;
		const onViewport = () => recomputeResultsMaxHeight();
		vv?.addEventListener('resize', onViewport);
		vv?.addEventListener('scroll', onViewport);

		return () => {
			document.removeEventListener('keydown', onKeydown);
			document.removeEventListener('mousedown', onClickOutside);
			window.removeEventListener('resize', onResize);
			vv?.removeEventListener('resize', onViewport);
			vv?.removeEventListener('scroll', onViewport);
		};
	});

	// Recompute when the palette opens or closes (the lift and the bar's
	// bottom edge change). The first pass runs before paint: deferred to a
	// frame, the panel showed once at the old, shorter height and flashed a
	// scrollbar.
	$effect(() => {
		inlineOpen;
		untrack(recomputeResultsMaxHeight);
		requestAnimationFrame(recomputeResultsMaxHeight);
	});

	function handleSubmit(e) {
		// Enter usually runs the selected item (handleInputKeydown); a submit
		// gets here from the phone keyboard's Go with no result selected, so
		// it is a web search in the person's chosen engine.
		e.preventDefault();
		const q = (query || '').trim();
		if (!q) return;
		const url = buildSearchUrl(engine, q);
		if (url) openUrl(url, true);
		finish();
	}

	function handleFocus() {
		inlineOpen = true;
	}

	function handleInputKeydown(e) {
		if (resultsEl?.panelKey(e)) return;

		// Escape steps back one level: action panel, query, then close.
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			if (panelOpen) panelOpen = false;
			else if (query) query = '';
			else { inlineOpen = false; inputEl?.blur(); return; }
			// Still open, so the arrows must keep working: keyboard extensions
			// (e.g. Vimium) blur a text field on Escape. After this event, so
			// after their blur.
			setTimeout(() => inputEl?.focus({ preventScroll: true }), 0);
			return;
		}
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			inlineOpen = true;
			moveSelection(e.key === 'ArrowDown' ? 1 : -1);
			return;
		}
		// ⌘⇧C copies the selected item's link.
		if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
			const item = flatItems.find((i) => i.key === selectedKey);
			const copy = item?.actions.find((a) => a.label === 'Copy link');
			if (copy) { e.preventDefault(); copy.run(); }
			return;
		}
		if (e.key === 'Enter') {
			const item = flatItems.find((i) => i.key === selectedKey);
			if (item) {
				e.preventDefault();
				runItem(item, e);
			}
		}
	}

	// Auto-execute a no-arg action as soon as the bang is fully typed (no space needed),
	// provided no other bang could still extend this prefix (e.g. `!set` vs `!settings`).
	// Returns true when an action ran (and runAction has already cleared state),
	// so callers can skip any "reopen the palette" work that would otherwise
	// undo the blur/close (e.g. the search-active body dim staying on for !wall).
	function maybeAutoExecAction() {
		const s = (query || '').trimStart();
		const m = s.match(/^!([a-zA-Z0-9_-]+)\s*$/);
		if (!m) return false;
		const bang = m[1].toLowerCase();
		const hits = ACTIONS.filter((a) => a.bang === bang);
		if (!(hits.length === 1 && !hits[0].arg && !hits[0].manual)) return false;
		// Collision check — if another bang is a proper extension of this one, wait.
		const hasLongerBang = ACTIONS.some((a) => a.bang !== bang && a.bang.startsWith(bang));
		if (hasLongerBang) return false;
		runAction(hits[0]);
		return true;
	}

	function handleInput() {
		if (maybeAutoExecAction()) return;
		inlineOpen = true;
	}

	// Toggle a body class while the search palette is open so the rest of
	// the dashboard can dim/blur via CSS without fighting stacking contexts.
	// Ancestors of the search bar use `transform` (fade-in-up animation),
	// which creates a containing block and breaks `position: fixed` overlays
	// placed inside the component tree — hence the body-level class.
	$effect(() => {
		if (typeof document === 'undefined') return;
		if (inlineOpen) document.body.classList.add('search-active');
		else document.body.classList.remove('search-active');
		return () => document.body.classList.remove('search-active');
	});

	// On phones the open palette is pinned under the status bar by a lift
	// measured from where the bar sits in the page, so the page must not
	// scroll underneath it: a scroll carried the input up off the screen,
	// and the lift chasing it made the scroll stutter. Fixing the body at
	// its current offset freezes the page without a jump, and closing puts
	// the scroll position back. The results list still scrolls on its own.
	$effect(() => {
		if (!inlineOpen || !window.matchMedia('(max-width: 767px)').matches) return;
		const y = window.scrollY;
		const s = document.body.style;
		Object.assign(s, { position: 'fixed', top: `-${y}px`, left: '0', right: '0' });
		return () => {
			Object.assign(s, { position: '', top: '', left: '', right: '' });
			window.scrollTo(0, y);
		};
	});

	const listId = 'launcher-list';
	const emptyText = $derived(
		(query || '').trim().startsWith('!') ? 'No command by that name. Type ! on its own to see them all.' : ''
	);
</script>

<!-- Close when keyboard focus leaves the palette (Tab-out); click-outside is
     handled by onClickOutside. A null relatedTarget is a click on a
     non-focusable spot, which may be inside the panel, so it's ignored. -->
<div class="relative hero-search {isPaletteOpen ? 'is-open' : ''}" data-glass={glassLevel} bind:this={containerEl} style="--results-max-h: {resultsMaxHeight}px; --search-lift: {lift}px"
	onfocusout={(e) => { if (inlineOpen && e.relatedTarget && !containerEl.contains(e.relatedTarget)) { inlineOpen = false; panelOpen = false; } }}>
	<form
		class="hero-search-form relative flex items-center px-4 md:px-6"
		action={engine?.url}
		method="GET"
		target="_blank"
		role="search"
		onsubmit={handleSubmit}
	>
		{#if engineIcon && !engineIconFailed}
			<span class="search-engine-icon" style={`--engine-icon: url("${engineIcon}")`} aria-hidden="true"></span>
		{:else}
			<svg class="text-content-dim shrink-0 w-4 h-4 md:w-5 md:h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
		{/if}

		<input
			bind:this={inputEl}
			bind:value={query}
			type="text"
			name={engine?.param || 'q'}
			class="hero-search-input w-full h-[48px] md:h-[52px] bg-transparent border-none px-3 md:px-4 outline-none font-mono"
			placeholder={placeholderText}
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			enterkeyhint="go"
			role="combobox"
			aria-label={engine ? `Search ${engine.name}, apps and commands` : 'Search apps and commands'}
			aria-expanded={isPaletteOpen}
			aria-controls={listId}
			aria-autocomplete="list"
			aria-activedescendant={isPaletteOpen && selectedKey ? (panelOpen ? `${listId}-action-${panelIndex}` : `${listId}-${selectedKey}`) : undefined}
			onfocus={handleFocus}
			oninput={handleInput}
			onkeydown={handleInputKeydown}
		/>

		{#if query}
			<button type="button" class="clear-btn text-sm md:text-base bg-transparent border-none cursor-pointer px-1" aria-label="Clear search" onclick={() => { query = ''; inputEl?.focus(); }}>&times;</button>
		{:else}
			<kbd class="hero-search-kbd hidden md:inline-flex items-center gap-0.5 text-[0.7rem] py-1 px-2 rounded border font-mono shrink-0">{#if macKeys}<svg class="kbd-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Command"><path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3Z"/></svg>{:else}Ctrl&nbsp;{/if}K</kbd>
		{/if}
	</form>

	{#if isPaletteOpen}
		<SearchResults
			bind:this={resultsEl}
			{sections}
			{selectedKey}
			{panelOpen}
			bind:panelIndex
			{listId}
			{emptyText}
			onselect={(k) => { selectedKey = k; userMoved = true; }}
			onrun={runItem}
			onaction={(item, action) => { panelOpen = false; action.run(); }}
			answerCopied={answerCopied?.query === query ? answerCopied.index : -1}
			oncopyanswer={(item, i) => item.actions[i]?.run()}
			onpanel={() => { panelOpen = !panelOpen; inputEl?.focus(); }}
		/>
	{/if}
</div>
