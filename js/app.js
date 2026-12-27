/**
 * app.js — State owner, CRUD operations, and inter-module coordination
 */

import { renderCalendar, getAllDays } from './calendar.js';
import { DragTracker, isMultiSelect, generateId, formatDate, isBetween } from './events.js';
import { initSettings, syncSettingsUI, renderClassList, renderLayerList, showSettingsTab } from './settings.js';
import { parseICS, expandLayerEvents } from './ics.js';

// ── Default state ─────────────────────────────────────────────────────────────

const today = formatDate(new Date());

// Current Mon–Sun week (weeks start Monday)
function getMondayOfWeek(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const day = d.getDay(); // 0=Sun
  const diff = day === 0 ? -6 : 1 - day; // shift to Monday
  d.setDate(d.getDate() + diff);
  return formatDate(d);
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return formatDate(d);
}

const thisMonday  = getMondayOfWeek(today);
const thisSunday  = addDays(thisMonday, 6);
const rangeStart  = addDays(thisMonday, -7);  // prev week Monday
const rangeEnd    = addDays(thisSunday, 7);   // next week Sunday

const DEFAULT_TEMPLATE = `<span class="month-label">{{monthLabel}}</span>
<span class="day-name">{{dayName}}</span>
<span class="day-number">{{dom}}</span>`;

const DEFAULT_CSS = `/* Calview — custom day styles
   Target days using auto-assigned classes like:
   .dow0 (Sunday), .dom1 (1st of month), .moy3 (March), .woy1, .today, etc.
*/

:root { 
  --cell-min-height: 72px;
  /* See style.css in codebase for more CSS you can override */
}

.day-cell {
  border: 1px solid #e0e0e0;
  padding: 4px 6px;
  font-size: 12px;
}

.day-cell .month-label {
  display: block;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  color: #4a90d9;
  letter-spacing: 0.05em;
  min-height: 14px;
}

.day-cell .day-name {
  display: block;
  font-size: 10px;
  color: #999;
  text-transform: uppercase;
}

.day-cell .day-number {
  display: block;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.2;
}

.day-cell.today .day-number {
  color: #4a90d9;
}

/* Weekend shading */
.day-cell.dow0,
.day-cell.dow6 {
  background: #f8f8fb;
}
`;

// Print page dimensions in CSS units (width × height of printable area at 96 dpi)
// Values are the content area after typical ~0.5in margins are accounted for.
const PRINT_SIZES = {
  'letter-landscape': { width: '10in',    height: '7.5in'  },
  'a4-landscape':     { width: '267mm',   height: '180mm'  },
  'legal-landscape':  { width: '13in',    height: '7.5in'  },
  'letter-portrait':  { width: '7.5in',   height: '10in'   },
  'a4-portrait':      { width: '180mm',   height: '267mm'  },
  'legal-portrait':   { width: '7.5in',   height: '13in'   },
};

// Initial colors for imported layers (.ics files don't carry any)
const LAYER_COLORS = ['#7a9e5f', '#c98a3d', '#9a6fb8', '#c4627a', '#4f9c9c'];

const DEFAULT_STATE = {
  settings: {
    startDate:          rangeStart,
    endDate:            rangeEnd,
    focusStart:         thisMonday,
    focusEnd:           thisSunday,
    daysPerAxis:        7,
    axisDirection:      'row',
    monthNamePlacement: 'first-day',
    printSize:          '',
    printTitle:         '',
  },
  events:           [],   // the default layer
  layers:           [],   // imported: { id, name, color, visible, events[] } — see ics.js
  classAssignments: [],
  customCSS:        DEFAULT_CSS,
  dayTemplate:      DEFAULT_TEMPLATE,
  dragMode:         'event',
};

// ── Module state ──────────────────────────────────────────────────────────────

let state = deepClone(DEFAULT_STATE);
let dragTracker = null;
let visibleLayerEvents = []; // layer occurrences currently drawn in the calendar

// ── Entry point ───────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', init);

