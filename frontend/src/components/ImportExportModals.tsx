import React, { useState } from 'react';
import { Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import {
  exportSimulationApi,
  getMeasurementsTemplateCsvUrl,
  getTemplateXlsxUrl,
  uploadMeasurementsApi,
  uploadTopologyApi,
} from '../api';
import { ExportOptions, NetworkScenario, UnitSystem } from '../types';

interface ImportModalProps {
  open: boolean;
  scenario: NetworkScenario;
  unitSystem: UnitSystem;
  onClose: () => void;
  onScenarioReplaced: (sc: NetworkScenario, message: string) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  open,
  scenario,
  unitSystem,
  onClose,
  onScenarioReplaced,
}) => {
  const [tab, setTab] = useState<'measurements' | 'topology'>('measurements');
  const [file, setFile] = useState<File | null>(null);
  const [importUnit, setImportUnit] = useState<UnitSystem>(unitSystem);
  const [baseMva, setBaseMva] = useState<number>(scenario.base_mva);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleImport = async () => {
    if (!file) {
      setError('请先选择一个文件');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      if (tab === 'measurements') {
        const res = await uploadMeasurementsApi(file, scenario, importUnit);
        const modeTxt = res.summary.mode === 'time_series' ? `时序曲线 (${res.summary.timesteps} 时刻)` : '单点稳态';
        onScenarioReplaced(
          res.scenario,
          `已导入${modeTxt}量测并覆盖 ${res.summary.matched_buses.length} 个节点（${res.summary.matched_buses.join(', ')}）`
        );
        onClose();
      } else {
        const res = await uploadTopologyApi(file, importUnit, baseMva);
        onScenarioReplaced(res.scenario, res.message);
        onClose();
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '导入失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Upload size={16} color="#38bdf8" /> 导入数据 / 下载标准模板
          </div>
          <button className="btn btn-sm" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div className="segmented" style={{ width: '100%' }}>
            <button
              style={{ flex: 1 }}
              className={tab === 'measurements' ? 'active' : ''}
              onClick={() => {
                setTab('measurements');
                setFile(null);
                setError(null);
              }}
            >
              1. 导入节点量测（覆盖默认值）
            </button>
            <button
              style={{ flex: 1 }}
              className={tab === 'topology' ? 'active' : ''}
              onClick={() => {
                setTab('topology');
                setFile(null);
                setError(null);
              }}
            >
              2. 导入完整拓扑与线路参数
            </button>
          </div>

          {tab === 'measurements' ? (
            <div className="alert-banner alert-info">
              支持 <b>CSV / Excel (.xlsx) / JSON</b>。含无相角量测列 <code>timestamp, bus_id, P_inj_kw, Q_inj_kvar, V_mag_kv, I_inj_a</code>（或 <code>_pu</code>）。单时刻自动识别为单点仿真，多时刻自动切换为时序仿真；未上传的节点自动沿用默认值。
            </div>
          ) : (
            <div className="alert-banner alert-info">
              支持多工作表 <b>Excel (.xlsx)</b>（含 <code>buses</code> 与 <code>branches</code>，可选 <code>measurements</code>）或本应用导出的 <b>JSON</b> 文件。采用“注入为正”约定。
            </div>
          )}

          <div className="form-grid">
            <div className="field">
              <label>文件默认单位制（当列名无单位后缀时生效）</label>
              <select value={importUnit} onChange={(e) => setImportUnit(e.target.value as UnitSystem)}>
                <option value="physical">物理量 (kW, kVar, kV, A, Ω, S)</option>
                <option value="pu">标幺值 (p.u.)</option>
              </select>
            </div>
            {tab === 'topology' && (
              <div className="field">
                <label>基准容量 S_base (MVA)</label>
                <input
                  type="number"
                  step={1}
                  value={baseMva}
                  onChange={(e) => setBaseMva(Math.max(0.1, Number(e.target.value) || 10))}
                />
              </div>
            )}
          </div>

          <div className="field">
            <label>选择本地文件</label>
            <input
              type="file"
              accept={tab === 'measurements' ? '.csv,.xlsx,.xlsm,.json' : '.xlsx,.xlsm,.json'}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              style={{ padding: 10 }}
            />
          </div>

          {/* Template Downloads */}
          <div className="section-card">
            <div className="section-title">
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <FileSpreadsheet size={14} color="#34d399" /> 下载标准示例模板（可直接修改后导入）
              </span>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <a className="btn btn-sm btn-emerald" href={getTemplateXlsxUrl()} download>
                <Download size={12} /> 完整拓扑+24h量测 (.xlsx)
              </a>
              <a
                className="btn btn-sm"
                href={getMeasurementsTemplateCsvUrl('time_series', importUnit)}
                download
              >
                <Download size={12} /> 24h 时序量测模板 (.csv)
              </a>
              <a
                className="btn btn-sm"
                href={getMeasurementsTemplateCsvUrl('single_point', importUnit)}
                download
              >
                <Download size={12} /> 单点量测模板 (.csv)
              </a>
            </div>
          </div>

          {error && <div className="alert-banner alert-error">{error}</div>}
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={handleImport} disabled={loading || !file}>
            {loading ? '正在解析...' : '确认导入并重算'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ExportModalProps {
  open: boolean;
  scenario: NetworkScenario;
  isTimeSeries: boolean;
  unitSystem: UnitSystem;
  onClose: () => void;
  onExportDone: (msg: string) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  scenario,
  isTimeSeries,
  unitSystem,
  onClose,
  onExportDone,
}) => {
  const [opts, setOpts] = useState<ExportOptions>({
    format: 'xlsx',
    unit_system: unitSystem,
    layout: 'long',
    include_branch_flows: true,
    include_voltage_angle: false,
    add_gaussian_noise: false,
    noise_std_p_pct: 0.5,
    noise_std_q_pct: 0.5,
    noise_std_v_pct: 0.1,
    noise_std_i_pct: 0.5,
    random_seed: 42,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleExport = async () => {
    setLoading(true);
    setError(null);
    try {
      const { blob, filename } = await exportSimulationApi(scenario, opts);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onExportDone(`已成功导出仿真数据包: ${filename}`);
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '导出失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Download size={16} color="#34d399" /> 导出仿真结果数据
          </div>
          <button className="btn btn-sm" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div className="alert-banner alert-success">
            当前导出模式：<b>{isTimeSeries ? '时序曲线仿真结果' : '稳态单点仿真结果'}</b>。固定包含：拓扑连接关系、线路参数、无相角节点量测 (P, Q, |V|, |I|) 及元数据。
          </div>

          <div className="form-grid">
            <div className="field">
              <label>导出文件格式</label>
              <select
                value={opts.format}
                onChange={(e) => setOpts({ ...opts, format: e.target.value as ExportOptions['format'] })}
              >
                <option value="xlsx">Excel 多工作表 (.xlsx)</option>
                <option value="csv_zip">CSV 数据包 (.zip，UTF-8)</option>
                <option value="json">完整结构化 JSON (.json)</option>
              </select>
            </div>
            <div className="field">
              <label>导出单位制</label>
              <select
                value={opts.unit_system}
                onChange={(e) => setOpts({ ...opts, unit_system: e.target.value as UnitSystem })}
              >
                <option value="physical">物理量 (kW, kVar, kV, A)</option>
                <option value="pu">标幺值 (p.u.)</option>
              </select>
            </div>
          </div>

          {isTimeSeries && (
            <div className="field">
              <label>时序量测表结构</label>
              <select
                value={opts.layout}
                onChange={(e) => setOpts({ ...opts, layout: e.target.value as ExportOptions['layout'] })}
              >
                <option value="long">标准长表（每行 timestamp × bus_id）</option>
                <option value="wide">宽表矩阵（按 P / Q / |V| / |I| 分别输出时间×节点矩阵）</option>
                <option value="both">同时包含长表与宽表矩阵</option>
              </select>
            </div>
          )}

          <div className="section-card">
            <div className="section-title">可选附加项</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={opts.include_branch_flows}
                onChange={(e) => setOpts({ ...opts, include_branch_flows: e.target.checked })}
              />
              包含支路潮流、支路电流与有功/无功网损 (branch_flows)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={opts.include_voltage_angle}
                onChange={(e) => setOpts({ ...opts, include_voltage_angle: e.target.checked })}
              />
              额外附加节点电压相角 V_angle_deg（默认关闭，保持无相角量测纯净）
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={opts.add_gaussian_noise}
                onChange={(e) => setOpts({ ...opts, add_gaussian_noise: e.target.checked })}
              />
              叠加高斯量测噪声（用于生成带噪伪实时量测数据，默认关闭）
            </label>

            {opts.add_gaussian_noise && (
              <div className="form-grid" style={{ marginTop: 6 }}>
                <div className="field">
                  <label>P 噪声标准差 (%)</label>
                  <input
                    type="number"
                    step={0.1}
                    value={opts.noise_std_p_pct}
                    onChange={(e) => setOpts({ ...opts, noise_std_p_pct: Number(e.target.value) || 0 })}
                  />
                </div>
                <div className="field">
                  <label>Q 噪声标准差 (%)</label>
                  <input
                    type="number"
                    step={0.1}
                    value={opts.noise_std_q_pct}
                    onChange={(e) => setOpts({ ...opts, noise_std_q_pct: Number(e.target.value) || 0 })}
                  />
                </div>
                <div className="field">
                  <label>|V| 噪声标准差 (%)</label>
                  <input
                    type="number"
                    step={0.05}
                    value={opts.noise_std_v_pct}
                    onChange={(e) => setOpts({ ...opts, noise_std_v_pct: Number(e.target.value) || 0 })}
                  />
                </div>
                <div className="field">
                  <label>|I| 噪声标准差 (%)</label>
                  <input
                    type="number"
                    step={0.1}
                    value={opts.noise_std_i_pct}
                    onChange={(e) => setOpts({ ...opts, noise_std_i_pct: Number(e.target.value) || 0 })}
                  />
                </div>
              </div>
            )}
          </div>

          {error && <div className="alert-banner alert-error">{error}</div>}
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-emerald" onClick={handleExport} disabled={loading}>
            <Download size={13} /> {loading ? '正在生成文件...' : '立即导出下载'}
          </button>
        </div>
      </div>
    </div>
  );
};
