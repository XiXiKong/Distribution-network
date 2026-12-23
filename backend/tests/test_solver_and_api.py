from __future__ import annotations

import io
import json
import math
import zipfile
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.io_service import (
    export_simulation,
    generate_measurements_template_csv,
    generate_template_xlsx,
    import_measurements_file,
    import_topology_file,
)
from app.main import app
from app.models import BusTimeSeriesOverride, ExportOptions, SinglePointOverride
from app.sample_data import create_sample_scenario
from app.solver import SQRT3, run_simulation


def test_sample_single_point_exact_power_balance():
    scenario = create_sample_scenario()
    sim = run_simulation(scenario)
    assert sim.mode == "single_point"
    assert sim.all_converged
    assert len(sim.steps) == 1
    step = sim.steps[0]
    assert step.converged
    assert step.max_mismatch_pu < 1e-9

    # Exact power conservation: sum(P_inj) == sum(branch P_loss) (within shunt=0)
    sum_p_inj = sum(b.p_kw for b in step.buses)
    sum_q_inj = sum(b.q_kvar for b in step.buses)
    assert abs(sum_p_inj - step.total_loss_p_kw) < 1e-3
    assert abs(sum_q_inj - step.total_loss_q_kvar) < 1e-3

    # Exact 3-phase current magnitude consistency: |I| = sqrt(P^2 + Q^2) / (sqrt(3) * V_LL)
    for b in step.buses:
        expected_i = math.hypot(b.p_kw, b.q_kvar) / (SQRT3 * b.v_kv)
        assert abs(b.i_a - expected_i) < 1e-4


def test_meshed_topology_convergence():
    scenario = create_sample_scenario()
    # Close the tie switch L_TIE (B4 <-> B10) to create a looped network
    for br in scenario.branches:
        if br.branch_id == "L_TIE":
            br.in_service = True
    sim = run_simulation(scenario)
    assert sim.all_converged
    step = sim.steps[0]
    assert step.max_mismatch_pu < 1e-9
    tie_res = next(br for br in step.branches if br.branch_id == "L_TIE")
    assert tie_res.in_service
    assert tie_res.i_max_a > 0.0


def test_pv_reactive_power_limit_switching():
    scenario = create_sample_scenario()
    # Force PV bus B3 to a high voltage setpoint with tight Qmax so it hits Q_MAX
    for b in scenario.buses:
        if b.bus_id == "B3":
            b.default_v_pu = 1.05
            b.q_max_kvar = 50.0
            b.q_min_kvar = -50.0

    scenario.solver_settings.enforce_q_limits = True
    sim_limited = run_simulation(scenario)
    assert sim_limited.all_converged
    b3_res = next(b for b in sim_limited.steps[0].buses if b.bus_id == "B3")
    assert b3_res.effective_type == "PQ"
    assert b3_res.q_limit_status == "Q_MAX"
    assert abs(b3_res.q_kvar - 50.0) < 1e-3

    # Disable Q-limit enforcement -> stays PV at V = 1.05
    scenario.solver_settings.enforce_q_limits = False
    sim_unlimited = run_simulation(scenario)
    b3_unlim = next(b for b in sim_unlimited.steps[0].buses if b.bus_id == "B3")
    assert b3_unlim.effective_type == "PV"
    assert abs(b3_unlim.v_pu - 1.05) < 1e-6


