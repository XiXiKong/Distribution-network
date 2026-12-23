import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  BranchModel,
  BusModel,
  BusType,
  NetworkScenario,
  PowerFlowStepResult,
  UnitSystem,
} from '../types';

interface Props {
  scenario: NetworkScenario;
  step: PowerFlowStepResult | null;
  unitSystem: UnitSystem;
  onUpdateScenario: (updater: (prev: NetworkScenario) => NetworkScenario) => void;
  onSelectBus: (busId: string) => void;
  onSelectBranch: (branchId: string) => void;
}

export const ParameterTables: React.FC<Props> = ({
  scenario,
  step,
  unitSystem,
  onUpdateScenario,
  onSelectBus,
  onSelectBranch,
}) => {
  const [subTab, setSubTab] = useState<'buses' | 'branches'>('buses');
  const isPu = unitSystem === 'pu';

  const busResMap = new Map(step?.buses.map((b) => [b.bus_id, b]) ?? []);
  const brResMap = new Map(step?.branches.map((br) => [br.branch_id, br]) ?? []);

  const addBus = () => {
    const existing = new Set(scenario.buses.map((b) => b.bus_id));
    let n = scenario.buses.length;
    while (existing.has(`B${n}`)) n++;
    const newId = `B${n}`;
    const lastBus = scenario.buses[scenario.buses.length - 1];
    const newBus: BusModel = {
      bus_id: newId,
      name: `新增节点 ${newId}`,
      bus_type: 'PQ',
      base_kv: lastBus?.base_kv ?? 10.0,
      default_p_kw: -150,
      default_q_kvar: -60,
      default_v_pu: 1.0,
      q_min_kvar: -300,
      q_max_kvar: 300,
      g_shunt_kw: 0,
      b_shunt_kvar: 0,
      v_min_pu: 0.93,
      v_max_pu: 1.07,
      profile_category: 'load',
      is_pcc: false,
      x: (lastBus?.x ?? 400) + 120,
      y: lastBus?.y ?? 250,
    };

    // Auto-connect to last bus so network stays connected immediately
    const newBranch: BranchModel | null = lastBus
      ? {
          branch_id: `L_${newId}`,
          name: `支路 ${lastBus.bus_id}-${newId}`,
          from_bus: lastBus.bus_id,
          to_bus: newId,
          r_ohm: 0.25,
          x_ohm: 0.22,
          b_siemens: 0.6e-5,
          tap_ratio: 1.0,
          shift_deg: 0.0,
          rate_a_kva: 3000,
          in_service: true,
          is_pcc_feeder: false,
        }
      : null;

    onUpdateScenario((prev) => ({
      ...prev,
      buses: [...prev.buses, newBus],
      branches: newBranch ? [...prev.branches, newBranch] : prev.branches,
    }));
    onSelectBus(newId);
  };

  const deleteBus = (busId: string) => {
    const target = scenario.buses.find((b) => b.bus_id === busId);
    if (!target || target.bus_type === 'SLACK') return;
    onUpdateScenario((prev) => ({
      ...prev,
      buses: prev.buses.filter((b) => b.bus_id !== busId),
      branches: prev.branches.filter((br) => br.from_bus !== busId && br.to_bus !== busId),
    }));
  };

  const addBranch = () => {
    if (scenario.buses.length < 2) return;
    const existing = new Set(scenario.branches.map((br) => br.branch_id));
    let n = scenario.branches.length + 1;
    while (existing.has(`L${n}`)) n++;
    const f = scenario.buses[0].bus_id;
    const t = scenario.buses[scenario.buses.length - 1].bus_id;
    const newBr: BranchModel = {
      branch_id: `L${n}`,
      name: `新增支路 L${n}`,
      from_bus: f,
      to_bus: t,
      r_ohm: 0.3,
      x_ohm: 0.25,
      b_siemens: 0.5e-5,
      tap_ratio: 1.0,
      shift_deg: 0.0,
      rate_a_kva: 3000,
      in_service: true,
      is_pcc_feeder: false,
    };
    onUpdateScenario((prev) => ({ ...prev, branches: [...prev.branches, newBr] }));
    onSelectBranch(newBr.branch_id);
  };

  const deleteBranch = (branchId: string) => {
    onUpdateScenario((prev) => ({
      ...prev,
      branches: prev.branches.filter((br) => br.branch_id !== branchId),
    }));
  };

  const updateBus = (busId: string, patch: Partial<BusModel>) => {
    onUpdateScenario((prev) => ({
      ...prev,
      buses: prev.buses.map((b) => {
        if (b.bus_id === busId) return { ...b, ...patch };
        if (patch.bus_type === 'SLACK' && b.bus_type === 'SLACK') {
          return { ...b, bus_type: 'PQ', is_pcc: false };
        }
        return b;
      }),
    }));
  };

  const updateBranch = (branchId: string, patch: Partial<BranchModel>) => {
    onUpdateScenario((prev) => ({
      ...prev,
      branches: prev.branches.map((br) => {
        if (patch.is_pcc_feeder === true) {
          return br.branch_id === branchId
            ? { ...br, ...patch, is_pcc_feeder: true }
            : { ...br, is_pcc_feeder: false };
        }
        return br.branch_id === branchId ? { ...br, ...patch } : br;
      }),
    }));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 16px 0',
        }}
      >
        <div className="segmented">
          <button className={subTab === 'buses' ? 'active' : ''} onClick={() => setSubTab('buses')}>
            节点拓扑与潮流表 ({scenario.buses.length})
          </button>
          <button className={subTab === 'branches' ? 'active' : ''} onClick={() => setSubTab('branches')}>
            线路参数与潮流表 ({scenario.branches.length})
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          {subTab === 'buses' ? (
            <button className="btn btn-sm btn-primary" onClick={addBus}>
              <Plus size={13} /> 新增节点
            </button>
          ) : (
            <button className="btn btn-sm btn-primary" onClick={addBranch}>
              <Plus size={13} /> 新增支路
            </button>
          )}
        </div>
      </div>

      <div className="table-container">
        {subTab === 'buses' ? (
          <table className="data-table">
            <thead>
              <tr>
                <th>节点 ID</th>
                <th>名称</th>
                <th>类型</th>
                <th>基准 kV</th>
                <th>默认 P (kW)</th>
                <th>默认 Q (kVar)</th>
                <th>默认 V (pu)</th>
                <th>计算 P ({isPu ? 'pu' : 'kW'})</th>
                <th>计算 Q ({isPu ? 'pu' : 'kVar'})</th>
                <th>计算 |V| ({isPu ? 'pu' : 'kV'})</th>
                <th>计算 |I| ({isPu ? 'pu' : 'A'})</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {scenario.buses.map((b) => {
                const res = busResMap.get(b.bus_id);
                return (
                  <tr key={b.bus_id} onClick={() => onSelectBus(b.bus_id)} style={{ cursor: 'pointer' }}>
                    <td style={{ fontWeight: 700 }}>{b.bus_id}</td>
                    <td>
                      <input
                        className="wide-input"
                        value={b.name}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBus(b.bus_id, { name: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        value={b.bus_type}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBus(b.bus_id, { bus_type: e.target.value as BusType })}
                      >
                        <option value="PQ">PQ</option>
                        <option value="PV">PV</option>
                        <option value="SLACK">SLACK</option>
                      </select>
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.1}
                        value={b.base_kv}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBus(b.bus_id, { base_kv: Number(e.target.value) || 10 })}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step={10}
                        value={b.default_p_kw}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBus(b.bus_id, { default_p_kw: Number(e.target.value) || 0 })}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step={10}
                        value={b.default_q_kvar}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBus(b.bus_id, { default_q_kvar: Number(e.target.value) || 0 })}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.005}
                        value={b.default_v_pu}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBus(b.bus_id, { default_v_pu: Number(e.target.value) || 1.0 })}
                      />
                    </td>
                    <td style={{ color: (res?.p_kw ?? 0) >= 0 ? '#34d399' : '#38bdf8', fontWeight: 600 }}>
                      {res ? (isPu ? res.p_pu.toFixed(4) : res.p_kw.toFixed(2)) : '-'}
                    </td>
                    <td>{res ? (isPu ? res.q_pu.toFixed(4) : res.q_kvar.toFixed(2)) : '-'}</td>
                    <td style={{ color: res?.v_violation !== 'OK' ? '#fb7185' : '#f8fafc', fontWeight: 600 }}>
                      {res ? (isPu ? res.v_pu.toFixed(5) : res.v_kv.toFixed(4)) : '-'}
                    </td>
                    <td>{res ? (isPu ? res.i_pu.toFixed(4) : res.i_a.toFixed(2)) : '-'}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {res?.is_overridden && <span className="badge badge-override">覆盖</span>}
                        {res && res.q_limit_status !== 'OK' && (
                          <span className="badge badge-warn">{res.q_limit_status}</span>
                        )}
                        {res && res.v_violation !== 'OK' && (
                          <span className="badge badge-warn">{res.v_violation}</span>
                        )}
                        {res && !res.is_overridden && res.q_limit_status === 'OK' && res.v_violation === 'OK' && (
                          <span style={{ color: '#64748b' }}>默认</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <button
                        className="btn btn-sm btn-danger"
                        disabled={b.bus_type === 'SLACK'}
                        title={b.bus_type === 'SLACK' ? '平衡节点不可直接删除' : '删除节点'}
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteBus(b.bus_id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>支路 ID</th>
                <th>首端</th>
                <th>末端</th>
                <th>R (Ω)</th>
                <th>X (Ω)</th>
                <th>B (S)</th>
                <th>变比</th>
                <th>投运</th>
                <th>PCC馈线</th>
                <th>首端 P ({isPu ? 'pu' : 'kW'})</th>
                <th>电流 |I| ({isPu ? 'pu' : 'A'})</th>
                <th>网损 (kW)</th>
                <th>负载率</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {scenario.branches.map((br) => {
                const res = brResMap.get(br.branch_id);
                return (
                  <tr
                    key={br.branch_id}
                    onClick={() => onSelectBranch(br.branch_id)}
                    style={{ cursor: 'pointer', opacity: br.in_service ? 1 : 0.6 }}
                  >
                    <td style={{ fontWeight: 700 }}>{br.branch_id}</td>
                    <td>
                      <select
                        value={br.from_bus}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBranch(br.branch_id, { from_bus: e.target.value })}
                      >
                        {scenario.buses.map((b) => (
                          <option key={b.bus_id} value={b.bus_id}>
                            {b.bus_id}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        value={br.to_bus}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBranch(br.branch_id, { to_bus: e.target.value })}
                      >
                        {scenario.buses.map((b) => (
                          <option key={b.bus_id} value={b.bus_id}>
                            {b.bus_id}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.01}
                        value={br.r_ohm}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBranch(br.branch_id, { r_ohm: Number(e.target.value) || 0 })}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.01}
                        value={br.x_ohm}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBranch(br.branch_id, { x_ohm: Number(e.target.value) || 0 })}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step={1e-6}
                        value={br.b_siemens}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBranch(br.branch_id, { b_siemens: Number(e.target.value) || 0 })}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step={0.01}
                        value={br.tap_ratio}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => updateBranch(br.branch_id, { tap_ratio: Number(e.target.value) || 1.0 })}
                      />
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        style={{ width: 16 }}
                        checked={br.in_service}
                        onChange={(e) => updateBranch(br.branch_id, { in_service: e.target.checked })}
                      />
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        style={{ width: 16 }}
                        checked={br.is_pcc_feeder}
                        onChange={(e) => updateBranch(br.branch_id, { is_pcc_feeder: e.target.checked })}
                      />
                    </td>
                    <td>{res ? (isPu ? res.p_from_pu.toFixed(4) : res.p_from_kw.toFixed(2)) : '-'}</td>
                    <td>{res ? (isPu ? res.i_max_pu.toFixed(4) : res.i_max_a.toFixed(2)) : '-'}</td>
                    <td>{res ? res.p_loss_kw.toFixed(3) : '-'}</td>
                    <td style={{ color: (res?.loading_pct ?? 0) > 85 ? '#fb7185' : '#34d399', fontWeight: 600 }}>
                      {res ? `${res.loading_pct.toFixed(1)}%` : '-'}
                    </td>
                    <td>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteBranch(br.branch_id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
