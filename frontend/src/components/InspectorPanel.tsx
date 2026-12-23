import React, { useEffect, useState } from 'react';
import { RotateCcw, Sliders, TrendingUp, Zap } from 'lucide-react';
import {
  BranchModel,
  BranchStepResult,
  BusModel,
  BusStepResult,
  BusTimeSeriesOverride,
  BusType,
  NetworkScenario,
  ProfileCategory,
  SimulationResponse,
  UnitSystem,
} from '../types';

interface Props {
  scenario: NetworkScenario;
  sim: SimulationResponse | null;
  stepIndex: number;
  unitSystem: UnitSystem;
  selectedBusId: string | null;
  selectedBranchId: string | null;
  onUpdateScenario: (updater: (prev: NetworkScenario) => NetworkScenario) => void;
}

const PROFILE_LABELS: Record<ProfileCategory, string> = {
  load: '居民/综合负荷曲线',
  commercial: '工商业日负荷曲线',
  pv_gen: '光伏发电日曲线',
  storage: '储能充放电曲线',
  flat: '恒定曲线 (1.0)',
};

export const InspectorPanel: React.FC<Props> = ({
  scenario,
  sim,
  stepIndex,
  unitSystem,
  selectedBusId,
  selectedBranchId,
  onUpdateScenario,
}) => {
  const isPu = unitSystem === 'pu';
  const sBaseKva = scenario.base_mva * 1000;
  const currentStep = sim?.steps[stepIndex] ?? sim?.steps[0] ?? null;

  const selectedBus = scenario.buses.find((b) => b.bus_id === selectedBusId) ?? null;
  const selectedBranch = scenario.branches.find((br) => br.branch_id === selectedBranchId) ?? null;

  const busRes: BusStepResult | null = selectedBus
    ? currentStep?.buses.find((b) => b.bus_id === selectedBus.bus_id) ?? null
    : null;
  const brRes: BranchStepResult | null = selectedBranch
    ? currentStep?.branches.find((b) => b.branch_id === selectedBranch.branch_id) ?? null
    : null;

  // Curve text input state for quick per-node time-series override
  const [curveField, setCurveField] = useState<'p_kw' | 'q_kvar' | 'v_pu'>('p_kw');
  const [curveText, setCurveText] = useState('');

  useEffect(() => {
    if (!selectedBus) return;
    const ov = scenario.time_series.bus_overrides[selectedBus.bus_id];
    const arr = ov?.[curveField];
    if (arr && arr.length > 0) {
      setCurveText(arr.map((v) => (v === null || v === undefined ? '' : String(v))).join(', '));
    } else {
      setCurveText('');
    }
  }, [selectedBus?.bus_id, curveField, scenario.time_series.bus_overrides]);

  if (!selectedBus && !selectedBranch) {
    return (
      <aside className="inspector-sidebar">
        <div className="inspector-header">
          <span style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Sliders size={15} color="#38bdf8" /> 节点 / 支路检查器
          </span>
        </div>
        <div className="inspector-scroll" style={{ justifyContent: 'center', alignItems: 'center', color: '#64748b', textAlign: 'center' }}>
          <Zap size={32} style={{ opacity: 0.35, marginBottom: 6 }} />
          <div>点击拓扑图中的任意节点或支路</div>
          <div style={{ fontSize: 11.5 }}>可切换 PQ / PV / 平衡节点、覆盖单点或时变曲线数据、调整线路参数</div>
        </div>
      </aside>
    );
  }

  if (selectedBus) {
    const hasSingleOverride = Boolean(
      selectedBus.single_override &&
        (selectedBus.single_override.p_kw !== null && selectedBus.single_override.p_kw !== undefined ||
          selectedBus.single_override.q_kvar !== null && selectedBus.single_override.q_kvar !== undefined ||
          selectedBus.single_override.v_pu !== null && selectedBus.single_override.v_pu !== undefined)
    );
    const tsOverride = scenario.time_series.bus_overrides[selectedBus.bus_id];
    const hasTsOverride = Boolean(
      tsOverride && (tsOverride.p_kw || tsOverride.q_kvar || tsOverride.v_pu)
    );

    const changeBusType = (nextType: BusType) => {
      onUpdateScenario((prev) => ({
        ...prev,
        buses: prev.buses.map((b) => {
          if (b.bus_id === selectedBus.bus_id) {
            return {
              ...b,
              bus_type: nextType,
              is_pcc: nextType === 'SLACK' ? true : b.is_pcc,
            };
          }
          // Guarantee exactly one SLACK bus
          if (nextType === 'SLACK' && b.bus_type === 'SLACK') {
            return { ...b, bus_type: 'PQ', is_pcc: false };
          }
          return b;
        }),
      }));
    };

    const updateBusField = <K extends keyof BusModel>(field: K, value: BusModel[K]) => {
      onUpdateScenario((prev) => ({
        ...prev,
        buses: prev.buses.map((b) => (b.bus_id === selectedBus.bus_id ? { ...b, [field]: value } : b)),
      }));
    };

    const updateSingleOverride = (patch: { p_kw?: number | null; q_kvar?: number | null; v_pu?: number | null }) => {
      onUpdateScenario((prev) => ({
        ...prev,
        buses: prev.buses.map((b) => {
          if (b.bus_id !== selectedBus.bus_id) return b;
          const nextOv = { ...(b.single_override || { source: 'manual' }), ...patch, source: 'manual' };
          return { ...b, single_override: nextOv };
        }),
      }));
    };

    const clearSingleOverride = () => {
      updateBusField('single_override', null);
    };

    const applyCurveOverride = () => {
      const tokens = curveText
        .split(/[\s,，;；\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (tokens.length === 0) return;
      const values = tokens.map((t) => {
        const n = Number(t);
        return Number.isFinite(n) ? n : null;
      });

      onUpdateScenario((prev) => {
        const existingTs =
          prev.time_series.timestamps.length > 0
            ? prev.time_series.timestamps
            : Array.from({ length: values.length }, (_, i) => `${String(i).padStart(2, '0')}:00`);
        const targetLen = existingTs.length;
        const aligned: (number | null)[] = Array.from({ length: targetLen }, (_, i) =>
          i < values.length ? values[i] : values[values.length - 1]
        );
        const curOv: BusTimeSeriesOverride = prev.time_series.bus_overrides[selectedBus.bus_id] || {
          source: 'manual',
        };
        return {
          ...prev,
          time_series: {
            ...prev.time_series,
            enabled: true,
            timestamps: existingTs,
            bus_overrides: {
              ...prev.time_series.bus_overrides,
              [selectedBus.bus_id]: {
                ...curOv,
                [curveField]: aligned,
                source: 'manual',
              },
            },
          },
        };
      });
    };

    const clearTsOverride = () => {
      onUpdateScenario((prev) => {
        const nextMap = { ...prev.time_series.bus_overrides };
        delete nextMap[selectedBus.bus_id];
        return {
          ...prev,
          time_series: {
            ...prev.time_series,
            bus_overrides: nextMap,
          },
        };
      });
      setCurveText('');
    };

    const activeP = selectedBus.single_override?.p_kw ?? selectedBus.default_p_kw;
    const activeQ = selectedBus.single_override?.q_kvar ?? selectedBus.default_q_kvar;
    const activeV = selectedBus.single_override?.v_pu ?? selectedBus.default_v_pu;

    return (
      <aside className="inspector-sidebar">
        <div className="inspector-header">
          <div>
            <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{selectedBus.bus_id}</span>
              <span className={`badge badge-${selectedBus.bus_type.toLowerCase()}`}>{selectedBus.bus_type}</span>
              {(hasSingleOverride || hasTsOverride) && <span className="badge badge-override">已覆盖</span>}
            </div>
            <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{selectedBus.name}</div>
          </div>
        </div>

        <div className="inspector-scroll">
          {/* Quick Bus Type Switcher */}
          <div className="section-card">
            <div className="section-title">
              <span>节点类型切换（实时重算潮流）</span>
            </div>
            <div className="segmented" style={{ width: '100%' }}>
              {(['PQ', 'PV', 'SLACK'] as BusType[]).map((bt) => (
                <button
                  key={bt}
                  style={{ flex: 1 }}
                  className={selectedBus.bus_type === bt ? 'active' : ''}
                  onClick={() => changeBusType(bt)}
                >
                  {bt === 'SLACK' ? '平衡节点 (PCC)' : `${bt} 节点`}
                </button>
              ))}
            </div>
            {busRes && busRes.q_limit_status !== 'OK' && (
              <div className="alert-banner alert-error" style={{ padding: '5px 8px', fontSize: 11.5 }}>
                当前时刻无功越限 ({busRes.q_limit_status})，已自动转为 PQ 节点运行
              </div>
            )}
          </div>

          {/* Live Calculation Result */}
          {busRes && (
            <div className="section-card">
              <div className="section-title">
                <span>当前潮流结果 ({currentStep?.timestamp})</span>
                <span style={{ fontSize: 11, color: '#64748b' }}>θ = {busRes.v_angle_deg.toFixed(3)}°</span>
              </div>
              <div className="metric-grid">
                <div className="metric-box">
                  <div className="m-lbl">注入有功 P</div>
                  <div className="m-val" style={{ color: busRes.p_kw >= 0 ? '#34d399' : '#38bdf8' }}>
                    {isPu ? `${busRes.p_pu.toFixed(4)} pu` : `${busRes.p_kw.toFixed(2)} kW`}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="m-lbl">注入无功 Q</div>
                  <div className="m-val">
                    {isPu ? `${busRes.q_pu.toFixed(4)} pu` : `${busRes.q_kvar.toFixed(2)} kVar`}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="m-lbl">节点电压 |V|</div>
                  <div className="m-val" style={{ color: busRes.v_violation !== 'OK' ? '#fb7185' : '#f8fafc' }}>
                    {isPu ? `${busRes.v_pu.toFixed(5)} pu` : `${busRes.v_kv.toFixed(4)} kV`}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="m-lbl">注入电流 |I|</div>
                  <div className="m-val">
                    {isPu ? `${busRes.i_pu.toFixed(5)} pu` : `${busRes.i_a.toFixed(2)} A`}
                  </div>
                </div>
              </div>

              {/* Residual against uploaded real-time measurement */}
              {(busRes.measured_v_kv !== null && busRes.measured_v_kv !== undefined) ||
              (busRes.measured_i_a !== null && busRes.measured_i_a !== undefined) ? (
                <div style={{ fontSize: 11, color: '#94a3b8', borderTop: '1px solid #273549', paddingTop: 6 }}>
                  <div style={{ fontWeight: 600, color: '#cbd5e1', marginBottom: 3 }}>实测值对比残差（仿真 − 实测）：</div>
                  {busRes.measured_v_kv !== null && busRes.measured_v_kv !== undefined && (
                    <div>
                      |V| 实测 {busRes.measured_v_kv.toFixed(4)} kV，残差 {(busRes.err_v_kv ?? 0).toFixed(5)} kV
                    </div>
                  )}
                  {busRes.measured_i_a !== null && busRes.measured_i_a !== undefined && (
                    <div>
                      |I| 实测 {busRes.measured_i_a.toFixed(2)} A，残差 {(busRes.err_i_a ?? 0).toFixed(3)} A
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          )}

          {/* Override Single-Point Values */}
          <div className="section-card">
            <div className="section-title">
              <span>运行设定值（覆盖默认值）</span>
              {hasSingleOverride && (
                <button className="btn btn-sm" onClick={clearSingleOverride} title="恢复默认值">
                  <RotateCcw size={11} /> 恢复默认
                </button>
              )}
            </div>
            <div className="form-grid">
              {selectedBus.bus_type !== 'SLACK' && (
                <div className="field">
                  <label>注入有功 P ({isPu ? 'pu' : 'kW'})</label>
                  <input
                    type="number"
                    step={isPu ? 0.01 : 10}
                    value={isPu ? Number((activeP / sBaseKva).toFixed(5)) : activeP}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        updateSingleOverride({ p_kw: isPu ? val * sBaseKva : val });
                      }
                    }}
                  />
                </div>
              )}
              {selectedBus.bus_type === 'PQ' && (
                <div className="field">
                  <label>注入无功 Q ({isPu ? 'pu' : 'kVar'})</label>
                  <input
                    type="number"
                    step={isPu ? 0.01 : 10}
                    value={isPu ? Number((activeQ / sBaseKva).toFixed(5)) : activeQ}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        updateSingleOverride({ q_kvar: isPu ? val * sBaseKva : val });
                      }
                    }}
                  />
                </div>
              )}
              {selectedBus.bus_type !== 'PQ' && (
                <div className="field">
                  <label>设定电压 |V| ({isPu ? 'pu' : 'kV'})</label>
                  <input
                    type="number"
                    step={isPu ? 0.005 : 0.05}
                    value={isPu ? activeV : Number((activeV * selectedBus.base_kv).toFixed(4))}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val > 0) {
                        updateSingleOverride({ v_pu: isPu ? val : val / selectedBus.base_kv });
                      }
                    }}
                  />
                </div>
              )}
            </div>
            <div style={{ fontSize: 11, color: '#64748b' }}>
              注入为正约定：发电/注入 &gt; 0，负荷吸收 &lt; 0。未覆盖时自动沿用下方静态默认值。
            </div>
          </div>

          {/* Per-node Time-Series Override */}
          <div className="section-card">
            <div className="section-title">
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <TrendingUp size={13} color="#a78bfa" /> 节点时变曲线覆盖
              </span>
              {hasTsOverride && (
                <button className="btn btn-sm" onClick={clearTsOverride}>
                  <RotateCcw size={11} /> 清除曲线
                </button>
              )}
            </div>
            <div className="field">
              <label>选择要覆盖的物理量（逗号或空格分隔）</label>
              <select
                value={curveField}
                onChange={(e) => setCurveField(e.target.value as 'p_kw' | 'q_kvar' | 'v_pu')}
              >
                <option value="p_kw">注入有功 P(t) [kW]</option>
                <option value="q_kvar">注入无功 Q(t) [kVar]</option>
                <option value="v_pu">设定电压 |V|(t) [p.u.]</option>
              </select>
            </div>
            <div className="field">
              <textarea
                rows={3}
                placeholder="例如: -180, -160, -210, -300, ...（点击应用后将自动进入时序模式并覆盖该节点默认值）"
                value={curveText}
                onChange={(e) => setCurveText(e.target.value)}
              />
            </div>
            <button className="btn btn-sm btn-primary" onClick={applyCurveOverride}>
              应用该节点时变曲线覆盖
            </button>
          </div>

          {/* Static Defaults & PV Reactive Limits */}
          <div className="section-card">
            <div className="section-title">
              <span>节点基础参数与默认值</span>
            </div>
            <div className="form-grid">
              <div className="field">
                <label>节点名称</label>
                <input
                  type="text"
                  value={selectedBus.name}
                  onChange={(e) => updateBusField('name', e.target.value)}
                />
              </div>
              <div className="field">
                <label>基准电压 (kV)</label>
                <input
                  type="number"
                  step={0.1}
                  value={selectedBus.base_kv}
                  onChange={(e) => updateBusField('base_kv', Math.max(0.1, Number(e.target.value) || 10))}
                />
              </div>
              <div className="field">
                <label>默认有功 P₀ (kW)</label>
                <input
                  type="number"
                  step={10}
                  value={selectedBus.default_p_kw}
                  onChange={(e) => updateBusField('default_p_kw', Number(e.target.value) || 0)}
                />
              </div>
              <div className="field">
                <label>默认无功 Q₀ (kVar)</label>
                <input
                  type="number"
                  step={10}
                  value={selectedBus.default_q_kvar}
                  onChange={(e) => updateBusField('default_q_kvar', Number(e.target.value) || 0)}
                />
              </div>
              <div className="field">
                <label>默认电压 V₀ (p.u.)</label>
                <input
                  type="number"
                  step={0.005}
                  value={selectedBus.default_v_pu}
                  onChange={(e) => updateBusField('default_v_pu', Number(e.target.value) || 1.0)}
                />
              </div>
              <div className="field">
                <label>默认典型日曲线类型</label>
                <select
                  value={selectedBus.profile_category}
                  onChange={(e) => updateBusField('profile_category', e.target.value as ProfileCategory)}
                >
                  {Object.entries(PROFILE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>PV 无功下限 Qmin (kVar)</label>
                <input
                  type="number"
                  step={10}
                  value={selectedBus.q_min_kvar}
                  onChange={(e) => updateBusField('q_min_kvar', Number(e.target.value) || 0)}
                />
              </div>
              <div className="field">
                <label>PV 无功上限 Qmax (kVar)</label>
                <input
                  type="number"
                  step={10}
                  value={selectedBus.q_max_kvar}
                  onChange={(e) => updateBusField('q_max_kvar', Number(e.target.value) || 0)}
                />
              </div>
            </div>
          </div>
        </div>
      </aside>
    );
  }

  // Branch Inspector
  const br = selectedBranch!;
  const updateBranchField = <K extends keyof BranchModel>(field: K, value: BranchModel[K]) => {
    onUpdateScenario((prev) => ({
      ...prev,
      branches: prev.branches.map((item) => {
        if (field === 'is_pcc_feeder' && value === true) {
          return { ...item, is_pcc_feeder: item.branch_id === br.branch_id };
        }
        return item.branch_id === br.branch_id ? { ...item, [field]: value } : item;
      }),
    }));
  };

  return (
    <aside className="inspector-sidebar">
      <div className="inspector-header">
        <div>
          <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{br.branch_id}</span>
            {br.is_pcc_feeder && <span className="badge badge-slack">PCC 馈线</span>}
            {!br.in_service && <span className="badge badge-warn">已断开</span>}
          </div>
          <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
            {br.name} ({br.from_bus} → {br.to_bus})
          </div>
        </div>
      </div>

      <div className="inspector-scroll">
        <div className="section-card">
          <div className="section-title">
            <span>支路运行状态</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className={`btn btn-sm ${br.in_service ? 'btn-emerald' : 'btn-danger'}`}
              style={{ flex: 1 }}
              onClick={() => updateBranchField('in_service', !br.in_service)}
            >
              {br.in_service ? '● 投运中（点击断开）' : '○ 已断开（点击合闸）'}
            </button>
            <button
              className={`btn btn-sm ${br.is_pcc_feeder ? 'btn-primary' : ''}`}
              onClick={() => updateBranchField('is_pcc_feeder', !br.is_pcc_feeder)}
            >
              {br.is_pcc_feeder ? '取消 PCC 标记' : '设为 PCC 馈线'}
            </button>
          </div>
        </div>

        {brRes && (
          <div className="section-card">
            <div className="section-title">
              <span>当前支路潮流 ({currentStep?.timestamp})</span>
            </div>
            <div className="metric-grid">
              <div className="metric-box">
                <div className="m-lbl">首端有功 P_from</div>
                <div className="m-val">
                  {isPu ? `${brRes.p_from_pu.toFixed(4)} pu` : `${brRes.p_from_kw.toFixed(2)} kW`}
                </div>
              </div>
              <div className="metric-box">
                <div className="m-lbl">首端无功 Q_from</div>
                <div className="m-val">
                  {isPu ? `${brRes.q_from_pu.toFixed(4)} pu` : `${brRes.q_from_kvar.toFixed(2)} kVar`}
                </div>
              </div>
              <div className="metric-box">
                <div className="m-lbl">支路电流 |I_max|</div>
                <div className="m-val">
                  {isPu ? `${brRes.i_max_pu.toFixed(4)} pu` : `${brRes.i_max_a.toFixed(2)} A`}
                </div>
              </div>
              <div className="metric-box">
                <div className="m-lbl">负载率 / 网损</div>
                <div className="m-val" style={{ color: brRes.loading_pct > 85 ? '#fb7185' : '#34d399' }}>
                  {brRes.loading_pct.toFixed(1)}% / {brRes.p_loss_kw.toFixed(2)} kW
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="section-card">
          <div className="section-title">
            <span>线路 π 型参数编辑</span>
          </div>
          <div className="form-grid">
            <div className="field">
              <label>电阻 R (Ω)</label>
              <input
                type="number"
                step={0.01}
                value={br.r_ohm}
                onChange={(e) => updateBranchField('r_ohm', Number(e.target.value) || 0)}
              />
            </div>
            <div className="field">
              <label>电抗 X (Ω)</label>
              <input
                type="number"
                step={0.01}
                value={br.x_ohm}
                onChange={(e) => updateBranchField('x_ohm', Number(e.target.value) || 0)}
              />
            </div>
            <div className="field">
              <label>总对地电纳 B (S)</label>
              <input
                type="number"
                step={1e-6}
                value={br.b_siemens}
                onChange={(e) => updateBranchField('b_siemens', Number(e.target.value) || 0)}
              />
            </div>
            <div className="field">
              <label>额定容量 (kVA)</label>
              <input
                type="number"
                step={100}
                value={br.rate_a_kva}
                onChange={(e) => updateBranchField('rate_a_kva', Math.max(10, Number(e.target.value) || 1000))}
              />
            </div>
            <div className="field">
              <label>变压器变比 Tap</label>
              <input
                type="number"
                step={0.01}
                value={br.tap_ratio}
                onChange={(e) => updateBranchField('tap_ratio', Math.max(0.5, Number(e.target.value) || 1.0))}
              />
            </div>
            <div className="field">
              <label>移相角 Shift (°)</label>
              <input
                type="number"
                step={0.5}
                value={br.shift_deg}
                onChange={(e) => updateBranchField('shift_deg', Number(e.target.value) || 0)}
              />
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};
