from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field

BusType = Literal["SLACK", "PQ", "PV"]
UnitSystem = Literal["physical", "pu"]
DefaultProfileMode = Literal["constant", "typical_daily"]
ProfileCategory = Literal["load", "commercial", "pv_gen", "storage", "flat"]


class SinglePointOverride(BaseModel):
    p_kw: Optional[float] = None
    q_kvar: Optional[float] = None
    v_pu: Optional[float] = None
    # Optional real-time non-phasor measurements for validation comparison
    measured_p_kw: Optional[float] = None
    measured_q_kvar: Optional[float] = None
    measured_v_kv: Optional[float] = None
    measured_i_a: Optional[float] = None
    source: str = "manual"


class BusModel(BaseModel):
    bus_id: str
    name: str
    bus_type: BusType = "PQ"
    base_kv: float = 10.0
    # Injection-positive convention: P > 0 generation/injection, P < 0 load absorption
    default_p_kw: float = 0.0
    default_q_kvar: float = 0.0
    default_v_pu: float = 1.0
    q_min_kvar: float = -5000.0
    q_max_kvar: float = 5000.0
    # Bus shunt at 1.0 p.u. (kW absorbed, kVar capacitive injected)
    g_shunt_kw: float = 0.0
    b_shunt_kvar: float = 0.0
    v_min_pu: float = 0.93
    v_max_pu: float = 1.07
    profile_category: ProfileCategory = "load"
    is_pcc: bool = False
    x: float = 0.0
    y: float = 0.0
    single_override: Optional[SinglePointOverride] = None


class BranchModel(BaseModel):
    branch_id: str
    name: str
    from_bus: str
    to_bus: str
    # Physical pi-equivalent parameters: R (Ohm), X (Ohm), total shunt susceptance B (Siemens)
    r_ohm: float = 0.1
    x_ohm: float = 0.1
    b_siemens: float = 0.0
    tap_ratio: float = 1.0
    shift_deg: float = 0.0
    rate_a_kva: float = 5000.0
    in_service: bool = True
    is_pcc_feeder: bool = False


class BusTimeSeriesOverride(BaseModel):
    # Lists aligned with TimeSeriesConfig.timestamps; None means fall back to default for that step
    p_kw: Optional[List[Optional[float]]] = None
    q_kvar: Optional[List[Optional[float]]] = None
    v_pu: Optional[List[Optional[float]]] = None
    # Real-time non-phasor measurements for residual comparison (if uploaded)
    measured_p_kw: Optional[List[Optional[float]]] = None
    measured_q_kvar: Optional[List[Optional[float]]] = None
    measured_v_kv: Optional[List[Optional[float]]] = None
    measured_i_a: Optional[List[Optional[float]]] = None
    source: str = "uploaded"


class TimeSeriesConfig(BaseModel):
    enabled: bool = False
    timestamps: List[str] = Field(default_factory=list)
    fallback_mode: DefaultProfileMode = "constant"
    bus_overrides: Dict[str, BusTimeSeriesOverride] = Field(default_factory=dict)


class SolverSettings(BaseModel):
    tolerance: float = 1e-9
    max_iterations: int = 50
    enforce_q_limits: bool = True
    v_min_pu: float = 0.93
    v_max_pu: float = 1.07


class NetworkScenario(BaseModel):
    name: str = "10kV 并网微电网示范算例"
    description: str = "包含 PCC 平衡节点、PCC 馈线及微电网内部 PQ 负荷节点与 PV 分布式电源节点的三相对称稳态仿真算例"
    base_mva: float = 10.0
    buses: List[BusModel]
    branches: List[BranchModel]
    time_series: TimeSeriesConfig = Field(default_factory=TimeSeriesConfig)
    solver_settings: SolverSettings = Field(default_factory=SolverSettings)


class BusStepResult(BaseModel):
    bus_id: str
    name: str
    configured_type: BusType
    effective_type: BusType
    q_limit_status: Literal["OK", "Q_MAX", "Q_MIN"] = "OK"
    is_overridden: bool = False
    # Physical units
    p_kw: float
    q_kvar: float
    v_kv: float
    i_a: float
    # Per-unit
    p_pu: float
    q_pu: float
    v_pu: float
    i_pu: float
    # Phase angle (computed by exact AC power flow, optional on export)
    v_angle_deg: float
    # Voltage status
    v_violation: Literal["OK", "UNDER", "OVER"] = "OK"
    # Optional comparison against uploaded real-time non-phasor measurements
    measured_p_kw: Optional[float] = None
    measured_q_kvar: Optional[float] = None
    measured_v_kv: Optional[float] = None
    measured_i_a: Optional[float] = None
    err_p_kw: Optional[float] = None
    err_q_kvar: Optional[float] = None
    err_v_kv: Optional[float] = None
    err_i_a: Optional[float] = None


class BranchStepResult(BaseModel):
    branch_id: str
    name: str
    from_bus: str
    to_bus: str
    in_service: bool
    is_pcc_feeder: bool
    p_from_kw: float
    q_from_kvar: float
    p_to_kw: float
    q_to_kvar: float
    p_loss_kw: float
    q_loss_kvar: float
    i_from_a: float
    i_to_a: float
    i_max_a: float
    i_max_pu: float
    loading_pct: float
    p_from_pu: float
    q_from_pu: float
    p_to_pu: float
    q_to_pu: float


class PowerFlowStepResult(BaseModel):
    step_index: int
    timestamp: str
    converged: bool
    iterations: int
    max_mismatch_pu: float
    message: str = ""
    total_gen_p_kw: float
    total_gen_q_kvar: float
    total_load_p_kw: float
    total_load_q_kvar: float
    total_loss_p_kw: float
    total_loss_q_kvar: float
    pcc_p_kw: float
    pcc_q_kvar: float
    pcc_v_kv: float
    pcc_v_pu: float
    pcc_i_a: float
    pcc_feeder_p_kw: float
    pcc_feeder_q_kvar: float
    pcc_feeder_i_a: float
    min_v_pu: float
    max_v_pu: float
    min_v_bus: str
    max_v_bus: str
    q_limited_buses: List[str] = Field(default_factory=list)
    buses: List[BusStepResult]
    branches: List[BranchStepResult]


class ResidualMetrics(BaseModel):
    has_measurements: bool = False
    v_mae_kv: Optional[float] = None
    v_rmse_kv: Optional[float] = None
    v_max_err_kv: Optional[float] = None
    i_mae_a: Optional[float] = None
    i_rmse_a: Optional[float] = None
    i_max_err_a: Optional[float] = None
    p_mae_kw: Optional[float] = None
    q_mae_kvar: Optional[float] = None
    sample_count: int = 0


class SimulationResponse(BaseModel):
    mode: Literal["single_point", "time_series"]
    base_mva: float
    timestamps: List[str]
    all_converged: bool
    steps: List[PowerFlowStepResult]
    residuals: ResidualMetrics


class ExportOptions(BaseModel):
    format: Literal["xlsx", "csv_zip", "json"] = "xlsx"
    unit_system: UnitSystem = "physical"
    layout: Literal["long", "wide", "both"] = "long"
    include_branch_flows: bool = True
    include_voltage_angle: bool = False
    add_gaussian_noise: bool = False
    noise_std_p_pct: float = 0.5
    noise_std_q_pct: float = 0.5
    noise_std_v_pct: float = 0.1
    noise_std_i_pct: float = 0.5
    random_seed: Optional[int] = 42
