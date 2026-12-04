export function appOrigin() {
  const url = new URL(process.env.APP_ORIGIN ?? 'http://localhost:3000');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== `${url.origin}/`) {
    throw new Error('APP_ORIGIN must be an HTTP or HTTPS origin');
  }
  return url.origin;
}

export function workerConcurrency() {
  const value = Number(process.env.WORKER_CONCURRENCY ?? 100);
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('WORKER_CONCURRENCY must be 1 to 100');
  return value;
}

export function dailyReportSchedule() {
  const timeZone = process.env.DAILY_REPORT_TIME_ZONE ?? 'Asia/Kolkata';
  const hour = Number(process.env.DAILY_REPORT_HOUR ?? 9);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('DAILY_REPORT_HOUR must be between 0 and 23');
  new Intl.DateTimeFormat('en',{timeZone});
  return {timeZone,hour};
}
export function assertSafeStartup() {
  if (process.env.NODE_ENV !== 'test' && process.env.TEST_TARGET_ORIGIN) {
    throw new Error('TEST_TARGET_ORIGIN is only supported in tests');
  }
}
