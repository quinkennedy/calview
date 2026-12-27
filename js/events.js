/**
 * events.js — Event segment algorithm + DragTracker
 */

// ── Date utilities ─────────────────────────────────────────────────────────────

/** Parse "YYYY-MM-DD" → Date (UTC midnight). */
export function parseDate(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** Format Date → "YYYY-MM-DD". */
export function formatDate(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Add N days to a date string, return new date string. */
export function addDays(dateStr, n) {
  const d = parseDate(dateStr);
  d.setUTCDate(d.getUTCDate() + n);
  return formatDate(d);
}

/** Return true if dateStr is within [a, b] inclusive (strings compared lexicographically). */
export function isBetween(dateStr, a, b) {
  return dateStr >= a && dateStr <= b;
}

/** Day of year (1-based). */
export function getDayOfYear(d) {
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor((d.getTime() - start) / 86400000) + 1;
}

/** ISO week number (1-53). */
export function getISOWeek(d) {
  const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // Adjust to nearest Thursday
  tmp.setUTCDate(tmp.getUTCDate() + 4 - (tmp.getUTCDay() || 7));
  const yearStart = Date.UTC(tmp.getUTCFullYear(), 0, 1);
  return Math.ceil(((tmp.getTime() - yearStart) / 86400000 + 1) / 7);
}

/** Generate a simple unique id. */
export function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// ── Event segment algorithm ────────────────────────────────────────────────────

/**
 * Compute event bar segments for every day in the grid.
 * Returns Map<dateStr, Segment[]> — segments sorted by lane.
 *
 * Events with a `layerId` (from imported layers) get lanes only after all default
 * events, so toggling a layer never moves the default layer's bars.
 *
 * In column-major layouts consecutive days run downwards, so multi-day events are
 * flagged `vertical`. Vertical and horizontal bars have independent lanes.
 *
 * Segment = { eventId, layerId, name, color, role, lane, vertical, isStart }
 * role = "single" | "start" | "end" | "middle"
 */
export function getEventSegments(events, allDays, daysPerAxis, axisDirection) {
  // With one day per column, consecutive days still sit side by side
  const isColumnLayout = axisDirection === 'column' && daysPerAxis > 1;

  // Build fast date→index lookup
  const dayIndex = new Map(allDays.map((d, i) => [d, i]));

  // Initialize result map
  const byDate = new Map();
  for (const d of allDays) byDate.set(d, []);

  // Sort events by start date for deterministic lane assignment
  const sorted = [...events].sort((a, b) =>
    Boolean(a.layerId) - Boolean(b.layerId) || a.startDate.localeCompare(b.startDate));

  // axisOccupancy[axisIdx] = [{ lane, vertical, startDate, endDate }]
  const axisOccupancy = [];

  for (const evt of sorted) {
    // Find overlapping days (only those in the grid)
    const eventDays = allDays.filter(d => isBetween(d, evt.startDate, evt.endDate));
    if (eventDays.length === 0) continue;

    const vertical = isColumnLayout && evt.startDate !== evt.endDate;

    // Group days by axis index
    const groups = groupByAxis(eventDays, dayIndex, daysPerAxis);

    for (const { axisIdx, days } of groups) {
      if (!axisOccupancy[axisIdx]) axisOccupancy[axisIdx] = [];

      const sameDirection = axisOccupancy[axisIdx].filter(o => o.vertical === vertical);
      const lane = (evt.lane != null) ? evt.lane : findFreeLane(sameDirection, days[0], days[days.length - 1]);
      axisOccupancy[axisIdx].push({ lane, vertical, startDate: days[0], endDate: days[days.length - 1] });

      for (let i = 0; i < days.length; i++) {
        const day = days[i];
        const isEventStart = day === evt.startDate;
        const isEventEnd   = day === evt.endDate;
        const leftRound    = isEventStart;
        const rightRound   = isEventEnd;

        let role;
        if (leftRound && rightRound)    role = 'single';
        else if (leftRound)             role = 'start';
        else if (rightRound)            role = 'end';
        else                            role = 'middle';

        byDate.get(day).push({
          eventId: evt.id,
          layerId: evt.layerId,
          name:    evt.name,
          color:   evt.color,
          role,
          lane,
          vertical,
          isStart: i === 0,
        });
      }
    }
  }

  // Sort each day's segments by lane
  for (const segs of byDate.values()) {
    segs.sort((a, b) => a.lane - b.lane);
  }

  return byDate;
}

function groupByAxis(eventDays, dayIndex, daysPerAxis) {
  const groups = new Map(); // axisIdx → days[]
  for (const day of eventDays) {
    const idx = dayIndex.get(day);
    if (idx === undefined) continue;
    const axisIdx = Math.floor(idx / daysPerAxis);
    if (!groups.has(axisIdx)) groups.set(axisIdx, []);
    groups.get(axisIdx).push(day);
  }
  return [...groups.entries()].map(([axisIdx, days]) => ({ axisIdx, days }));
}

function findFreeLane(occupancy, segStartDate, segEndDate) {
  const occupied = new Set(
    occupancy.filter(o => o.endDate >= segStartDate && o.startDate <= segEndDate).map(o => o.lane)
  );
  let lane = 0;
  while (occupied.has(lane)) lane++;
  return lane;
}

// ── DragTracker ────────────────────────────────────────────────────────────────

/**
 * Tracks click/drag selection across day cells.
 *
 * A plain click or drag selects one range and completes on mouse-up. With Ctrl (or Cmd)
 * held, each click or drag adds a separate range, clicking a selected day removes its
 * range, and the selection completes when the key is released. Escape cancels.
 *
 * Calls onSelect(ranges, dates): ranges = [{ startDate, endDate }] in date order,
 * dates = every selected date, without duplicates.
 */
export class DragTracker {
  constructor(root, getAllDays, onSelect) {
    this._root = root;
    this._getAllDays = getAllDays;
    this._onSelect = onSelect;
    this._ranges = [];    // completed ranges of a multi-selection in progress
    this._start = null;   // set only while the mouse button is down
    this._current = null;

    this._listeners = new AbortController();
    const options = { signal: this._listeners.signal };
    root.addEventListener('mousedown', e => this._handleMouseDown(e), options);
    root.addEventListener('mouseover', e => this._handleMouseOver(e), options);
    document.addEventListener('mouseup', e => this._handleMouseUp(e), options);
    document.addEventListener('keyup', e => this._handleKeyUp(e), options);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') this._reset(); }, options);
  }

  destroy() {
    this._reset();
    this._listeners.abort();
  }

  _handleMouseDown(e) {
    // Only left-button drags
    if (e.button !== 0) return;
    const multi = isMultiSelect(e);
    // Clicks on event bars open the event, unless picking days
    if (!multi && e.target.closest('.event-bar')) return;

    const cell = e.target.closest('.day-cell');
    if (!cell) return;

    e.preventDefault(); // prevent text selection
    const date = cell.dataset.date;

    if (!multi) {
      this._ranges = [];
    } else {
      const remaining = this._ranges.filter(r => !isBetween(date, r.startDate, r.endDate));
      if (remaining.length < this._ranges.length) {
        this._ranges = remaining;
        this._updateHighlight();
        return;
      }
    }

    this._start = this._current = date;
    this._updateHighlight();
  }

  _handleMouseOver(e) {
    if (!this._start) return;
    const cell = e.target.closest('.day-cell');
    if (!cell || cell.dataset.date === this._current) return;
    this._current = cell.dataset.date;
    this._updateHighlight();
  }

  _handleMouseUp(e) {
    if (!this._start) return;
    this._ranges.push(this._activeRange());
    this._start = this._current = null;
    if (!isMultiSelect(e)) this._complete();
  }

  _handleKeyUp(e) {
    if (e.key !== 'Control' && e.key !== 'Meta') return;
    // If the mouse is still down, mouse-up completes the selection instead
    if (!this._start && !isMultiSelect(e)) this._complete();
  }

  _complete() {
    const ranges = this._ranges.sort((a, b) => a.startDate.localeCompare(b.startDate));
    this._reset();
    const dates = this._getAllDays().filter(d => inRanges(d, ranges));
    if (dates.length > 0) this._onSelect(ranges, dates);
  }

  _reset() {
    this._ranges = [];
    this._start = this._current = null;
    this._updateHighlight();
  }

  _activeRange() {
    const [startDate, endDate] = [this._start, this._current].sort();
    return { startDate, endDate };
  }

  _updateHighlight() {
    const ranges = this._start ? [...this._ranges, this._activeRange()] : this._ranges;
    this._root.querySelectorAll('.day-cell').forEach(cell => {
      cell.classList.toggle('drag-selected', inRanges(cell.dataset.date, ranges));
    });
  }
}

/** True if the mouse/keyboard event has the multi-select modifier held. */
export const isMultiSelect = e => e.ctrlKey || e.metaKey;

const inRanges = (date, ranges) => ranges.some(r => isBetween(date, r.startDate, r.endDate));
