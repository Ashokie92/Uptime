import { PassThrough, Readable } from 'node:stream';
import { once } from 'node:events';
import ExcelJS from 'exceljs';
import { transaction, errorCode, log } from './db';
import { failureLabels, InputError } from './model';
import { ownMonitor, queryChecks, queryIncidents, singleMetrics, type Range } from './report';

export function reportTimezone(input: string | null) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: input ?? 'UTC' }).resolvedOptions().timeZone;
  } catch {
    throw new InputError('Choose a valid time zone.');
  }
}

function wallClock(timezone: string) {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  });
  return (date: Date) => {
    const parts = Object.fromEntries(format.formatToParts(date).map(({type,value}) => [type,Number(value)]));
    return new Date(Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second,date.getUTCMilliseconds()));
  };
}

const dateFormat = 'yyyy-mm-dd hh:mm:ss';
type Column = { header: string; width: number; style?: Partial<ExcelJS.Style> };

function sheet(book: ExcelJS.stream.xlsx.WorkbookWriter, name: string, columns: Column[]) {
  const tab = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  tab.columns = columns;
  tab.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  tab.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF183C3A' } };
  tab.getRow(1).height = 20;
  tab.getRow(1).commit();
  return tab;
}

export async function exportMonitor(userId: string, id: string, range: Range, timezone: string) {
  await ownMonitor(userId,id);
  const output = new PassThrough({ highWaterMark: 64 * 1024 });
  output.on('error', () => {});
  const disconnected = new AbortController();
  output.once('close', () => disconnected.abort());
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: false });
  const local = wallClock(timezone);
  const waitForConsumer = async () => {
    if (output.destroyed) throw new Error('Export disconnected');
    if (output.writableNeedDrain) {
      await once(output,'drain',{signal:disconnected.signal});
    }
  };
  const dates = { numFmt: dateFormat };
  void transaction(async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const monitor = await ownMonitor(userId,id,db);
    const { uptime, coverage } = await singleMetrics(id,range,db);
    const summary = sheet(workbook,'Summary',[{header:'Metric',width:24},{header:'Value',width:70}]);
    summary.addRow(['URL', monitor.url]).commit();
    for (const [label, date] of [['Report begins',range.from],['Report ends',range.to]] as const) {
      const row = summary.addRow([label,local(date)]); row.getCell(2).numFmt=dateFormat; row.commit();
    }
    summary.addRow(['Time zone',timezone]).commit();
    for (const [label, value] of [['Uptime', uptime], ['Check coverage', coverage]] as const) {
      const row = summary.addRow([label,value ?? 'No data']); row.getCell(2).numFmt='0.00%'; row.commit();
    }
    summary.commit();

    const checks = sheet(workbook,'Checks',[
      { header:'Timestamp',width:24,style:dates },{header:'Result',width:13},{header:'HTTP status',width:16},
      {header:'Response time (ms)',width:23},{header:'Failure reason',width:29},
    ]);
    let checkCursor: Parameters<typeof queryChecks>[3];
    for (;;) {
      const batch = await queryChecks(id,range,1000,checkCursor,db);
      for (const row of batch) checks.addRow([local(row.checked_at),row.ok?'Success':'Failed',row.http_status,row.response_ms,
        row.reason ? failureLabels[row.reason] ?? row.reason : null]).commit();
      if (batch.length<1000) break;
      const tail = batch.at(-1)!;
      checkCursor = { at:tail.checked_at,id:tail.id };
      await waitForConsumer();
    }
    checks.commit();

    const incidents = sheet(workbook,'Incidents',[
      {header:'Start',width:24,style:dates},{header:'Recovery',width:24,style:dates},
      {header:'Duration (seconds)',width:22},{header:'Failure reason',width:29},{header:'Resolution',width:21},
    ]);
    let incidentCursor: Parameters<typeof queryIncidents>[3];
    for (;;) {
      const batch = await queryIncidents(id,range,1000,incidentCursor,db);
      for (const row of batch) incidents.addRow([local(row.started_at),row.ended_at && row.end_reason==='recovered' ? local(row.ended_at) : null,
        row.ended_at ? (+row.ended_at-+row.started_at)/1_000 : null,failureLabels[row.reason] ?? row.reason,
        row.end_reason==='paused'?'Monitoring paused':row.end_reason==='recovered'?'Recovered':'Open']).commit();
      if (batch.length<1000) break;
      const tail = batch.at(-1)!;
      incidentCursor = { at:tail.started_at,id:tail.id };
      await waitForConsumer();
    }
    incidents.commit();
    await workbook.commit();
  }).catch((error) => {
    if (!output.destroyed) {
      log('export_error',{code:errorCode(error)});
      output.destroy(error as Error);
    }
  });
  return Readable.toWeb(output) as ReadableStream<Uint8Array>;
}