function init() {
  // Settings panel
  initSettings(state, {
    onSettingsChange: handleSettingsChange,
    onCSSChange:      handleCSSChange,
    onTemplateChange: handleTemplateChange,
    onRemoveClass:    removeClassAssignment,
  });

  // Drag mode toggle
  document.getElementById('drag-mode-toggle').addEventListener('click', e => {
    const btn = e.target.closest('.mode-btn');
    if (!btn) return;
    state.dragMode = btn.dataset.mode;
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === state.dragMode));
  });

  // Import / Export
  document.getElementById('btn-export').addEventListener('click', exportState);
  document.getElementById('btn-import').addEventListener('click', () => {
    document.getElementById('import-input').value = '';
    document.getElementById('import-input').click();
  });
  document.getElementById('import-input').addEventListener('change', e => {
    if (e.target.files[0]) handleImport(e.target.files[0]);
  });

  const icsInput = document.getElementById('import-ics-input');
  document.getElementById('btn-import-ics').addEventListener('click', () => {
    icsInput.value = '';
    icsInput.click();
  });
  icsInput.addEventListener('change', () => handleImportICS([...icsInput.files]));

  // Event dialog wiring
  wireEventDialog();

  // Class dialog wiring
  wireClassDialog();

  // Initial render
  renderAll();

  // Setup drag tracker after initial render (needs the calendar root)
  setupDragTracker();
}

// ── Render ────────────────────────────────────────────────────────────────────

function renderAll() {
  applyCustomCSS(state.customCSS);
  applyPrintSize(state.settings.printSize);
  applyPrintTitle(state.settings.printTitle);

  const layers = getLayersWithOccurrences();
  visibleLayerEvents = layers.filter(l => l.visible).flatMap(l =>
    l.occurrences.filter(o => !o.copied).map(o => ({ ...o, color: l.color, layerId: l.id })));

  renderCalendar(document.getElementById('calendar-root'), state, visibleLayerEvents);
  renderClassList(state.classAssignments, removeClassAssignment);
  renderLayerList(layers, { onUpdate: updateLayer, onRemove: removeLayer, onCopy: copyToDefaultLayer });
}

function applyPrintSize(key) {
  const area = document.getElementById('calendar-area');
  const root = document.getElementById('calendar-root');
  const size = PRINT_SIZES[key];
  if (size) {
    area.style.width    = size.width;
    area.style.height   = size.height;
    area.style.maxWidth = size.width;
    area.style.flex     = 'none';
    root.style.flex     = '';
  } else {
    area.style.width    = '';
    area.style.height   = '';
    area.style.maxWidth = '';
    area.style.flex     = '';
    root.style.flex     = '';
  }
}

function applyPrintTitle(title) {
  document.getElementById('print-title').textContent = title || '';
}

// ── Drag tracker setup ────────────────────────────────────────────────────────

function setupDragTracker() {
  if (dragTracker) dragTracker.destroy();
  const root = document.getElementById('calendar-root');
  dragTracker = new DragTracker(root, getAllDays, handleDaysSelected);
}

function handleDaysSelected(ranges, dates) {
  if (state.dragMode === 'event') {
    openCreateEventDialog(ranges);
  } else {
    openAssignClassDialog(dates);
  }
}

// ── Settings ──────────────────────────────────────────────────────────────────

function handleSettingsChange(newSettings) {
  state.settings = { ...state.settings, ...newSettings };
  renderAll();
}

function handleCSSChange(cssText) {
  state.customCSS = cssText;
  applyCustomCSS(cssText);
}

function handleTemplateChange(template) {
  state.dayTemplate = template;
  renderAll();
}

// ── Event CRUD ────────────────────────────────────────────────────────────────

/** Create one independent event per date range. */
function createEvents(data, ranges) {
  for (const { startDate, endDate } of ranges) {
    state.events.push({ id: generateId(), ...data, startDate, endDate });
  }
  renderAll();
}

function updateEvent(id, patch) {
  const idx = state.events.findIndex(e => e.id === id);
  if (idx !== -1) state.events[idx] = { ...state.events[idx], ...patch };
  renderAll();
}

function deleteEvent(id) {
  state.events = state.events.filter(e => e.id !== id);
  renderAll();
}

// ── Imported layers ───────────────────────────────────────────────────────────

/** Layers plus their occurrences in the current date range, flagged if already copied. */
function getLayersWithOccurrences() {
  const { startDate, endDate } = state.settings;
  const copiedIds = new Set(state.events.map(e => e.sourceId).filter(Boolean));
  return state.layers.map(layer => ({
    ...layer,
    occurrences: expandLayerEvents(layer.events, startDate, endDate)
      .map(o => ({ ...o, copied: copiedIds.has(o.id) })),
  }));
}

async function handleImportICS(files) {
  const errors = [];
  let imported = 0;
  for (const file of files) {
    try {
      const { name, events } = parseICS(await file.text());
      addLayer(name || file.name.replace(/\.ics$/i, ''), events);
      imported++;
    } catch (err) {
      errors.push(`${file.name}: ${err.message}`);
    }
  }
  if (imported > 0) {
    renderAll();
    showSettingsTab('layers');
  }
  if (errors.length > 0) alert('Import failed:\n' + errors.join('\n'));
}

