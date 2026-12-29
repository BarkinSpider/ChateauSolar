import React, { useState, useEffect, useMemo } from 'react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  AreaChart, Area, BarChart, Bar, Cell, ReferenceLine
} from 'recharts';
import {
  Sun, Battery, Zap, Activity, AlertCircle, RefreshCw,
  ArrowUpRight, ArrowDownRight, Gauge, Clock, Thermometer, Terminal, Home, Cpu, PlugZap,
  ChartColumnBig, TrendingUp, Scale, Cog
} from 'lucide-react';
import axios from 'axios';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// recharts' ResponsiveContainer logs "The width(-1) and height(-1) of chart should be
// greater than 0" on every chart's first render (it starts at -1 before its own
// ResizeObserver measures the box). It's benign noise, so filter just that message.
// Installed at module scope so it's in place before the charts first render.
{
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].includes('should be greater than 0')) return;
    origWarn(...args);
  };
}

// API access layer.
// Dev mode: relative paths go through the Express proxy (server.ts).
// Static build (no backend): bake in the Prometheus URL at build time, e.g.
//   VITE_API_BASE=http://oracle.inetd.com:9090 npx vite build
const API_BASE: string = (import.meta.env.VITE_API_BASE as string) || '';

const PROM_PATHS: Record<string, string> = {
  '/api/metrics': '/api/v1/label/__name__/values',
  '/api/query': '/api/v1/query',
  '/api/query_range': '/api/v1/query_range',
};

function apiGet(path: string, params: Record<string, string | number> = {}) {
  if (!API_BASE) return axios.get(path, { params });
  const p: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    p[k === 'match' ? 'match[]' : k] = String(v);
  }
  if (path === '/api/metrics' && p['match[]'] === undefined) {
    p['match[]'] = '{__name__=~"eg4.*"}';
  }
  return axios.get(`${API_BASE}${PROM_PATHS[path]}`, { params: p });
}

// Tracer MPPT metrics live on a separate Prometheus host (www.inetd.com:9090).
// Dev mode proxies via /api/tracer/query (server.ts); static builds bake in
// VITE_TRACER_API_BASE. Returns the first series value, or undefined on error.
const TRACER_API_BASE: string = (import.meta.env.VITE_TRACER_API_BASE as string) || '';

async function tracerQuery(query: string): Promise<number | undefined> {
  try {
    const res = TRACER_API_BASE
      ? await axios.get(`${TRACER_API_BASE}/api/v1/query`, { params: { query } })
      : await axios.get('/api/tracer/query', { params: { query } });
    if (res.data.status === 'success' && res.data.data.result.length > 0) {
      return parseFloat(res.data.data.result[0].value[1]);
    }
  } catch {
    // Tracer source offline — leave value undefined.
  }
  return undefined;
}

// Energy-flow diagram building blocks
function FlowNode({ icon: Icon, label, value, sublabel, chipClass, textClass, details, sublabelClass }: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string; value: string; sublabel?: string; chipClass: string; textClass: string;
  details?: React.ReactNode; sublabelClass?: string;
}) {
  return (
    <div className="glass rounded-2xl px-4 py-3 flex items-center gap-3">
      <div className={cn("flex h-10 w-10 items-center justify-center rounded-xl border bg-gradient-to-b shrink-0", chipClass)}>
        <Icon size={18} className={textClass} />
      </div>
      <div className="min-w-0">
        <div className="text-[10px] uppercase tracking-[0.05em] font-semibold text-slate-400 truncate">{label}</div>
        <div className="text-lg font-black tabular-nums whitespace-nowrap">{value}</div>
        {sublabel && <div className={cn("text-[9px] uppercase font-bold tracking-widest", sublabelClass, textClass)}>{sublabel}</div>}
        {details}
      </div>
    </div>
  );
}

// Consistent flow arrow: every leg uses the same 64px arrow (dashed line +
// traveling packet + head). `vertical` orients it for the top/bottom legs;
// `reversed` flips the direction. Horizontal legs rotate to point down on
// mobile so the stacked layout stays uniform. Wattage lives inside the nodes.
function FlowArrow({ color, animated, reversed, vertical }: {
  color: string; animated: boolean; reversed?: boolean; vertical?: boolean;
}) {
  const line = (
    <>
      <line
        x1="2" y1="8" x2="52" y2="8"
        stroke={color} strokeWidth="2.5" strokeLinecap="round"
        strokeDasharray={animated ? '7 5' : '0'}
        className={animated ? 'flow-line' : ''}
        opacity={animated ? 1 : 0.35}
      />
      {animated && (
        <line
          x1="2" y1="8" x2="52" y2="8"
          stroke={color} strokeWidth="4.5" strokeLinecap="round"
          strokeDasharray="1 23"
          className="flow-packet"
          opacity="0.95"
        />
      )}
      <path d="M52 2 L63 8 L52 14 Z" fill={color} opacity={animated ? 1 : 0.35} />
    </>
  );
  if (vertical) {
    return (
      <div className="flex items-center justify-center py-1">
        <svg viewBox="0 0 16 64" className={cn("w-4 h-16", reversed && "scale-y-[-1]")}>
          <g transform="rotate(90 8 8)">{line}</g>
        </svg>
      </div>
    );
  }
  return (
    <div className={cn("flex items-center justify-center py-1 rotate-90 md:rotate-0", reversed && "scale-x-[-1]")}>
      <svg viewBox="0 0 64 16" className="w-16 h-4">
        {line}
      </svg>
    </div>
  );
}

// Shared watt formatter (module scope so flow components can use it)
function formatWatts(w: number | undefined) {
  if (w === undefined) return '0W';
  if (w >= 1000) return `${(w / 1000).toFixed(2)}kW`;
  return `${w.toFixed(0)}W`;
}

// Sunny PV panel: warm gradient that brightens with output, rotating sun
// rays, a pulsing sun core, and a 0-2000W gauge bar.
function SunPanel({ ppv1, ppv2, pv1v, pv2v, dayMax }: { ppv1?: number; ppv2?: number; pv1v?: number; pv2v?: number; dayMax?: number }) {
  const total = (ppv1 || 0) + (ppv2 || 0);
  const pct = Math.min(100, Math.max(0, (total / 2000) * 100));
  const sunny = total > 10;
  const heat = pct / 100;
  return (
    <div
      className="relative overflow-hidden rounded-2xl border border-amber-400/25 px-4 py-3"
      style={{
        background: `linear-gradient(150deg, rgba(251,191,36,${(0.08 + heat * 0.22).toFixed(3)}), rgba(251,146,60,${(0.04 + heat * 0.10).toFixed(3)}) 55%, rgba(255,255,255,0.02))`,
      }}
    >
      {/* Rotating sun rays, brighter as output climbs */}
      <div
        className="sun-rays pointer-events-none absolute -top-10 -right-10 h-32 w-32"
        style={{ opacity: sunny ? 0.25 + heat * 0.55 : 0.08 }}
      />
      <div className="relative flex items-center gap-3">
        <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
          <div
            className="sun-core absolute inset-1 rounded-full"
            style={{
              background: `radial-gradient(circle, rgba(253,224,71,${(0.45 + heat * 0.5).toFixed(3)}) 0%, rgba(251,191,36,${(0.22 + heat * 0.35).toFixed(3)}) 55%, transparent 78%)`,
              '--sun-glow': `rgba(251,191,36,${(0.18 + heat * 0.55).toFixed(3)})`,
            } as React.CSSProperties}
          />
          <Sun size={22} className={cn('relative', sunny ? 'text-amber-100' : 'text-amber-300/50')} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[10px] uppercase tracking-[0.15em] font-semibold text-amber-200/70 truncate">PV Array</div>
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-lg font-black tabular-nums whitespace-nowrap text-amber-50">{formatWatts(total)}</span>
            <span className="flex gap-1.5 text-[10px] font-mono tabular-nums text-amber-200/70 whitespace-nowrap">
              <span>1: {formatWatts(ppv1)} {pv1v?.toFixed(1)}V</span>
              <span>2: {formatWatts(ppv2)} {pv2v?.toFixed(1)}V</span>
            </span>
          </div>
        </div>
      </div>
      {/* 0-2000W gauge */}
      <div className="relative mt-2">
        <div className="mb-1 flex items-center justify-between text-[9px] font-mono text-amber-200/60">
          <span>0W</span>
          <span className="font-bold tabular-nums text-amber-100/90">{pct.toFixed(0)}% of 2kW</span>
          <span>2kW</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full border border-white/5 bg-black/30">
          <div
            className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-yellow-300 via-amber-400 to-orange-400 transition-[width] duration-700 ease-out"
            style={{ width: `${pct}%` }}
          >
            {sunny && <div className="bar-shine absolute inset-0" />}
          </div>
        </div>
      </div>
      {/* Today max */}
      <div className="relative mt-2 flex justify-between gap-4 border-t border-amber-200/10 pt-1.5 text-[10px] leading-snug">
        <span className="font-mono text-amber-200/50">today max</span>
        <span className="font-bold tabular-nums text-amber-100/80">{dayMax !== undefined ? formatWatts(dayMax) : '--'}</span>
      </div>
    </div>
  );
}

// Tracer MPPT solar input: same warm solar aesthetic as SunPanel, fed by the
// separate AGM_Tracer Prometheus source (www.inetd.com:9090).
function TracerSolarPanel({ pvWatts, pvVolts, chargeWatts, genEnergyToday }: { pvWatts?: number; pvVolts?: number; chargeWatts?: number; genEnergyToday?: number }) {
  const total = pvWatts || 0;
  const pct = Math.min(100, Math.max(0, (total / 2000) * 100));
  const sunny = total > 10;
  const heat = pct / 100;
  return (
    <div
      className="relative overflow-hidden rounded-2xl border border-amber-400/25 px-4 py-3"
      style={{
        background: `linear-gradient(150deg, rgba(251,191,36,${(0.08 + heat * 0.22).toFixed(3)}), rgba(251,146,60,${(0.04 + heat * 0.10).toFixed(3)}) 55%, rgba(255,255,255,0.02))`,
      }}
    >
      {/* Rotating sun rays, brighter as output climbs */}
      <div
        className="sun-rays pointer-events-none absolute -top-10 -right-10 h-32 w-32"
        style={{ opacity: sunny ? 0.25 + heat * 0.55 : 0.08 }}
      />
      <div className="relative flex items-center gap-3">
        <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
          <div
            className="sun-core absolute inset-1 rounded-full"
            style={{
              background: `radial-gradient(circle, rgba(253,224,71,${(0.45 + heat * 0.5).toFixed(3)}) 0%, rgba(251,191,36,${(0.22 + heat * 0.35).toFixed(3)}) 55%, transparent 78%)`,
              '--sun-glow': `rgba(251,191,36,${(0.18 + heat * 0.55).toFixed(3)})`,
            } as React.CSSProperties}
          />
          <Sun size={22} className={cn('relative', sunny ? 'text-amber-100' : 'text-amber-300/50')} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[10px] uppercase tracking-[0.15em] font-semibold text-amber-200/70 truncate">Tracer Solar</div>
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-lg font-black tabular-nums whitespace-nowrap text-amber-50">{formatWatts(total)}</span>
            <span className="text-[10px] font-mono tabular-nums text-amber-200/70 whitespace-nowrap">
              {pvVolts !== undefined ? `${pvVolts.toFixed(1)}V` : '--'}
            </span>
          </div>
        </div>
      </div>
      {/* 0-2000W gauge */}
      <div className="relative mt-2">
        <div className="mb-1 flex items-center justify-between text-[9px] font-mono text-amber-200/60">
          <span>0W</span>
          <span className="font-bold tabular-nums text-amber-100/90">{pct.toFixed(0)}% of 2kW</span>
          <span>2kW</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full border border-white/5 bg-black/30">
          <div
            className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-yellow-300 via-amber-400 to-orange-400 transition-[width] duration-700 ease-out"
            style={{ width: `${pct}%` }}
          >
            {sunny && <div className="bar-shine absolute inset-0" />}
          </div>
        </div>
      </div>
      {/* MPPT charge status + battery charge / generator energy */}
      <div className="relative mt-2 grid grid-cols-3 gap-2 border-t border-amber-200/10 pt-1.5 text-[10px] leading-snug">
        <div className="flex flex-col">
          <span className="font-mono text-amber-200/50">MPPT</span>
          <span className="font-bold tabular-nums text-amber-100/80">{sunny ? 'active' : 'idle'}</span>
        </div>
        <div className="flex flex-col">
          <span className="font-mono text-amber-200/50">Bat chg</span>
          <span className="font-bold tabular-nums text-amber-100/80">{chargeWatts !== undefined ? `${chargeWatts.toFixed(0)}W` : '--'}</span>
        </div>
        <div className="flex flex-col">
          <span className="font-mono text-amber-200/50">PV today</span>
          <span className="font-bold tabular-nums text-amber-100/80">{genEnergyToday !== undefined ? `${(genEnergyToday / 1000).toFixed(1)}kWh` : '--'}</span>
        </div>
      </div>
    </div>
  );
}

