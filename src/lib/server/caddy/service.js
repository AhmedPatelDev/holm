// Server-side disk-backed Caddyfile management and reload pipeline:
//   1. Single source of truth for Base config: <caddyfile_dir>/Caddyfile.base on disk
//   2. Compile strictly from scratch: Caddyfile.base + existing enabled raw app blocks
//   3. Validate via POST /adapt (Content-Type: text/caddyfile) before touching disk or live Caddy
//   4. Write Caddyfile.base (when updated), write .bak backup, write compiled Caddyfile
//   5. Live reload via POST /load (Content-Type: text/caddyfile, Cache-Control: must-revalidate)
//      with automatic disk rollback if /load fails.

import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	unlinkSync,
	writeFileSync
} from 'fs';
import { dirname, join, resolve } from 'path';
import {
	DEFAULT_CADDYFILE_PATH,
	compileCaddyfile,
	stripManagedRoutesSection
} from '../../caddy.js';
import { caddyAdapt, caddyLoad, caddyTestConnection } from './client.js';

let deployLock = Promise.resolve();
function withCaddyLock(fn) {
	const run = deployLock.then(() => fn());
	deployLock = run.catch(() => {});
	return run;
}

const defaultClient = {
	adapt: caddyAdapt,
	load: caddyLoad,
	testConnection: caddyTestConnection
};

