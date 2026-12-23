from __future__ import annotations

import csv
import io
import json
import math
import zipfile
from collections import defaultdict, deque
from typing import Any, Dict, List, Optional, Tuple
import numpy as np
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill

from .models import (
    BranchModel,
    BusModel,
    BusTimeSeriesOverride,
    ExportOptions,
    NetworkScenario,
    SimulationResponse,
    SinglePointOverride,
    SolverSettings,
    TimeSeriesConfig,
    UnitSystem,
)
from .solver import SQRT3, run_simulation


def _norm_col(name: Any) -> str:
    if name is None:
        return ""
    return str(name).strip().lower().replace(" ", "_").replace("-", "_").replace("(", "").replace(")", "").replace("（", "").replace("）", "")


def _to_float(val: Any, default: Optional[float] = None) -> Optional[float]:
    if val is None or val == "":
        return default
    try:
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            return default
        return f
    except (TypeError, ValueError):
        return default


def _to_bool(val: Any, default: bool = False) -> bool:
    if val is None or val == "":
        return default
    if isinstance(val, bool):
        return val
    s = str(val).strip().lower()
    if s in ("1", "true", "yes", "y", "是", "on"):
        return True
    if s in ("0", "false", "no", "n", "否", "off"):
        return False
    return default


def auto_layout_buses(buses: List[BusModel], branches: List[BranchModel]) -> List[BusModel]:
    """Assign clean left-to-right BFS coordinates if all buses have zero coordinates."""
    if not buses:
        return buses
    if any(abs(b.x) > 1e-3 or abs(b.y) > 1e-3 for b in buses):
        return buses

    id_to_idx = {b.bus_id: i for i, b in enumerate(buses)}
    adj: Dict[str, List[str]] = defaultdict(list)
    for br in branches:
        if br.from_bus in id_to_idx and br.to_bus in id_to_idx:
            adj[br.from_bus].append(br.to_bus)
            adj[br.to_bus].append(br.from_bus)

    root = next((b.bus_id for b in buses if b.bus_type == "SLACK"), buses[0].bus_id)
    levels: Dict[str, int] = {root: 0}
    queue = deque([root])
    while queue:
        u = queue.popleft()
        for v in adj[u]:
            if v not in levels:
                levels[v] = levels[u] + 1
                queue.append(v)

    max_lvl = max(levels.values()) if levels else 0
    for b in buses:
        if b.bus_id not in levels:
            max_lvl += 1
            levels[b.bus_id] = max_lvl

    by_level: Dict[int, List[BusModel]] = defaultdict(list)
    for b in buses:
        by_level[levels[b.bus_id]].append(b)

    for lvl, grp in by_level.items():
        x = 100.0 + lvl * 165.0
        count = len(grp)
        for k, b in enumerate(grp):
            y = 250.0 + (k - (count - 1) / 2.0) * 125.0
            b.x = round(x, 1)
            b.y = round(y, 1)
    return buses


