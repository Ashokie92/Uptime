'use client';

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Bucket } from '../types';
import { dateText } from '../../client';

const availability=[['up','Up'],['down','Down'],['unknown','Unknown'],['paused','Paused']] as const;

export function MonitorCharts({chart}:{chart:Bucket[]}) {
  const span=chart.length ? +new Date(chart.at(-1)!.until)-+new Date(chart[0].at) : 0;
  const formatter=new Intl.DateTimeFormat(undefined,span>86_400_000?{month:'short',day:'numeric'}:{hour:'numeric',minute:'2-digit'});
  const totals=availability.map(([key,label]) => ({key,label,seconds:chart.reduce((sum,bucket) => sum+bucket[key],0)}));
  return <div className="charts">
    <section className="panel chart-panel" aria-labelledby="availability-title">
      <h2 id="availability-title">Availability timeline</h2>
      {chart.length ? <>
        <div className="timeline" aria-hidden="true">{chart.map((point) => <div key={point.at} className="timeline-bin" title={dateText(point.at)}>
          {availability.map(([key]) => point[key]>0 && <i key={key} className={`swatch-${key}`} style={{flex:point[key]}}/>)}
        </div>)}</div>
        <div className="chart-dates"><span>{dateText(chart[0].at)}</span><span>{dateText(chart.at(-1)!.until)}</span></div>
        <ul className="timeline-legend" aria-label="Share of selected time">{totals.map(({key,label,seconds}) => <li key={key}><i className={`swatch-${key}`} aria-hidden="true"/>{label} <strong>{(seconds*100_000/span).toFixed(1)}%</strong></li>)}</ul>
      </> : <p className="empty">No availability data in this range.</p>}
    </section>
    <section className="panel chart-panel" aria-labelledby="latency-title">
      <h2 id="latency-title">Response time</h2>
      {chart.some((point) => point.avg_ms!==null) ? <div className="latency-chart" role="img" aria-label={`Average and peak response times in milliseconds. Highest recorded response time: ${Math.max(...chart.map((item) => item.max_ms ?? 0))} milliseconds.`}>
        <ResponsiveContainer width="100%" height="100%"><LineChart data={chart} margin={{top:14,left:0,right:14,bottom:4}}>
          <CartesianGrid stroke="#deebe8" vertical={false}/><XAxis dataKey="at" minTickGap={44} tickFormatter={(value:string) => formatter.format(new Date(value))} tick={{fill:'#516360',fontSize:12}}/>
          <YAxis unit=" ms" width={70} tick={{fill:'#516360',fontSize:12}}/><Tooltip labelFormatter={(label) => dateText(String(label))} formatter={(value) => `${value} ms`}/><Legend/>
          <Line dataKey="max_ms" name="Peak" type="linear" stroke="#4772b6" strokeWidth={2} strokeDasharray="5 3" dot={false} isAnimationActive={false}/>
          <Line dataKey="avg_ms" name="Average" type="linear" stroke="#087c66" strokeWidth={2.5} dot={chart.filter((item) => item.avg_ms!==null).length<16?{r:3}:false} isAnimationActive={false}/>
        </LineChart></ResponsiveContainer>
      </div> : <p className="empty">No response times in this range.</p>}
    </section>
  </div>;
}
