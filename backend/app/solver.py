from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple
import numpy as np

from .models import (
    BranchModel,
    BranchStepResult,
    BusModel,
    BusStepResult,
    BusType,
    NetworkScenario,
    PowerFlowStepResult,
    ResidualMetrics,
    SimulationResponse,
    SolverSettings,
)
from .profiles import DEFAULT_24H_TIMESTAMPS, get_profile_multiplier

SQRT3 = math.sqrt(3.0)


def _check_connectivity(buses: List[BusModel], branches: List[BranchModel], slack_idx: int) -> List[str]:
    """Return list of unreachable bus_ids from the slack bus."""
    id_to_idx = {b.bus_id: i for i, b in enumerate(buses)}
    adj: List[List[int]] = [[] for _ in buses]
    for br in branches:
        if not br.in_service:
            continue
        if br.from_bus in id_to_idx and br.to_bus in id_to_idx:
            u = id_to_idx[br.from_bus]
            v = id_to_idx[br.to_bus]
            adj[u].append(v)
            adj[v].append(u)

    visited = [False] * len(buses)
    stack = [slack_idx]
    visited[slack_idx] = True
    while stack:
        curr = stack.pop()
        for nxt in adj[curr]:
            if not visited[nxt]:
                visited[nxt] = True
                stack.append(nxt)

    return [buses[i].bus_id for i, vis in enumerate(visited) if not vis]


def _build_ybus_and_branch_matrices(
    buses: List[BusModel],
    branches: List[BranchModel],
    base_mva: float,
) -> Tuple[np.ndarray, List[Tuple[int, int, complex, complex, complex, complex, BranchModel]]]:
    """
    Build exact bus admittance matrix Ybus (in p.u.) and per-branch two-port admittances
    (Yff, Yft, Ytf, Ytt) for pi-equivalent lines and off-nominal transformers.
    """
    n = len(buses)
    id_to_idx = {b.bus_id: i for i, b in enumerate(buses)}
    ybus = np.zeros((n, n), dtype=np.complex128)
    branch_admittances: List[Tuple[int, int, complex, complex, complex, complex, BranchModel]] = []
    s_base_kva = base_mva * 1000.0

    # Add bus shunts: Y_sh = (G_sh + j B_sh) / S_base
    for i, bus in enumerate(buses):
        if bus.g_shunt_kw != 0.0 or bus.b_shunt_kvar != 0.0:
            ybus[i, i] += complex(bus.g_shunt_kw / s_base_kva, bus.b_shunt_kvar / s_base_kva)

    for br in branches:
        if not br.in_service:
            continue
        if br.from_bus not in id_to_idx or br.to_bus not in id_to_idx:
            raise ValueError(f"支路 {br.branch_id} 引用了不存在的节点 ({br.from_bus} -> {br.to_bus})")
        f = id_to_idx[br.from_bus]
        t = id_to_idx[br.to_bus]
        v_base_kv = buses[f].base_kv
        z_base = (v_base_kv ** 2) / base_mva

        r_pu = br.r_ohm / z_base
        x_pu = br.x_ohm / z_base
        b_pu = br.b_siemens * z_base

        z_pu = complex(r_pu, x_pu)
        if abs(z_pu) < 1e-12:
            # Guard against zero-impedance tie jumper
            z_pu = complex(1e-7, 1e-7)
        y_s = 1.0 / z_pu
        y_sh = complex(0.0, 0.5 * b_pu)

        tap = br.tap_ratio if br.tap_ratio and br.tap_ratio > 0 else 1.0
        shift_rad = math.radians(br.shift_deg)
        a = tap * complex(math.cos(shift_rad), math.sin(shift_rad))

        yff = (y_s + y_sh) / (abs(a) ** 2)
        yft = -y_s / np.conj(a)
        ytf = -y_s / a
        ytt = y_s + y_sh

        ybus[f, f] += yff
        ybus[f, t] += yft
        ybus[t, f] += ytf
        ybus[t, t] += ytt

        branch_admittances.append((f, t, yff, yft, ytf, ytt, br))

    return ybus, branch_admittances


