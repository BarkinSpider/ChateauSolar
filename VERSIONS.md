# ChateauSolar — Version History

All releases of the Chateau Lake Solar telemetry dashboard. Newest first.

## v1.0.26 — 2026-12-29
Code refactor, no functional change. Deduplicated the two solar panels into a
shared SolarPanel shell and extracted RangeButtons / Legend used by the trends
and distribution cards. Removed unused dependencies (@google/genai, motion,
dotenv), the dead GEMINI_API_KEY build define, and an unused recharts import.

## v1.0.25 — 2026-12-29
Range buttons (3H/6H/12H/24H/48H) added next to the Stat Trends title —
same shared state as Power Distribution, so both stay in sync.

## v1.0.24 — 2026-12-29
Compact stat cards: icon, label and value collapsed from three rows into
one header row (value right-aligned), card padding tightened. Legend keeps
the color dot + now/min–max stats (label moved to the header row).

## v1.0.23 — 2026-12-29
Stat card sparklines enlarged: full-width, 64px tall (was 96x36 beside the
value), with a legend row per card — series color dot, metric name, current
value, and min–max over the selected window. Fixed three dead sparklines:
Generated Today (eg4+AGM_Tracer series sum returned empty on label
mismatch — now wrapped in sum()), Consumed Today (new eepsday history
series), TTL (now charts house load).

## v1.0.22 — 2026-12-29
New TTL pill (between Generator and Inv Temp): projected time-to-empty at
the current house load, with stats — kWh remaining, current load, and time
until 50% SOC. Sparkline reuses the house-load trend.

## v1.0.21 — 2026-12-29
New "Now" card at the top of the page: one-screen phone summary with the
battery status chip, SOC bar, projected time-to-empty at the current house
load (capacity Ah × 51.2 V nominal × SOC), today's PV/Load/Net, and live
PV/House/Generator/Battery tiles. Also renamed the Consumed Today detail
label "Grid" → "Generator" (the AC input is the generator circuit on this
off-grid system).

## v1.0.20 — 2026-12-29
New "Consumed Today" pill next to "Generated Today": energy delivered to
house loads today from the EPS/backup register (`eg4_eepsday`), with a
grid-import + battery-discharge breakdown in the detail row. The
firmware's own `load_energy_today` counter reads 0 on this unit, so the
EPS counter is the reliable consumption source.

## v1.0.19 — 2026-12-27
Stale-data popup now keys off the collector freshness gauge
(`eg4_collector_stale`), not just Prometheus scrape age. The scraper keeps
looking fresh while the collector serves cached rows, which is how the
2026-12-27 WiFi-dongle outage went unnoticed. The banner is now a fixed
popup with the last good update time and a dismiss button; the header
"Data Stale" chip fires on the same condition.

## v1.0.18 — 2026-12-27
House Load stat pill now uses the fast EPS register (5 s refresh) instead of the
CT register (~2 min refresh), matching the flow panel's Home Loads fix from
v1.0.17. The pill was the last display still showing the slow CT value, which
made it look frozen between refreshes.

## v1.0.17 — 2026-12-25
Pill rename: "PV + Tracer Today" → "Generated Today".

## v1.0.16 — 2026-12-25
New "PV + Tracer Today" stat pill: total generation today with both components.

- The Stat Trends grid gains a card showing total solar energy generated today
  (EG4 strings + Tracer array, kWh) with the EG4 and Tracer contributions in
  the detail row. The Tracer bypasses the EG4, so its daily counter
  (`AGM_Tracer{mode="genEnergyToday"}`, Wh) is added; same math as the daily
  chart and Weekly Insights `todayPV`. New sparkline series
  `today_energy_total` = `eg4_epv1day + eg4_epv2day +
  AGM_Tracer{mode="genEnergyToday"}/1000`.

## v1.0.15 — 2026-12-23
Power Distribution chart now includes Tracer PV and Tracer battery charging.

- PV series was `eg4_ppv1 + eg4_ppv2` (EG4 strings only — ~18% of actual
  production while the Tracer was carrying the load); Batt series was
  `eg4_pcharge - eg4_pdischarge` (EG4 side only — showed discharge while the
  Tracer was charging the bank). Now:
  `sum(eg4_ppv1) + sum(eg4_ppv2) + sum(AGM_Tracer{mode="pvWatts"})` and
  `sum(eg4_pcharge) - sum(eg4_pdischarge) + sum(AGM_Tracer{mode="chargeWatts"})`
  (sum() so label sets match for vector arithmetic). Load series was already
  correct (`eg4_load_power` ≈ EPS output off-grid).
