// Host telemetry for the admin-only System Telemetry widget.
//
// CPU comes from os.cpus() deltas (Linux /proc/stat is exposed the same way),
// RAM from /proc/meminfo when available and os.* otherwise, and NVIDIA GPU
// data from nvidia-smi. A missing nvidia-smi is normal in many containers, so
// that part reports available: false instead of failing the whole endpoint.

import { execFile } from 'child_process';
import { readFileSync } from 'fs';
import os from 'os';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const NVIDIA_QUERY = [
	'utilization.gpu',
	'memory.used',
	'memory.total',
	'temperature.gpu',
	'name'
].join(',');
const NVIDIA_TIMEOUT = 2_500;
const CACHE_MS = 1_500;

let previousCpu = cpuTimes();
let statsCache = { at: 0, value: null, pending: null };
let gpuCache = { at: 0, value: null, pending: null };

function cpuTimes() {
	let idle = 0;
	let total = 0;
	const cores = os.cpus().map((cpu) => {
		const t = cpu.times;
		const coreTotal = t.user + t.nice + t.sys + t.idle + t.irq;
		idle += t.idle;
		total += coreTotal;
		return { idle: t.idle, total: coreTotal };
	});
	return { idle, total, cores };
}

function cpuPercent(previous, current) {
	const total = current.total - previous.total;
	const idle = current.idle - previous.idle;
	if (total <= 0) return 0;
	return Math.max(0, Math.min(100, (1 - idle / total) * 100));
}

function round(value, digits = 0) {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

function readMemory() {
	let total = 0;
	let available = 0;
	try {
		const text = readFileSync('/proc/meminfo', 'utf8');
		const kb = (key) => Number(text.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'))?.[1] || 0);
		total = kb('MemTotal') * 1024;
		available = kb('MemAvailable') * 1024;
		// MemAvailable is missing on kernels older than 3.14.
		if (!available) available = (kb('MemFree') + kb('Buffers') + kb('Cached')) * 1024;
	} catch {
		total = os.totalmem();
		available = os.freemem();
	}
	if (!total) return { total: 0, used: 0, available: 0, percent: 0, totalGb: 0, usedGb: 0 };
	const used = Math.max(0, total - available);
	return {
		total,
		used,
		available,
		percent: round((used / total) * 100),
		totalGb: round(total / 1024 ** 3, 1),
		usedGb: round(used / 1024 ** 3, 1)
	};
}

function numberOrNull(value) {
	const text = String(value ?? '').trim();
	// nvidia-smi prints [N/A] for fields a card does not report.
	if (!text || !/\d/.test(text)) return null;
	const n = Number(text.replace(/[^\d.-]/g, ''));
	return Number.isFinite(n) ? n : null;
}

async function queryGpu() {
	try {
		const { stdout } = await execFileAsync(
			'nvidia-smi',
			['--query-gpu=' + NVIDIA_QUERY, '--format=csv,noheader,nounits'],
			{ timeout: NVIDIA_TIMEOUT, windowsHide: true, maxBuffer: 1024 * 1024 }
		);
		const rows = String(stdout)
			.split(/\r?\n/)
			.map((line) => line.split(',').map((part) => part.trim()))
			.filter((parts) => parts.length >= 5);
		if (!rows.length) return { available: false };

		const gpus = rows.map(([utilization, used, total, temperature, name]) => ({
			name: name || 'NVIDIA GPU',
			utilization: numberOrNull(utilization),
			memoryUsed: numberOrNull(used),
			memoryTotal: numberOrNull(total),
			temperature: numberOrNull(temperature)
		}));
		const utils = gpus.map((g) => g.utilization).filter((n) => Number.isFinite(n));
		const used = gpus.map((g) => g.memoryUsed).filter((n) => Number.isFinite(n));
		const totals = gpus.map((g) => g.memoryTotal).filter((n) => Number.isFinite(n));
		const temps = gpus.map((g) => g.temperature).filter((n) => Number.isFinite(n));
		return {
			available: true,
			count: gpus.length,
			name: [...new Set(gpus.map((g) => g.name))].join(', '),
			utilization: utils.length ? round(utils.reduce((a, b) => a + b, 0) / utils.length) : null,
			memoryUsed: used.length ? used.reduce((a, b) => a + b, 0) : null,
			memoryTotal: totals.length ? totals.reduce((a, b) => a + b, 0) : null,
			temperature: temps.length ? Math.max(...temps) : null,
			gpus
		};
	} catch {
		// nvidia-smi missing, no GPU, or the driver is temporarily unavailable.
		return { available: false };
	}
}

function cachedGpu() {
	const now = Date.now();
	if (gpuCache.value && now - gpuCache.at < CACHE_MS) return Promise.resolve(gpuCache.value);
	if (gpuCache.pending) return gpuCache.pending;
	gpuCache.pending = queryGpu()
		.then((value) => {
			gpuCache = { at: Date.now(), value, pending: null };
			return value;
		})
		.catch(() => {
			gpuCache = { at: Date.now(), value: { available: false }, pending: null };
			return gpuCache.value;
		});
	return gpuCache.pending;
}

async function collect() {
	const current = cpuTimes();
	const cpu = cpuPercent(previousCpu, current);
	const perCore = current.cores.map((core, index) => {
		const before = previousCpu.cores[index];
		return before ? round(cpuPercent(before, core)) : 0;
	});
	previousCpu = current;

	const load = os.loadavg().map((value) => round(value, 2));
	const gpu = await cachedGpu();

	return {
		cpu: {
			percent: round(cpu),
			cores: current.cores.length,
			load,
			perCore
		},
		ram: readMemory(),
		gpu,
		uptime: Math.round(os.uptime()),
		timestamp: Date.now()
	};
}

/** Latest host telemetry. Cheap to poll: GPU and whole snapshots are briefly cached. */
export function getSystemStats() {
	const now = Date.now();
	if (statsCache.value && now - statsCache.at < CACHE_MS) return Promise.resolve(statsCache.value);
	if (statsCache.pending) return statsCache.pending;
	statsCache.pending = collect()
		.then((value) => {
			statsCache = { at: Date.now(), value, pending: null };
			return value;
		})
		.catch((err) => {
			statsCache = { at: 0, value: null, pending: null };
			throw err;
		});
	return statsCache.pending;
}