def _newton_raphson_core(
    ybus: np.ndarray,
    bus_types: List[BusType],
    p_spec: np.ndarray,
    q_spec: np.ndarray,
    v_mag_init: np.ndarray,
    v_ang_init: np.ndarray,
    tol: float,
    max_iter: int,
) -> Tuple[np.ndarray, np.ndarray, bool, int, float]:
    """
    Exact full polar AC Newton-Raphson solver.
    Returns (V_mag, V_ang_rad, converged, iterations, max_mismatch_pu).
    """
    n = len(bus_types)
    pv_idx = [i for i, bt in enumerate(bus_types) if bt == "PV"]
    pq_idx = [i for i, bt in enumerate(bus_types) if bt == "PQ"]
    pvpq_idx = pv_idx + pq_idx

    v_mag = v_mag_init.copy()
    v_ang = v_ang_init.copy()

    # If all buses are slack (edge case: 1-bus grid)
    if len(pvpq_idx) == 0:
        return v_mag, v_ang, True, 0, 0.0

    ybus_conj = np.conj(ybus)
    max_mis = float("inf")

    for it in range(max_iter):
        v_cplx = v_mag * np.exp(1j * v_ang)
        i_cplx = ybus @ v_cplx
        s_calc = v_cplx * np.conj(i_cplx)

        dp = p_spec - s_calc.real
        dq = q_spec - s_calc.imag

        mis_p = dp[pvpq_idx]
        mis_q = dq[pq_idx]
        mismatch = np.concatenate([mis_p, mis_q])
        max_mis = float(np.max(np.abs(mismatch))) if mismatch.size > 0 else 0.0

        if max_mis < tol:
            return v_mag, v_ang, True, it, max_mis

        # Exact complex partial derivatives dS/dTheta and dS/d|V|
        # dS/dTheta = j * diag(V) * (diag(I*) - Y* * diag(V*))
        # dS/d|V|   = diag(e^{j*theta}) * diag(I*) + diag(V) * Y* * diag(e^{-j*theta})
        v_norm = np.exp(1j * v_ang)
        i_conj = np.conj(i_cplx)
        v_conj = np.conj(v_cplx)

        ds_dtheta = 1j * (np.diag(v_cplx * i_conj) - (v_cplx[:, None] * ybus_conj * v_conj[None, :]))
        ds_dvmag = np.diag(v_norm * i_conj) + (v_cplx[:, None] * ybus_conj * np.conj(v_norm)[None, :])

        j11 = ds_dtheta.real[np.ix_(pvpq_idx, pvpq_idx)]
        j12 = ds_dvmag.real[np.ix_(pvpq_idx, pq_idx)]
        j21 = ds_dtheta.imag[np.ix_(pq_idx, pvpq_idx)]
        j22 = ds_dvmag.imag[np.ix_(pq_idx, pq_idx)]

        jac = np.block([[j11, j12], [j21, j22]])

        try:
            dx = np.linalg.solve(jac, mismatch)
        except np.linalg.LinAlgError:
            return v_mag, v_ang, False, it + 1, max_mis

        n_pvpq = len(pvpq_idx)
        d_theta = dx[:n_pvpq]
        d_vmag = dx[n_pvpq:]

        # Mild damping if step is unusually large (protects heavily loaded radial feeders)
        step_scale = 1.0
        if d_vmag.size > 0:
            max_dv = float(np.max(np.abs(d_vmag)))
            if max_dv > 0.25:
                step_scale = min(step_scale, 0.25 / max_dv)
        if d_theta.size > 0:
            max_dt = float(np.max(np.abs(d_theta)))
            if max_dt > 0.5:
                step_scale = min(step_scale, 0.5 / max_dt)

        v_ang[pvpq_idx] += step_scale * d_theta
        if len(pq_idx) > 0:
            v_mag[pq_idx] += step_scale * d_vmag
            v_mag[pq_idx] = np.clip(v_mag[pq_idx], 0.2, 2.0)

    # Final mismatch evaluation
    v_cplx = v_mag * np.exp(1j * v_ang)
    s_calc = v_cplx * np.conj(ybus @ v_cplx)
    mis_p = (p_spec - s_calc.real)[pvpq_idx]
    mis_q = (q_spec - s_calc.imag)[pq_idx]
    mismatch = np.concatenate([mis_p, mis_q])
    max_mis = float(np.max(np.abs(mismatch))) if mismatch.size > 0 else 0.0
    return v_mag, v_ang, max_mis < tol, max_iter, max_mis