/** Add a layer, or refresh the events of the existing layer with the same name. */
function addLayer(name, events) {
  const existing = state.layers.find(l => l.name === name);
  if (existing) { existing.events = events; return; }
  state.layers.push({
    id:      generateId(),
    name,
    color:   LAYER_COLORS[state.layers.length % LAYER_COLORS.length],
    visible: true,
    events,
  });
}

function updateLayer(id, patch) {
  state.layers = state.layers.map(l => l.id === id ? { ...l, ...patch } : l);
  renderAll();
}

function removeLayer(id) {
  const layer = state.layers.find(l => l.id === id);
  if (!layer || !confirm(`Remove layer "${layer.name}"? Events already copied to the default layer are kept.`)) return;
  state.layers = state.layers.filter(l => l.id !== id);
  renderAll();
}

function copyToDefaultLayer(layerId, occurrences) {
  const { color } = state.layers.find(l => l.id === layerId);
  for (const { id, name, startDate, endDate } of occurrences) {
    state.events.push({ id: generateId(), name, color, startDate, endDate, lane: null, sourceId: id });
  }
  renderAll();
}

// ── Class CRUD ────────────────────────────────────────────────────────────────

function assignClass(className, dates) {
  let ca = state.classAssignments.find(c => c.className === className);
  if (!ca) {
    ca = { className, dates: [] };
    state.classAssignments.push(ca);
  }
  // Deduplicate
  const set = new Set(ca.dates);
  dates.forEach(d => set.add(d));
  ca.dates = [...set].sort();
  renderAll();
}

function removeClassAssignment(className) {
  state.classAssignments = state.classAssignments.filter(c => c.className !== className);
  renderAll();
}

// ── Import / Export ───────────────────────────────────────────────────────────

