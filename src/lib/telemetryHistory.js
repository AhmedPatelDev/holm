// The sparkline frame stays visible before the first poll and while jumping
// between Portal and Dashboard, so seed a full ring buffer and keep it in the
// Dashboard parent instead of the telemetry widget.
export const SPARK_HISTORY = 24;

export function createTelemetryHistory(value = 0) {
	const seed = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
	return {
		cpu: Array(SPARK_HISTORY).fill(seed),
		gpu: Array(SPARK_HISTORY).fill(seed),
		ram: Array(SPARK_HISTORY).fill(seed)
	};
}