def solve_single_step(
    buses: List[BusModel],
    branches: List[BranchModel],
    base_mva: float,
    settings: SolverSettings,
    p_kw_inputs: List[float],
    q_kvar_inputs: List[float],
    v_pu_inputs: List[float],
    overridden_flags: List[bool],
    measured_p_kw: List[Optional[float]],
    measured_q_kvar: List[Optional[float]],
    measured_v_kv: List[Optional[float]],
    measured_i_a: List[Optional[float]],
    step_index: int,
    timestamp: str,
    ybus_cache: Optional[Tuple[np.ndarray, list]] = None,
    warm_v_mag: Optional[np.ndarray] = None,
    warm_v_ang: Optional[np.ndarray] = None,
) -> Tuple[PowerFlowStepResult, Optional[np.ndarray], Optional[np.ndarray]]:
    n = len(buses)
    if n == 0:
        raise ValueError("拓扑中至少需要一个节点")

    slack_indices = [i for i, b in enumerate(buses) if b.bus_type == "SLACK"]
    if len(slack_indices) != 1:
        raise ValueError(f"系统必须有且仅有一个平衡节点 (SLACK)，当前数量为 {len(slack_indices)}")
    slack_idx = slack_indices[0]

    unreachable = _check_connectivity(buses, branches, slack_idx)
    if unreachable:
        raise ValueError(f"以下节点与平衡节点 {buses[slack_idx].bus_id} 不连通，请检查拓扑连接: {', '.join(unreachable)}")

    if ybus_cache is None:
        ybus, branch_admittances = _build_ybus_and_branch_matrices(buses, branches, base_mva)
    else:
        ybus, branch_admittances = ybus_cache

    s_base_kva = base_mva * 1000.0
    p_spec = np.array([p / s_base_kva for p in p_kw_inputs], dtype=np.float64)
    q_spec = np.array([q / s_base_kva for q in q_kvar_inputs], dtype=np.float64)
    q_min_pu = np.array([b.q_min_kvar / s_base_kva for b in buses], dtype=np.float64)
    q_max_pu = np.array([b.q_max_kvar / s_base_kva for b in buses], dtype=np.float64)

    eff_types: List[BusType] = [b.bus_type for b in buses]
    q_limit_status: List[str] = ["OK"] * n

    if warm_v_mag is not None and len(warm_v_mag) == n:
        v_mag = warm_v_mag.copy()
        v_ang = warm_v_ang.copy() if warm_v_ang is not None else np.zeros(n, dtype=np.float64)
    else:
        v_mag = np.ones(n, dtype=np.float64)
        v_ang = np.zeros(n, dtype=np.float64)

    # Enforce specified voltages for SLACK and PV buses
    for i, b in enumerate(buses):
        if b.bus_type in ("SLACK", "PV"):
            v_mag[i] = v_pu_inputs[i]
        if b.bus_type == "SLACK":
            v_ang[i] = 0.0

    total_iters = 0
    converged = False
    max_mis = float("inf")
    q_limited_buses: List[str] = []

    max_q_loops = n + 1 if settings.enforce_q_limits else 1
    for _ in range(max_q_loops):
        v_mag, v_ang, converged, iters, max_mis = _newton_raphson_core(
            ybus=ybus,
            bus_types=eff_types,
            p_spec=p_spec,
            q_spec=q_spec,
            v_mag_init=v_mag,
            v_ang_init=v_ang,
            tol=settings.tolerance,
            max_iter=settings.max_iterations,
        )
        total_iters += iters
        if not converged or not settings.enforce_q_limits:
            break

        # Check PV reactive power limits
        v_cplx = v_mag * np.exp(1j * v_ang)
        s_calc = v_cplx * np.conj(ybus @ v_cplx)
        q_calc = s_calc.imag

        violated_idx = None
        worst_violation = 0.0
        violated_bound = "OK"
        for i in range(n):
            if eff_types[i] != "PV":
                continue
            if q_calc[i] > q_max_pu[i] + 1e-7:
                viol = q_calc[i] - q_max_pu[i]
                if viol > worst_violation:
                    worst_violation = viol
                    violated_idx = i
                    violated_bound = "Q_MAX"
            elif q_calc[i] < q_min_pu[i] - 1e-7:
                viol = q_min_pu[i] - q_calc[i]
                if viol > worst_violation:
                    worst_violation = viol
                    violated_idx = i
                    violated_bound = "Q_MIN"

        if violated_idx is None:
            break

        # Convert most-violated PV bus to PQ clamped at its reactive limit
        eff_types[violated_idx] = "PQ"
        q_limit_status[violated_idx] = violated_bound
        q_spec[violated_idx] = q_max_pu[violated_idx] if violated_bound == "Q_MAX" else q_min_pu[violated_idx]
        q_limited_buses.append(buses[violated_idx].bus_id)

    # Compute final electrical quantities
    v_cplx = v_mag * np.exp(1j * v_ang)
    i_inj_cplx = ybus @ v_cplx
    s_inj_cplx = v_cplx * np.conj(i_inj_cplx)

    bus_results: List[BusStepResult] = []
    total_gen_p = 0.0
    total_gen_q = 0.0
    total_load_p = 0.0
    total_load_q = 0.0

    for i, b in enumerate(buses):
        p_pu = float(s_inj_cplx[i].real)
        q_pu = float(s_inj_cplx[i].imag)
        vp = float(v_mag[i])
        ip = float(abs(i_inj_cplx[i]))
        ang_deg = float(math.degrees(v_ang[i]))

        p_kw = p_pu * s_base_kva
        q_kvar = q_pu * s_base_kva
        v_kv = vp * b.base_kv
        i_base_a = s_base_kva / (SQRT3 * b.base_kv)
        i_a = ip * i_base_a

        if p_kw >= 0:
            total_gen_p += p_kw
        else:
            total_load_p += -p_kw
        if q_kvar >= 0:
            total_gen_q += q_kvar
        else:
            total_load_q += -q_kvar

        v_lo = b.v_min_pu if b.v_min_pu else settings.v_min_pu
        v_hi = b.v_max_pu if b.v_max_pu else settings.v_max_pu
        v_viol = "UNDER" if vp < v_lo - 1e-6 else ("OVER" if vp > v_hi + 1e-6 else "OK")

        mp = measured_p_kw[i]
        mq = measured_q_kvar[i]
        mv = measured_v_kv[i]
        mi = measured_i_a[i]

        bus_results.append(
            BusStepResult(
                bus_id=b.bus_id,
                name=b.name,
                configured_type=b.bus_type,
                effective_type=eff_types[i],
                q_limit_status=q_limit_status[i],  # type: ignore[arg-type]
                is_overridden=overridden_flags[i],
                p_kw=round(p_kw, 6),
                q_kvar=round(q_kvar, 6),
                v_kv=round(v_kv, 6),
                i_a=round(i_a, 6),
                p_pu=round(p_pu, 8),
                q_pu=round(q_pu, 8),
                v_pu=round(vp, 8),
                i_pu=round(ip, 8),
                v_angle_deg=round(ang_deg, 6),
                v_violation=v_viol,  # type: ignore[arg-type]
                measured_p_kw=round(mp, 6) if mp is not None else None,
                measured_q_kvar=round(mq, 6) if mq is not None else None,
                measured_v_kv=round(mv, 6) if mv is not None else None,
                measured_i_a=round(mi, 6) if mi is not None else None,
                err_p_kw=round(p_kw - mp, 6) if mp is not None else None,
                err_q_kvar=round(q_kvar - mq, 6) if mq is not None else None,
                err_v_kv=round(v_kv - mv, 6) if mv is not None else None,
                err_i_a=round(i_a - mi, 6) if mi is not None else None,
            )
        )

    # Branch flows
    branch_results: List[BranchStepResult] = []
    active_map = {br.branch_id: (f, t, yff, yft, ytf, ytt) for f, t, yff, yft, ytf, ytt, br in branch_admittances}
    total_loss_p = 0.0
    total_loss_q = 0.0
    pcc_feeder_p = 0.0
    pcc_feeder_q = 0.0
    pcc_feeder_i = 0.0

    for br in branches:
        if not br.in_service or br.branch_id not in active_map:
            branch_results.append(
                BranchStepResult(
                    branch_id=br.branch_id,
                    name=br.name,
                    from_bus=br.from_bus,
                    to_bus=br.to_bus,
                    in_service=False,
                    is_pcc_feeder=br.is_pcc_feeder,
                    p_from_kw=0.0, q_from_kvar=0.0,
                    p_to_kw=0.0, q_to_kvar=0.0,
                    p_loss_kw=0.0, q_loss_kvar=0.0,
                    i_from_a=0.0, i_to_a=0.0, i_max_a=0.0, i_max_pu=0.0,
                    loading_pct=0.0,
                    p_from_pu=0.0, q_from_pu=0.0, p_to_pu=0.0, q_to_pu=0.0,
                )
            )
            continue

        f, t, yff, yft, ytf, ytt = active_map[br.branch_id]
        vf = v_cplx[f]
        vt = v_cplx[t]
        i_ft = yff * vf + yft * vt
        i_tf = ytf * vf + ytt * vt
        s_ft = vf * np.conj(i_ft)
        s_tf = vt * np.conj(i_tf)

        p_f_kw = float(s_ft.real) * s_base_kva
        q_f_kvar = float(s_ft.imag) * s_base_kva
        p_t_kw = float(s_tf.real) * s_base_kva
        q_t_kvar = float(s_tf.imag) * s_base_kva
        p_loss = p_f_kw + p_t_kw
        q_loss = q_f_kvar + q_t_kvar
        total_loss_p += p_loss
        total_loss_q += q_loss

        i_base_f = s_base_kva / (SQRT3 * buses[f].base_kv)
        i_base_t = s_base_kva / (SQRT3 * buses[t].base_kv)
        i_f_pu = float(abs(i_ft))
        i_t_pu = float(abs(i_tf))
        i_f_a = i_f_pu * i_base_f
        i_t_a = i_t_pu * i_base_t
        i_max_a = max(i_f_a, i_t_a)
        i_max_pu = max(i_f_pu, i_t_pu)

        s_max_kva = max(abs(s_ft), abs(s_tf)) * s_base_kva
        loading_pct = (s_max_kva / br.rate_a_kva * 100.0) if br.rate_a_kva > 0 else 0.0

        if br.is_pcc_feeder:
            pcc_feeder_p = p_f_kw
            pcc_feeder_q = q_f_kvar
            pcc_feeder_i = i_f_a

        branch_results.append(
            BranchStepResult(
                branch_id=br.branch_id,
                name=br.name,
                from_bus=br.from_bus,
                to_bus=br.to_bus,
                in_service=True,
                is_pcc_feeder=br.is_pcc_feeder,
                p_from_kw=round(p_f_kw, 6),
                q_from_kvar=round(q_f_kvar, 6),
                p_to_kw=round(p_t_kw, 6),
                q_to_kvar=round(q_t_kvar, 6),
                p_loss_kw=round(p_loss, 6),
                q_loss_kvar=round(q_loss, 6),
                i_from_a=round(i_f_a, 6),
                i_to_a=round(i_t_a, 6),
                i_max_a=round(i_max_a, 6),
                i_max_pu=round(i_max_pu, 8),
                loading_pct=round(loading_pct, 4),
                p_from_pu=round(float(s_ft.real), 8),
                q_from_pu=round(float(s_ft.imag), 8),
                p_to_pu=round(float(s_tf.real), 8),
                q_to_pu=round(float(s_tf.imag), 8),
            )
        )

    pcc_bus_res = bus_results[slack_idx]
    if not any(br.is_pcc_feeder and br.in_service for br in branches):
        pcc_feeder_p = pcc_bus_res.p_kw
        pcc_feeder_q = pcc_bus_res.q_kvar
        pcc_feeder_i = pcc_bus_res.i_a

    min_bus = min(bus_results, key=lambda x: x.v_pu)
    max_bus = max(bus_results, key=lambda x: x.v_pu)

    msg = "收敛成功" if converged else f"未收敛（最大失配 {max_mis:.2e} p.u.）"
    if converged and q_limited_buses:
        msg = f"收敛成功（PV无功越限转PQ: {', '.join(q_limited_buses)}）"

    step_res = PowerFlowStepResult(
        step_index=step_index,
        timestamp=timestamp,
        converged=converged,
        iterations=total_iters,
        max_mismatch_pu=float(max_mis),
        message=msg,
        total_gen_p_kw=round(total_gen_p, 6),
        total_gen_q_kvar=round(total_gen_q, 6),
        total_load_p_kw=round(total_load_p, 6),
        total_load_q_kvar=round(total_load_q, 6),
        total_loss_p_kw=round(total_loss_p, 6),
        total_loss_q_kvar=round(total_loss_q, 6),
        pcc_p_kw=pcc_bus_res.p_kw,
        pcc_q_kvar=pcc_bus_res.q_kvar,
        pcc_v_kv=pcc_bus_res.v_kv,
        pcc_v_pu=pcc_bus_res.v_pu,
        pcc_i_a=pcc_bus_res.i_a,
        pcc_feeder_p_kw=round(pcc_feeder_p, 6),
        pcc_feeder_q_kvar=round(pcc_feeder_q, 6),
        pcc_feeder_i_a=round(pcc_feeder_i, 6),
        min_v_pu=min_bus.v_pu,
        max_v_pu=max_bus.v_pu,
        min_v_bus=min_bus.bus_id,
        max_v_bus=max_bus.bus_id,
        q_limited_buses=q_limited_buses,
        buses=bus_results,
        branches=branch_results,
    )
    return step_res, (v_mag if converged else None), (v_ang if converged else None)


