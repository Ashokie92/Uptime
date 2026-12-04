import type { State } from '../../src/model';

export type Rates={uptime:number|null;coverage:number|null};
export type Monitor={
  id:string;url:string;state:State;lastCheck:string|null;interval:number;timeout:number;email:string;pendingEmail:string|null;
  archivedAt:string|null;
  latestOk:boolean|null;latestStatus:number|null;latestMs:number|null;latestReason:string|null;open:boolean;failedDeliveries:number;
};
export type MonitorSummary=Monitor & {recent:Rates;week:Rates};
export type CheckRow={id:string;checked_at:string;ok:boolean;http_status:number|null;response_ms:number;reason:string|null};
export type IncidentRow={id:string;started_at:string;ended_at:string|null;reason:string;end_reason:'recovered'|'paused'|null};
export type Bucket={at:string;until:string;avg_ms:number|null;max_ms:number|null;up:number;down:number;paused:number;unknown:number};
export type Detail={monitor:Monitor;range:{from:string;to:string};summary:Rates;chart:Bucket[];checks:CheckRow[];moreChecks:boolean;incidents:IncidentRow[];moreIncidents:boolean};