function exportState() {
  const exportData = {
    settings:         state.settings,
    events:           state.events,
    layers:           state.layers,
    classAssignments: state.classAssignments,
    customCSS:        state.customCSS,
    dayTemplate:      state.dayTemplate,
  };
  const json = JSON.stringify(exportData, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `calview-${formatDate(new Date())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function handleImport(file) {
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const parsed = JSON.parse(e.target.result);
      if (!parsed.settings) throw new Error('Missing settings field.');
      if (!Array.isArray(parsed.events)) throw new Error('Missing events array.');

      state.settings         = { ...DEFAULT_STATE.settings, ...parsed.settings };
      state.events           = parsed.events || [];
      state.layers           = parsed.layers || [];
      state.classAssignments = parsed.classAssignments || [];
      state.customCSS        = parsed.customCSS  ?? DEFAULT_CSS;
      state.dayTemplate      = parsed.dayTemplate ?? DEFAULT_TEMPLATE;

      syncSettingsUI(state);
      renderAll();
    } catch (err) {
      alert('Import failed: ' + err.message);
    }
  };
  reader.readAsText(file);
}

// ── Custom CSS ────────────────────────────────────────────────────────────────

function applyCustomCSS(cssText) {
  document.getElementById('custom-styles').textContent = cssText || '';
}

// ── Event dialog ──────────────────────────────────────────────────────────────

let _editingEventId = null;
let _multiRanges = null; // set while the dialog is creating events on several date ranges
let _copySourceId = null; // set while the dialog is copying a layer event

function wireEventDialog() {
  const dialog    = document.getElementById('event-dialog');
  const form      = document.getElementById('event-form');
  const deleteBtn = document.getElementById('btn-event-delete');
  const cancelBtn = document.getElementById('btn-event-cancel');

  form.addEventListener('submit', e => {
    e.preventDefault();
    const laneRaw = form.elements['lane'].value;
    const data = {
      name:      form.elements['name'].value.trim(),
      color:     form.elements['color'].value,
      startDate: form.elements['startDate'].value,
      endDate:   form.elements['endDate'].value,
      lane:      laneRaw !== '' ? parseFloat(laneRaw) : null,
    };
    if (!data.name) { form.elements['name'].focus(); return; }
    if (!_multiRanges && data.startDate > data.endDate) {
      alert('Start date must be on or before end date.'); return;
    }
    if (_editingEventId) {
      updateEvent(_editingEventId, data);
    } else {
      createEvents(_copySourceId ? { ...data, sourceId: _copySourceId } : data, _multiRanges || [data]);
    }
    dialog.close();
  });

  deleteBtn.addEventListener('click', () => {
    if (_editingEventId && confirm('Delete this event?')) {
      deleteEvent(_editingEventId);
      dialog.close();
    }
  });

  cancelBtn.addEventListener('click', () => dialog.close());

  // Event bar clicks use delegation on the calendar root
  document.getElementById('calendar-root').addEventListener('click', e => {
    const bar = e.target.closest('.event-bar');
    if (!bar || isMultiSelect(e)) return; // with Ctrl held, the click selects the day instead
    e.stopPropagation();
    if (bar.dataset.layerId) {
      const occ = visibleLayerEvents.find(o =>
        o.id === bar.dataset.eventId && o.layerId === bar.dataset.layerId);
      if (occ) openCopyEventDialog(occ);
      return;
    }
    const evt = state.events.find(ev => ev.id === bar.dataset.eventId);
    if (evt) openEditEventDialog(evt);
  });
}

/** Copy a layer event to the default layer, with a chance to adjust it first. */
function openCopyEventDialog(occ) {
  openCreateEventDialog([occ]);
  _copySourceId = occ.id;
  const form = document.getElementById('event-form');
  document.getElementById('event-dialog-title').textContent = 'Copy to Default Layer';
  document.getElementById('btn-event-save').textContent = 'Copy';
  form.elements['name'].value  = occ.name;
  form.elements['color'].value = occ.color;
}

/** Fill in the dialog's dates, or list them if there is more than one range. */
function setDialogDates(ranges) {
  const form  = document.getElementById('event-form');
  const multi = ranges.length > 1;
  _multiRanges = multi ? ranges : null;

  for (const field of ['startDate', 'endDate']) {
    const input = form.elements[field];
    input.value = ranges[0][field];
    input.disabled = multi;
    input.closest('label').hidden = multi;
  }

  const info = document.getElementById('event-dialog-dates');
  info.hidden = !multi;
  info.textContent = !multi ? '' : `Creates ${ranges.length} separate events: ` + ranges
    .map(r => r.startDate === r.endDate ? r.startDate : `${r.startDate} – ${r.endDate}`)
    .join(', ');
}

function openCreateEventDialog(ranges) {
  _editingEventId = null;
  _copySourceId = null;
  const dialog = document.getElementById('event-dialog');
  const form   = document.getElementById('event-form');

  document.getElementById('event-dialog-title').textContent = ranges.length > 1 ? 'New Events' : 'New Event';
  document.getElementById('btn-event-save').textContent = 'Save';
  form.elements['name'].value      = '';
  form.elements['color'].value     = '#4a90d9';
  setDialogDates(ranges);
  form.elements['lane'].value      = '';
  document.getElementById('btn-event-delete').hidden = true;

  dialog.showModal();
  form.elements['name'].focus();
}

function openEditEventDialog(evt) {
  _editingEventId = evt.id;
  _copySourceId = null;
  const dialog = document.getElementById('event-dialog');
  const form   = document.getElementById('event-form');

  document.getElementById('event-dialog-title').textContent = 'Edit Event';
  document.getElementById('btn-event-save').textContent = 'Save';
  form.elements['name'].value      = evt.name;
  form.elements['color'].value     = evt.color;
  setDialogDates([evt]);
  form.elements['lane'].value      = evt.lane != null ? evt.lane : '';
  document.getElementById('btn-event-delete').hidden = false;

  dialog.showModal();
  form.elements['name'].focus();
}

// ── Class dialog ──────────────────────────────────────────────────────────────

let _pendingClassDates = [];

function wireClassDialog() {
  const dialog    = document.getElementById('class-dialog');
  const form      = document.getElementById('class-form');
  const cancelBtn = document.getElementById('btn-class-cancel');

  form.addEventListener('submit', e => {
    e.preventDefault();
    const className = form.elements['className'].value.trim();
    if (!className) { form.elements['className'].focus(); return; }
    assignClass(className, _pendingClassDates);
    dialog.close();
  });

  cancelBtn.addEventListener('click', () => dialog.close());
}

function openAssignClassDialog(dates) {
  _pendingClassDates = dates;
  const dialog = document.getElementById('class-dialog');
  const form   = document.getElementById('class-form');

  document.getElementById('class-dialog-info').textContent =
    `Assigning to ${dates.length} day${dates.length !== 1 ? 's' : ''}.`;
  form.elements['className'].value = '';

  dialog.showModal();
  form.elements['className'].focus();
}

// ── Utility ───────────────────────────────────────────────────────────────────

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}