def _get_optional_at(arr: Optional[List[Optional[float]]], idx: int) -> Optional[float]:
    if arr is None or idx >= len(arr):
        return None
    val = arr[idx]
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return None
    return float(val)


def run_simulation(scenario: NetworkScenario) -> SimulationResponse:
    """
    Run single-point or time-series exact AC power flow simulation.
    Automatically detects mode:
      - If time_series.enabled or time_series.bus_overrides is non-empty -> time_series
      - Otherwise -> single_point
    """
    buses = scenario.buses
    branches = scenario.branches
    ts = scenario.time_series

    has_ts_overrides = any(
        (ov.p_kw is not None or ov.q_kvar is not None or ov.v_pu is not None or ov.measured_v_kv is not None)
        for ov in ts.bus_overrides.values()
    )
    is_time_series = ts.enabled or has_ts_overrides

    if is_time_series:
        timestamps = ts.timestamps if len(ts.timestamps) > 0 else list(DEFAULT_24H_TIMESTAMPS)
        mode = "time_series"
    else:
        timestamps = ["稳态单点"]
        mode = "single_point"

    # Build Ybus once for all time steps
    ybus_cache = _build_ybus_and_branch_matrices(buses, branches, scenario.base_mva)

    steps: List[PowerFlowStepResult] = []
    warm_v_mag: Optional[np.ndarray] = None
    warm_v_ang: Optional[np.ndarray] = None

    v_errs: List[float] = []
    i_errs: List[float] = []
    p_errs: List[float] = []
    q_errs: List[float] = []

    total_steps = len(timestamps)
    for t_idx, label in enumerate(timestamps):
        p_in: List[float] = []
        q_in: List[float] = []
        v_in: List[float] = []
        ov_flags: List[bool] = []
        m_p: List[Optional[float]] = []
        m_q: List[Optional[float]] = []
        m_v: List[Optional[float]] = []
        m_i: List[Optional[float]] = []

        for bus in buses:
            s_ov = bus.single_override
            base_p = s_ov.p_kw if (s_ov and s_ov.p_kw is not None) else bus.default_p_kw
            base_q = s_ov.q_kvar if (s_ov and s_ov.q_kvar is not None) else bus.default_q_kvar
            base_v = s_ov.v_pu if (s_ov and s_ov.v_pu is not None) else bus.default_v_pu

            if not is_time_series:
                p_val = base_p
                q_val = base_q
                v_val = base_v
                is_ov = bool(
                    s_ov and (s_ov.p_kw is not None or s_ov.q_kvar is not None or s_ov.v_pu is not None)
                )
                mp = s_ov.measured_p_kw if s_ov else None
                mq = s_ov.measured_q_kvar if s_ov else None
                mv = s_ov.measured_v_kv if s_ov else None
                mi = s_ov.measured_i_a if s_ov else None
            else:
                ts_ov = ts.bus_overrides.get(bus.bus_id)
                ov_p = _get_optional_at(ts_ov.p_kw, t_idx) if ts_ov else None
                ov_q = _get_optional_at(ts_ov.q_kvar, t_idx) if ts_ov else None
                ov_v = _get_optional_at(ts_ov.v_pu, t_idx) if ts_ov else None

                mult = (
                    get_profile_multiplier(bus.profile_category, label, t_idx, total_steps)
                    if ts.fallback_mode == "typical_daily"
                    else 1.0
                )

                p_val = ov_p if ov_p is not None else (base_p * mult)
                q_val = ov_q if ov_q is not None else (base_q * mult if bus.profile_category in ("load", "commercial") else base_q)
                v_val = ov_v if ov_v is not None else base_v
                is_ov = (ov_p is not None) or (ov_q is not None) or (ov_v is not None)

                mp = _get_optional_at(ts_ov.measured_p_kw, t_idx) if ts_ov else None
                mq = _get_optional_at(ts_ov.measured_q_kvar, t_idx) if ts_ov else None
                mv = _get_optional_at(ts_ov.measured_v_kv, t_idx) if ts_ov else None
                mi = _get_optional_at(ts_ov.measured_i_a, t_idx) if ts_ov else None

            p_in.append(p_val)
            q_in.append(q_val)
            v_in.append(v_val)
            ov_flags.append(is_ov)
            m_p.append(mp)
            m_q.append(mq)
            m_v.append(mv)
            m_i.append(mi)

        step_res, warm_v_mag, warm_v_ang = solve_single_step(
            buses=buses,
            branches=branches,
            base_mva=scenario.base_mva,
            settings=scenario.solver_settings,
            p_kw_inputs=p_in,
            q_kvar_inputs=q_in,
            v_pu_inputs=v_in,
            overridden_flags=ov_flags,
            measured_p_kw=m_p,
            measured_q_kvar=m_q,
            measured_v_kv=m_v,
            measured_i_a=m_i,
            step_index=t_idx,
            timestamp=label,
            ybus_cache=ybus_cache,
            warm_v_mag=warm_v_mag,
            warm_v_ang=warm_v_ang,
        )
        steps.append(step_res)

        for br in step_res.buses:
            if br.err_v_kv is not None:
                v_errs.append(br.err_v_kv)
            if br.err_i_a is not None:
                i_errs.append(br.err_i_a)
            if br.err_p_kw is not None:
                p_errs.append(br.err_p_kw)
            if br.err_q_kvar is not None:
                q_errs.append(br.err_q_kvar)

    has_meas = bool(v_errs or i_errs or p_errs or q_errs)
    residuals = ResidualMetrics(
        has_measurements=has_meas,
        v_mae_kv=round(float(np.mean(np.abs(v_errs))), 6) if v_errs else None,
        v_rmse_kv=round(float(np.sqrt(np.mean(np.square(v_errs)))), 6) if v_errs else None,
        v_max_err_kv=round(float(np.max(np.abs(v_errs))), 6) if v_errs else None,
        i_mae_a=round(float(np.mean(np.abs(i_errs))), 6) if i_errs else None,
        i_rmse_a=round(float(np.sqrt(np.mean(np.square(i_errs)))), 6) if i_errs else None,
        i_max_err_a=round(float(np.max(np.abs(i_errs))), 6) if i_errs else None,
        p_mae_kw=round(float(np.mean(np.abs(p_errs))), 6) if p_errs else None,
        q_mae_kvar=round(float(np.mean(np.abs(q_errs))), 6) if q_errs else None,
        sample_count=max(len(v_errs), len(i_errs), len(p_errs), len(q_errs)),
    )

    return SimulationResponse(
        mode=mode,  # type: ignore[arg-type]
        base_mva=scenario.base_mva,
        timestamps=timestamps,
        all_converged=all(s.converged for s in steps),
        steps=steps,
        residuals=residuals,
    )
