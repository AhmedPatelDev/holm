// Minimal iCalendar parser for the Calendar service widget. Only the fields
// needed for card summaries are exposed: title, start/end, all-day, location
// and link. Recurrence is expanded for simple daily/weekly/monthly rules.

function unfold(text) {
	return String(text || '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n')
		.replace(/\n[ \t]/g, '');
}

function unescapeText(value) {
	return String(value || '')
		.replace(/\\n/gi, '\n')
		.replace(/\\,/g, ',')
		.replace(/\\;/g, ';')
		.replace(/\\\\/g, '\\');
}

function splitProperty(line) {
	const colon = line.indexOf(':');
	if (colon === -1) return null;
	const left = line.slice(0, colon);
	const value = line.slice(colon + 1);
	const [name, ...paramParts] = left.split(';');
	const params = {};
	for (const part of paramParts) {
		const eq = part.indexOf('=');
		if (eq === -1) continue;
		params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '');
	}
	return { name: name.toUpperCase(), params, value };
}

function parseDate(value, params = {}) {
	const raw = String(value || '').trim();
	if (!raw) return null;
	const dateOnly = params.VALUE === 'DATE' || /^\d{8}$/.test(raw);
	const isUtc = /Z$/i.test(raw);
	const clean = raw.replace(/Z$/i, '');
	if (dateOnly) {
		const m = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
		if (!m) return null;
		return { date: new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), allDay: true };
	}
	const m = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?$/);
	if (!m) return null;
	const parts = [
		Number(m[1]),
		Number(m[2]) - 1,
		Number(m[3]),
		Number(m[4]),
		Number(m[5]),
		Number(m[6] || 0)
	];
	const date = isUtc ? new Date(Date.UTC(...parts)) : new Date(...parts);
	return { date, allDay: false };
}

function parseDuration(value) {
	const m = String(value || '').match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
	if (!m) return 0;
	const sign = m[1] === '-' ? -1 : 1;
	const weeks = Number(m[2] || 0);
	const days = Number(m[3] || 0);
	const hours = Number(m[4] || 0);
	const minutes = Number(m[5] || 0);
	const seconds = Number(m[6] || 0);
	return sign * (((weeks * 7 + days) * 24 + hours) * 3600 + minutes * 60 + seconds) * 1000;
}

function parseRule(value) {
	const rule = {};
	for (const part of String(value || '').split(';')) {
		const [key, val] = part.split('=');
		if (key && val) rule[key.toUpperCase()] = val;
	}
	return rule;
}

function addFrequency(date, freq, count = 1) {
	const next = new Date(date.getTime());
	if (freq === 'DAILY') next.setDate(next.getDate() + count);
	else if (freq === 'WEEKLY') next.setDate(next.getDate() + 7 * count);
	else if (freq === 'MONTHLY') next.setMonth(next.getMonth() + count);
	else if (freq === 'YEARLY') next.setFullYear(next.getFullYear() + count);
	else return null;
	return next;
}

function expandRecurrence(event, windowStart, windowEnd) {
	if (!event.rrule || !event.start) return [event];
	const rule = event.rrule;
	const freq = rule.FREQ;
	if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return [event];
	const interval = Math.max(1, Number(rule.INTERVAL || 1));
	const count = rule.COUNT ? Number(rule.COUNT) : null;
	const until = rule.UNTIL ? parseDate(rule.UNTIL)?.date : null;
	const duration = Math.max(0, event.end.getTime() - event.start.getTime());
	const occurrences = [];

	let cursor = new Date(event.start.getTime());
	let generated = 0;
	// Avoid unbounded walks for calendars anchored years in the past.
	for (let i = 0; i < 800 && cursor && cursor.getTime() <= windowEnd.getTime(); i++) {
		generated++;
		if (count && generated > count) break;
		if (until && cursor.getTime() > until.getTime()) break;
		const end = new Date(cursor.getTime() + (event.allDay ? 86400000 : duration));
		if (end.getTime() > windowStart.getTime() && cursor.getTime() < windowEnd.getTime()) {
			occurrences.push({ ...event, start: new Date(cursor.getTime()), end });
		}
		cursor = addFrequency(cursor, freq, interval);
	}
	return occurrences;
}

export function parseEvents(text, { windowStart = new Date(Date.now() - 86400000), windowEnd = new Date(Date.now() + 14 * 86400000) } = {}) {
	const lines = unfold(text).split('\n');
	const events = [];
	let current = null;
	for (const line of lines) {
		if (!line) continue;
		if (line === 'BEGIN:VEVENT') {
			current = { rrule: null };
			continue;
		}
		if (line === 'END:VEVENT') {
			if (current?.start) {
				const end = current.end || new Date(current.start.getTime() + (current.allDay ? 86400000 : 3600000));
				const event = {
					start: current.start,
					end,
					allDay: !!current.allDay,
					summary: current.summary || '(Untitled event)',
					location: current.location || '',
					url: current.url || '',
					rrule: current.rrule
				};
				events.push(...expandRecurrence(event, windowStart, windowEnd));
			}
			current = null;
			continue;
		}
		if (!current) continue;
		const prop = splitProperty(line);
		if (!prop) continue;
		switch (prop.name) {
			case 'DTSTART': {
				const parsed = parseDate(prop.value, prop.params);
				if (parsed) {
					current.start = parsed.date;
					current.allDay = parsed.allDay;
				}
				break;
			}
			case 'DTEND': {
				const parsed = parseDate(prop.value, prop.params);
				if (parsed) current.end = parsed.date;
				break;
			}
			case 'DURATION':
				current.durationMs = parseDuration(prop.value);
				if (current.start && current.durationMs) current.end = new Date(current.start.getTime() + current.durationMs);
				break;
			case 'SUMMARY':
				current.summary = unescapeText(prop.value);
				break;
			case 'LOCATION':
				current.location = unescapeText(prop.value);
				break;
			case 'URL':
				current.url = unescapeText(prop.value);
				break;
			case 'RRULE':
				current.rrule = parseRule(prop.value);
				break;
		}
	}
	return events.sort((a, b) => a.start - b.start);
}

export function calendarSummary(events, now = new Date()) {
	const endOfToday = new Date(now);
	endOfToday.setHours(23, 59, 59, 999);
	const weekEnd = new Date(now.getTime() + 7 * 86400000);
	const live = events.filter((event) => event.end.getTime() > now.getTime());
	const today = live.filter((event) => event.start.getTime() <= endOfToday.getTime()).length;
	const week = live.filter((event) => event.start.getTime() <= weekEnd.getTime()).length;
	const next = live[0] || null;
	return { today, week, next };
}
