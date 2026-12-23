import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Download,
  GitBranch,
  Play,
  RefreshCw,
  Table2,
  Upload,
  AlertTriangle,
  Zap,
} from 'lucide-react';
import { fetchSampleScenario, runSimulationApi } from './api';
import { AnalyticsPanel } from './components/AnalyticsPanel';
import { ExportModal, ImportModal } from './components/ImportExportModals';
import { InspectorPanel } from './components/InspectorPanel';
import { ParameterTables } from './components/ParameterTables';
import { TopologyCanvas } from './components/TopologyCanvas';
import { DefaultProfileMode, NetworkScenario, SimulationResponse, UnitSystem } from './types';

type ActiveTab = 'topology' | 'tables' | 'analytics';

export default function App() {
  const [scenario, setScenario] = useState<NetworkScenario | null>(null);
  const [sim, setSim] = useState<SimulationResponse | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('topology');
  const [unitSystem, setUnitSystem] = useState<UnitSystem>('physical');
  const [selectedBusId, setSelectedBusId] = useState<string | null>('PCC');
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState<number>(0);

  const [computing, setComputing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const debounceRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 4000);
  }, []);

  const executeSimulation = useCallback(async (sc: NetworkScenario) => {
    setComputing(true);
    setError(null);
    try {
      const result = await runSimulationApi(sc);
      setSim(result);
      setStepIndex((prev) => (prev >= result.steps.length ? 0 : prev));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '潮流求解失败');
    } finally {
      setComputing(false);
    }
  }, []);

  // Load built-in sample scenario on startup
  useEffect(() => {
    fetchSampleScenario()
      .then((sc) => {
        setScenario(sc);
        setSelectedBusId(sc.buses[0]?.bus_id ?? null);
        executeSimulation(sc);
      })
      .catch((e) => {
        setError(`无法连接后端仿真引擎 (${e instanceof Error ? e.message : e})，请确认 FastAPI 服务已启动。`);
      });
  }, [executeSimulation]);

  // Debounced auto-recalculation whenever scenario changes
  const updateScenario = useCallback(
    (updater: (prev: NetworkScenario) => NetworkScenario) => {
      setScenario((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (debounceRef.current) window.clearTimeout(debounceRef.current);
        debounceRef.current = window.setTimeout(() => {
          executeSimulation(next);
        }, 160);
        return next;
      });
    },
    [executeSimulation]
  );

  const handleMoveBus = useCallback((busId: string, x: number, y: number) => {
    // Moving visual position does not require re-running power flow
    setScenario((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        buses: prev.buses.map((b) => (b.bus_id === busId ? { ...b, x, y } : b)),
      };
    });
  }, []);

  const handleToggleMode = (enableTs: boolean) => {
    updateScenario((prev) => ({
      ...prev,
      time_series: {
        ...prev.time_series,
        enabled: enableTs,
        timestamps:
          prev.time_series.timestamps.length > 0
            ? prev.time_series.timestamps
            : Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`),
        bus_overrides: enableTs ? prev.time_series.bus_overrides : {},
      },
    }));
  };

  const handleFallbackChange = (mode: DefaultProfileMode) => {
    updateScenario((prev) => ({
      ...prev,
      time_series: { ...prev.time_series, fallback_mode: mode },
    }));
  };

  const handleResetSample = async () => {
    const fresh = await fetchSampleScenario();
    setScenario(fresh);
    setSelectedBusId(fresh.buses[0]?.bus_id ?? null);
    setSelectedBranchId(null);
    setStepIndex(0);
    await executeSimulation(fresh);
    showToast('已恢复默认 10 kV 并网微电网示例算例');
  };

  const currentStep = sim?.steps[stepIndex] ?? sim?.steps[0] ?? null;
  const isPu = unitSystem === 'pu';
  const isTimeSeries = sim?.mode === 'time_series';

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="top-header">
        <div className="brand-group">
          <div className="brand-icon">
            <Zap size={19} strokeWidth={2.4} />
          </div>
          <div>
            <div className="brand-title">配电网并网微电网稳态潮流仿真平台</div>
            <div className="brand-sub">
              {scenario ? `${scenario.name} · S_base = ${scenario.base_mva} MVA · 极坐标牛顿-拉夫逊法 (1e-9 p.u.)` : '正在加载算例...'}
            </div>
          </div>
        </div>

        <div className="header-controls">
          {/* Single-point vs Time-series toggle */}
          {scenario && (
            <div className="segmented" title="仿真时间模式（导入多时刻曲线时自动进入时序模式）">
              <button
                className={!isTimeSeries ? 'active' : ''}
                onClick={() => handleToggleMode(false)}
              >
                单点稳态
              </button>
              <button
                className={isTimeSeries ? 'active' : ''}
                onClick={() => handleToggleMode(true)}
              >
                时序曲线 ({scenario.time_series.timestamps.length || 24}点)
              </button>
            </div>
          )}

          {/* Fallback policy selector when in time-series mode */}
          {scenario && isTimeSeries && (
            <select
              title="未覆盖节点的默认时序策略"
              value={scenario.time_series.fallback_mode}
              onChange={(e) => handleFallbackChange(e.target.value as DefaultProfileMode)}
              style={{
                background: '#0c1424',
                border: '1px solid #3b4f6b',
                color: '#e2e8f0',
                borderRadius: 6,
                padding: '5px 8px',
                fontSize: 12,
              }}
            >
              <option value="typical_daily">未覆盖节点：典型24h日曲线</option>
              <option value="constant">未覆盖节点：保持静态默认恒定</option>
            </select>
          )}

          {/* Unit system toggle */}
          <div className="segmented" title="物理量与标幺值切换">
            <button className={unitSystem === 'physical' ? 'active' : ''} onClick={() => setUnitSystem('physical')}>
              物理量
            </button>
            <button className={unitSystem === 'pu' ? 'active' : ''} onClick={() => setUnitSystem('pu')}>
              标幺值 (p.u.)
            </button>
          </div>

          {/* PV Q-limit toggle */}
          {scenario && (
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 12,
                color: '#cbd5e1',
                padding: '4px 8px',
                borderRadius: 6,
                background: '#172033',
                border: '1px solid #273549',
                cursor: 'pointer',
              }}
              title="开启后若 PV 节点无功越限，将自动转为 PQ 节点运行"
            >
              <input
                type="checkbox"
                checked={scenario.solver_settings.enforce_q_limits}
                onChange={(e) =>
                  updateScenario((prev) => ({
                    ...prev,
                    solver_settings: { ...prev.solver_settings, enforce_q_limits: e.target.checked },
                  }))
                }
              />
              PV无功越限转PQ
            </label>
          )}

          <button className="btn" onClick={() => setImportOpen(true)}>
            <Upload size={13} /> 导入 / 模板
          </button>
          <button className="btn btn-emerald" onClick={() => setExportOpen(true)} disabled={!scenario}>
            <Download size={13} /> 导出结果
          </button>
          <button
            className="btn btn-primary"
            onClick={() => scenario && executeSimulation(scenario)}
            disabled={computing || !scenario}
          >
            <Play size={13} /> {computing ? '计算中...' : '运行潮流'}
          </button>
          <button className="btn" onClick={handleResetSample} title="重置为内置示范微电网">
            <RefreshCw size={13} />
          </button>
        </div>
      </header>

      {/* Error banner if any */}
      {error && (
        <div className="alert-banner alert-error" style={{ borderRadius: 0, padding: '8px 16px' }}>
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      )}

      {/* Top KPI Strip (PCC Exchange Telemetry & Grid Summary) */}
      {currentStep && (
        <section className="kpi-strip">
          <div className="kpi-card pcc">
            <div className="kpi-label">
              <span>PCC 并网点交换功率</span>
              <span className="badge badge-slack">平衡节点</span>
            </div>
            <div className="kpi-value" style={{ color: '#fbbf24' }}>
              {isPu
                ? `${(currentStep.pcc_p_kw / ((sim?.base_mva ?? 10) * 1000)).toFixed(4)} + j${(
                    currentStep.pcc_q_kvar /
                    ((sim?.base_mva ?? 10) * 1000)
                  ).toFixed(4)} pu`
                : `${currentStep.pcc_p_kw.toFixed(1)} kW / ${currentStep.pcc_q_kvar.toFixed(1)} kVar`}
            </div>
            <div className="kpi-sub">
              PCC 馈线电流 |I| = {currentStep.pcc_feeder_i_a.toFixed(2)} A · V = {currentStep.pcc_v_kv.toFixed(3)} kV
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>潮流求解状态</span>
              {currentStep.converged ? (
                <CheckCircle2 size={14} color="#10b981" />
              ) : (
                <AlertTriangle size={14} color="#f43f5e" />
              )}
            </div>
            <div className="kpi-value" style={{ color: currentStep.converged ? '#34d399' : '#fb7185' }}>
              {currentStep.converged ? `收敛 (${currentStep.iterations} 次迭代)` : '未收敛'}
            </div>
            <div className="kpi-sub">最大失配 {currentStep.max_mismatch_pu.toExponential(2)} p.u.</div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>全网最低 / 最高电压</span>
            </div>
            <div
              className="kpi-value"
              style={{
                color:
                  currentStep.min_v_pu < (scenario?.solver_settings.v_min_pu ?? 0.93) ||
                  currentStep.max_v_pu > (scenario?.solver_settings.v_max_pu ?? 1.07)
                    ? '#fb7185'
                    : '#f8fafc',
              }}
            >
              {currentStep.min_v_pu.toFixed(4)} ~ {currentStep.max_v_pu.toFixed(4)} pu
            </div>
            <div className="kpi-sub">
              最低 {currentStep.min_v_bus} · 最高 {currentStep.max_v_bus}
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>微网总发电 / 总负荷</span>
            </div>
            <div className="kpi-value">
              <span style={{ color: '#34d399' }}>+{currentStep.total_gen_p_kw.toFixed(1)}</span> /{' '}
              <span style={{ color: '#38bdf8' }}>-{currentStep.total_load_p_kw.toFixed(1)}</span> kW
            </div>
            <div className="kpi-sub">
              总无功注入 +{currentStep.total_gen_q_kvar.toFixed(1)} / -{currentStep.total_load_q_kvar.toFixed(1)} kVar
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>全网有功 / 无功网损</span>
            </div>
            <div className="kpi-value">
              {currentStep.total_loss_p_kw.toFixed(2)} kW
            </div>
            <div className="kpi-sub">
              无功损耗 {currentStep.total_loss_q_kvar.toFixed(2)} kVar · 网损率{' '}
              {currentStep.total_load_p_kw > 0
                ? ((currentStep.total_loss_p_kw / currentStep.total_load_p_kw) * 100).toFixed(2)
                : '0.00'}
              %
            </div>
          </div>

          <div className="kpi-card">
            <div className="kpi-label">
              <span>实测对比 / 节点覆盖</span>
            </div>
            <div className="kpi-value">
              {sim?.residuals.has_measurements
                ? `|V| MAE ${(sim.residuals.v_mae_kv ?? 0).toFixed(4)} kV`
                : `${currentStep.buses.filter((b) => b.is_overridden).length} / ${currentStep.buses.length} 已覆盖`}
            </div>
            <div className="kpi-sub">
              {currentStep.q_limited_buses.length > 0
                ? `PV越限转PQ: ${currentStep.q_limited_buses.join(', ')}`
                : `当前时刻: ${currentStep.timestamp}`}
            </div>
          </div>
        </section>
      )}

      {/* Main Content + Right Inspector */}
      <div className="workspace-body">
        <div className="main-column">
          <div className="view-tabs">
            <div className="tab-group">
              <button
                className={`tab-btn ${activeTab === 'topology' ? 'active' : ''}`}
                onClick={() => setActiveTab('topology')}
              >
                <GitBranch size={14} /> 交互式微电网拓扑图
              </button>
              <button
                className={`tab-btn ${activeTab === 'tables' ? 'active' : ''}`}
                onClick={() => setActiveTab('tables')}
              >
                <Table2 size={14} /> 拓扑与线路参数编辑表
              </button>
              <button
                className={`tab-btn ${activeTab === 'analytics' ? 'active' : ''}`}
                onClick={() => setActiveTab('analytics')}
              >
                <BarChart3 size={14} /> 曲线分析与实测残差
              </button>
            </div>

            <div style={{ fontSize: 11.5, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Activity size={13} color="#38bdf8" />
              <span>
                三相对称稳态 · 无相角节点量测 (P, Q, |V|, |I|) · 注入为正
              </span>
            </div>
          </div>

          <div className="content-area">
            {scenario && activeTab === 'topology' && (
              <TopologyCanvas
                scenario={scenario}
                step={currentStep}
                unitSystem={unitSystem}
                selectedBusId={selectedBusId}
                selectedBranchId={selectedBranchId}
                onSelectBus={(id) => {
                  setSelectedBusId(id);
                  setSelectedBranchId(null);
                }}
                onSelectBranch={(id) => {
                  setSelectedBranchId(id);
                  setSelectedBusId(null);
                }}
                onMoveBus={handleMoveBus}
                isTimeSeries={isTimeSeries}
                timestamps={sim?.timestamps ?? []}
                stepIndex={stepIndex}
                onStepChange={setStepIndex}
              />
            )}

            {scenario && activeTab === 'tables' && (
              <ParameterTables
                scenario={scenario}
                step={currentStep}
                unitSystem={unitSystem}
                onUpdateScenario={updateScenario}
                onSelectBus={(id) => {
                  setSelectedBusId(id);
                  setSelectedBranchId(null);
                }}
                onSelectBranch={(id) => {
                  setSelectedBranchId(id);
                  setSelectedBusId(null);
                }}
              />
            )}

            {scenario && activeTab === 'analytics' && (
              <AnalyticsPanel
                scenario={scenario}
                sim={sim}
                stepIndex={stepIndex}
                unitSystem={unitSystem}
              />
            )}
          </div>
        </div>

        {/* Right Contextual Inspector */}
        {scenario && (
          <InspectorPanel
            scenario={scenario}
            sim={sim}
            stepIndex={stepIndex}
            unitSystem={unitSystem}
            selectedBusId={selectedBusId}
            selectedBranchId={selectedBranchId}
            onUpdateScenario={updateScenario}
          />
        )}
      </div>

      {/* Modals */}
      {scenario && (
        <>
          <ImportModal
            open={importOpen}
            scenario={scenario}
            unitSystem={unitSystem}
            onClose={() => setImportOpen(false)}
            onScenarioReplaced={(nextSc, msg) => {
              setScenario(nextSc);
              setSelectedBusId(nextSc.buses[0]?.bus_id ?? null);
              setSelectedBranchId(null);
              setStepIndex(0);
              executeSimulation(nextSc);
              showToast(msg);
            }}
          />
          <ExportModal
            open={exportOpen}
            scenario={scenario}
            isTimeSeries={isTimeSeries}
            unitSystem={unitSystem}
            onClose={() => setExportOpen(false)}
            onExportDone={showToast}
          />
        </>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