function canWritePath(targetPath) {
	try {
		if (existsSync(targetPath)) {
			accessSync(targetPath, constants.W_OK);
			return true;
		}
		accessSync(dirname(targetPath), constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

export function resolveBaseCaddyfilePath(caddyfilePath = DEFAULT_CADDYFILE_PATH) {
	const resolved = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
	return join(dirname(resolved), 'Caddyfile.base');
}

export function resolveFallbackBackupPath(dbPath = process.env.DATABASE_PATH || './data/holm.db') {
	return join(dirname(resolve(dbPath)), 'Caddyfile.bak');
}

function statFile(filePath) {
	try {
		const info = statSync(filePath);
		return {
			path: filePath,
			exists: true,
			bytes: info.size,
			modified: info.mtime.toISOString()
		};
	} catch {
		return { path: filePath, exists: false };
	}
}

/** Report disk status for both the compiled Caddyfile and its sibling Caddyfile.base. */
export function inspectCaddyfilePath(caddyfilePath = DEFAULT_CADDYFILE_PATH) {
	const resolved = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
	const basePath = resolveBaseCaddyfilePath(resolved);
	const exists = existsSync(resolved);
	const baseExists = existsSync(basePath);
	const siblingBackup = statFile(`${resolved}.bak`);
	const fallbackBackup = statFile(resolveFallbackBackupPath());
	const backup = siblingBackup.exists
		? siblingBackup
		: fallbackBackup.exists
			? fallbackBackup
			: siblingBackup;

	return {
		path: resolved,
		exists,
		writable: canWritePath(resolved),
		basePath,
		baseExists,
		baseWritable: canWritePath(basePath),
		backup
	};
}

function normalizeBaseText(content) {
	const cleaned = stripManagedRoutesSection(String(content ?? '')).replace(/\r\n/g, '\n');
	return cleaned.trim() ? `${cleaned.trimEnd()}\n` : '';
}

/**
 * Read `<caddyfile_dir>/Caddyfile.base` directly from disk.
 * If `Caddyfile.base` does not exist yet on initial setup, automatically seed
 * it from the existing compiled Caddyfile (stripping any managed-routes section
 * so app blocks are never duplicated into Base).
 */
export function readOrSeedBaseCaddyfile(caddyfilePath = DEFAULT_CADDYFILE_PATH) {
	const targetPath = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
	const basePath = resolveBaseCaddyfilePath(targetPath);

	if (existsSync(basePath)) {
		try {
			const content = readFileSync(basePath, 'utf8').replace(/\r\n/g, '\n');
			return {
				ok: true,
				content,
				basePath,
				seeded: false,
				exists: true,
				writable: canWritePath(basePath)
			};
		} catch (err) {
			return {
				ok: false,
				status: err?.code === 'EACCES' ? 403 : 500,
				basePath,
				content: '',
				seeded: false,
				error: `Could not read Base Caddyfile at ${basePath} (${err?.code || err?.message || 'read failed'}).`
			};
		}
	}

	if (existsSync(targetPath)) {
		let stripped = '';
		try {
			stripped = normalizeBaseText(readFileSync(targetPath, 'utf8'));
		} catch (err) {
			return {
				ok: false,
				status: err?.code === 'EACCES' ? 403 : 500,
				basePath,
				content: '',
				seeded: false,
				error: `Could not read existing Caddyfile at ${targetPath} to seed ${basePath} (${err?.code || err?.message || 'read failed'}).`
			};
		}

		let seedWriteError = null;
		try {
			mkdirSync(dirname(basePath), { recursive: true });
			writeFileSync(basePath, stripped, 'utf8');
		} catch (err) {
			seedWriteError = `Could not write initial ${basePath} (${err?.code || err?.message || 'write failed'}). Ensure the directory ${dirname(basePath)} is mounted writable.`;
		}

		return {
			ok: true,
			content: stripped,
			basePath,
			seeded: true,
			seedWriteError,
			exists: existsSync(basePath),
			writable: canWritePath(basePath)
		};
	}

	return {
		ok: true,
		content: '',
		basePath,
		seeded: false,
		exists: false,
		writable: canWritePath(basePath)
	};
}

/** Write `<caddyfile_dir>/Caddyfile.base` directly to disk without reloading Caddy. */
export function writeBaseCaddyfileToDisk(caddyfilePath = DEFAULT_CADDYFILE_PATH, baseContent = '') {
	const basePath = resolveBaseCaddyfilePath(caddyfilePath);
	const normalized = normalizeBaseText(baseContent);
	try {
		mkdirSync(dirname(basePath), { recursive: true });
		writeFileSync(basePath, normalized, 'utf8');
		return { ok: true, basePath, content: normalized };
	} catch (err) {
		return {
			ok: false,
			status: err?.code === 'EACCES' || err?.code === 'EROFS' ? 403 : 500,
			basePath,
			error: `Could not write Base Caddyfile at ${basePath} (${err?.code || err?.message || 'write failed'}). Ensure ${dirname(basePath)} is mounted writable.`
		};
	}
}

function writeBackupFile(targetPath, previousContent) {
	const siblingBackup = `${targetPath}.bak`;
	try {
		writeFileSync(siblingBackup, previousContent, 'utf8');
		return siblingBackup;
	} catch {
		const fallbackBackup = resolveFallbackBackupPath();
		mkdirSync(dirname(fallbackBackup), { recursive: true });
		writeFileSync(fallbackBackup, previousContent, 'utf8');
		return fallbackBackup;
	}
}

/**
 * Full server-side Compile → Validate (/adapt) → Backup (.bak) → Write → Reload (/load) pipeline.
 *
 * When `baseCaddyfile` is omitted, reads `<dir>/Caddyfile.base` fresh from disk.
 * When `writeBase` is true, persists `baseCaddyfile` to `<dir>/Caddyfile.base`
 * after `/adapt` validation succeeds (and rolls it back if `/load` fails).
 */
export async function compileAndDeployCaddyfile({
	baseCaddyfile = undefined,
	routes = [],
	adminUrl,
	caddyfilePath = DEFAULT_CADDYFILE_PATH,
	appOrder = null,
	writeBase = false,
	client = defaultClient
}) {
	return withCaddyLock(async () => {
		const targetPath = resolve(String(caddyfilePath || DEFAULT_CADDYFILE_PATH).trim());
		const basePath = resolveBaseCaddyfilePath(targetPath);

		let baseText;
		if (typeof baseCaddyfile === 'string') {
			baseText = normalizeBaseText(baseCaddyfile);
		} else {
			const loaded = readOrSeedBaseCaddyfile(targetPath);
			if (!loaded.ok) {
				return {
					ok: false,
					status: loaded.status || 500,
					stage: 'read-base',
					error: loaded.error,
					errors: [{ message: loaded.error }],
					warnings: []
				};
			}
			baseText = loaded.content;
		}

		const compiled = compileCaddyfile(baseText, routes, { appOrder });

		// Step 1: Validate via POST /adapt before touching disk or live Caddy.
		let adaptWarnings = [];
		try {
			const adaptResult = await client.adapt(compiled, adminUrl);
			adaptWarnings = Array.isArray(adaptResult?.warnings) ? adaptResult.warnings : [];
		} catch (err) {
			return {
				ok: false,
				status: err?.status || 422,
				stage: 'adapt',
				error: err?.message || 'Caddyfile validation failed.',
				errors:
					Array.isArray(err?.errors) && err.errors.length
						? err.errors
						: [{ message: err?.message || 'Caddyfile validation failed.' }],
				warnings: Array.isArray(err?.warnings) ? err.warnings : [],
				compiled
			};
		}

		// Step 2: Persist Caddyfile.base (if requested), write .bak backup, and write compiled Caddyfile.
		const targetExisted = existsSync(targetPath);
		const baseExisted = existsSync(basePath);
		let previousTarget = null;
		let previousBase = null;
		let backupPath = null;

		try {
			if (writeBase) {
				if (baseExisted) previousBase = readFileSync(basePath, 'utf8');
				mkdirSync(dirname(basePath), { recursive: true });
				writeFileSync(basePath, baseText, 'utf8');
			}
			if (targetExisted) {
				previousTarget = readFileSync(targetPath, 'utf8');
				backupPath = writeBackupFile(targetPath, previousTarget);
			} else {
				mkdirSync(dirname(targetPath), { recursive: true });
			}
			writeFileSync(targetPath, compiled, 'utf8');
		} catch (err) {
			// Restore Caddyfile.base if writing the compiled target failed afterwards.
			if (writeBase) {
				try {
					if (baseExisted && previousBase !== null) writeFileSync(basePath, previousBase, 'utf8');
					else if (!baseExisted && existsSync(basePath)) unlinkSync(basePath);
				} catch {
					/* best-effort rollback */
				}
			}
			const writeMsg = `Could not write Caddyfile at ${targetPath} (${err?.code || err?.message || 'write failed'}).`;
			return {
				ok: false,
				status: err?.code === 'EACCES' || err?.code === 'EROFS' ? 403 : 500,
				stage: 'write',
				error: writeMsg,
				errors: [{ message: writeMsg }],
				warnings: adaptWarnings,
				compiled
			};
		}

		// Step 3: Trigger live reload via POST /load (replaces Caddy's entire active config).
		try {
			await client.load(compiled, adminUrl);
		} catch (err) {
			let rolledBack = false;
			try {
				if (targetExisted && previousTarget !== null) {
					writeFileSync(targetPath, previousTarget, 'utf8');
				} else if (!targetExisted && existsSync(targetPath)) {
					unlinkSync(targetPath);
				}
				if (writeBase) {
					if (baseExisted && previousBase !== null) {
						writeFileSync(basePath, previousBase, 'utf8');
					} else if (!baseExisted && existsSync(basePath)) {
						unlinkSync(basePath);
					}
				}
				rolledBack = true;
			} catch {
				rolledBack = false;
			}

			return {
				ok: false,
				status: err?.status || 502,
				stage: 'load',
				rolledBack,
				error: err?.message || 'Caddy reload failed.',
				errors:
					Array.isArray(err?.errors) && err.errors.length
						? err.errors
						: [{ message: err?.message || 'Caddy reload failed.' }],
				warnings: [
					...adaptWarnings,
					...(Array.isArray(err?.warnings) ? err.warnings : [])
				],
				compiled
			};
		}

		return {
			ok: true,
			compiled,
			baseCaddyfile: baseText,
			basePath,
			backupPath,
			warnings: adaptWarnings,
			file: inspectCaddyfilePath(targetPath)
		};
	});
}
