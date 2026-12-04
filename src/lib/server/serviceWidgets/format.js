// Display formatting shared by service widget fetchers.

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

export function formatNumber(value) {
	const n = Number(value);
	if (!Number.isFinite(n)) return String(value ?? '—');
	return new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(n);
}

export function formatBytes(value, { perSecond = false } = {}) {
	const n = Number(value);
	if (!Number.isFinite(n) || n < 0) return '—';
	let v = n;
	let unit = 0;
	while (v >= 1024 && unit < UNITS.length - 1) {
		v /= 1024;
		unit++;
	}
	const digits = v >= 100 || unit === 0 ? 0 : v >= 10 ? 1 : 2;
	return `${v.toFixed(digits).replace(/\.0+$/, '')} ${UNITS[unit]}${perSecond ? '/s' : ''}`;
}

export function formatRate(bytesPerSecond) {
	const n = Number(bytesPerSecond);
	if (!Number.isFinite(n)) return '—';
	return formatBytes(n, { perSecond: true });
}

export function formatDuration(seconds) {
	const n = Number(seconds);
	if (!Number.isFinite(n) || n < 0) return '—';
	if (n < 60) return `${Math.round(n)}s`;
	if (n < 3600) {
		const m = Math.floor(n / 60);
		const s = Math.round(n % 60);
		return s ? `${m}m ${s}s` : `${m}m`;
	}
	if (n < 86400) {
		const h = Math.floor(n / 3600);
		const m = Math.floor((n % 3600) / 60);
		return m ? `${h}h ${m}m` : `${h}h`;
	}
	const d = Math.floor(n / 86400);
	const h = Math.floor((n % 86400) / 3600);
	return h ? `${d}d ${h}h` : `${d}d`;
}

export function formatClock(ms) {
	return new Intl.DateTimeFormat('en-US', {
		hour: 'numeric',
		minute: '2-digit'
	}).format(new Date(ms));
}