def _read_tabular_rows(filename: str, content: bytes, preferred_sheets: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    lower = filename.lower()
    if lower.endswith(".json"):
        raw = json.loads(content.decode("utf-8-sig"))
        if isinstance(raw, list):
            return raw
        if isinstance(raw, dict):
            for key in ("measurements", "node_measurements", "data", "rows"):
                if key in raw and isinstance(raw[key], list):
                    return raw[key]
        raise ValueError("JSON 文件格式无法识别，需为记录数组或包含 measurements/node_measurements 字段")

    if lower.endswith(".csv"):
        text = content.decode("utf-8-sig")
        reader = csv.DictReader(io.StringIO(text))
        return [dict(row) for row in reader]

    if lower.endswith(".xlsx") or lower.endswith(".xlsm"):
        wb = load_workbook(io.BytesIO(content), data_only=True)
        sheet_name = wb.sheetnames[0]
        if preferred_sheets:
            for cand in preferred_sheets:
                for sn in wb.sheetnames:
                    if sn.lower() == cand.lower():
                        sheet_name = sn
                        break
        ws = wb[sheet_name]
        rows_iter = list(ws.iter_rows(values_only=True))
        if not rows_iter:
            return []
        headers = [str(h).strip() if h is not None else f"col_{i}" for i, h in enumerate(rows_iter[0])]
        out = []
        for row in rows_iter[1:]:
            if all(c is None or str(c).strip() == "" for c in row):
                continue
            out.append({headers[i]: row[i] if i < len(row) else None for i in range(len(headers))})
        return out

    raise ValueError(f"不支持的文件格式: {filename}（支持 .csv, .xlsx, .json）")


def _pick(row: Dict[str, Any], aliases: List[str]) -> Any:
    norm_map = {_norm_col(k): v for k, v in row.items()}
    for alias in aliases:
        na = _norm_col(alias)
        if na in norm_map and norm_map[na] is not None and str(norm_map[na]).strip() != "":
            return norm_map[na]
    return None


def import_topology_file(
    filename: str,
    content: bytes,
    unit_system: UnitSystem = "physical",
    base_mva: float = 10.0,
) -> NetworkScenario:
    lower = filename.lower()
    if lower.endswith(".json"):
        data = json.loads(content.decode("utf-8-sig"))
        # Support full NetworkScenario JSON or exported JSON bundle
        if "scenario" in data and isinstance(data["scenario"], dict):
            scenario = NetworkScenario.model_validate(data["scenario"])
        elif "buses" in data and "branches" in data:
            scenario = NetworkScenario.model_validate(data)
        elif "buses_topology" in data and "branches_params" in data:
            meta = data.get("metadata", {})
            scenario = NetworkScenario(
                name=meta.get("scenario_name", "导入拓扑"),
                base_mva=float(meta.get("base_mva", base_mva)),
                buses=[BusModel.model_validate(b) for b in data["buses_topology"]],
                branches=[BranchModel.model_validate(br) for br in data["branches_params"]],
            )
        else:
            raise ValueError("JSON 拓扑文件缺少 buses / branches 字段")
        scenario.buses = auto_layout_buses(scenario.buses, scenario.branches)
        return scenario

    if not (lower.endswith(".xlsx") or lower.endswith(".xlsm")):
        raise ValueError("完整拓扑导入请使用多工作表 Excel (.xlsx，含 buses 与 branches 表) 或 JSON (.json) 文件")

    wb = load_workbook(io.BytesIO(content), data_only=True)
    sheet_lookup = {s.lower(): s for s in wb.sheetnames}

    bus_sheet_key = next((k for k in ("buses", "buses_topology", "节点", "bus") if k in sheet_lookup), None)
    br_sheet_key = next((k for k in ("branches", "branches_params", "lines", "线路", "支路", "branch") if k in sheet_lookup), None)
    if not bus_sheet_key or not br_sheet_key:
        raise ValueError("Excel 拓扑文件必须包含 buses（节点）和 branches（线路）两个工作表")

    def read_ws(ws_name: str) -> List[Dict[str, Any]]:
        ws = wb[ws_name]
        rows = list(ws.iter_rows(values_only=True))
        if not rows:
            return []
        headers = [str(h).strip() if h is not None else f"col_{i}" for i, h in enumerate(rows[0])]
        res = []
        for r in rows[1:]:
            if all(c is None or str(c).strip() == "" for c in r):
                continue
            res.append({headers[i]: r[i] if i < len(r) else None for i in range(len(headers))})
        return res

    # Optional metadata sheet
    sc_name = filename.rsplit(".", 1)[0]
    sc_base_mva = base_mva
    meta_key = next((k for k in ("metadata", "meta", "元数据") if k in sheet_lookup), None)
    if meta_key:
        for row in read_ws(sheet_lookup[meta_key]):
            k = str(_pick(row, ["key", "field", "参数", "项"]) or "").strip().lower()
            v = _pick(row, ["value", "val", "数值", "值"])
            if k in ("base_mva", "基准容量_mva"):
                fv = _to_float(v)
                if fv and fv > 0:
                    sc_base_mva = fv
            elif k in ("scenario_name", "name", "名称") and v:
                sc_name = str(v)

    s_base_kva = sc_base_mva * 1000.0
    buses: List[BusModel] = []
    for idx, row in enumerate(read_ws(sheet_lookup[bus_sheet_key])):
        bid = str(_pick(row, ["bus_id", "id", "节点编号", "节点id", "bus"]) or f"B{idx}").strip()
        name = str(_pick(row, ["name", "bus_name", "节点名称", "名称"]) or bid).strip()
        raw_type = str(_pick(row, ["bus_type", "type", "节点类型", "类型"]) or "PQ").strip().upper()
        if raw_type in ("REF", "SWING", "平衡", "平衡节点"):
            raw_type = "SLACK"
        if raw_type not in ("SLACK", "PQ", "PV"):
            raw_type = "PQ"
        base_kv = _to_float(_pick(row, ["base_kv", "vn_kv", "基准电压_kv", "基准电压"]), 10.0) or 10.0

        p_pu = _to_float(_pick(row, ["default_p_pu", "p_pu", "p_inj_pu"]))
        p_kw = _to_float(_pick(row, ["default_p_kw", "p_kw", "p_inj_kw", "默认注入有功_kw", "注入有功_kw", "p"]))
        if p_kw is None:
            p_kw = (p_pu * s_base_kva) if p_pu is not None else 0.0
        elif unit_system == "pu" and _pick(row, ["default_p_kw", "p_kw", "p_inj_kw"]) is None:
            p_kw = p_kw * s_base_kva

        q_pu = _to_float(_pick(row, ["default_q_pu", "q_pu", "q_inj_pu"]))
        q_kvar = _to_float(_pick(row, ["default_q_kvar", "q_kvar", "q_inj_kvar", "默认注入无功_kvar", "注入无功_kvar", "q"]))
        if q_kvar is None:
            q_kvar = (q_pu * s_base_kva) if q_pu is not None else 0.0
        elif unit_system == "pu" and _pick(row, ["default_q_kvar", "q_kvar", "q_inj_kvar"]) is None:
            q_kvar = q_kvar * s_base_kva

        v_pu = _to_float(_pick(row, ["default_v_pu", "v_pu", "v_set_pu", "默认电压_pu"]))
        if v_pu is None:
            v_kv = _to_float(_pick(row, ["default_v_kv", "v_kv", "v_set_kv", "默认电压_kv"]))
            v_pu = (v_kv / base_kv) if v_kv is not None else 1.0

        q_min = _to_float(_pick(row, ["q_min_kvar", "qmin_kvar", "q_min"]), -5000.0)
        q_max = _to_float(_pick(row, ["q_max_kvar", "qmax_kvar", "q_max"]), 5000.0)
        g_sh = _to_float(_pick(row, ["g_shunt_kw", "g_shunt", "gs_kw"]), 0.0) or 0.0
        b_sh = _to_float(_pick(row, ["b_shunt_kvar", "b_shunt", "bs_kvar"]), 0.0) or 0.0
        prof = str(_pick(row, ["profile_category", "profile", "曲线类型"]) or ("pv_gen" if raw_type == "PV" else ("flat" if raw_type == "SLACK" else "load"))).strip().lower()
        if prof not in ("load", "commercial", "pv_gen", "storage", "flat"):
            prof = "load"
        is_pcc = _to_bool(_pick(row, ["is_pcc", "pcc", "是否pcc"]), raw_type == "SLACK")
        x_pos = _to_float(_pick(row, ["x", "pos_x"]), 0.0) or 0.0
        y_pos = _to_float(_pick(row, ["y", "pos_y"]), 0.0) or 0.0

        buses.append(
            BusModel(
                bus_id=bid,
                name=name,
                bus_type=raw_type,  # type: ignore[arg-type]
                base_kv=base_kv,
                default_p_kw=p_kw,
                default_q_kvar=q_kvar,
                default_v_pu=v_pu,
                q_min_kvar=q_min if q_min is not None else -5000.0,
                q_max_kvar=q_max if q_max is not None else 5000.0,
                g_shunt_kw=g_sh,
                b_shunt_kvar=b_sh,
                profile_category=prof,  # type: ignore[arg-type]
                is_pcc=is_pcc,
                x=x_pos,
                y=y_pos,
            )
        )

    bus_kv_map = {b.bus_id: b.base_kv for b in buses}
    branches: List[BranchModel] = []
    for idx, row in enumerate(read_ws(sheet_lookup[br_sheet_key])):
        br_id = str(_pick(row, ["branch_id", "line_id", "id", "支路编号", "线路编号"]) or f"L{idx+1}").strip()
        from_b = str(_pick(row, ["from_bus", "fbus", "from", "首端节点", "起点"]) or "").strip()
        to_b = str(_pick(row, ["to_bus", "tbus", "to", "末端节点", "终点"]) or "").strip()
        if not from_b or not to_b:
            continue
        name = str(_pick(row, ["name", "branch_name", "支路名称", "线路名称"]) or f"{from_b}-{to_b}").strip()
        v_base = bus_kv_map.get(from_b, 10.0)
        z_base = (v_base ** 2) / sc_base_mva

        r_pu = _to_float(_pick(row, ["r_pu"]))
        r_ohm = _to_float(_pick(row, ["r_ohm", "r", "电阻_ohm", "电阻"]))
        if r_ohm is None:
            r_ohm = (r_pu * z_base) if r_pu is not None else 0.1
        elif unit_system == "pu" and _pick(row, ["r_ohm", "电阻_ohm"]) is None:
            r_ohm = r_ohm * z_base

        x_pu = _to_float(_pick(row, ["x_pu"]))
        x_ohm = _to_float(_pick(row, ["x_ohm", "x", "电抗_ohm", "电抗"]))
        if x_ohm is None:
            x_ohm = (x_pu * z_base) if x_pu is not None else 0.1
        elif unit_system == "pu" and _pick(row, ["x_ohm", "电抗_ohm"]) is None:
            x_ohm = x_ohm * z_base

        b_pu = _to_float(_pick(row, ["b_pu"]))
        b_s = _to_float(_pick(row, ["b_siemens", "b_s", "b", "电纳_s", "对地电纳"]))
        if b_s is None:
            b_s = (b_pu / z_base) if b_pu is not None else 0.0
        elif unit_system == "pu" and _pick(row, ["b_siemens", "b_s", "电纳_s"]) is None:
            b_s = b_s / z_base

        tap = _to_float(_pick(row, ["tap_ratio", "tap", "变比"]), 1.0) or 1.0
        shift = _to_float(_pick(row, ["shift_deg", "shift", "相移_deg"]), 0.0) or 0.0
        rate = _to_float(_pick(row, ["rate_a_kva", "rate_kva", "额定容量_kva", "容量上限"]), 5000.0) or 5000.0
        in_srv = _to_bool(_pick(row, ["in_service", "status", "运行状态", "投运"]), True)
        is_pcc_f = _to_bool(_pick(row, ["is_pcc_feeder", "pcc_feeder", "是否pcc馈线"]), False)

        branches.append(
            BranchModel(
                branch_id=br_id,
                name=name,
                from_bus=from_b,
                to_bus=to_b,
                r_ohm=r_ohm,
                x_ohm=x_ohm,
                b_siemens=b_s,
                tap_ratio=tap,
                shift_deg=shift,
                rate_a_kva=rate,
                in_service=in_srv,
                is_pcc_feeder=is_pcc_f,
            )
        )

    buses = auto_layout_buses(buses, branches)
    scenario = NetworkScenario(
        name=sc_name,
        description="从外部拓扑文件导入的三相对称稳态配电网模型",
        base_mva=sc_base_mva,
        buses=buses,
        branches=branches,
        time_series=TimeSeriesConfig(enabled=False, timestamps=[], fallback_mode="constant", bus_overrides={}),
        solver_settings=SolverSettings(),
    )

    # If the same Excel workbook also includes a measurements sheet, auto-apply it!
    meas_key = next((k for k in ("measurements", "node_measurements", "量测", "节点量测") if k in sheet_lookup), None)
    if meas_key:
        meas_rows = read_ws(sheet_lookup[meas_key])
        if meas_rows:
            scenario, _ = apply_measurement_rows(scenario, meas_rows, unit_system=unit_system)

    return scenario


def apply_measurement_rows(
    scenario: NetworkScenario,
    rows: List[Dict[str, Any]],
    unit_system: UnitSystem = "physical",
) -> Tuple[NetworkScenario, Dict[str, Any]]:
    """
    Apply real-time non-phasor node measurement rows (P, Q, |V|, |I|) onto a scenario.
    Automatically detects single-point vs time-series and overrides only the provided nodes/fields.
    """
    if not rows:
        raise ValueError("量测文件中没有有效数据行")

    bus_map = {b.bus_id: b for b in scenario.buses}
    s_base_kva = scenario.base_mva * 1000.0

    # Group rows by timestamp preserving appearance order
    timestamps_order: List[str] = []
    ts_set = set()
    parsed: List[Tuple[str, str, Optional[float], Optional[float], Optional[float], Optional[float], Optional[float]]] = []
    unmatched_buses = set()

    for row in rows:
        raw_bid = _pick(row, ["bus_id", "bus", "id", "节点编号", "节点id", "节点"])
        if raw_bid is None:
            continue
        bid = str(raw_bid).strip()
        if bid not in bus_map:
            unmatched_buses.add(bid)
            continue
        bus = bus_map[bid]
        i_base_a = s_base_kva / (SQRT3 * bus.base_kv)

        raw_ts = _pick(row, ["timestamp", "time", "step", "t", "时间", "时刻"])
        ts_label = str(raw_ts).strip() if raw_ts is not None else "稳态单点"
        if ts_label not in ts_set:
            ts_set.add(ts_label)
            timestamps_order.append(ts_label)

        # P (injection positive)
        p_explicit_pu = _to_float(_pick(row, ["p_inj_pu", "p_pu"]))
        p_explicit_kw = _to_float(_pick(row, ["p_inj_kw", "p_kw", "注入有功_kw", "注入有功kw"]))
        p_generic = _to_float(_pick(row, ["p_inj", "p", "注入有功"]))
        if p_explicit_kw is not None:
            p_kw = p_explicit_kw
        elif p_explicit_pu is not None:
            p_kw = p_explicit_pu * s_base_kva
        elif p_generic is not None:
            p_kw = p_generic * s_base_kva if unit_system == "pu" else p_generic
        else:
            p_kw = None

        # Q (injection positive)
        q_explicit_pu = _to_float(_pick(row, ["q_inj_pu", "q_pu"]))
        q_explicit_kvar = _to_float(_pick(row, ["q_inj_kvar", "q_kvar", "注入无功_kvar", "注入无功kvar"]))
        q_generic = _to_float(_pick(row, ["q_inj", "q", "注入无功"]))
        if q_explicit_kvar is not None:
            q_kvar = q_explicit_kvar
        elif q_explicit_pu is not None:
            q_kvar = q_explicit_pu * s_base_kva
        elif q_generic is not None:
            q_kvar = q_generic * s_base_kva if unit_system == "pu" else q_generic
        else:
            q_kvar = None

        # V magnitude (non-phasor)
        v_explicit_pu = _to_float(_pick(row, ["v_mag_pu", "v_pu", "电压标幺值"]))
        v_explicit_kv = _to_float(_pick(row, ["v_mag_kv", "v_kv", "节点电压_kv", "节点电压kv"]))
        v_generic = _to_float(_pick(row, ["v_mag", "v", "节点电压", "电压"]))
        if v_explicit_pu is not None:
            v_pu = v_explicit_pu
            v_kv = v_explicit_pu * bus.base_kv
        elif v_explicit_kv is not None:
            v_kv = v_explicit_kv
            v_pu = v_explicit_kv / bus.base_kv
        elif v_generic is not None:
            if unit_system == "pu":
                v_pu = v_generic
                v_kv = v_generic * bus.base_kv
            else:
                v_kv = v_generic
                v_pu = v_generic / bus.base_kv
        else:
            v_pu = None
            v_kv = None

        # I injected magnitude (non-phasor)
        i_explicit_pu = _to_float(_pick(row, ["i_inj_pu", "i_pu"]))
        i_explicit_a = _to_float(_pick(row, ["i_inj_a", "i_a", "i_inj_mag_a", "注入电流_a", "注入电流a"]))
        i_generic = _to_float(_pick(row, ["i_inj", "i_inj_mag", "i", "注入电流", "电流"]))
        if i_explicit_a is not None:
            i_a = i_explicit_a
        elif i_explicit_pu is not None:
            i_a = i_explicit_pu * i_base_a
        elif i_generic is not None:
            i_a = i_generic * i_base_a if unit_system == "pu" else i_generic
        else:
            i_a = None

        parsed.append((ts_label, bid, p_kw, q_kvar, v_pu, v_kv, i_a))

    if not parsed:
        raise ValueError(
            f"未找到与当前拓扑匹配的节点编号（未匹配节点: {', '.join(sorted(unmatched_buses)) or '无'}）"
        )

    matched_buses = sorted({item[1] for item in parsed})

    if len(timestamps_order) <= 1:
        # Single-point measurement override
        for _, bid, p_kw, q_kvar, v_pu, v_kv, i_a in parsed:
            bus = bus_map[bid]
            bus.single_override = SinglePointOverride(
                p_kw=p_kw,
                q_kvar=q_kvar,
                v_pu=v_pu,
                measured_p_kw=p_kw,
                measured_q_kvar=q_kvar,
                measured_v_kv=v_kv,
                measured_i_a=i_a,
                source="uploaded",
            )
        # Keep single-point mode cleanly if no existing multi-step overrides are active
        scenario.time_series.enabled = False
        scenario.time_series.bus_overrides = {}
        summary = {
            "mode": "single_point",
            "timesteps": 1,
            "matched_buses": matched_buses,
            "unmatched_buses": sorted(unmatched_buses),
        }
        return scenario, summary

    # Time-series measurement override
    ts_to_idx = {ts: i for i, ts in enumerate(timestamps_order)}
    t_len = len(timestamps_order)
    overrides: Dict[str, BusTimeSeriesOverride] = {}

    for bid in matched_buses:
        overrides[bid] = BusTimeSeriesOverride(
            p_kw=[None] * t_len,
            q_kvar=[None] * t_len,
            v_pu=[None] * t_len,
            measured_p_kw=[None] * t_len,
            measured_q_kvar=[None] * t_len,
            measured_v_kv=[None] * t_len,
            measured_i_a=[None] * t_len,
            source="uploaded",
        )

    for ts_label, bid, p_kw, q_kvar, v_pu, v_kv, i_a in parsed:
        idx = ts_to_idx[ts_label]
        ov = overrides[bid]
        if p_kw is not None:
            ov.p_kw[idx] = p_kw  # type: ignore[index]
            ov.measured_p_kw[idx] = p_kw  # type: ignore[index]
        if q_kvar is not None:
            ov.q_kvar[idx] = q_kvar  # type: ignore[index]
            ov.measured_q_kvar[idx] = q_kvar  # type: ignore[index]
        if v_pu is not None:
            ov.v_pu[idx] = v_pu  # type: ignore[index]
        if v_kv is not None:
            ov.measured_v_kv[idx] = v_kv  # type: ignore[index]
        if i_a is not None:
            ov.measured_i_a[idx] = i_a  # type: ignore[index]

    # Clean empty arrays to None so UI knows exactly which quantities were overridden
    for ov in overrides.values():
        if ov.p_kw and all(x is None for x in ov.p_kw):
            ov.p_kw = None
            ov.measured_p_kw = None
        if ov.q_kvar and all(x is None for x in ov.q_kvar):
            ov.q_kvar = None
            ov.measured_q_kvar = None
        if ov.v_pu and all(x is None for x in ov.v_pu):
            ov.v_pu = None
        if ov.measured_v_kv and all(x is None for x in ov.measured_v_kv):
            ov.measured_v_kv = None
        if ov.measured_i_a and all(x is None for x in ov.measured_i_a):
            ov.measured_i_a = None

    scenario.time_series.enabled = True
    scenario.time_series.timestamps = timestamps_order
    scenario.time_series.bus_overrides = overrides

    summary = {
        "mode": "time_series",
        "timesteps": t_len,
        "matched_buses": matched_buses,
        "unmatched_buses": sorted(unmatched_buses),
    }
    return scenario, summary


def import_measurements_file(
    scenario: NetworkScenario,
    filename: str,
    content: bytes,
    unit_system: UnitSystem = "physical",
) -> Tuple[NetworkScenario, Dict[str, Any]]:
    rows = _read_tabular_rows(
        filename,
        content,
        preferred_sheets=["measurements", "node_measurements", "量测", "节点量测"],
    )
    return apply_measurement_rows(scenario, rows, unit_system=unit_system)


def _apply_optional_noise(
    val: float,
    std_pct: float,
    rng: Optional[np.random.Generator],
    min_floor: float = 0.0,
) -> float:
    if rng is None or std_pct <= 0:
        return val
    scale = max(abs(val), min_floor) * (std_pct / 100.0)
    return val + float(rng.normal(0.0, scale))


def _style_header_row(ws) -> None:
    fill = PatternFill(start_color="1E3A5F", end_color="1E3A5F", fill_type="solid")
    font = Font(color="FFFFFF", bold=True, size=10)
    for cell in ws[1]:
        cell.fill = fill
        cell.font = font
        cell.alignment = Alignment(horizontal="center", vertical="center")


def _auto_fit_columns(ws) -> None:
    for col in ws.columns:
        max_len = 0
        col_letter = col[0].column_letter
        for cell in col:
            val_str = str(cell.value) if cell.value is not None else ""
            max_len = max(max_len, len(val_str))
        ws.column_dimensions[col_letter].width = min(max(max_len + 3, 11), 32)


def export_simulation(
    scenario: NetworkScenario,
    sim: SimulationResponse,
    options: ExportOptions,
) -> Tuple[bytes, str, str]:
    """
    Export topology, branch parameters, simulated non-phasor node measurements (single-point or curves),
    and optional branch flows / angles / Gaussian noise.
    Returns (file_bytes, media_type, filename).
    """
    rng = np.random.default_rng(options.random_seed) if options.add_gaussian_noise else None
    is_pu = options.unit_system == "pu"
    is_ts = sim.mode == "time_series"
    base_mva = scenario.base_mva
    bus_base_kv = {b.bus_id: b.base_kv for b in scenario.buses}

    metadata = {
        "scenario_name": scenario.name,
        "simulation_mode": sim.mode,
        "timestep_count": len(sim.steps),
        "bus_count": len(scenario.buses),
        "branch_count": len(scenario.branches),
        "base_mva": base_mva,
        "unit_system": options.unit_system,
        "sign_convention": "injection_positive (P>0 generation/injection, P<0 load)",
        "phasor_mode": "with_voltage_angle" if options.include_voltage_angle else "non_phasor_magnitudes_only",
        "gaussian_noise_added": options.add_gaussian_noise,
        "all_converged": sim.all_converged,
        "enforce_pv_q_limits": scenario.solver_settings.enforce_q_limits,
        "tolerance_pu": scenario.solver_settings.tolerance,
    }

    # 1. Buses topology table
    buses_rows = []
    for b in scenario.buses:
        buses_rows.append({
            "bus_id": b.bus_id,
            "name": b.name,
            "bus_type": b.bus_type,
            "is_pcc": b.is_pcc,
            "base_kv": b.base_kv,
            "default_p_kw": b.default_p_kw,
            "default_q_kvar": b.default_q_kvar,
            "default_v_pu": b.default_v_pu,
            "q_min_kvar": b.q_min_kvar,
            "q_max_kvar": b.q_max_kvar,
            "g_shunt_kw": b.g_shunt_kw,
            "b_shunt_kvar": b.b_shunt_kvar,
            "profile_category": b.profile_category,
            "x": b.x,
            "y": b.y,
        })

    # 2. Branches parameters table
    branches_rows = []
    for br in scenario.branches:
        v_base = bus_base_kv.get(br.from_bus, 10.0)
        z_base = (v_base ** 2) / base_mva
        branches_rows.append({
            "branch_id": br.branch_id,
            "name": br.name,
            "from_bus": br.from_bus,
            "to_bus": br.to_bus,
            "is_pcc_feeder": br.is_pcc_feeder,
            "in_service": br.in_service,
            "r_ohm": br.r_ohm,
            "x_ohm": br.x_ohm,
            "b_siemens": br.b_siemens,
            "r_pu": round(br.r_ohm / z_base, 8),
            "x_pu": round(br.x_ohm / z_base, 8),
            "b_pu": round(br.b_siemens * z_base, 8),
            "tap_ratio": br.tap_ratio,
            "shift_deg": br.shift_deg,
            "rate_a_kva": br.rate_a_kva,
        })

    # 3. Simulated Node Measurements (long table)
    p_col = "P_inj_pu" if is_pu else "P_inj_kw"
    q_col = "Q_inj_pu" if is_pu else "Q_inj_kvar"
    v_col = "V_mag_pu" if is_pu else "V_mag_kv"
    i_col = "I_inj_pu" if is_pu else "I_inj_a"

    meas_rows: List[Dict[str, Any]] = []
    wide_p: List[Dict[str, Any]] = []
    wide_q: List[Dict[str, Any]] = []
    wide_v: List[Dict[str, Any]] = []
    wide_i: List[Dict[str, Any]] = []

    for step in sim.steps:
        wp: Dict[str, Any] = {"timestamp": step.timestamp}
        wq: Dict[str, Any] = {"timestamp": step.timestamp}
        wv: Dict[str, Any] = {"timestamp": step.timestamp}
        wi: Dict[str, Any] = {"timestamp": step.timestamp}

        for br in step.buses:
            p_raw = br.p_pu if is_pu else br.p_kw
            q_raw = br.q_pu if is_pu else br.q_kvar
            v_raw = br.v_pu if is_pu else br.v_kv
            i_raw = br.i_pu if is_pu else br.i_a

            p_val = round(_apply_optional_noise(p_raw, options.noise_std_p_pct, rng, 0.01 if is_pu else 10.0), 6)
            q_val = round(_apply_optional_noise(q_raw, options.noise_std_q_pct, rng, 0.01 if is_pu else 10.0), 6)
            v_val = round(max(0.0, _apply_optional_noise(v_raw, options.noise_std_v_pct, rng, 1.0)), 6)
            i_val = round(max(0.0, _apply_optional_noise(i_raw, options.noise_std_i_pct, rng, 0.01 if is_pu else 1.0)), 6)

            rec: Dict[str, Any] = {}
            if is_ts:
                rec["step_index"] = step.step_index
                rec["timestamp"] = step.timestamp
            rec["bus_id"] = br.bus_id
            rec["bus_name"] = br.name
            rec["bus_type"] = br.effective_type
            rec["q_limit_status"] = br.q_limit_status
            rec["is_overridden"] = br.is_overridden
            rec[p_col] = p_val
            rec[q_col] = q_val
            rec[v_col] = v_val
            rec[i_col] = i_val
            if options.include_voltage_angle:
                rec["V_angle_deg"] = br.v_angle_deg
            meas_rows.append(rec)

            wp[br.bus_id] = p_val
            wq[br.bus_id] = q_val
            wv[br.bus_id] = v_val
            wi[br.bus_id] = i_val

        wide_p.append(wp)
        wide_q.append(wq)
        wide_v.append(wv)
        wide_i.append(wi)

    # 4. Optional Branch Flows
    branch_flow_rows: List[Dict[str, Any]] = []
    if options.include_branch_flows:
        for step in sim.steps:
            for bf in step.branches:
                rec = {}
                if is_ts:
                    rec["step_index"] = step.step_index
                    rec["timestamp"] = step.timestamp
                rec.update({
                    "branch_id": bf.branch_id,
                    "from_bus": bf.from_bus,
                    "to_bus": bf.to_bus,
                    "is_pcc_feeder": bf.is_pcc_feeder,
                    "in_service": bf.in_service,
                    "P_from_pu" if is_pu else "P_from_kw": bf.p_from_pu if is_pu else bf.p_from_kw,
                    "Q_from_pu" if is_pu else "Q_from_kvar": bf.q_from_pu if is_pu else bf.q_from_kvar,
                    "P_to_pu" if is_pu else "P_to_kw": bf.p_to_pu if is_pu else bf.p_to_kw,
                    "Q_to_pu" if is_pu else "Q_to_kvar": bf.q_to_pu if is_pu else bf.q_to_kvar,
                    "P_loss_kw": bf.p_loss_kw,
                    "Q_loss_kvar": bf.q_loss_kvar,
                    "I_max_pu" if is_pu else "I_max_a": bf.i_max_pu if is_pu else bf.i_max_a,
                    "loading_pct": bf.loading_pct,
                })
                branch_flow_rows.append(rec)

    tag = "timeseries" if is_ts else "singlepoint"

    if options.format == "json":
        payload: Dict[str, Any] = {
            "metadata": metadata,
            "buses_topology": buses_rows,
            "branches_params": branches_rows,
        }
        if not is_ts or options.layout in ("long", "both"):
            payload["node_measurements"] = meas_rows
        if is_ts and options.layout in ("wide", "both"):
            payload["wide_matrices"] = {
                p_col: wide_p,
                q_col: wide_q,
                v_col: wide_v,
                i_col: wide_i,
            }
        if options.include_branch_flows:
            payload["branch_flows"] = branch_flow_rows
        raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        return raw, "application/json", f"dist_sim_{tag}_{options.unit_system}.json"

    if options.format == "csv_zip":
        def rows_to_csv_bytes(rows_list: List[Dict[str, Any]]) -> bytes:
            if not rows_list:
                return b""
            buf = io.StringIO()
            writer = csv.DictWriter(buf, fieldnames=list(rows_list[0].keys()))
            writer.writeheader()
            writer.writerows(rows_list)
            return buf.getvalue().encode("utf-8-sig")

        zbuf = io.BytesIO()
        with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("metadata.json", json.dumps(metadata, ensure_ascii=False, indent=2).encode("utf-8"))
            zf.writestr("buses_topology.csv", rows_to_csv_bytes(buses_rows))
            zf.writestr("branches_params.csv", rows_to_csv_bytes(branches_rows))
            if not is_ts or options.layout in ("long", "both"):
                zf.writestr("node_measurements.csv", rows_to_csv_bytes(meas_rows))
            if is_ts and options.layout in ("wide", "both"):
                zf.writestr(f"wide_{p_col}.csv", rows_to_csv_bytes(wide_p))
                zf.writestr(f"wide_{q_col}.csv", rows_to_csv_bytes(wide_q))
                zf.writestr(f"wide_{v_col}.csv", rows_to_csv_bytes(wide_v))
                zf.writestr(f"wide_{i_col}.csv", rows_to_csv_bytes(wide_i))
            if options.include_branch_flows:
                zf.writestr("branch_flows.csv", rows_to_csv_bytes(branch_flow_rows))
        return zbuf.getvalue(), "application/zip", f"dist_sim_{tag}_{options.unit_system}.zip"

    # Excel (.xlsx)
    wb = Workbook()
    ws_meta = wb.active
    ws_meta.title = "metadata"
    ws_meta.append(["key", "value"])
    for k, v in metadata.items():
        ws_meta.append([k, str(v) if isinstance(v, (list, dict)) else v])
    _style_header_row(ws_meta)
    _auto_fit_columns(ws_meta)

    def add_sheet(title: str, rows_list: List[Dict[str, Any]]) -> None:
        if not rows_list:
            return
        ws = wb.create_sheet(title=title[:31])
        headers = list(rows_list[0].keys())
        ws.append(headers)
        for r in rows_list:
            ws.append([r.get(h) for h in headers])
        _style_header_row(ws)
        _auto_fit_columns(ws)

    add_sheet("buses_topology", buses_rows)
    add_sheet("branches_params", branches_rows)
    if not is_ts or options.layout in ("long", "both"):
        add_sheet("node_measurements", meas_rows)
    if is_ts and options.layout in ("wide", "both"):
        add_sheet(f"wide_{p_col}", wide_p)
        add_sheet(f"wide_{q_col}", wide_q)
        add_sheet(f"wide_{v_col}", wide_v)
        add_sheet(f"wide_{i_col}", wide_i)
    if options.include_branch_flows:
        add_sheet("branch_flows", branch_flow_rows)

    xbuf = io.BytesIO()
    wb.save(xbuf)
    return (
        xbuf.getvalue(),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        f"dist_sim_{tag}_{options.unit_system}.xlsx",
    )


def generate_template_xlsx(scenario: NetworkScenario) -> bytes:
    """Generate a ready-to-edit Excel template containing topology + sample 24h non-phasor measurements."""
    ts_scenario = scenario.model_copy(deep=True)
    ts_scenario.time_series.enabled = True
    ts_scenario.time_series.fallback_mode = "typical_daily"
    sim = run_simulation(ts_scenario)

    wb = Workbook()
    ws_readme = wb.active
    ws_readme.title = "README"
    ws_readme.append(["说明项", "填写规范"])
    ws_readme.append(["符号约定", "采用标准“注入为正”约定：发电/注入电网为正 (+)，负荷吸收为负 (-)"])
    ws_readme.append(["单位制", "默认物理量：功率 kW / kVar，线电压 kV，电流 A，阻抗 Ω，对地电纳 S；也可在导入时选择标幺值 p.u."])
    ws_readme.append(["buses 工作表", "节点拓扑与静态默认参数；必须有且仅有一个 SLACK 平衡节点（通常为 PCC）"])
    ws_readme.append(["branches 工作表", "线路连接关系与 π 型参数 (r_ohm, x_ohm, b_siemens)；is_pcc_feeder=TRUE 标记 PCC 馈线"])
    ws_readme.append(["measurements 工作表", "节点无相角实时量测 (P, Q, |V|, |I|)；单时刻自动识别为单点仿真，多时刻自动识别为时序曲线仿真；仅需填写要覆盖的节点即可"])
    _style_header_row(ws_readme)
    _auto_fit_columns(ws_readme)

    ws_bus = wb.create_sheet("buses")
    bus_headers = [
        "bus_id", "name", "bus_type", "base_kv", "default_p_kw", "default_q_kvar",
        "default_v_pu", "q_min_kvar", "q_max_kvar", "g_shunt_kw", "b_shunt_kvar",
        "profile_category", "is_pcc", "x", "y",
    ]
    ws_bus.append(bus_headers)
    for b in scenario.buses:
        ws_bus.append([getattr(b, h) for h in bus_headers])
    _style_header_row(ws_bus)
    _auto_fit_columns(ws_bus)

    ws_br = wb.create_sheet("branches")
    br_headers = [
        "branch_id", "name", "from_bus", "to_bus", "r_ohm", "x_ohm", "b_siemens",
        "tap_ratio", "shift_deg", "rate_a_kva", "in_service", "is_pcc_feeder",
    ]
    ws_br.append(br_headers)
    for br in scenario.branches:
        ws_br.append([getattr(br, h) for h in br_headers])
    _style_header_row(ws_br)
    _auto_fit_columns(ws_br)

    ws_meas = wb.create_sheet("measurements")
    ws_meas.append(["timestamp", "bus_id", "P_inj_kw", "Q_inj_kvar", "V_mag_kv", "I_inj_a"])
    for step in sim.steps:
        for b in step.buses:
            ws_meas.append([step.timestamp, b.bus_id, b.p_kw, b.q_kvar, b.v_kv, b.i_a])
    _style_header_row(ws_meas)
    _auto_fit_columns(ws_meas)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def generate_measurements_template_csv(
    scenario: NetworkScenario,
    time_series: bool = True,
    unit_system: UnitSystem = "physical",
) -> bytes:
    sim_scenario = scenario.model_copy(deep=True)
    sim_scenario.time_series.enabled = time_series
    if time_series:
        sim_scenario.time_series.fallback_mode = "typical_daily"
    sim = run_simulation(sim_scenario)

    is_pu = unit_system == "pu"
    buf = io.StringIO()
    headers = (
        ["timestamp", "bus_id", "P_inj_pu", "Q_inj_pu", "V_mag_pu", "I_inj_pu"]
        if is_pu
        else ["timestamp", "bus_id", "P_inj_kw", "Q_inj_kvar", "V_mag_kv", "I_inj_a"]
    )
    writer = csv.writer(buf)
    writer.writerow(headers)
    for step in sim.steps:
        for b in step.buses:
            if is_pu:
                writer.writerow([step.timestamp, b.bus_id, b.p_pu, b.q_pu, b.v_pu, b.i_pu])
            else:
                writer.writerow([step.timestamp, b.bus_id, b.p_kw, b.q_kvar, b.v_kv, b.i_a])
    return buf.getvalue().encode("utf-8-sig")