// Types for Prometheus data
interface MetricData {
  metric: { [key: string]: string };
  value: [number, string];
}

interface RangeMetricData {
  metric: { [key: string]: string };
  values: [number, string][];
}

const REFRESH_INTERVAL = 5000; // match the 5 s collector cadence on ironman

// History sampling step (seconds) per selected range. The EG4 exporter
// refreshes ~every 15 s, so sample finely to show more detail (was 240 s /
// 960 s); each range stays around 360 points for chart performance.
const historyStepSec = (rangeHours: number): number =>
  rangeHours <= 3 ? 30 : rangeHours <= 6 ? 60 : rangeHours <= 12 ? 120 : rangeHours <= 24 ? 240 : 480;

const fmtStep = (s: number) => (s >= 60 ? `${s / 60}m` : `${s}s`);

export default function App() {
  const [metrics, setMetrics] = useState<string[]>([]);
  const [currentValues, setCurrentValues] = useState<Record<string, number>>({});
  const [historyData, setHistoryData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const [rangeHours, setRangeHours] = useState<number>(24);
  const [lastScrape, setLastScrape] = useState<number | null>(null);
  const [staleDismissed, setStaleDismissed] = useState(false);
  const [dailyData, setDailyData] = useState<any[]>([]);
  const [deltaMetric, setDeltaMetric] = useState<'load' | 'pv' | 'charge' | 'discharge'>('load');
  const [socTrend, setSocTrend] = useState<{ slope: number; soc: number } | null>(null);
  const [loadTrend, setLoadTrend] = useState<number[]>([]);
  const [todayExtremes, setTodayExtremes] = useState<{ socMin: number; socMax: number; pvMax: number } | null>(null);
  // Tracer MPPT solar input (separate Prometheus host)
  const [tracerPv, setTracerPv] = useState<number | undefined>(undefined);
  const [tracerPvVolts, setTracerPvVolts] = useState<number | undefined>(undefined);
  const [tracerChargeW, setTracerChargeW] = useState<number | undefined>(undefined);
  const [tracerGenEnergy, setTracerGenEnergy] = useState<number | undefined>(undefined);
  const [metricMeta, setMetricMeta] = useState<Record<string, { unit?: string; desc?: string }>>({});

  // Fetch field descriptions/units once (served by the prom shim from lux-mon)
  useEffect(() => {
    axios.get('/api/metadata')
      .then(res => { if (res.data.status === 'success') setMetricMeta(res.data.data); })
      .catch(() => {});
  }, []);

  // Fetch metric names starting with eg4
  useEffect(() => {
    const fetchMetricNames = async () => {
      try {
        const res = await apiGet('/api/metrics');
        if (res.data.status === 'success') {
          setMetrics(res.data.data);
        }
      } catch (err) {
        console.error('Failed to fetch metrics', err);
        setError('Could not connect to Prometheus server.');
      }
    };
    fetchMetricNames();
  }, []);

  const [lastRawResponse, setLastRawResponse] = useState<any>(null);
  const [showDebug, setShowDebug] = useState(false);

  const [allMetrics, setAllMetrics] = useState<string[]>([]);
  const [showAllMetrics, setShowAllMetrics] = useState(false);

  const fetchAllMetrics = async () => {
    try {
      const res = await apiGet('/api/metrics', { match: '{__name__=~".*"}' });
      if (res.data.status === 'success') {
        setAllMetrics(res.data.data);
        setShowAllMetrics(true);
      }
    } catch (err: any) {
      setError(`Failed to fetch all metrics: ${err.message}`);
    }
  };

  const [manualQuery, setManualQuery] = useState('');
  const [manualResult, setManualResult] = useState<any>(null);

  const runManualQuery = async () => {
    try {
      const res = await apiGet('/api/query', { query: manualQuery });
      setManualResult(res.data);
    } catch (err: any) {
      setManualResult({ error: err.message, data: err.response?.data });
    }
  };

  // Fetch current values and history
  const fetchData = async () => {
    setLoading(true);
    try {
      // 0. Test basic connectivity
      const testRes = await apiGet('/api/query', { query: '1+1' });
      if (testRes.data.status !== 'success') {
        throw new Error(`Prometheus basic test failed: ${JSON.stringify(testRes.data)}`);
      }

      // 1. Fetch current values for all eg4 metrics
      const currentRes = await apiGet('/api/query', { query: '{__name__=~"eg4.*"}' });

      setLastRawResponse(currentRes.data);

      if (currentRes.data.status === 'success') {
        const values: Record<string, number> = {};
        const results = currentRes.data.data.result;

        if (results.length === 0) {
          // If no metrics found with the regex, try to fetch some known ones individually
          console.log('No metrics found with regex, trying individual queries...');
        } else {
          let maxTs = 0;
          results.forEach((res: any) => {
            // Handle both vector (value) and matrix (values) results
            const val = res.value ? res.value[1] : (res.values ? res.values[res.values.length - 1][1] : '0');
            values[res.metric.__name__] = parseFloat(val);
            if (res.value) maxTs = Math.max(maxTs, res.value[0]);
          });
          setCurrentValues(values);
          setLastScrape(maxTs || null);
          setError(null);
        }
      } else {
        const errorMsg = currentRes.data.error || JSON.stringify(currentRes.data);
        setError(`Prometheus API Error: ${errorMsg}`);
      }

      // 1b. Tracer MPPT solar input (served by the ironman prom shim)
      const [tpv, tvolts, tcharge, tgen] = await Promise.all([
        tracerQuery('AGM_Tracer{mode="pvWatts"}'),
        tracerQuery('AGM_Tracer{mode="pvVolts"}'),
        tracerQuery('AGM_Tracer{mode="chargeWatts"}'),
        tracerQuery('AGM_Tracer{mode="genEnergyToday"}'),
      ]);
      setTracerPv(tpv);
      setTracerPvVolts(tvolts);
      setTracerChargeW(tcharge);
      setTracerGenEnergy(tgen);

      // 2. Fetch history for key metrics (selected range)
      const now = Math.floor(Date.now() / 1000);
      const start = now - rangeHours * 3600;
      // Finer sampling for more detail (~360 points per range)
      const step = `${historyStepSec(rangeHours)}s`;

      // Use specific PromQL expressions as requested
      const historyQueries = [
        // Total PV includes the Tracer array (bypasses the EG4); sum() each term
        // so the label sets match for vector arithmetic. Same for battery power:
        // the Tracer charges the bank directly, invisible to eg4_pcharge/pdischarge.
        { name: 'pv_power', query: 'sum(eg4_ppv1) + sum(eg4_ppv2) + sum(AGM_Tracer{mode="pvWatts"})' },
        { name: 'battery_power', query: 'sum(eg4_pcharge) - sum(eg4_pdischarge) + sum(AGM_Tracer{mode="chargeWatts"})' },
        { name: 'load_power', query: 'eg4_load_power' },
        { name: 'soc', query: 'eg4_soc' },
        { name: 'battery_voltage', query: 'eg4_vbat' },
        { name: 'cycles', query: 'eg4_bmscyclecnt' },
        { name: 'cell_delta', query: '(eg4_bmsmaxcellvolt - eg4_bmsmincellvolt) * 1000' },
        { name: 'inv_temp', query: 'eg4_tinner' },
        { name: 'min_cell_temp', query: 'eg4_bmsmincelltemp' },
        { name: 'today_energy', query: 'eg4_epv1day + eg4_epv2day' },
        // Total solar today: EG4 strings + Tracer array (Tracer bypasses the EG4,
        // so its daily counter must be added; Wh → kWh like the daily chart).
        // sum() collapses the two label sets — a bare + between eg4 and
        // AGM_Tracer series matches on nothing and returns empty.
        { name: 'today_energy_total', query: 'sum(eg4_epv1day + eg4_epv2day) + sum(AGM_Tracer{mode="genEnergyToday"})/1000' },
        { name: 'eepsday', query: 'eg4_eepsday' },
        { name: 'grid_import', query: 'eg4_grid_import_power' },
        { name: 'tracer_pv', query: 'AGM_Tracer{mode="pvWatts"}' },
        { name: 'soh', query: 'eg4_soh' }
      ];

      const historyResults = await Promise.all(
        historyQueries.map(q =>
          apiGet('/api/query_range', { query: q.query, start, end: now, step })
        )
      );

      // Process history data into a format Recharts likes
      const timeMap: Record<number, any> = {};
      historyResults.forEach((res, idx) => {
        if (res.data.status === 'success' && res.data.data.result.length > 0) {
          const series = res.data.data.result[0].values;
          series.forEach(([time, val]: [number, string]) => {
            if (!timeMap[time]) timeMap[time] = { time };
            timeMap[time][historyQueries[idx].name] = parseFloat(val);
          });
        }
      });

      const formattedHistory = Object.values(timeMap).sort((a, b) => a.time - b.time);
      setHistoryData(formattedHistory);

      // 3. Daily energy totals for the last 7 days.
      // The eg4_*day counters rise from 0 at midnight to the day's total, so the
      // max value within each calendar day is that day's total.
      const dayStart = now - 7 * 86400;
      const dailyQueries = [
        { name: 'pv', query: 'eg4_epv1day + eg4_epv2day' },
        // The Tracer array charges the bank directly, bypassing the EG4, so its
        // generation is invisible to eg4_epv*day. Add the Tracer's own daily
        // counter (Wh → kWh) so charts/insights see total production. Its daily
        // counter resets at midnight like the EG4's, so max-per-day works too.
        { name: 'tracerPv', query: 'AGM_Tracer{mode="genEnergyToday"}/1000' },
        { name: 'load', query: 'eg4_eepsday' },
        { name: 'charge', query: 'eg4_echgday' },
        { name: 'discharge', query: 'eg4_edischgday' },
      ];
      const dailyResults = await Promise.all(
        dailyQueries.map(q => apiGet('/api/query_range', { query: q.query, start: dayStart, end: now, step: '3600s' }))
      );
      const dayMap: Record<string, any> = {};
      dailyResults.forEach((res, idx) => {
        if (res.data.status === 'success' && res.data.data.result.length > 0) {
          res.data.data.result[0].values.forEach(([t, v]: [number, string]) => {
            const d = new Date(t * 1000);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            if (!dayMap[key]) {
              dayMap[key] = {
                day: key,
                label: d.toLocaleDateString([], { weekday: 'short' }),
                date: d.toLocaleDateString([], { month: 'short', day: 'numeric' }),
              };
            }
            const val = parseFloat(v);
            dayMap[key][dailyQueries[idx].name] = Math.max(dayMap[key][dailyQueries[idx].name] || 0, val);
          });
        }
      });
      const days = Object.values(dayMap).sort((a, b) => a.day.localeCompare(b.day));
      // Total PV = EG4 strings + Tracer array; insights average over this.
      days.forEach((d: any) => { d.pvTotal = (d.pv || 0) + (d.tracerPv || 0); });
      setDailyData(days);

      // 4. SOC trend over the last 3h (linear regression) for the 50%-crossing projection.
      // A short window tracks the current charge/discharge regime instead of the
      // day/night average an 8h window would smooth into.
      try {
        const socTrendRes = await apiGet('/api/query_range', { query: 'eg4_soc', start: now - 3 * 3600, end: now, step: '300s' });
        if (socTrendRes.data.status === 'success' && socTrendRes.data.data.result.length > 0) {
          const pts = socTrendRes.data.data.result[0].values
            .map(([t, v]: [number, string]) => ({ t, v: parseFloat(v) }))
            .filter((p: { t: number; v: number }) => !isNaN(p.v));
          if (pts.length >= 2) {
            const t0 = pts[0].t;
            const xs = pts.map((p: { t: number; v: number }) => (p.t - t0) / 3600); // hours from first point
            const ys = pts.map((p: { t: number; v: number }) => p.v);
            const n = pts.length;
            const mx = xs.reduce((a: number, b: number) => a + b, 0) / n;
            const my = ys.reduce((a: number, b: number) => a + b, 0) / n;
            let num = 0, den = 0;
            for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) * (xs[i] - mx); }
            const slope = den > 0 ? num / den : 0; // % per hour
            setSocTrend({ slope, soc: ys[ys.length - 1] });
          }
        }
      } catch (e) {
        console.error('SOC trend fetch failed', e);
      }

      // 5. Home load trend for the last 6h (sparkline in the Home panel).
      try {
        const loadTrendRes = await apiGet('/api/query_range', { query: 'eg4_load_power_watts', start: now - 6 * 3600, end: now, step: '600s' });
        if (loadTrendRes.data.status === 'success' && loadTrendRes.data.data.result.length > 0) {
          setLoadTrend(
            loadTrendRes.data.data.result[0].values
              .map(([, v]: [number, string]) => parseFloat(v))
              .filter(v => !isNaN(v))
          );
        }
      } catch (e) {
        console.error('Load trend fetch failed', e);
      }

      // 6. Today's extremes: min/max SOC and max PV power since local midnight.
      try {
        const d = new Date();
        const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000;
        const [socRes, pvRes] = await Promise.all([
          apiGet('/api/query_range', { query: 'eg4_soc', start: midnight, end: now, step: '300s' }),
          apiGet('/api/query_range', { query: 'eg4_ppv1 + eg4_ppv2', start: midnight, end: now, step: '300s' }),
        ]);
        const socVals: number[] = [];
        const pvVals: number[] = [];
        if (socRes.data.status === 'success' && socRes.data.data.result.length > 0) {
          socRes.data.data.result[0].values.forEach(([, v]: [number, string]) => { const n = parseFloat(v); if (!isNaN(n)) socVals.push(n); });
        }
        if (pvRes.data.status === 'success' && pvRes.data.data.result.length > 0) {
          pvRes.data.data.result[0].values.forEach(([, v]: [number, string]) => { const n = parseFloat(v); if (!isNaN(n)) pvVals.push(n); });
        }
        if (socVals.length > 0 || pvVals.length > 0) {
          setTodayExtremes({
            socMin: socVals.length ? Math.min(...socVals) : 0,
            socMax: socVals.length ? Math.max(...socVals) : 0,
            pvMax: pvVals.length ? Math.max(...pvVals) : 0,
          });
        }
      } catch (e) {
        console.error('Today extremes fetch failed', e);
      }

      setLastUpdated(new Date());
      setError(null);
    } catch (err: any) {
      console.error('Data fetch error', err);
      const data = err.response?.data;
      if (data) setLastRawResponse(data);
      const msg = data?.error || err.message;
      setError(`Connection Error: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, REFRESH_INTERVAL);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeHours]);

  const fmtKwh = (v: number | undefined) => {
    if (v === undefined) return '--';
    return `${Math.round(v).toLocaleString()} kWh`;
  };

  const formatTime = (unix: number) => {
    const d = new Date(unix * 1000);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    // Include day for multi-day ranges so ticks stay unambiguous
    return rangeHours >= 24
      ? `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`
      : time;
  };

  // Group raw eg4_* metrics into category columns
  const categorize = (name: string): string => {
    const n = name.replace(/^eg4_/, '');
    // Daily and lifetime counters get their own sections (they're counters,
    // not instantaneous values — keeping them out of Power/Voltage/etc.)
    if (/today$|_day$/.test(n)) return 'Daily Totals';
    if (/total$|_all$/.test(n)) return 'Lifetime Totals';
    if (/temp|^t/.test(n)) return 'Temperature';
    if (/curr/.test(n)) return 'Current';
    if (/volt|^v/.test(n)) return 'Voltage';
    if (/^e/.test(n)) return 'Energy';
    if (/^p|pps|peps|seps|feps/.test(n)) return 'Power';
    if (/soc|status|event|cycle|fault|success|state|^fac$|^qac$|warning/.test(n)) return 'Status';
    return 'Other';
  };

  // Human-readable explanations for eg4_* metrics (EG4/Growatt protocol conventions)
  const metricInfo = (short: string): string => {
    const exact: Record<string, string> = {
      // Power
      feps: 'EPS output frequency (Hz)',
      pcharge: 'Power charging the battery (W)',
      pdischarge: 'Power discharging from the battery (W)',
      peps: 'Load power delivered by the inverter (W)',
      pinv: 'Inverter output power (W)',
      ppv: 'Total PV input power (W)',
      ppv1: 'PV string 1 input power (W)',
      ppv2: 'PV string 2 input power (W)',
      ppv3: 'PV string 3 input power (W)',
      prec: 'AC input (grid/generator) power (W)',
      ptogrid: 'Power exported to the grid (W)',
      ptouser: 'Power consumed by home loads (W)',
      seps: 'Total backup (EPS) output power (W)',
      // Energy (all = lifetime total, day = today)
      echgall: 'Total energy charged into the battery (kWh)',
      echgday: 'Energy charged into the battery today (kWh)',
      edischgall: 'Total energy discharged from the battery (kWh)',
      edischgday: 'Energy discharged from the battery today (kWh)',
      eepsall: 'Total energy delivered to backup loads (kWh)',
      eepsday: 'Energy delivered to backup loads today (kWh)',
      einvall: 'Total energy produced by the inverter (kWh)',
      einvday: 'Energy produced by the inverter today (kWh)',
      epv1all: 'Total energy from PV string 1 (kWh)',
      epv1day: 'Energy from PV string 1 today (kWh)',
      epv2all: 'Total energy from PV string 2 (kWh)',
      epv2day: 'Energy from PV string 2 today (kWh)',
      epv3all: 'Total energy from PV string 3 (kWh)',
      epv3day: 'Energy from PV string 3 today (kWh)',
      epvall: 'Total PV energy generated (kWh)',
      epvday: 'PV energy generated today (kWh)',
      erecall: 'Total energy drawn from AC input/grid (kWh)',
      erecday: 'Energy drawn from AC input/grid today (kWh)',
      etogridall: 'Total energy exported to the grid (kWh)',
      etogridday: 'Energy exported to the grid today (kWh)',
      etouserall: 'Total energy consumed by home loads (kWh)',
      etouserday: 'Energy consumed by home loads today (kWh)',
      // Voltage
      battinternalvolt: 'Battery internal voltage (V)',
      bmsmaxcellvolt: 'Highest individual cell voltage (V)',
      bmsmincellvolt: 'Lowest individual cell voltage (V)',
      chargevoltref: 'Charge voltage setpoint/reference (V)',
      dischgcutvolt: 'Discharge cutoff voltage (V)',
      invbatvoltsample: 'Inverter battery voltage sample (V)',
      vacr: 'AC-side voltage, phase R (raw register)',
      vacs: 'AC-side voltage, phase S (raw register)',
      vact: 'AC-side voltage, phase T (raw register)',
      vbat: 'Battery voltage (V)',
      vbus1: 'DC bus 1 voltage (V)',
      vbus2: 'DC bus 2 voltage (V)',
      vepsr: 'EPS output voltage, phase R (raw register)',
      vepss: 'EPS output voltage, phase S (raw register)',
      vepst: 'EPS output voltage, phase T (raw register)',
      vpv1: 'PV string 1 voltage (V)',
      vpv2: 'PV string 2 voltage (V)',
      vpv3: 'PV string 3 voltage (V)',
      // Current
      bmsbatcurrent: 'Battery current (A; negative = discharging)',
      maxchgcurr: 'Maximum charge current limit (A)',
      maxdischgcurr: 'Maximum discharge current limit (A)',
      // Temperature
      bmsmaxcelltemp: 'Highest individual cell temperature (°C)',
      bmsmincelltemp: 'Lowest individual cell temperature (°C)',
      tbat: 'Battery temperature (°C)',
      tinner: 'Inverter internal temperature (°C)',
      tradiator1: 'Heatsink / temp sensor 1 (°C)',
      tradiator2: 'Heatsink / temp sensor 2 (°C)',
      tradiator3: 'Heatsink / temp sensor 3 (°C)',
      // Status
      bmscyclecnt: 'Battery cycle count',
      bmsfwupdatestate: 'BMS firmware update state',
      fac: 'Raw status register (fac)',
      faultcode: 'Fault code (0 = no fault)',
      internalfault: 'Internal fault flag (0 = none)',
      qac: 'Raw AC status register (qac)',
      soc: 'State of charge (%)',
      soctext: 'State of charge, text form (%)',
      status: 'Inverter operating status code',
      scrape_success: 'Prometheus scrape health (1 = OK)',
      warningcode: 'Warning code (0 = no warning)',
    };
    if (exact[short]) return exact[short];
    const batstatus = short.match(/^batstatus(\d+|inv)$/);
    if (batstatus) {
      return batstatus[1] === 'inv'
        ? 'Raw BMS inverter status register (bit flags)'
        : `Raw BMS status register ${batstatus[1]} (bit flags)`;
    }
    const bmsevent = short.match(/^bmsevent(\d+)$/);
    if (bmsevent) return `Raw BMS event register ${bmsevent[1]} (bit flags)`;
    return '';
  };

  const groupedMetrics = useMemo(() => {
    const groups: Record<string, [string, number][]> = {};
    Object.entries(currentValues).sort().forEach(([name, val]: [string, number]) => {
      const cat = categorize(name);
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push([name, val]);
    });
    const order = ['Power', 'Energy', 'Daily Totals', 'Lifetime Totals', 'Voltage', 'Current', 'Temperature', 'Status', 'Other'];
    return order.filter(c => groups[c]).map(c => ({ category: c, items: groups[c] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentValues]);

  // Key stats mapping - trying to be flexible with naming
  const getVal = (keys: string[]) => {
    for (const key of keys) {
      if (currentValues[key] !== undefined) return currentValues[key];
    }
    // Try fuzzy match if exact match fails
    const found = Object.keys(currentValues).find(k => keys.some(search => k.includes(search)));
    return found ? currentValues[found] : undefined;
  };

  const pCharge = currentValues['eg4_pcharge'] || 0;
  const pDischarge = currentValues['eg4_pdischarge'] || 0;

  // Net battery charging: Tracer charge output (battery side) adjusted by the
  // EG4's battery flow. EG4 discharging => subtract the discharge; EG4 charging
  // => add the charge. NOTE: use tracerChargeW, not tracerPv — pvWatts is the
  // panel-side input and overstates what actually reaches the bank.
  const eg4Flow = pCharge > 10 ? pCharge : pDischarge > 10 ? -pDischarge : 0;
  const netCharge = (tracerChargeW || 0) + eg4Flow;

  // Inverter loss / self-consumption: power balance through the EG4.
  // Energy in (EG4 PV + battery discharge + generator/grid AC input) minus energy
  // out (house load + battery charge) is what the inverter burns as loss. The AC
  // input must be counted — otherwise the balance goes strongly negative while the
  // generator charges the battery.
  // House load: off-grid the EPS output (eg4_load_power_watts, register 24) is the
  // true load and updates every 5 s; the CT register (eg4_load_power, reg 170) only
  // refreshes every ~2 min. When grid import is active the EPS output reads 0, so
  // fall back to the CT measurement.
  const eg4PvNow = (currentValues['eg4_ppv1'] || 0) + (currentValues['eg4_ppv2'] || 0);
  const gridImport = currentValues['eg4_grid_import_power'] || 0;
  const houseLoadW = gridImport > 0
    ? (currentValues['eg4_load_power'] || 0)
    : (currentValues['eg4_load_power_watts'] || 0);
  const invIn = eg4PvNow + pDischarge + gridImport;
  const lossW = invIn - houseLoadW - pCharge;
  const lossPct = invIn > 0 ? (lossW / invIn) * 100 : 0;
  const lossActive = invIn > 10 && lossW > 0;

  // The inverter counts as "working" whenever power flows through it:
  // PV or battery in, house load out, or battery charging.
  const eg4Active = invIn > 10 || houseLoadW > 10 || pCharge > 10;

  // Sparkline points for the Home panel (last 6h of load), scaled to a 100x28 viewBox.
  const loadSpark = loadTrend.length >= 2 ? (() => {
    const max = Math.max(...loadTrend, 1);
    const pts = loadTrend.map((v, i) => `${(i / (loadTrend.length - 1)) * 100},${27 - (v / max) * 25}`);
    return { line: pts.join(' '), area: `0,28 ${pts.join(' ')} 100,28` };
  })() : null;

  const batteryFlow = useMemo(() => {
    if (pCharge > 10) return { label: 'Charging', color: 'text-emerald-300', glow: 'shadow-emerald-500/30', chip: 'from-emerald-500/25 to-emerald-500/5 border-emerald-400/30', icon: ArrowUpRight, value: pCharge };
    // Net discharge: Tracer solar is charging the battery at the same time, so the
    // effective drain rate is pdischarge minus tracer charge output (mirrors
    // netCharge on the charging side). If tracer exceeds discharge, netCharge > 0
    // takes over.
    if (pDischarge > 10) return { label: 'Discharging', color: 'text-rose-300', glow: 'shadow-rose-500/30', chip: 'from-rose-500/25 to-rose-500/5 border-rose-400/30', icon: ArrowDownRight, value: Math.max(0, pDischarge - (tracerChargeW || 0)) };
    return { label: 'Idle', color: 'text-slate-400', glow: '', chip: 'from-white/10 to-white/5 border-white/10', icon: Activity, value: 0 };
  }, [pCharge, pDischarge, tracerChargeW]);

  // Stale-data detection. Two independent signals:
  //  1. Prometheus scrape age (original): exporter refreshes ~4 min; flag >10 min.
  //  2. Collector freshness gauge (eg4_collector_stale): fires when the collector
  //     cannot reach the inverter's WiFi dongle. The scrape itself still looks
  //     fresh (it serves cached rows) — the exact blind spot that let the
  //     2026-12-27 dongle outage masquerade as flat data.
  const staleSeconds = lastScrape !== null ? Math.max(0, Math.floor(Date.now() / 1000 - lastScrape)) : null;
  const collectorStale = currentValues['eg4_collector_stale'] === 1;
  const collectorAgeSec = currentValues['eg4_collector_data_age_seconds'];
  const isStale = (staleSeconds !== null && staleSeconds > 600) || collectorStale;
  const lastGoodUpdate = collectorAgeSec !== undefined && collectorAgeSec >= 0
    ? new Date(Date.now() - collectorAgeSec * 1000)
    : null;

  // Threshold warnings for stat cards
  const socVal = getVal(['eg4_soc_percent', 'eg4_battery_soc', 'eg4_soc']);
  const cellDeltaVal = (getVal(['eg4_bmsmaxcellvolt']) !== undefined && getVal(['eg4_bmsmincellvolt']) !== undefined)
    ? (getVal(['eg4_bmsmaxcellvolt'])! - getVal(['eg4_bmsmincellvolt'])!) * 1000
    : undefined;
  const invTempVal = getVal(['eg4_tinner', 'eg4_temp_inv', 'eg4_inverter_temp']);
  const minCellTempVal = getVal(['eg4_bmsmincelltemp', 'eg4_min_cell_temp']);
  const warn = {
    soc: socVal !== undefined && socVal < 20,
    cellDelta: cellDeltaVal !== undefined && cellDeltaVal > 50,
    invTemp: invTempVal !== undefined && invTempVal > 45,
    minCellTemp: minCellTempVal !== undefined && minCellTempVal > 45,
  };

  // ---- Weekly analytics: averages, per-day deltas, battery projection, verdict ----
  const todayKey = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  // Full days only — today is still accumulating, so it would skew the average.
  const fullDays = dailyData.filter((d: any) => d.day !== todayKey);
  const avgOf = (vals: number[]) => (vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0);
  const weekAvg = fullDays.length > 0 ? {
    pv: avgOf(fullDays.map((d: any) => d.pvTotal || 0)),
    load: avgOf(fullDays.map((d: any) => d.load || 0)),
    charge: avgOf(fullDays.map((d: any) => d.charge || 0)),
    discharge: avgOf(fullDays.map((d: any) => d.discharge || 0)),
    days: fullDays.length,
  } : null;

  const todayPvEg4 = (currentValues['eg4_epv1day'] || 0) + (currentValues['eg4_epv2day'] || 0);
  const todayTracerKwh = (tracerGenEnergy || 0) / 1000;
  const todayPV = todayPvEg4 + todayTracerKwh;
  const todayLoad = currentValues['eg4_eepsday'] || 0;
  const todayNet = todayPV - todayLoad;
  const weeklyBalance = weekAvg ? weekAvg.pv - weekAvg.load : 0;

  // Projected time-to-empty at the current house load ("Now" card). Battery
  // capacity is Ah; 51.2 V is the LiFePO4 48 V nominal.
  const battCapAh = currentValues['eg4_battery_capacity'] || 0;
  const battRemainingWh = battCapAh * 51.2 * (socVal || 0) / 100;
  const ttlHours = houseLoadW > 10 ? battRemainingWh / houseLoadW : null;
  const ttlText = ttlHours === null ? '--'
    : ttlHours >= 48 ? `${(ttlHours / 24).toFixed(1)}d`
    : `${ttlHours.toFixed(1)}h`;
  // Time until SOC reaches 50% at the same load rate (TTL pill stat).
  const halfHours = ttlHours !== null && (socVal || 0) > 50
    ? battRemainingWh * ((socVal! - 50) / socVal!) / houseLoadW
    : null;
  const halfText = halfHours === null ? '--'
    : halfHours >= 48 ? `${(halfHours / 24).toFixed(1)}d`
    : `${halfHours.toFixed(1)}h`;

  // Per-day % delta vs the weekly average for the selected metric
  const deltaData = fullDays.map((d: any) => {
    const avg = weekAvg ? weekAvg[deltaMetric] : 0;
    // PV delta compares total production (EG4 + Tracer), matching weekAvg.pv.
    const val = d[deltaMetric === 'pv' ? 'pvTotal' : deltaMetric] || 0;
    return { date: d.date, delta: avg > 0 ? ((val - avg) / avg) * 100 : 0, value: val, avg };
  });
  const deltaColor = (delta: number) => {
    const moreIsBad = deltaMetric === 'load';
    const positive = delta >= 0;
    if (moreIsBad) return positive ? '#fb7185' : '#34d399'; // load: more = rose, less = emerald
    return positive ? '#34d399' : '#fb7185';
  };

  // Battery 50%-crossing projection from the recent SOC slope (%/hour)
  const socForecast = (() => {
    if (!socTrend) return null;
    const { slope, soc } = socTrend;
    const fmtTime = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (soc > 50.5 && slope < -0.05) {
      const hours = (soc - 50) / Math.abs(slope);
      return { kind: 'falling' as const, hours, eta: fmtTime(new Date(Date.now() + hours * 3600000)), rate: Math.abs(slope) };
    }
    if (soc < 49.5 && slope > 0.05) {
      const hours = (50 - soc) / slope;
      return { kind: 'rising' as const, hours, eta: fmtTime(new Date(Date.now() + hours * 3600000)), rate: slope };
    }
    const steadyKind = soc > 50 ? 'above' : 'below';
    return { kind: steadyKind, hours: null, eta: null, rate: slope };
  })();

  // Verdict: making more than we use, and should consumption be cut back?
  const producingMore = weeklyBalance >= 0;
  const verdict = producingMore
    ? { ok: true, text: `You're making more than you use on average (+${weeklyBalance.toFixed(1)} kWh/day). No need to cut back.` }
    : (socVal !== undefined && socVal > 60
      ? { ok: false, text: `You're using more than you make (${weeklyBalance.toFixed(1)} kWh/day), but the battery has headroom at ${socVal.toFixed(0)}%. Keep an eye on it.` }
      : { ok: false, text: `You're using more than you make (${weeklyBalance.toFixed(1)} kWh/day) and the battery is low — cut back consumption.` });

  const stats = [
    {
      label: 'Battery',
      value: getVal(['eg4_soc_percent', 'eg4_battery_soc', 'eg4_soc']) !== undefined ? `${getVal(['eg4_soc_percent', 'eg4_battery_soc', 'eg4_soc'])?.toFixed(1)}%` : '--%',
      icon: Battery,
      accent: 'emerald',
      historyKey: 'soc',
      warn: warn.soc,
      subLabel: batteryFlow.label,
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-emerald-200/60">
          <span>{getVal(['eg4_vbat'])?.toFixed(2) ?? '--'}V</span>
          <span>{getVal(['eg4_bmscyclecnt']) ?? '--'} cyc</span>
          <span>{batteryFlow.value > 0 ? formatWatts(batteryFlow.value) : 'idle'}</span>
        </div>
      )
    },
    {
      label: 'SOH',
      value: getVal(['eg4_soh']) !== undefined ? `${getVal(['eg4_soh'])?.toFixed(0)}%` : '--%',
      icon: Activity,
      accent: 'violet',
      historyKey: 'soh',
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-violet-200/60">
          <span>{getVal(['eg4_bmsmincelltemp'])?.toFixed(1) ?? '--'}°C</span>
        </div>
      )
    },
    {
      label: 'PV Power',
      value: formatWatts((currentValues['eg4_ppv1'] || 0) + (currentValues['eg4_ppv2'] || 0) || getVal(['eg4_pv_power_watts', 'eg4_pv_watts', 'eg4_solar_power'])),
      icon: Sun,
      accent: 'amber',
      historyKey: 'pv_power',
      subLabel: ((currentValues['eg4_ppv1'] || 0) + (currentValues['eg4_ppv2'] || 0)) === 0 ? 'Idle' : undefined,
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-amber-200/60">
          <span>1: {formatWatts(currentValues['eg4_ppv1'])} {getVal(['pv1_voltage'])?.toFixed(1)}V</span>
          <span>2: {formatWatts(currentValues['eg4_ppv2'])} {getVal(['pv2_voltage'])?.toFixed(1)}V</span>
        </div>
      )
    },
    {
      label: 'Tracer Solar',
      value: formatWatts(tracerPv),
      icon: Sun,
      accent: 'amber',
      historyKey: 'tracer_pv',
      subLabel: (tracerPv || 0) === 0 ? 'Idle' : undefined,
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-amber-200/60">
          <span>{tracerPvVolts?.toFixed(1) ?? '--'}V</span>
          <span>{formatWatts(tracerChargeW)} chg</span>
          <span>{((tracerGenEnergy ?? 0) / 1000).toFixed(1)}kWh</span>
        </div>
      )
    },
    {
      label: 'Solar Energy Today',
      value: (currentValues['eg4_epv1day'] !== undefined || currentValues['eg4_epv2day'] !== undefined)
        ? `${((currentValues['eg4_epv1day'] || 0) + (currentValues['eg4_epv2day'] || 0)).toFixed(1)}kWh`
        : '--kWh',
      icon: Sun,
      accent: 'yellow',
      historyKey: 'today_energy'
    },
    {
      // Total generation today = EG4 strings + Tracer array. The Tracer charges
      // the bank directly (bypasses the EG4), so its own daily counter (Wh) is
      // added here; both components are shown in the detail row.
      label: 'Generated Today',
      value: `${todayPV.toFixed(1)}kWh`,
      icon: Sun,
      accent: 'yellow',
      historyKey: 'today_energy_total',
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-yellow-200/60">
          <span>PV {todayPvEg4.toFixed(1)} kWh</span>
          <span>Tracer {todayTracerKwh.toFixed(1)} kWh</span>
        </div>
      )
    },
    {
      // Energy delivered to house loads today (EPS/backup register — the
      // firmware's load_energy_today counter reads 0 on this unit).
      label: 'Consumed Today',
      value: `${todayLoad.toFixed(1)}kWh`,
      icon: PlugZap,
      accent: 'sky',
      historyKey: 'eepsday',
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-sky-200/60">
          <span>Generator {(currentValues['eg4_rec_energy_today'] || 0).toFixed(1)}</span>
          <span>Batt {(currentValues['eg4_discharge_energy_today'] || 0).toFixed(1)} kWh</span>
        </div>
      )
    },
    {
      label: 'House Load',
      // Same source as the flow panel's Home Loads: fast EPS register off-grid,
      // CT only when generator AC is active. The CT register refreshes ~2 min.
      value: formatWatts(houseLoadW),
      icon: Zap,
      accent: 'sky',
      historyKey: 'load_power'
    },
    {
      label: 'Cells Delta',
      value: (getVal(['eg4_bmsmaxcellvolt']) !== undefined && getVal(['eg4_bmsmincellvolt']) !== undefined)
        ? `${((getVal(['eg4_bmsmaxcellvolt'])! - getVal(['eg4_bmsmincellvolt'])!) * 1000).toFixed(1)}mV`
        : '--mV',
      icon: Gauge,
      accent: 'cyan',
      historyKey: 'cell_delta',
      warn: warn.cellDelta || warn.minCellTemp,
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-cyan-200/60">
          <span>{getVal(['eg4_bmsmincellvolt'])?.toFixed(2) ?? '--'}–{getVal(['eg4_bmsmaxcellvolt'])?.toFixed(2) ?? '--'}V</span>
          <span>{getVal(['eg4_bmsmincelltemp', 'eg4_min_cell_temp'])?.toFixed(1) ?? '--'}°C min</span>
        </div>
      )
    },
    {
      label: 'Generator',
      // The 6000XP's gen_* registers (121-125) are invalid on this model — they
      // report garbage (e.g. 41,940 W at idle, a frozen "energy today" counter)
      // and gen_frequency never leaves 0. Off-grid, the AC input IS the
      // generator, so use the grid-import counters: grid_import_power for live
      // input, grid_import_today for the daily total (resets at midnight;
      // validated against the 2026-12-21 generator run). rec_energy_today is
      // deliberately NOT added — it is the subset of grid import that went to
      // battery charging, so summing them double-counts.
      value: formatWatts(currentValues['eg4_grid_import_power'] || 0),
      icon: PlugZap,
      accent: 'orange',
      historyKey: 'grid_import',
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-orange-200/60">
          <span>{(currentValues['eg4_grid_import_today'] || 0).toFixed(1)} kWh today</span>
          <span>gen input</span>
        </div>
      )
    },
    {
      label: 'TTL',
      // Projected time-to-empty at the current house load (Now card uses the
      // same projection). Sparkline reuses the load trend that drives it.
      value: ttlText,
      icon: Clock,
      accent: 'sky',
      historyKey: 'load_power',
      detail: (
        <div className="mt-1 flex gap-2.5 text-[10px] font-mono tabular-nums text-sky-200/60">
          <span>{(battRemainingWh / 1000).toFixed(0)} kWh left</span>
          <span>@ {houseLoadW.toFixed(0)} W</span>
          <span>50% in {halfText}</span>
        </div>
      )
    },
    {
      label: 'Inv Temp',
      value: getVal(['eg4_tinner', 'eg4_temp_inv', 'eg4_inverter_temp']) !== undefined ? `${getVal(['eg4_tinner', 'eg4_temp_inv', 'eg4_inverter_temp'])?.toFixed(1)}°C` : '--°C',
      icon: Thermometer,
      accent: 'rose',
      historyKey: 'inv_temp',
      warn: warn.invTemp
    },
  ];

  const accentMap: Record<string, { text: string; chip: string; stroke: string; glow: string }> = {
    emerald: { text: 'text-emerald-300', chip: 'from-emerald-500/30 to-emerald-500/5 border-emerald-400/25', stroke: '#34d399', glow: 'group-hover:shadow-emerald-500/20' },
    amber: { text: 'text-amber-300', chip: 'from-amber-500/30 to-amber-500/5 border-amber-400/25', stroke: '#fbbf24', glow: 'group-hover:shadow-amber-500/20' },
    yellow: { text: 'text-yellow-300', chip: 'from-yellow-500/30 to-yellow-500/5 border-yellow-400/25', stroke: '#fde047', glow: 'group-hover:shadow-yellow-500/20' },
    sky: { text: 'text-sky-300', chip: 'from-sky-500/30 to-sky-500/5 border-sky-400/25', stroke: '#38bdf8', glow: 'group-hover:shadow-sky-500/20' },
    violet: { text: 'text-violet-300', chip: 'from-violet-500/30 to-violet-500/5 border-violet-400/25', stroke: '#a78bfa', glow: 'group-hover:shadow-violet-500/20' },
    orange: { text: 'text-orange-300', chip: 'from-orange-500/30 to-orange-500/5 border-orange-400/25', stroke: '#fb923c', glow: 'group-hover:shadow-orange-500/20' },
    cyan: { text: 'text-cyan-300', chip: 'from-cyan-500/30 to-cyan-500/5 border-cyan-400/25', stroke: '#22d3ee', glow: 'group-hover:shadow-cyan-500/20' },
    rose: { text: 'text-rose-300', chip: 'from-rose-500/30 to-rose-500/5 border-rose-400/25', stroke: '#fb7185', glow: 'group-hover:shadow-rose-500/20' },
    blue: { text: 'text-blue-300', chip: 'from-blue-500/30 to-blue-500/5 border-blue-400/25', stroke: '#60a5fa', glow: 'group-hover:shadow-blue-500/20' },
    slate: { text: 'text-slate-400', chip: 'from-white/10 to-white/5 border-white/10', stroke: '#94a3b8', glow: '' },
  };

  // Units per sparkline history key, for the hover tooltip
  const unitMap: Record<string, string> = {
    soc: '%', battery_power: 'W', pv_power: 'W', today_energy: 'kWh', today_energy_total: 'kWh',
    eepsday: 'kWh', load_power: 'W', battery_voltage: 'V', cycles: '', cell_delta: 'mV',
    inv_temp: '°C', min_cell_temp: '°C', grid_import: 'W', tracer_pv: 'W', soh: '%',
  };

  const formatSparkVal = (key: string, v: number) => {
    const unit = unitMap[key] || '';
    if (unit === 'W') return formatWatts(v);
    if (unit === '%') return `${v.toFixed(1)}%`;
    if (unit === 'V') return `${v.toFixed(2)}V`;
    if (unit === 'kWh') return `${v.toFixed(1)}kWh`;
    if (unit === 'mV') return `${v.toFixed(1)}mV`;
    if (unit === '°C') return `${v.toFixed(1)}°C`;
    return `${v.toFixed(0)}`;
  };

  return (
    <div className="min-h-screen text-white font-sans relative overflow-x-hidden">
      {/* Ambient background */}
      <div className="fixed inset-0 -z-10 bg-[#070b14]" />
      <div className="fixed -top-40 -left-40 -z-10 h-[34rem] w-[34rem] rounded-full bg-emerald-500/10 blur-[120px]" />
      <div className="fixed top-1/3 -right-40 -z-10 h-[30rem] w-[30rem] rounded-full bg-sky-500/10 blur-[120px]" />
      <div className="fixed -bottom-40 left-1/3 -z-10 h-[26rem] w-[26rem] rounded-full bg-amber-500/[0.07] blur-[120px]" />

      <div className="max-w-7xl mx-auto px-4 md:px-8 py-6">
        {/* Header */}
        <header className="mb-6 glass rounded-3xl px-6 py-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-5">
            <div className="cube-container hidden sm:block shrink-0">
              <div className="cube">
                <div className="cube-face face-front text-amber-300"><Sun size={26} /></div>
                <div className="cube-face face-back text-emerald-400"><Battery size={26} /></div>
                <div className="cube-face face-right text-sky-400"><Zap size={26} /></div>
                <div className="cube-face face-left text-purple-400"><Activity size={26} /></div>
                <div className="cube-face face-top text-orange-400"><RefreshCw size={26} /></div>
                <div className="cube-face face-bottom text-cyan-400"><Gauge size={26} /></div>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-3 mb-1">
                <span className={cn("flex items-center gap-1.5 text-[10px] uppercase tracking-[0.2em] font-semibold", isStale ? "text-amber-300" : "text-emerald-300")}>
                  <span className="relative flex h-2 w-2">
                    {!isStale && <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />}
                    <span className={cn("relative inline-flex rounded-full h-2 w-2", isStale ? "bg-amber-400" : "bg-emerald-400")} />
                  </span>
                  {isStale ? 'Data Stale' : 'System Live'}
                </span>
                <span className={cn("flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] uppercase tracking-widest font-bold border bg-gradient-to-b", batteryFlow.chip, batteryFlow.color)}>
                  <batteryFlow.icon size={11} strokeWidth={3} />
                  {batteryFlow.label}
                </span>
              </div>
              <h1 className="text-2xl md:text-4xl font-display font-bold tracking-tight">
                Chateau Lake <span className="bg-gradient-to-r from-emerald-300 via-sky-300 to-amber-300 bg-clip-text text-transparent">Solar</span>
                <span className="ml-2 text-sm md:text-lg font-normal text-slate-500">v1.0.25</span>
              </h1>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-[10px] uppercase tracking-widest font-semibold text-slate-500">
                <span>All-time</span>
                <span className="text-amber-300 tabular-nums normal-case tracking-normal">PV {fmtKwh(currentValues['eg4_epvall'])}</span>
                <span className="text-sky-300 tabular-nums normal-case tracking-normal">Load {fmtKwh(currentValues['eg4_eepsall'])}</span>
                <span className="text-emerald-300 tabular-nums normal-case tracking-normal">Chg {fmtKwh(currentValues['eg4_echgall'])}</span>
                <span className="text-rose-300 tabular-nums normal-case tracking-normal">Dis {fmtKwh(currentValues['eg4_edischgall'])}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-col items-start md:items-end gap-1.5">
            <div className="flex items-center gap-4 text-xs text-slate-400">
              <div className="flex items-center gap-1.5">
                <Clock size={13} />
                <span className="tabular-nums">{lastUpdated.toLocaleTimeString()}</span>
              </div>
              <button
                onClick={fetchData}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full glass hover:bg-white/10 transition-all text-slate-300 hover:text-white"
              >
                <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                <span className="text-[11px] font-semibold uppercase tracking-wider">Refresh</span>
              </button>
            </div>
            <div className="text-[10px] text-slate-500 uppercase tracking-[0.2em]">
              Source: {typeof window !== 'undefined' ? window.location.host : 'local'}
            </div>
          </div>
        </header>

        {/* Stale-data popup — fixed so it stays visible while scrolling */}
        {isStale && !staleDismissed && (
          <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[min(92vw,44rem)] glass rounded-2xl px-4 py-3 flex items-start gap-3 border !border-amber-400/40 bg-amber-500/[0.12] shadow-xl shadow-amber-500/10 backdrop-blur">
            <AlertCircle size={18} className="text-amber-300 shrink-0 mt-0.5 animate-pulse" />
            <p className="text-sm text-amber-100 leading-snug">
              {collectorStale ? (
                <>
                  <b>EG4 data is stale</b> — the collector can't reach the inverter's WiFi dongle.
                  {lastGoodUpdate && (
                    <> Last good update: <b>{lastGoodUpdate.toLocaleTimeString()}</b>.</>
                  )}{' '}
                  Power-cycle the dongle at 192.168.1.3; ironman reconnects automatically.
                </>
              ) : (
                <>
                  Data may be stale — last scrape {staleSeconds !== null && staleSeconds >= 3600
                    ? `${Math.floor(staleSeconds / 3600)}h ${Math.floor((staleSeconds % 3600) / 60)}m ago`
                    : `${Math.floor((staleSeconds || 0) / 60)}m ago`}
                  . The exporter may be offline.
                </>
              )}
            </p>
            <button
              onClick={() => setStaleDismissed(true)}
              aria-label="Dismiss stale-data warning"
              className="ml-auto shrink-0 text-amber-300/70 hover:text-amber-200 text-xl leading-none px-1"
            >
              ×
            </button>
          </div>
        )}

        {/* Error / debug panel */}
        {error && (
          <div className="mb-6">
            <div className="glass rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 border !border-rose-500/25 bg-rose-500/[0.07]">
              <div className="flex items-center gap-3 text-rose-300">
                <AlertCircle size={18} />
                <p className="text-sm">{error}</p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setShowDebug(!showDebug)}
                  className="glass-btn text-[10px] uppercase tracking-widest font-bold"
                >
                  {showDebug ? 'Hide Debug' : 'Show Debug'}
                </button>
                <button
                  onClick={fetchAllMetrics}
                  className="glass-btn text-[10px] uppercase tracking-widest font-bold"
                >
                  List All Metrics
                </button>
                <button
                  onClick={() => setManualQuery('1+1')}
                  className="glass-btn text-[10px] uppercase tracking-widest font-bold"
                >
                  Manual Query
                </button>
              </div>
            </div>
            {manualQuery && (
              <div className="mt-2 glass rounded-2xl p-4">
                <div className="flex gap-2 mb-2">
                  <input
                    type="text"
                    value={manualQuery}
                    onChange={(e) => setManualQuery(e.target.value)}
                    className="flex-1 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-sky-400/50"
                    placeholder="Enter Prometheus query..."
                  />
                  <button
                    onClick={runManualQuery}
                    className="bg-emerald-400 text-black text-[10px] font-bold px-4 py-1.5 rounded-xl hover:bg-emerald-300 transition-colors"
                  >
                    Run
                  </button>
                </div>
                {manualResult && (
                  <pre className="text-[10px] text-slate-400 leading-tight overflow-auto max-h-40">
                    {JSON.stringify(manualResult, null, 2)}
                  </pre>
                )}
              </div>
            )}
            {showDebug && lastRawResponse && (
              <div className="mt-2 glass rounded-2xl p-4 overflow-auto max-h-60">
                <pre className="text-[10px] text-slate-400 leading-tight">
                  {JSON.stringify(lastRawResponse, null, 2)}
                </pre>
              </div>
            )}
            {showAllMetrics && allMetrics.length > 0 && (
              <div className="mt-2 glass rounded-2xl p-4 overflow-auto max-h-60">
                <h3 className="text-[10px] uppercase tracking-widest font-bold text-slate-400 mb-2">Available Metrics:</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1">
                  {allMetrics.map(m => (
                    <div key={m} className="text-[9px] text-slate-400 font-mono">{m}</div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Now card — one-screen summary for phones */}
        <div className="glass rounded-2xl p-4 mb-5 border !border-white/10 shadow-lg shadow-black/20">
          <div className="flex items-center justify-between mb-3">
            <div className={cn("flex items-center gap-2 rounded-full border bg-gradient-to-b px-3 py-1 text-[11px] font-bold uppercase tracking-wider", batteryFlow.chip, batteryFlow.color)}>
              <batteryFlow.icon size={13} />
              {batteryFlow.label}
              {batteryFlow.value > 0 && <span className="tabular-nums font-mono">{formatWatts(batteryFlow.value)}</span>}
            </div>
            <span className="text-[10px] uppercase tracking-widest font-semibold text-slate-500">Now</span>
          </div>

          {/* SOC bar + projected TTL */}
          <div className="flex items-center gap-3 mb-1.5">
            <div className="flex-1 h-2.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500/80 to-emerald-300/80 transition-all duration-500"
                style={{ width: `${Math.min(100, Math.max(0, socVal || 0))}%` }}
              />
            </div>
            <span className="text-xl font-bold tabular-nums text-slate-100">
              {socVal !== undefined ? `${socVal.toFixed(0)}%` : '--%'}
            </span>
          </div>
          <div className="text-[10px] font-mono tabular-nums text-slate-400 mb-3">
            {currentValues['eg4_vbat'] !== undefined ? `${currentValues['eg4_vbat']?.toFixed(1)} V` : '-- V'}
            {' · '}TTL <span className="text-slate-300">{ttlText}</span> @ {formatWatts(houseLoadW)}
          </div>

          {/* Today summary */}
          <div className="grid grid-cols-3 gap-2 mb-3 text-center">
            <div className="rounded-xl bg-white/5 py-2">
              <div className="text-[9px] uppercase tracking-widest text-slate-500 mb-0.5">PV today</div>
              <div className="text-sm font-bold tabular-nums text-amber-200">{todayPV.toFixed(1)} kWh</div>
            </div>
            <div className="rounded-xl bg-white/5 py-2">
              <div className="text-[9px] uppercase tracking-widest text-slate-500 mb-0.5">Load today</div>
              <div className="text-sm font-bold tabular-nums text-sky-200">{todayLoad.toFixed(1)} kWh</div>
            </div>
            <div className="rounded-xl bg-white/5 py-2">
              <div className="text-[9px] uppercase tracking-widest text-slate-500 mb-0.5">Net</div>
              <div className={cn("text-sm font-bold tabular-nums", todayNet >= 0 ? "text-emerald-300" : "text-rose-300")}>
                {todayNet >= 0 ? '+' : ''}{todayNet.toFixed(1)} kWh
              </div>
            </div>
          </div>

          {/* Live tiles: PV / House / Generator / Battery */}
          <div className="grid grid-cols-4 gap-2 text-center">
            {[
              { label: 'PV', value: formatWatts(eg4PvNow + (tracerPv || 0)), cls: 'text-amber-200' },
              { label: 'House', value: formatWatts(houseLoadW), cls: 'text-sky-200' },
              { label: 'Generator', value: formatWatts(gridImport), cls: 'text-orange-200' },
              { label: 'Battery', value: formatWatts(netCharge), cls: netCharge >= 0 ? 'text-emerald-300' : 'text-rose-300' },
            ].map(t => (
              <div key={t.label} className="rounded-xl bg-white/5 py-2">
                <div className="text-[9px] uppercase tracking-widest text-slate-500 mb-0.5">{t.label}</div>
                <div className={cn("text-xs font-bold tabular-nums", t.cls)}>{t.value}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Stat cards */}
        <div className="flex items-center justify-between mb-3 px-1">
          <h2 className="text-sm uppercase tracking-[0.2em] font-bold text-slate-300 flex items-center gap-2">
            <Activity size={16} className="text-sky-300" />
            Stat Trends
          </h2>
          <div className="flex items-center gap-3">
            {/* Same range control as Power Distribution — shared state. */}
            <div className="flex gap-1 p-1 rounded-full glass">
              {[3, 6, 12, 24, 48].map(h => (
                <button
                  key={h}
                  onClick={() => setRangeHours(h)}
                  className={cn(
                    "px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all",
                    rangeHours === h
                      ? "bg-white/15 text-white shadow-inner"
                      : "text-slate-400 hover:text-white"
                  )}
                >
                  {h}H
                </button>
              ))}
            </div>
            <span className="text-[10px] uppercase tracking-widest font-semibold text-slate-500 hidden sm:inline">
              {fmtStep(historyStepSec(rangeHours))} resolution
            </span>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 mb-6">
          {stats.map((stat, i) => {
            const a = accentMap[stat.accent] || accentMap.slate;
            // Numeric series for the legend row (now / min–max over window).
            const series = stat.historyKey
              ? historyData.map((d: any) => d[stat.historyKey]).filter((v: any) => typeof v === 'number')
              : [];
            return (
              <div
                key={i}
                className={cn(
                  "glass rounded-2xl px-3.5 py-3 group hover:-translate-y-0.5 hover:border-white/20 transition-all duration-300 shadow-lg shadow-black/20",
                  a.glow,
                  stat.warn && "!border-amber-400/40 shadow-amber-500/20"
                )}
              >
                {/* One header row: icon · label · warn/sublabel · value */}
                <div className="flex items-center gap-2 mb-1">
                  <div className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border bg-gradient-to-b", a.chip)}>
                    <stat.icon size={12} className={a.text} />
                  </div>
                  <span className="text-[10px] uppercase tracking-[0.12em] font-semibold text-slate-400 truncate flex-1 min-w-0">{stat.label}</span>
                  {stat.warn && (
                    <span className="flex items-center gap-1 text-amber-300 shrink-0" title="Outside normal range">
                      <span className="relative flex h-1.5 w-1.5">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-amber-400" />
                      </span>
                      <AlertCircle size={12} />
                    </span>
                  )}
                  {stat.subLabel && (
                    <span className={cn("text-[9px] uppercase font-bold tracking-widest shrink-0", a.text)}>{stat.subLabel}</span>
                  )}
                  <span className="text-lg font-black tracking-tight whitespace-nowrap tabular-nums shrink-0">{stat.value}</span>
                </div>
                <div className="flex items-center gap-1.5 mb-1 text-[9px] font-mono tabular-nums text-slate-500">
                  <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: a.stroke }} />
                  {series.length > 0 && (
                    <span className="truncate">
                      now {formatSparkVal(stat.historyKey, series[series.length - 1])} · {Math.min(...series).toFixed(0)}–{Math.max(...series).toFixed(0)}
                    </span>
                  )}
                </div>
                <div className="flex items-end justify-between gap-2">
                  <div className="h-16 w-full rounded-lg bg-white/[0.04] border border-white/[0.07] p-1 opacity-70 group-hover:opacity-100 transition-opacity">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={historyData} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
                        <defs>
                          <linearGradient id={`spark-grad-${i}`} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={a.stroke} stopOpacity={0.35} />
                            <stop offset="100%" stopColor={a.stroke} stopOpacity={0.02} />
                          </linearGradient>
                        </defs>
                        <Tooltip
                          cursor={{ stroke: 'rgba(255,255,255,0.25)', strokeWidth: 1 }}
                          content={({ active, payload }) => {
                            if (!active || !payload || !payload.length) return null;
                            const p = payload[0].payload;
                            const v = p[stat.historyKey];
                            if (typeof v !== 'number') return null;
                            return (
                              <div
                                className="bg-[#0e1524] border border-white/15 rounded-lg px-2 py-1 text-[10px] leading-snug shadow-xl shadow-black/60"
                                style={{ transform: 'translateY(calc(-100% - 26px))' }}
                              >
                                <div className="text-slate-400">{formatTime(p.time)}</div>
                                <div className="font-bold tabular-nums" style={{ color: a.stroke }}>{formatSparkVal(stat.historyKey, v)}</div>
                              </div>
                            );
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey={stat.historyKey}
                          stroke={a.stroke}
                          strokeWidth={1.5}
                          fill={`url(#spark-grad-${i})`}
                          dot={false}
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
                {stat.detail}
              </div>
            );
          })}
        </div>

        {/* Energy flow diagram */}
        <div className="glass rounded-3xl p-6 mb-6">
          <h2 className="text-sm uppercase tracking-[0.2em] font-bold text-slate-300 flex items-center gap-2 mb-6">
            <Zap size={16} className="text-amber-300" />
            Energy Flow
          </h2>
          {/* Star arrangement: solar top, battery left, EG4 center, house right, generator below battery */}
          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1.3fr_auto_1fr] md:grid-rows-[auto_auto_1fr] gap-3 md:gap-4 items-center">
            {/* Tracer MPPT solar (top-left), charges the battery below */}
            <div className="md:col-start-1 md:row-start-1">
              <TracerSolarPanel pvWatts={tracerPv} pvVolts={tracerPvVolts} chargeWatts={tracerChargeW} genEnergyToday={tracerGenEnergy} />
            </div>
            <div className="md:col-start-1 md:row-start-2">
              <FlowArrow vertical color="#fbbf24" animated={(tracerPv || 0) > 10} />
            </div>
            {/* Solar (top) */}
            <div className="md:col-start-3 md:row-start-1">
              <SunPanel ppv1={currentValues['eg4_ppv1']} ppv2={currentValues['eg4_ppv2']} pv1v={getVal(['pv1_voltage'])} pv2v={getVal(['pv2_voltage'])} dayMax={todayExtremes?.pvMax} />
            </div>
            <div className="md:col-start-3 md:row-start-2">
              <FlowArrow
                vertical
                color="#fbbf24"
                animated={((currentValues['eg4_ppv1'] || 0) + (currentValues['eg4_ppv2'] || 0)) > 10}
              />
            </div>
            {/* Left column: battery (top, level with EG4 top) + generator (bottom, level with EG4 bottom) */}
            <div className="md:col-start-1 md:row-start-3 h-full flex flex-col justify-between gap-3">
              <div
                className={cn("rounded-2xl", (netCharge > 0 || pCharge > 10 || pDischarge > 10) && "glow-pulse")}
                style={{ '--pulse-color': (netCharge > 0 || pCharge > 10) ? 'rgba(52,211,153,0.30)' : 'rgba(251,113,133,0.30)' } as React.CSSProperties}
              >
                <FlowNode
                  icon={Battery} label="EVE Lifepo4 48v 60KW Battery"
                  value={getVal(['eg4_soc']) !== undefined ? `${getVal(['eg4_soc'])?.toFixed(1)}%` : '--%'}
                  sublabel={netCharge > 0 ? `Charging · ${formatWatts(netCharge)}` : batteryFlow.value > 0 ? `${batteryFlow.label} · ${formatWatts(batteryFlow.value)}` : batteryFlow.label}
                  sublabelClass="text-xs"
                  chipClass="from-emerald-500/30 to-emerald-500/5 border-emerald-400/25" textClass="text-emerald-300"
                  details={
                    <div className="flex flex-col gap-0.5 mt-1 text-[10px] font-mono text-slate-400 tabular-nums">
                      <div className="flex gap-2">
                        <span>{getVal(['eg4_vbat']) !== undefined ? `${getVal(['eg4_vbat'])?.toFixed(2)} V` : '-- V'}</span>
                        <span>·</span>
                        <span>{getVal(['eg4_bmscyclecnt']) !== undefined ? `${getVal(['eg4_bmscyclecnt'])} cycles` : '-- cycles'}</span>
                      </div>
                      <div className="text-emerald-300/70">
                        today {todayExtremes ? `${todayExtremes.socMin.toFixed(0)}–${todayExtremes.socMax.toFixed(0)}%` : '--'}
                      </div>
                    </div>
                  }
                />
              </div>
              <FlowNode
                icon={PlugZap} label="Westinghouse 7500DF Generator"
                value={formatWatts(currentValues['eg4_grid_import_power'])}
                chipClass="from-violet-500/30 to-violet-500/5 border-violet-400/25" textClass="text-violet-300"
              />
            </div>
            {/* Arrows: battery <-> EG4 (top), generator -> EG4 (bottom) */}
            <div className="md:col-start-2 md:row-start-3 h-full flex flex-col items-center justify-between">
              <div className="mt-12">
                <FlowArrow
                  color={pCharge > 10 ? '#34d399' : pDischarge > 10 ? '#fb7185' : '#64748b'}
                  animated={pCharge > 10 || pDischarge > 10}
                  // Charging: power flows EG4 -> battery (arrow points left).
                  // Discharging: battery -> EG4 (arrow points right, default).
                  reversed={pCharge > 10 && pDischarge <= 10}
                />
              </div>
              <div className="mb-6">
                <FlowArrow
                  color="#a78bfa"
                  animated={(currentValues['eg4_grid_import_power'] || 0) > 10}
                />
              </div>
            </div>
            {/* EG4 6000XP center */}
            <div className="md:col-start-3 md:row-start-3">
              <div
                className={cn(
                  "glass relative overflow-hidden rounded-2xl px-5 py-4 h-full flex flex-col items-center justify-center text-center gap-1.5 border !border-amber-400/25 shadow-lg shadow-amber-500/10",
                  eg4Active ? "glow-pulse" : "glow-pulse-slow"
                )}
                style={{ '--pulse-color': 'rgba(251,191,36,0.16)' } as React.CSSProperties}
              >
                {/* Working cues: pulsing engine glow + rotating cog watermark (behind content) */}
                {eg4Active && (
                  <div
                    className="engine-pulse pointer-events-none absolute inset-0 -z-10"
                    style={{ background: 'radial-gradient(circle at 50% 28%, rgba(251,191,36,0.14), transparent 62%)' }}
                  />
                )}
                {/* Meshing gear trains in the clear top corners. Adjacent cogs spin
                    opposite ways; speed scales inversely with size like real gears. */}
                {[
                  { size: 56, pos: '-top-3 -right-3', dur: '12s', rev: false, op: 'opacity-[0.13]' },
                  { size: 38, pos: 'top-[27px] right-[27px]', dur: '8.1s', rev: true, op: 'opacity-[0.11]' },
                  { size: 26, pos: 'top-[53px] right-[53px]', dur: '5.6s', rev: false, op: 'opacity-[0.09]' },
                  { size: 40, pos: '-top-2 -left-2', dur: '10s', rev: false, op: 'opacity-[0.11]' },
                  { size: 28, pos: 'top-[20px] left-[20px]', dur: '7s', rev: true, op: 'opacity-[0.09]' },
                ].map((g, i) => (
                  <Cog
                    key={i}
                    size={g.size}
                    strokeWidth={1.25}
                    className={cn(
                      'pointer-events-none absolute -z-10 text-amber-300',
                      g.pos,
                      eg4Active ? cn(g.rev ? 'gear-spin-rev' : 'gear-spin', g.op) : 'opacity-[0.04]'
                    )}
                    style={eg4Active ? { animationDuration: g.dur } : undefined}
                  />
                ))}
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border bg-gradient-to-b from-amber-500/30 to-amber-500/5 border-amber-400/25">
                  <Cpu size={22} className="text-amber-300" />
                </div>
                <div className="text-base font-display font-bold tracking-tight">EG4 6000XP</div>
                <div className="text-[9px] uppercase tracking-[0.2em] text-slate-400">AIO Inverter / Charger</div>
                <div className={cn("mt-1 flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] uppercase tracking-widest font-bold border bg-gradient-to-b", batteryFlow.chip, batteryFlow.color)}>
                  <batteryFlow.icon size={11} strokeWidth={3} />
                  {batteryFlow.label}
                </div>
                <div className="flex gap-3 mt-1 text-[10px] font-mono text-slate-400 tabular-nums">
                  <span>{getVal(['eg4_feps']) !== undefined ? `${getVal(['eg4_feps'])?.toFixed(2)} Hz` : '-- Hz'}</span>
                  <span>·</span>
                  <span>{getVal(['eg4_tinner']) !== undefined ? `${getVal(['eg4_tinner'])?.toFixed(1)} °C` : '-- °C'}</span>
                </div>
                {/* Power loss / self-consumption (PV + battery in - load - battery charge) */}
                <div className="mt-1.5 flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/8 text-[10px] font-mono tabular-nums">
                  <span className="flex items-center gap-1 text-slate-500 uppercase tracking-wider text-[9px]">
                    <Gauge size={11} className="text-orange-300/70" />
                    loss
                  </span>
                  <span className={cn("font-bold", lossActive ? "text-orange-300" : "text-slate-500")}>
                    {lossActive ? `${lossW.toFixed(0)}W · ${lossPct.toFixed(1)}%` : '—'}
                  </span>
                </div>
                {/* Daily energy metrics */}
                <div className="mt-1.5 grid grid-cols-2 gap-1.5 w-full">
                  {[
                    { label: 'pv today', value: ((currentValues['eg4_epv1day'] || 0) + (currentValues['eg4_epv2day'] || 0)).toFixed(1), color: 'text-amber-300' },
                    { label: 'load today', value: (currentValues['eg4_eepsday'] || 0).toFixed(1), color: 'text-sky-300' },
                    { label: 'charged', value: (currentValues['eg4_echgday'] || 0).toFixed(1), color: 'text-emerald-300' },
                    { label: 'discharged', value: (currentValues['eg4_edischgday'] || 0).toFixed(1), color: 'text-rose-300' },
                  ].map(m => (
                    <div key={m.label} className="rounded-lg bg-white/[0.04] border border-white/8 px-2 py-1 text-left">
                      <div className="text-[8px] uppercase tracking-widest text-slate-500">{m.label}</div>
                      <div className={cn("text-[11px] font-bold tabular-nums", m.color)}>
                        {m.value} <span className="text-[8px] font-semibold text-slate-500">kWh</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            {/* EG4 -> Home (right) */}
            <div className="md:col-start-4 md:row-start-3">
              <FlowArrow
                color="#38bdf8"
                animated={houseLoadW > 10}
              />
            </div>
            {/* Home loads — gauge, 6h sparkline and metrics */}
            <div
              className={cn("md:col-start-5 md:row-start-3 rounded-2xl", houseLoadW > 10 && "glow-pulse")}
              style={{ '--pulse-color': 'rgba(56,189,248,0.28)' } as React.CSSProperties}
            >
              <div className="glass rounded-2xl px-5 py-4 h-full flex flex-col justify-center gap-3 border !border-sky-400/25 shadow-lg shadow-sky-500/10">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl border bg-gradient-to-b from-sky-500/30 to-sky-500/5 border-sky-400/25 shrink-0">
                    <Home size={20} className="text-sky-300" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-[0.15em] font-semibold text-slate-400">Home Loads</div>
                    <div className="text-2xl font-black tabular-nums text-sky-100 leading-tight">{formatWatts(houseLoadW)}</div>
                  </div>
                </div>
                {/* Load gauge vs inverter rating */}
                <div>
                  <div className="flex justify-between text-[9px] uppercase tracking-widest text-slate-500 mb-1">
                    <span>of 6kW inverter</span>
                    <span className="tabular-nums text-sky-300/80">{Math.min(100, (houseLoadW / 6000) * 100).toFixed(0)}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
                    <div
                      className={cn("h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-300 transition-all duration-700", houseLoadW > 10 && "bar-shine")}
                      style={{ width: `${Math.min(100, (houseLoadW / 6000) * 100)}%` }}
                    />
                  </div>
                </div>
                {/* 6h load sparkline */}
                <div>
                  <div className="flex justify-between text-[9px] uppercase tracking-widest text-slate-500 mb-1">
                    <span>6h trend</span>
                    <span className="tabular-nums">
                      {loadTrend.length >= 2 ? `${Math.min(...loadTrend).toFixed(0)}–${Math.max(...loadTrend).toFixed(0)}W` : '--'}
                    </span>
                  </div>
                  {loadSpark ? (
                    <svg viewBox="0 0 100 28" preserveAspectRatio="none" className="w-full h-9">
                      <polygon points={loadSpark.area} fill="rgba(56,189,248,0.12)" />
                      <polyline points={loadSpark.line} fill="none" stroke="#38bdf8" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                    </svg>
                  ) : (
                    <div className="h-9 flex items-center text-[10px] text-slate-600">--</div>
                  )}
                </div>
                {/* Metrics row */}
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { label: 'Today', value: `${(currentValues['eg4_eepsday'] || 0).toFixed(1)}`, unit: 'kWh' },
                    { label: 'EPS Out', value: `${(currentValues['eg4_seps'] || 0).toFixed(0)}`, unit: 'W' },
                    { label: 'Freq', value: getVal(['eg4_feps']) !== undefined ? getVal(['eg4_feps'])?.toFixed(2) : '--', unit: 'Hz' },
                  ].map(m => (
                    <div key={m.label} className="rounded-lg bg-white/[0.04] border border-white/8 px-2 py-1.5 text-center">
                      <div className="text-[8px] uppercase tracking-widest text-slate-500">{m.label}</div>
                      <div className="text-[11px] font-bold tabular-nums text-sky-200">
                        {m.value} <span className="text-[8px] font-semibold text-slate-500">{m.unit}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Power flow chart */}
        <div className="glass rounded-3xl p-6 mb-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <h2 className="text-sm uppercase tracking-[0.2em] font-bold text-slate-300 flex items-center gap-2">
              <Activity size={16} className="text-sky-300" />
              Power Distribution
            </h2>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex gap-1 p-1 rounded-full glass">
                {[3, 6, 12, 24, 48].map(h => (
                  <button
                    key={h}
                    onClick={() => setRangeHours(h)}
                    className={cn(
                      "px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all",
                      rangeHours === h
                        ? "bg-white/15 text-white shadow-inner"
                        : "text-slate-400 hover:text-white"
                    )}
                  >
                    {h}H
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                {[
                  { label: 'PV', dot: 'bg-amber-400' },
                  { label: 'Load', dot: 'bg-sky-400' },
                  { label: 'Batt', dot: 'bg-emerald-400' },
                ].map(l => (
                  <span key={l.label} className="flex items-center gap-1.5 px-2.5 py-1 rounded-full glass text-[10px] uppercase tracking-widest font-semibold text-slate-300">
                    <span className={cn("h-1.5 w-1.5 rounded-full", l.dot)} />
                    {l.label}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="h-[280px] md:h-[400px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={historyData}>
                <defs>
                  <linearGradient id="colorPv" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#fbbf24" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#fbbf24" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="colorLoad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#38bdf8" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                <XAxis
                  dataKey="time"
                  tickFormatter={formatTime}
                  stroke="rgba(255,255,255,0.25)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={30}
                />
                <YAxis
                  yAxisId="power"
                  stroke="rgba(255,255,255,0.25)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => `${v}W`}
                />
                <YAxis
                  yAxisId="soc"
                  orientation="right"
                  stroke="rgba(255,255,255,0.25)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => `${v}%`}
                />
                <Tooltip
                  contentStyle={{ backgroundColor: 'rgba(10,14,24,0.9)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '12px', fontSize: '11px', backdropFilter: 'blur(8px)' }}
                  labelFormatter={formatTime}
                  itemStyle={{ fontWeight: 'bold' }}
                />
                <Area
                  yAxisId="power"
                  type="stepAfter"
                  dataKey="pv_power"
                  stroke="#fbbf24"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#colorPv)"
                  name="PV Power"
                />
                <Area
                  yAxisId="power"
                  type="stepAfter"
                  dataKey="load_power"
                  stroke="#38bdf8"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#colorLoad)"
                  name="Load Power"
                />
                <Line
                  yAxisId="power"
                  type="stepAfter"
                  dataKey="battery_power"
                  stroke="#34d399"
                  strokeWidth={2}
                  dot={false}
                  name="Battery Power"
                />
                <Line
                  yAxisId="soc"
                  type="monotone"
                  dataKey="soc"
                  stroke="#a78bfa"
                  strokeWidth={2}
                  strokeDasharray="6 3"
                  dot={false}
                  name="Battery SOC"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Daily energy — last 7 days */}
        <div className="glass rounded-3xl p-6 mb-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <h2 className="text-sm uppercase tracking-[0.2em] font-bold text-slate-300 flex items-center gap-2">
              <ChartColumnBig size={16} className="text-emerald-300" />
              Daily Energy · 7 Days
            </h2>
            <div className="flex flex-wrap gap-2">
              {[
                { label: 'PV (EG4)', dot: 'bg-amber-400' },
                { label: 'PV (Tracer)', dot: 'bg-orange-400' },
                { label: 'Load', dot: 'bg-sky-400' },
                { label: 'Charge', dot: 'bg-emerald-400' },
                { label: 'Discharge', dot: 'bg-rose-400' },
              ].map(l => (
                <span key={l.label} className="flex items-center gap-1.5 px-2.5 py-1 rounded-full glass text-[10px] uppercase tracking-widest font-semibold text-slate-300">
                  <span className={cn("h-1.5 w-1.5 rounded-full", l.dot)} />
                  {l.label}
                </span>
              ))}
            </div>
          </div>
          <div className="h-[260px] md:h-[320px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dailyData} barGap={2} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                <XAxis
                  dataKey="date"
                  stroke="rgba(255,255,255,0.25)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  interval={0}
                />
                <YAxis
                  stroke="rgba(255,255,255,0.25)"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => `${v}`}
                  width={40}
                />
                <Tooltip
                  contentStyle={{ backgroundColor: 'rgba(10,14,24,0.9)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '12px', fontSize: '11px', backdropFilter: 'blur(8px)' }}
                  cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                  formatter={(v: any, name: any) => [`${Number(v).toFixed(1)} kWh`, name]}
                />
                <Bar dataKey="pv" name="PV (EG4)" stackId="pv" fill="#fbbf24" />
                <Bar dataKey="tracerPv" name="PV (Tracer)" stackId="pv" fill="#fb923c" radius={[3, 3, 0, 0]} />
                <Bar dataKey="load" name="Load" fill="#38bdf8" radius={[3, 3, 0, 0]} />
                <Bar dataKey="charge" name="Charge" fill="#34d399" radius={[3, 3, 0, 0]} />
                <Bar dataKey="discharge" name="Discharge" fill="#fb7185" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Weekly insights — averages, deltas, battery projection, verdict */}
        <div className="glass rounded-3xl p-6 mb-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="text-sm uppercase tracking-[0.2em] font-bold text-slate-300 flex items-center gap-2">
              <TrendingUp size={16} className="text-emerald-300" />
              Weekly Insights
            </h2>
            {weekAvg && (
              <span className="text-[10px] text-slate-500 uppercase tracking-widest">
                {weekAvg.days} full days · today excluded from avg
              </span>
            )}
          </div>

          {/* Verdict */}
          <div className={cn(
            "mb-4 rounded-2xl px-4 py-3 border flex items-start gap-3",
            verdict.ok ? "bg-emerald-500/[0.07] border-emerald-400/25" : "bg-rose-500/[0.07] border-rose-400/25"
          )}>
            {verdict.ok
              ? <TrendingUp size={18} className="text-emerald-300 shrink-0 mt-0.5" />
              : <AlertCircle size={18} className="text-rose-300 shrink-0 mt-0.5" />}
            <p className={cn("text-sm leading-snug", verdict.ok ? "text-emerald-200" : "text-rose-200")}>{verdict.text}</p>
          </div>

          {/* Summary cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-2xl bg-white/[0.03] border border-white/8 px-4 py-3">
              <div className="text-[9px] uppercase tracking-widest text-slate-500 mb-1.5">Today so far</div>
              <div className="text-sm font-bold tabular-nums text-amber-300">
                {todayPV.toFixed(1)}<span className="text-[10px] font-normal text-slate-500"> kWh PV</span>
              </div>
              <div className="text-sm font-bold tabular-nums text-sky-300 mt-0.5">
                {todayLoad.toFixed(1)}<span className="text-[10px] font-normal text-slate-500"> kWh load</span>
              </div>
              <div className={cn("text-[10px] font-mono tabular-nums mt-1", todayNet >= 0 ? "text-emerald-300" : "text-rose-300")}>
                net {todayNet >= 0 ? '+' : ''}{todayNet.toFixed(1)} kWh
              </div>
            </div>

            <div className="rounded-2xl bg-white/[0.03] border border-white/8 px-4 py-3">
              <div className="text-[9px] uppercase tracking-widest text-slate-500 mb-1.5">
                Weekly avg / day{weekAvg ? ` · ${weekAvg.days}d` : ''}
              </div>
              <div className="text-sm font-bold tabular-nums text-amber-300">
                {weekAvg ? weekAvg.pv.toFixed(1) : '--'}<span className="text-[10px] font-normal text-slate-500"> kWh PV</span>
              </div>
              <div className="text-sm font-bold tabular-nums text-sky-300 mt-0.5">
                {weekAvg ? weekAvg.load.toFixed(1) : '--'}<span className="text-[10px] font-normal text-slate-500"> kWh load</span>
              </div>
              <div className={cn("text-[10px] font-mono tabular-nums mt-1 flex items-center gap-1", weeklyBalance >= 0 ? "text-emerald-300" : "text-rose-300")}>
                <Scale size={11} /> {weeklyBalance >= 0 ? '+' : ''}{weeklyBalance.toFixed(1)} kWh/day balance
              </div>
            </div>

            <div className="rounded-2xl bg-white/[0.03] border border-white/8 px-4 py-3">
              <div className="text-[9px] uppercase tracking-widest text-slate-500 mb-1.5">Battery · 50% projection</div>
              <div className="text-sm font-bold tabular-nums text-emerald-300">
                {socVal !== undefined ? `${socVal.toFixed(1)}%` : '--%'}
                {socTrend && (
                  <span className="text-[10px] font-normal text-slate-400">
                    {' '}{socTrend.slope >= 0 ? '+' : ''}{socTrend.slope.toFixed(1)}%/hr
                  </span>
                )}
              </div>
              <div className="text-[10px] font-mono mt-1 text-slate-400 leading-snug">
                {socForecast ? (
                  socForecast.kind === 'falling' ? (
                    <>Hits 50% in ~{socForecast.hours!.toFixed(1)}h <span className="text-slate-500">(~{socForecast.eta})</span> at current rate</>
                  ) : socForecast.kind === 'rising' ? (
                    <>Above 50% in ~{socForecast.hours!.toFixed(1)}h <span className="text-slate-500">(~{socForecast.eta})</span> at current rate</>
                  ) : socForecast.kind === 'above' ? (
                    <>Above 50%, holding steady</>
                  ) : (
                    <>Below 50%</>
                  )
                ) : '—'}
              </div>
            </div>
          </div>

          {/* % delta chart vs weekly average */}
          <div className="mt-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <span className="text-[11px] uppercase tracking-widest font-bold text-slate-400 flex items-center gap-1.5">
                <TrendingUp size={13} className="text-emerald-300" />
                Daily {deltaMetric} vs. average
              </span>
              <div className="flex gap-1 p-1 rounded-full glass">
                {(['load', 'pv', 'charge', 'discharge'] as const).map(m => (
                  <button
                    key={m}
                    onClick={() => setDeltaMetric(m)}
                    className={cn(
                      "px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all",
                      deltaMetric === m ? "bg-white/15 text-white shadow-inner" : "text-slate-400 hover:text-white"
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="h-[220px] md:h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={deltaData} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="date" stroke="rgba(255,255,255,0.25)" fontSize={10} tickLine={false} axisLine={false} interval={0} />
                  <YAxis stroke="rgba(255,255,255,0.25)" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} width={44} />
                  <ReferenceLine y={0} stroke="rgba(255,255,255,0.25)" />
                  <Tooltip
                    cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                    content={({ active, payload }: any) => {
                      if (!active || !payload || !payload.length) return null;
                      const p = payload[0].payload;
                      return (
                        <div className="rounded-xl border border-white/12 bg-[#0a0e18]/95 px-3 py-2 text-[11px] backdrop-blur-md">
                          <div className="font-bold text-slate-200">{p.date}</div>
                          <div className="font-mono tabular-nums text-slate-400 mt-0.5">
                            {p.value.toFixed(1)} kWh · avg {p.avg.toFixed(1)}
                          </div>
                          <div className="font-bold tabular-nums mt-0.5" style={{ color: deltaColor(p.delta) }}>
                            {p.delta >= 0 ? '+' : ''}{p.delta.toFixed(1)}% vs avg
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="delta" radius={[2, 2, 2, 2]}>
                    {deltaData.map((d, i) => (
                      <Cell key={i} fill={deltaColor(d.delta)} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="text-[10px] text-slate-500 mt-2">
              {deltaMetric === 'load'
                ? 'Rose = using more than your average day · green = less.'
                : 'Green = more than your average day · rose = less.'}
            </p>
          </div>
        </div>

        {/* Raw telemetry — grouped into category columns */}
        <div className="mb-6">
          <div className="flex items-center justify-between mb-3 px-1">
            <h2 className="text-sm uppercase tracking-[0.2em] font-bold text-slate-300 flex items-center gap-2">
              <Terminal size={16} className="text-emerald-300" />
              Raw Telemetry
            </h2>
            <span className="text-[10px] text-slate-500 uppercase tracking-widest">{Object.keys(currentValues).length} Parameters Active</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {groupedMetrics.map(({ category, items }) => (
              <div key={category} className="glass rounded-2xl">
                <div className="px-4 py-3 border-b border-white/8 flex items-center justify-between bg-white/[0.03] rounded-t-2xl">
                  <span className="text-[11px] uppercase tracking-[0.2em] font-bold text-slate-300">{category}</span>
                  <span className="text-[9px] text-slate-500 tabular-nums">{items.length}</span>
                </div>
                <div className="divide-y divide-white/5">
                  {items.map(([name, val]) => {
                    const short = name.replace(/^eg4_/, '');
                    const meta = metricMeta[short];
                    const info = metricInfo(short)
                      || (meta?.desc
                        ? (meta.unit ? `${meta.desc} (${meta.unit})` : meta.desc)
                        : '');
                    return (
                      <div
                        key={name}
                        tabIndex={0}
                        className="group/row relative px-4 py-2 flex items-center justify-between gap-2 hover:bg-white/[0.03] focus:bg-white/[0.03] transition-colors outline-none cursor-help"
                      >
                        <span className="font-mono text-[11px] text-slate-400 truncate">{short}</span>
                        <span className="text-[11px] font-bold tabular-nums whitespace-nowrap">{val.toLocaleString()}</span>
                        {info && (
                          <div className="pointer-events-none absolute bottom-full left-2 right-2 mb-1 z-50 opacity-0 group-hover/row:opacity-100 group-focus/row:opacity-100 transition-opacity duration-150">
                            <div className="bg-[#0e1524] border border-white/15 rounded-xl px-3 py-2 text-[10px] leading-snug text-slate-200 shadow-xl shadow-black/60">
                              <span className="font-mono text-slate-400">{short}</span>
                              <span className="mx-1 text-slate-500">·</span>
                              {info}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <footer className="pt-6 pb-2 border-t border-white/8 flex flex-col md:flex-row justify-between items-center gap-3 text-[10px] text-slate-500 uppercase tracking-[0.2em]">
          <div>EG4 Solar Monitoring System v2.0.0</div>
          <div className="flex gap-8">
            <span>Node: {typeof window !== 'undefined' ? window.location.host : 'local'}</span>
          </div>
        </footer>
      </div>
    </div>
  );
}