- Caveat: the Tracer `chargeWatts` scaling (~0.6 vs its own `pvWatts`) is still
  unresolved, so the Batt line may understate Tracer charging if that ratio is
  a firmware artifact rather than real MPPT taper.

## v1.0.14 — 2026-12-23
Daily Energy and Weekly Insights now include Tracer PV generation.

- The Tracer array charges the bank directly (bypassing the EG4), so its
  production was invisible to `eg4_epv*day` — the 7-day PV bars and the
  insights verdict undercounted generation (e.g. today: 4.1 kWh shown vs
  ~10.9 kWh actual). The daily query set adds `AGM_Tracer{mode=
  "genEnergyToday"}/1000` (same max-per-day technique; the counter resets at
  midnight like the EG4's). The PV bar is now stacked EG4 + Tracer, and
  weekAvg.pv / todayPV / the PV delta chart use the combined total.
- Note: the Charge bar is still EG4-only (`eg4_echgday`) — Tracer charging
  has no daily counter, and its `chargeWatts` mode has an unresolved
  ~0.6 scaling question, so it is deliberately not integrated yet.

## v1.0.13 — 2026-12-23
Raw Telemetry: daily and lifetime counters grouped into dedicated sections.

- The 13 `*_today` metrics (charge, discharge, eps, gen, grid export/import,
  inv, load, pv1–3, rec) move to a new **Daily Totals** section; the 13
  `*_total` metrics move to a new **Lifetime Totals** section. Previously they
  were scattered into Power (pv*), Other, and Energy because the category
  rules matched on name prefixes only.

## v1.0.12 — 2026-12-23
Generator pill: daily figure is `grid_import_today` alone.

- Confirmed with Joe: `grid_import_today` is the generator input energy.
  `rec_energy_today` is the subset of AC import that went to battery charging,
  so v1.0.11's sum double-counted. Live power is now `grid_import_power` and
  the sparkline reuses the existing `grid_import` series.

## v1.0.11 — 2026-12-23
Generator pill fixed: garbage gen_* registers replaced with AC-input counters.

- **Fixed:** the EG4 6000XP's gen registers (121–125) report invalid data on this
  model (`gen_power` = 41,940 W at idle, `gen_energy_today` frozen/oscillating at
  179.2/230.4/281.6 kWh, `gen_frequency` stuck at 0). The pill now derives
  generator figures from the AC input, which IS the generator off-grid:
  live power = `rec_power + grid_import_power`, daily energy =
  `rec_energy_today + grid_import_today` (validated against the 2026-12-21
  generator run; both reset at midnight). Sparkline switched to the new
  `gen_ac_input` series; the bogus Hz readout is gone.

## v1.0.10 — 2026-12-23
Battery-charge math uses Tracer charge output; Tracer energy label fixed.

- **Fixed:** battery card "Charging" power summed the Tracer's panel-side input (`pvWatts`) with EG4 `pcharge`, overstating bank charge by the Tracer's input/output gap (~600 W at midday). Now uses Tracer `chargeWatts` (battery side); the same correction applies to the net-discharge rate and its memo deps.
- **Fixed:** Tracer panel's "Gen today" figure is the Tracer's daily PV generation energy (shim mode `genEnergyToday`), not generator output; relabeled "PV today". (The Westinghouse generator figure lives on the Generator stat card via `eg4_gen_energy_today`.)
- Version bumped to v1.0.10 (title + package.json).

## v1.0.9 — 2026-12-21
PV voltage display, generator metric fix, loss math sync.

- Version number (v1.0.9) added to dashboard title.
- PV Power pill box and SunPanel now show voltage alongside power for both PV strings (`pv1_voltage`, `pv2_voltage`).
- **Fixed:** generator pill used `eg4_grid_import_power` (grid import); now uses `gen_power`, `gen_energy_today`, `gen_frequency` (correct generator metrics).
- Loss math synced: counts generator/grid AC input and uses CT-measured `load_power` instead of `peps` (which reads 0 when house is fed from AC input).

## v1.0.8 — 2026-12-21
Generator & house-load metric fixes, favicon, finer chart sampling.

- **Fixed:** generator card read 0 W — it was bound to a nonexistent metric (`eg4_prec`). Now uses `eg4_grid_import_power` (total AC input from the generator port); the flow arrow animates on the same value.
- **Fixed:** house load read 0 W while the generator ran — the card used `eg4_peps` (EPS backup output, which is 0 when the house is fed from the AC input). Now uses `eg4_load_power` (CT-measured house load, correct in every mode); the 6h trend, stat card and history series follow.
- Inline SVG sun favicon (data URI, no server request).
- Finer history sampling for the power-distribution charts (~360 pts/range, was 240s/960s).
- Raw-telemetry hover shows shim metadata descriptions/units; tracer panel adds pvVoltage, battery charge power and generator energy today; dashboard refreshes every 5 s to match the collector cadence.
- Source label and footer node label show the serving host instead of a hardcoded Prometheus host.
- Build uses relative API paths via the nginx proxy (https-safe); back link baked into the template; benign recharts size warnings suppressed.

## v1.0.7 — 2026-12-16
Tracer solar input, battery & loss math fixes, EG4 gear animation.

- **Tracer MPPT solar panel** in the energy flow chart — second solar source fed by a separate Prometheus host (`www.inetd.com:9090`, `AGM_Tracer{mode="pvWatts"}`), with 0–2 kW gauge and MPPT charge status.
- **EG4 "working" animation** — two meshing gear trains in the panel's clear top corners (adjacent cogs spin opposite ways at speeds inversely proportional to size), plus a pulsing engine glow and activity-keyed border pulse.
- **Fixed:** battery box charging logic — now net solar (Tracer PV plus EG4 charge, or minus EG4 discharge); was double-counting EG4's own PV strings.
- **Fixed:** EG4 inverter loss readout — proper power balance (EG4 PV + battery discharge) − (house load + battery charge); old formula went negative whenever solar covered the load.
- Dev server: `/api/tracer/query` proxy route; hardened against client-disconnect crashes (EPIPE).

## v1.0.6 — 2026-12-16
Shaded sparklines, trends header, flowchart restructure.

- Sparkline graphs with area shading inside bordered boxes; new "Stat Trends" header showing duration and resolution; default chart range 24h; PV Power card shows "Idle" at 0W.
- Energy flow diagram: battery and generator stacked in the left column aligned to the EG4 box; generator flow arrow points into the EG4; compacted layout.
- Equipment titles: "EVE Lifepo4 48v 60KW Battery", "Westinghouse 7500DF Generator".

## v1.0.5 — 2026-12-16
Energy flow redesign + Weekly Insights.

- Animated flowchart: glowing flow packets, sun/battery/home glow pulses reacting to live power.
- Solar panel: rotating sun rays, pulsing core, 0–2 kW gauge, per-string breakdown, daily max PV wattage.
- Home panel: full-height card with 6 kW inverter gauge, 6-hour load sparkline, today kWh / EPS output / frequency.
- Battery node: daily min–max SOC readout. EG4 box: inverter loss pill + daily PV/load/charged/discharged kWh grid.
- Weekly Insights: verdict banner, today-so-far and weekly-average cards, battery 50% projection from 3-hour SOC regression, per-day % delta chart vs weekly average.
- Daily energy totals (7 days) from the inverter's day counters; last-scrape timestamp and stale-data detection.

## v1.0.4 — 2026-12-16
Off-grid flow, cell panels, all-time totals.

- Off-grid flow diagram: Grid Export node removed (system is off-grid).
- Cell Delta and Min Cell Temp cards grouped side by side.
- All-time totals in the header: PV generated, load served, charge, discharge (kWh) from the `eg4_*all` counters.

## v1.0.3 — 2026-12-16
Mobile layout, grid export, daily energy.

- Phone-friendly layout: energy flow diagram stacks vertically with animated down-arrows; charts shrink to fit small screens.
- Grid Export node in the energy flow diagram (`eg4_ptogrid`).
- Daily Energy chart: 7-day bar chart of PV / load / charge / discharge (kWh).
- Stale-data warning banner + header indicator when the last scrape is older than 10 minutes.
- Warning badges on stat cards: SOC < 20%, cell delta > 50 mV, inverter/cell temp > 45 °C.

## v1.0.2 — 2026-12-16
- Larger flow-arrow labels.
- Sparkline hover tooltips (time + value) positioned above the chart.

## v1.0.1 — 2026-12-16
- Restored the spinning logo cube in the header.

## v1.0.0 — 2026-12-16
- Initial static build of the EG4 solar dashboard. Unzip into any web subfolder and open `index.html`. Talks directly to Prometheus at `http://oracle.inetd.com:9090` (no backend needed).