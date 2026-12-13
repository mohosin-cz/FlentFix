/**
 * Holy Grail → Pulse, every 5 minutes.
 *
 * Paste into a new Apps Script project (script.google.com → New project) under
 * a Google account that can open the Flent Holy Grail. Put the real secret in
 * SECRET (it lives only here and in Supabase's HOLY_GRAIL_SYNC_SECRET — never
 * commit it), then run installTrigger() once and allow access.
 *
 * Every run sends the whole Properties tab — only the columns Pulse uses (never
 * PAN; the PoC contact goes to a staff-only table) — and Pulse works out what is new. Nothing is missed
 * if a run fails: the next one carries the same rows. A failed run throws, so
 * Google e-mails the script owner.
 */
const PULSE_URL = 'https://pjetqnlvyuuejcuvkare.supabase.co/functions/v1/holy-grail-sync';
const SECRET    = 'PASTE_THE_SECRET_HERE';
const SHEET_ID  = '1E1GAWuzMSSsdV-osseKOQhwwzgGsbflC1PnojBV8WUU';
const TAB       = 'Properties';
const HEADER_ROW = 2;           // row 1 is the section bands (Timelines, Expenses…)
const TZ        = 'Asia/Kolkata';

// Pulse field → the sheet's header text. Matched by name, so moving a column is harmless.
const COLS = {
  pid:               'PID',
  property_name:     'Property Name',
  units:             'Units',
  maps_url:          'Location',
  flat_no:           'Apt #',
  floor:             'Floor #',
  landlord_name:     'Landlord Name',
  key_handover_date: 'Key Handover Date',
  rent_start_date:   'Rent Start Date',
  poc_name:          'PoC Name',          // landlord's point of contact — Pulse keeps these staff-only
  poc_phone:         'PoC Contact',
  poc_email:         'PoC Email ID',
};

function syncHolyGrail() {
  const sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB);
  if (!sh) throw new Error('No "' + TAB + '" tab in the Holy Grail');

  const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
  const header = sh.getRange(HEADER_ROW, 1, 1, sh.getLastColumn()).getValues()[0].map(norm);
  const at = {};
  Object.keys(COLS).forEach((k) => {
    const i = header.indexOf(norm(COLS[k]));
    if (i < 0) throw new Error('Column "' + COLS[k] + '" is missing from the ' + TAB + ' tab — was it renamed?');
    at[k] = i;
  });

  const lastRow = sh.getLastRow();
  if (lastRow <= HEADER_ROW) throw new Error('The ' + TAB + ' tab looks empty');
  const width = Math.max.apply(null, Object.keys(at).map((k) => at[k])) + 1;
  const data = sh.getRange(HEADER_ROW + 1, 1, lastRow - HEADER_ROW, width).getValues();

  const cell = (v) => v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v).trim();
  const seen = {};
  const rows = [];
  data.forEach((r) => {
    const pid = cell(r[at.pid]);
    if (!/^\d+$/.test(pid) || seen[pid]) return;     // summary rows, blanks, repeats
    seen[pid] = true;
    const row = {};
    Object.keys(at).forEach((k) => { row[k] = cell(r[at[k]]); });
    rows.push(row);
  });
  if (!rows.length) throw new Error('No PIDs found in the ' + TAB + ' tab');

  const res = UrlFetchApp.fetch(PULSE_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-sync-secret': SECRET },
    payload: JSON.stringify({ rows: rows }),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code !== 200) throw new Error('Pulse said ' + code + ': ' + res.getContentText().slice(0, 300));
  console.log(res.getContentText());
}

// Run once. Replaces any earlier trigger, then syncs straight away.
function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'syncHolyGrail')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncHolyGrail').timeBased().everyMinutes(5).create();
  syncHolyGrail();
}
