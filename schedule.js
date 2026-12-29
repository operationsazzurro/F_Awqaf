// Reads a schedule sheet (rows of cell values) into { rows, problems }. Two layouts are understood:
//   list: Mosque No. | Date | Cleaning type      (several "... date" columns are fine)
//   grid: Mosque No. | 1 | 2 | 3 ... 31          (any mark means cleaning is due that day)
// The zone may be a column, or stand in the sheet name or the title above the table ("Zone 1 - ...").
const text = (v) => v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).replace(/\s+/g, ' ').trim();
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');
const valid = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null; };

// Text dates are read day first. Without a year or month, the chosen month is used.
export function toDate(v, ym) {
  const s = text(v).toLowerCase(), [Y, M] = ym.split('-').map(Number); let m;
  const year = (y) => y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : Y;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return valid(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?$/.exec(s))) return valid(year(m[3]), +m[2], +m[1]);
  if ((m = /^(?:[a-z]+,? )?(\d{1,2})(?:st|nd|rd|th)?[ /-]*([a-z]{3})[a-z]*[ ,/-]*(\d{4}|\d{2})?$/.exec(s)) && MONTHS.includes(m[2])) return valid(year(m[3]), MONTHS.indexOf(m[2]) + 1, +m[1]);
  if ((m = /^(?:[a-z]+ )?(\d{1,2})(?: [a-z]+)?$/.exec(s))) return valid(Y, M, +m[1]);
  return null;
}
const isNo = (h) => /mosque ?(no|num|#)|^(no\.?|number)$/i.test(h);
const EMPTY = new Set(['', '-', '–', '0', 'no', 'off', 'n/a', 'false']);
const TICK = new Set(['1', 'x', 'y', 'yes', '✓', '✔', '√', '●', '•', 'true', 'p', 'ü']);
const nameKey = (v) => text(v).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const zoneIn = (s) => /\bzone[ _-]*(\d+)/i.exec(s)?.[1] || '';
const mosqueKey = (v) => (/\d+/.exec(text(v)) || [''])[0].replace(/^0+/, '');

export function readSchedule(sheets, ym, mosques) {
  const byNo = new Map(), rows = new Map(), problems = [], notes = [], zones = new Set();
  for (const m of mosques) byNo.set(mosqueKey(m.mosque_number), [...(byNo.get(mosqueKey(m.mosque_number)) || []), m]);
  let understood = false;
  for (const { name, grid } of sheets) {
    const h = grid.slice(0, 30).findIndex((r) => r?.some((c) => isNo(text(c))));
    if (h < 0) continue;
    const head = Array.from(grid[h], text), no = head.findIndex(isNo), zone = head.findIndex((x) => /^zone|^supervisor( \d*)?$/i.test(x)), nameCol = head.findIndex((x) => /mosque ?name|^mosque$/i.test(x));
    const above = [name, ...grid.slice(0, h).flatMap((r) => Array.from(r || [], text))], sheetZone = above.map(zoneIn).find(Boolean) || '';
    const title = above.slice(1).map((t) => /[a-z ]*cleaning/i.exec(t)?.[0].trim().toLowerCase()).find(Boolean) || 'cleaning', usual = title[0].toUpperCase() + title.slice(1, 80);
    const task = head.findIndex((x) => /type|task|activity|scope/i.test(x) || /^cleaning$/i.test(x));
    let dates = head.map((x, i) => i !== no && /date/i.test(x) ? { i, task: x.replace(/date/ig, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() } : null).filter(Boolean);
    if (dates.length === 1) dates[0].task = '';
    let days = [], first = h + 1;
    if (!dates.length) for (const r of [h, h + 1, h - 1]) { // day numbers may sit in a row beside the headings
      const found = Array.from(grid[r] || [], (c, i) => i === no || text(c) === '' ? null : { i, date: toDate(c, ym) }).filter((c) => c?.date?.startsWith(ym));
      if (found.length >= 5 && new Set(found.map((c) => c.date)).size === found.length) { days = found; first = Math.max(h, r) + 1; break; }
    }
    if (!dates.length && !days.length) continue;
    understood = true;
    for (let i = first; i < grid.length; i++) {
      const r = grid[i] || [], raw = text(r[no]);
      if (!raw) continue;
      const jobs = [], bad = (t) => problems.push(`${sheets.length > 1 ? `${name}, ` : ''}row ${i + 1}: ${t}`);
      for (const c of dates) {
        const v = text(r[c.i]); if (EMPTY.has(v.toLowerCase())) continue;
        const d = toDate(r[c.i], ym);
        if (!d) bad(`date "${v}" could not be read`);
        else if (!d.startsWith(ym)) bad(`date ${d} is not in the chosen month`);
        else jobs.push([d, [task >= 0 && text(r[task]), c.task].filter(Boolean).join(', ') || usual]);
      }
      for (const c of days) { const v = text(r[c.i]); if (!EMPTY.has(v.toLowerCase())) jobs.push([c.date, TICK.has(v.toLowerCase()) ? (task >= 0 && text(r[task])) || usual : v]); }
      if (!jobs.length) continue;
      const z = zone >= 0 && mosqueKey(r[zone]) || sheetZone, label = nameCol >= 0 ? text(r[nameCol]) : '';
      // a mosque without a number is found by its name
      let hit = mosqueKey(raw) ? byNo.get(mosqueKey(raw)) || [] : mosques.filter((m) => label && !mosqueKey(m.mosque_number) && nameKey(m.name) === nameKey(label));
      if (!hit.length) { bad(`mosque ${raw}${label ? ` (${label})` : ''} is not in the mosque list`); continue; }
      if (hit.length > 1 && z) hit = hit.filter((m) => mosqueKey(m.zone) === z);
      if (hit.length !== 1) { bad(`mosque ${raw} is in the mosque list more than once; add its zone`); continue; }
      if (z && mosqueKey(hit[0].zone) !== z) notes.push(`mosque ${raw} (${hit[0].name}) is in the Zone ${z} schedule, but in ${hit[0].zone} in the mosque list`);
      zones.add(z ? mosques.find((m) => mosqueKey(m.zone) === z)?.zone || hit[0].zone : hit[0].zone);
      for (const [d, t] of jobs) { const e = { mosque_id: hit[0].id, work_date: d, task: t.slice(0, 80) }; rows.set(`${e.mosque_id}|${d}|${e.task}`, e); }
    }
  }
  return { rows: [...rows.values()], problems, notes, zones: [...zones].sort(), understood };
}
