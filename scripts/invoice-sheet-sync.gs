/**
 * Pulse invoice log — the sheet's Apps Script (Extensions → Apps Script → Code.gs).
 *
 * Every 5 minutes it asks Pulse for the landlord invoices that are final and
 * writes one row each in the "Invoices" tab:
 *
 *   PID · Property · Estimate created · Estimate amount · Invoice description
 *   · Invoice amount · Invoice date · Invoice no.
 *
 * A row is found again by its invoice number (column H), so an invoice that
 * is reopened and finalised again, or whose description is reworded in Pulse,
 * updates its own row instead of adding another. Rows are never deleted, and
 * only columns A to H are written: anything typed in column I onwards stays.
 *
 * Pulse sends the whole list every time, so a run that fails is made up by
 * the next one. Only invoices finalised from 30 Dec 2026 are sent.
 *
 * Written in plain ES5 (var, function) so it runs on either Apps Script runtime.
 *
 * Setup: paste the keys into PULSE_ANON and PULSE_SYNC_KEY, save, run
 * installInvoiceSync once and approve. Run syncInvoices to sync now.
 */

var PULSE_URL = 'https://pjetqnlvyuuejcuvkare.supabase.co';
var PULSE_ANON = 'PASTE_ANON_KEY';      // the public anon key Pulse's web app uses
var PULSE_SYNC_KEY = 'PASTE_SYNC_KEY';  // this sheet's own key (api_clients, scope invoices:sheet)

var INVOICE_TAB = 'Invoices';
var INVOICE_HEADERS = ['PID', 'Property', 'Estimate created', 'Estimate amount', 'Invoice description', 'Invoice amount', 'Invoice date', 'Invoice no.'];
var INVOICE_KEY_COL = 8;  // H, the invoice number

function syncInvoices() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var rows = pulseRpc_('invoice_sheet_feed', { p_key: PULSE_SYNC_KEY });
    var sh = invoiceTab_();
    var last = sh.getLastRow();

    // invoice number → sheet row
    var at = {};
    if (last > 1) {
      var keys = sh.getRange(2, INVOICE_KEY_COL, last - 1, 1).getValues();
      for (var k = 0; k < keys.length; k++) {
        var key = String(keys[k][0]).replace(/^\s+|\s+$/g, '');
        if (key && !at[key]) at[key] = k + 2;
      }
    }

    var done = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r.invoice_number) continue;
      var pid = /^\d+$/.test(String(r.pid)) ? Number(r.pid) : String(r.pid || '');
      var line = [
        pid,
        r.property || '',
        invoiceDate_(r.estimate_created),
        r.estimate_amount === null || r.estimate_amount === undefined ? '' : Number(r.estimate_amount),
        r.description || '',
        Number(r.invoice_amount) || 0,
        invoiceDate_(r.invoice_date),
        r.invoice_number
      ];
      var row = at[r.invoice_number];
      if (!row) {
        row = sh.getLastRow() + 1;
        at[r.invoice_number] = row;
      }
      sh.getRange(row, 1, 1, line.length).setValues([line]);
      sh.getRange(row, 3).setNumberFormat('d mmm yyyy');
      sh.getRange(row, 7).setNumberFormat('d mmm yyyy');
      sh.getRange(row, 4).setNumberFormat('#,##0');
      sh.getRange(row, 6).setNumberFormat('#,##0');
      done.push(r.invoice_number);
    }

    if (done.length) pulseRpc_('invoice_sheet_ack', { p_key: PULSE_SYNC_KEY, p_numbers: done });
  } finally {
    lock.releaseLock();
  }
}

// The tab, made with its header row if it isn't there yet.
function invoiceTab_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(INVOICE_TAB);
  if (!sh) {
    // A sheet made for this log starts with one tab that is empty or already
    // has the header row. Use that one, under the right name.
    var first = ss.getSheets()[0];
    var a1 = String(first.getRange(1, 1).getValue());
    sh = (first.getLastRow() === 0 || a1 === INVOICE_HEADERS[0]) ? first.setName(INVOICE_TAB) : ss.insertSheet(INVOICE_TAB);
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, INVOICE_HEADERS.length).setValues([INVOICE_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

// '2026-12-30' → a real date in the sheet; nothing stays nothing.
function invoiceDate_(iso) {
  if (!iso) return '';
  var p = String(iso).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}

// Run once. It replaces only its own trigger, then syncs straight away.
function installInvoiceSync() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncInvoices') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('syncInvoices').timeBased().everyMinutes(5).create();
  syncInvoices();
}

function pulseRpc_(fn, body) {
  var res = UrlFetchApp.fetch(PULSE_URL + '/rest/v1/rpc/' + fn, {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: PULSE_ANON, Authorization: 'Bearer ' + PULSE_ANON },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) throw new Error('Pulse ' + fn + ': ' + res.getContentText());
  return JSON.parse(res.getContentText());
}
