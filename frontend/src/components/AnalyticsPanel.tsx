import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { NetworkScenario, SimulationResponse, UnitSystem } from '../types';

interface Props {
  scenario: NetworkScenario;
  sim: SimulationResponse | null;
  stepIndex: number;
  unitSystem: UnitSystem;
}

const PALETTE = [
  '#38bdf8',
  '#10b981',
  '#f59e0b',
  '#a78bfa',
  '#f43f5e',
  '#22d3ee',
  '#fb923c',
  '#84cc16',
  '#e879f9',
  '#60a5fa',
  '#34d399',
];

export const AnalyticsPanel: React.FC<Props> = ({ scenario, sim, stepIndex, unitSystem }) => {
  const isPu = unitSystem === 'pu';
  const [curveMetric, setCurveMetric] = useState<'v' | 'p' | 'q' | 'i'>('v');
  const [selectedBuses, setSelectedBuses] = useState<string[]>(() =>
    scenario.buses.slice(0, Math.min(5, scenario.buses.length)).map((b) => b.bus_id)
  );

  const currentStep = sim?.steps[stepIndex] ?? sim?.steps[0] ?? null;

  const toggleBus = (busId: string) => {
    setSelectedBuses((prev) =>
      prev.includes(busId) ? (prev.length > 1 ? prev.filter((x) => x !== busId) : prev) : [...prev, busId]
    );
  };

  // 1. Spatial voltage profile at current step
  const voltageProfileData = useMemo(() => {
    if (!currentStep) return [];
    return currentStep.buses.map((b) => ({
      bus_id: b.bus_id,
      v_sim: isPu ? b.v_pu : b.v_kv,
      v_meas:
        b.measured_v_kv !== null && b.measured_v_kv !== undefined
          ? isPu
            ? b.measured_v_kv / (scenario.buses.find((x) => x.bus_id === b.bus_id)?.base_kv ?? 10)
            : b.measured_v_kv
          : null,
      v_pu: b.v_pu,
    }));
  }, [currentStep, isPu, scenario.buses]);

  // 2. Time-series curve data across selected buses
  const timeSeriesData = useMemo(() => {
    if (!sim || sim.mode !== 'time_series') return [];
    return sim.steps.map((st) => {
      const row: Record<string, string | number> = { timestamp: st.timestamp };
      st.buses.forEach((b) => {
        if (!selectedBuses.includes(b.bus_id)) return;
        if (curveMetric === 'v') row[b.bus_id] = isPu ? b.v_pu : b.v_kv;
        if (curveMetric === 'p') row[b.bus_id] = isPu ? b.p_pu : b.p_kw;
        if (curveMetric === 'q') row[b.bus_id] = isPu ? b.q_pu : b.q_kvar;
        if (curveMetric === 'i') row[b.bus_id] = isPu ? b.i_pu : b.i_a;
      });
      return row;
    });
  }, [sim, selectedBuses, curveMetric, isPu]);

  // 3. Branch loading & active losses
  const branchChartData = useMemo(() => {
    if (!currentStep) return [];
    return currentStep.branches
      .filter((br) => br.in_service)
      .map((br) => ({
        branch_id: br.branch_id,
        loading_pct: br.loading_pct,
        p_loss_kw: br.p_loss_kw,
      }));
  }, [currentStep]);

  // 4. Residual comparison table at current step
  const residualRows = useMemo(() => {
    if (!currentStep) return [];
    return currentStep.buses.filter(
      (b) =>
        b.measured_v_kv !== null && b.measured_v_kv !== undefined ||
        b.measured_i_a !== null && b.measured_i_a !== undefined
    );
  }, [currentStep]);

  if (!sim || !currentStep) {
    return (
      <div className="analytics-scroll" style={{ justifyContent: 'center', alignItems: 'center', color: '#64748b' }}>
        暂无仿真结果数据
      </div>
    );
  }

  const metricLabel =
    curveMetric === 'v'
      ? `节点电压 |V| (${isPu ? 'p.u.' : 'kV'})`
      : curveMetric === 'p'
      ? `注入有功 P (${isPu ? 'p.u.' : 'kW'})`
      : curveMetric === 'q'
      ? `注入无功 Q (${isPu ? 'p.u.' : 'kVar'})`
      : `注入电流 |I| (${isPu ? 'p.u.' : 'A'})`;

  const baseKv0 = scenario.buses[0]?.base_kv ?? 10;

  return (
    <div className="analytics-scroll">
      {/* Multi-node Time-Series Curves */}
      {sim.mode === 'time_series' && (
        <div className="chart-card">
          <div className="chart-header">
            <div>
              <div style={{ fontWeight: 700, fontSize: 13.5 }}>多节点时序仿真曲线对比 — {metricLabel}</div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>点击下方节点标签可自由勾选/取消叠加曲线</div>
            </div>
            <div className="segmented">
              <button className={curveMetric === 'v' ? 'active' : ''} onClick={() => setCurveMetric('v')}>
                电压 |V|
              </button>
              <button className={curveMetric === 'p' ? 'active' : ''} onClick={() => setCurveMetric('p')}>
                注入 P
              </button>
              <button className={curveMetric === 'q' ? 'active' : ''} onClick={() => setCurveMetric('q')}>
                注入 Q
              </button>
              <button className={curveMetric === 'i' ? 'active' : ''} onClick={() => setCurveMetric('i')}>
                电流 |I|
              </button>
            </div>
          </div>

          <div className="bus-chip-list">
            {scenario.buses.map((b, idx) => {
              const sel = selectedBuses.includes(b.bus_id);
              const col = PALETTE[idx % PALETTE.length];
              return (
                <button
                  key={b.bus_id}
                  className={`bus-chip ${sel ? 'selected' : ''}`}
                  style={sel ? { background: col, borderColor: col, color: '#0b1120' } : undefined}
                  onClick={() => toggleBus(b.bus_id)}
                >
                  {b.bus_id} ({b.bus_type})
                </button>
              );
            })}
          </div>

          <div style={{ width: '100%', height: 270 }}>
            <ResponsiveContainer>
              <LineChart data={timeSeriesData} margin={{ top: 8, right: 20, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e2d44" />
                <XAxis dataKey="timestamp" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} domain={curveMetric === 'v' ? ['auto', 'auto'] : ['auto', 'auto']} />
                <Tooltip
                  contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 11.5 }} />
                {selectedBuses.map((bid) => {
                  const idx = scenario.buses.findIndex((x) => x.bus_id === bid);
                  return (
                    <Line
                      key={bid}
                      type="monotone"
                      dataKey={bid}
                      name={bid}
                      stroke={PALETTE[(idx >= 0 ? idx : 0) % PALETTE.length]}
                      strokeWidth={2}
                      dot={{ r: 2.5 }}
                    />
                  );
                })}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Spatial Voltage Profile + Branch Loading side by side */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
        <div className="chart-card">
          <div className="chart-header">
            <div style={{ fontWeight: 700, fontSize: 13 }}>
              空间节点电压剖面 ({currentStep.timestamp}) — {isPu ? 'p.u.' : 'kV'}
            </div>
          </div>
          <div style={{ width: '100%', height: 240 }}>
            <ResponsiveContainer>
              <LineChart data={voltageProfileData} margin={{ top: 8, right: 16, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e2d44" />
                <XAxis dataKey="bus_id" stroke="#94a3b8" fontSize={11} />
                <YAxis
                  stroke="#94a3b8"
                  fontSize={11}
                  domain={isPu ? [0.91, 1.08] : [baseKv0 * 0.91, baseKv0 * 1.08]}
                />
                <Tooltip
                  contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <ReferenceLine
                  y={isPu ? scenario.solver_settings.v_min_pu : scenario.solver_settings.v_min_pu * baseKv0}
                  stroke="#f43f5e"
                  strokeDasharray="4 4"
                  label={{ value: 'Vmin', fill: '#fb7185', fontSize: 10 }}
                />
                <ReferenceLine
                  y={isPu ? scenario.solver_settings.v_max_pu : scenario.solver_settings.v_max_pu * baseKv0}
                  stroke="#f59e0b"
                  strokeDasharray="4 4"
                  label={{ value: 'Vmax', fill: '#fbbf24', fontSize: 10 }}
                />
                <Line
                  type="monotone"
                  dataKey="v_sim"
                  name="潮流仿真电压"
                  stroke="#38bdf8"
                  strokeWidth={2.4}
                  dot={{ r: 3.5 }}
                />
                {sim.residuals.has_measurements && (
                  <Line
                    type="monotone"
                    dataKey="v_meas"
                    name="实测节点电压"
                    stroke="#f59e0b"
                    strokeWidth={2}
                    strokeDasharray="4 3"
                    dot={{ r: 3 }}
                  />
                )}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="chart-card">
          <div className="chart-header">
            <div style={{ fontWeight: 700, fontSize: 13 }}>支路负载率 (%) 与有功网损 (kW) — {currentStep.timestamp}</div>
          </div>
          <div style={{ width: '100%', height: 240 }}>
            <ResponsiveContainer>
              <BarChart data={branchChartData} margin={{ top: 8, right: 16, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e2d44" />
                <XAxis dataKey="branch_id" stroke="#94a3b8" fontSize={11} />
                <YAxis yAxisId="left" stroke="#38bdf8" fontSize={11} />
                <YAxis yAxisId="right" orientation="right" stroke="#f59e0b" fontSize={11} />
                <Tooltip
                  contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar yAxisId="left" dataKey="loading_pct" name="负载率 (%)" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                <Bar yAxisId="right" dataKey="p_loss_kw" name="有功网损 (kW)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Simulation vs Real-Time Measurements Residual Comparison */}
      {sim.residuals.has_measurements && (
        <div className="chart-card">
          <div className="chart-header">
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              无相角实时量测对比与残差评估（共 {sim.residuals.sample_count} 组样本）
            </div>
            <div style={{ display: 'flex', gap: 10, fontSize: 12 }}>
              <span className="badge badge-pv">
                |V| MAE: {(sim.residuals.v_mae_kv ?? 0).toFixed(5)} kV
              </span>
              <span className="badge badge-pq">
                |V| RMSE: {(sim.residuals.v_rmse_kv ?? 0).toFixed(5)} kV
              </span>
              <span className="badge badge-slack">
                |I| MAE: {(sim.residuals.i_mae_a ?? 0).toFixed(3)} A
              </span>
              <span className="badge badge-override">
                |I| RMSE: {(sim.residuals.i_rmse_a ?? 0).toFixed(3)} A
              </span>
            </div>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>节点</th>
                  <th>类型</th>
                  <th>仿真 |V| (kV)</th>
                  <th>实测 |V| (kV)</th>
                  <th>|V| 残差 (kV)</th>
                  <th>仿真 |I| (A)</th>
                  <th>实测 |I| (A)</th>
                  <th>|I| 残差 (A)</th>
                  <th>仿真 Q (kVar)</th>
                  <th>实测 Q (kVar)</th>
                </tr>
              </thead>
              <tbody>
                {residualRows.map((r) => (
                  <tr key={r.bus_id}>
                    <td style={{ fontWeight: 700 }}>{r.bus_id}</td>
                    <td>{r.effective_type}</td>
                    <td>{r.v_kv.toFixed(4)}</td>
                    <td>{r.measured_v_kv !== null && r.measured_v_kv !== undefined ? r.measured_v_kv.toFixed(4) : '-'}</td>
                    <td style={{ color: Math.abs(r.err_v_kv ?? 0) > 0.05 ? '#fb7185' : '#34d399' }}>
                      {r.err_v_kv !== null && r.err_v_kv !== undefined ? r.err_v_kv.toFixed(5) : '-'}
                    </td>
                    <td>{r.i_a.toFixed(2)}</td>
                    <td>{r.measured_i_a !== null && r.measured_i_a !== undefined ? r.measured_i_a.toFixed(2) : '-'}</td>
                    <td style={{ color: Math.abs(r.err_i_a ?? 0) > 1.0 ? '#fb7185' : '#34d399' }}>
                      {r.err_i_a !== null && r.err_i_a !== undefined ? r.err_i_a.toFixed(3) : '-'}
                    </td>
                    <td>{r.q_kvar.toFixed(2)}</td>
                    <td>{r.measured_q_kvar !== null && r.measured_q_kvar !== undefined ? r.measured_q_kvar.toFixed(2) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