def test_override_and_time_series_fallback_modes():
    scenario = create_sample_scenario()
    # Override only B2 for 3 timestamps
    scenario.time_series.enabled = True
    scenario.time_series.timestamps = ["08:00", "12:00", "20:00"]
    scenario.time_series.fallback_mode = "constant"
    scenario.time_series.bus_overrides = {
        "B2": BusTimeSeriesOverride(p_kw=[-200.0, -500.0, -300.0], q_kvar=[-80.0, -200.0, -120.0])
    }
    sim_const = run_simulation(scenario)
    assert sim_const.mode == "time_series"
    assert len(sim_const.steps) == 3
    assert sim_const.all_converged
    # B2 reflects override
    b2_p = [next(b.p_kw for b in st.buses if b.bus_id == "B2") for st in sim_const.steps]
    assert all(abs(a - b) < 1e-4 for a, b in zip(b2_p, [-200.0, -500.0, -300.0]))
    # Unoverridden B5 stays constant at -290 kW
    b5_p = [next(b.p_kw for b in st.buses if b.bus_id == "B5") for st in sim_const.steps]
    assert all(abs(a - b) < 1e-4 for a, b in zip(b5_p, [-290.0, -290.0, -290.0]))

    # Switch fallback to typical_daily -> B5 varies with time, B2 still strictly uses override
    scenario.time_series.fallback_mode = "typical_daily"
    sim_daily = run_simulation(scenario)
    b2_p2 = [next(b.p_kw for b in st.buses if b.bus_id == "B2") for st in sim_daily.steps]
    b5_p2 = [next(b.p_kw for b in st.buses if b.bus_id == "B5") for st in sim_daily.steps]
    assert all(abs(a - b) < 1e-4 for a, b in zip(b2_p2, [-200.0, -500.0, -300.0]))
    assert len(set(round(v, 2) for v in b5_p2)) == 3


def test_import_export_roundtrip_and_residuals():
    scenario = create_sample_scenario()
    # Generate exact 24h non-phasor measurements CSV and re-import it
    csv_bytes = generate_measurements_template_csv(scenario, time_series=True, unit_system="physical")
    updated, summary = import_measurements_file(scenario, "meas.csv", csv_bytes, unit_system="physical")
    assert summary["mode"] == "time_series"
    assert summary["timesteps"] == 24
    sim = run_simulation(updated)
    assert sim.all_converged
    assert sim.residuals.has_measurements
    # Exact power flow measurements should have ~0 residual error!
    assert sim.residuals.v_mae_kv is not None and sim.residuals.v_mae_kv < 1e-4
    assert sim.residuals.i_mae_a is not None and sim.residuals.i_mae_a < 1e-3

    # Test Excel template import
    xlsx_template = generate_template_xlsx(create_sample_scenario())
    imported_sc = import_topology_file("microgrid_template.xlsx", xlsx_template)
    assert len(imported_sc.buses) == 11
    assert len(imported_sc.branches) == 11

    # Test Export in xlsx, csv_zip, json
    for fmt in ("xlsx", "csv_zip", "json"):
        opts = ExportOptions(
            format=fmt,  # type: ignore[arg-type]
            unit_system="physical",
            layout="both",
            include_branch_flows=True,
            include_voltage_angle=False,
            add_gaussian_noise=False,
        )
        data, _, fname = export_simulation(updated, sim, opts)
        assert len(data) > 100
        if fmt == "xlsx":
            wb = load_workbook(io.BytesIO(data))
            assert "node_measurements" in wb.sheetnames
            assert "buses_topology" in wb.sheetnames
            assert "branches_params" in wb.sheetnames
            assert "wide_V_mag_kv" in wb.sheetnames
            # Ensure V_angle_deg is absent when include_voltage_angle=False
            headers = [c.value for c in wb["node_measurements"][1]]
            assert "V_angle_deg" not in headers
            assert "V_mag_kv" in headers
            assert "I_inj_a" in headers
        elif fmt == "csv_zip":
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                names = zf.namelist()
                assert "node_measurements.csv" in names
                assert "buses_topology.csv" in names
                assert "branches_params.csv" in names
        elif fmt == "json":
            parsed = json.loads(data.decode("utf-8"))
            assert parsed["metadata"]["simulation_mode"] == "time_series"
            assert len(parsed["node_measurements"]) == 24 * 11


def test_fastapi_endpoints():
    client = TestClient(app)
    r = client.get("/api/health")
    assert r.status_code == 200
    sc = client.get("/api/scenario/sample").json()
    sim_resp = client.post("/api/simulate", json=sc)
    assert sim_resp.status_code == 200
    body = sim_resp.json()
    assert body["all_converged"] is True
    assert body["mode"] == "single_point"
