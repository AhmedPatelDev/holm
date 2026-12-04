import { writable, get } from 'svelte/store';
import { browser } from '$app/environment';

// Client cache of /api/service-widgets. Only metric labels and values arrive
// here; credentials and upstream URLs stay server-side.
function createServiceWidgetsStore() {
	const state = writable({ loaded: false, loading: false, error: '', widgets: {} });
	let inflight = null;
	let stopTimer = null;
	let stopListeners = null;

	async function fetchAndSet() {
		try {
			const res = await fetch('/api/service-widgets', { headers: { accept: 'application/json' } });
			if (res.status === 401) {
				state.set({ loaded: true, loading: false, error: '', widgets: {} });
				return;
			}
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			state.set({ loaded: true, loading: false, error: '', widgets: data.widgets || {} });
		} catch (error) {
			// Keep the last good values visible and retry on the next poll.
			state.update((value) => ({
				...value,
				loaded: true,
				loading: false,
				error: error.message || 'Could not load service widgets'
			}));
		} finally {
			inflight = null;
		}
	}

	async function load({ force = false } = {}) {
		if (!browser) return;
		const current = get(state);
		if (current.loaded && !force) return;
		if (inflight) return inflight;
		state.update((value) => ({ ...value, loading: !value.loaded }));
		inflight = fetchAndSet();
		return inflight;
	}

	function refresh() {
		return load({ force: true });
	}

	function startPolling({ intervalMs = 60_000 } = {}) {
		if (!browser) return () => {};
		if (stopTimer) return stopListeners;
		// Force a fresh read when the Dashboard opens. Otherwise a widget that
		// was disabled while this tab was closed would linger in the client
		// cache until the first interval tick.
		refresh();
		const timer = setInterval(() => refresh(), intervalMs);
		const onVisible = () => {
			if (!document.hidden) refresh();
		};
		const onChanged = () => refresh();
		document.addEventListener('visibilitychange', onVisible);
		window.addEventListener('holm:service-widgets-changed', onChanged);
		stopTimer = timer;
		stopListeners = () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
			window.removeEventListener('holm:service-widgets-changed', onChanged);
			stopTimer = null;
			stopListeners = null;
		};
		return stopListeners;
	}

	return { subscribe: state.subscribe, load, refresh, startPolling };
}

export const serviceWidgets = createServiceWidgetsStore();
