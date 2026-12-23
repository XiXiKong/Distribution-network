from __future__ import annotations

import json
from typing import Optional
from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel

from .io_service import (
    export_simulation,
    generate_measurements_template_csv,
    generate_template_xlsx,
    import_measurements_file,
    import_topology_file,
)
from .models import ExportOptions, NetworkScenario, SimulationResponse, UnitSystem
from .sample_data import create_sample_scenario
from .solver import run_simulation

app = FastAPI(
    title="配电网并网微电网稳态潮流仿真引擎 API",
    version="1.0.0",
    description="三相对称稳态牛顿-拉夫逊潮流计算、无相角节点量测对比、默认值/曲线覆盖与多格式导出服务",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ExportRequest(BaseModel):
    scenario: NetworkScenario
    options: ExportOptions = ExportOptions()


@app.get("/api/health")
def health_check():
    return {"status": "ok", "engine": "Exact Polar Newton-Raphson AC Power Flow"}


@app.get("/api/scenario/sample", response_model=NetworkScenario)
def get_sample_scenario():
    return create_sample_scenario()


@app.post("/api/simulate", response_model=SimulationResponse)
def simulate(scenario: NetworkScenario):
    try:
        return run_simulation(scenario)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"潮流计算失败: {exc}") from exc


@app.post("/api/import/topology")
async def upload_topology(
    file: UploadFile = File(...),
    unit_system: UnitSystem = Form("physical"),
    base_mva: float = Form(10.0),
):
    try:
        content = await file.read()
        scenario = import_topology_file(
            filename=file.filename or "topology.xlsx",
            content=content,
            unit_system=unit_system,
            base_mva=base_mva,
        )
        return {"scenario": scenario, "message": f"成功导入拓扑（{len(scenario.buses)} 节点，{len(scenario.branches)} 支路）"}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"解析拓扑文件失败: {exc}") from exc


@app.post("/api/import/measurements")
async def upload_measurements(
    file: UploadFile = File(...),
    scenario_json: str = Form(...),
    unit_system: UnitSystem = Form("physical"),
):
    try:
        scenario = NetworkScenario.model_validate(json.loads(scenario_json))
        content = await file.read()
        updated, summary = import_measurements_file(
            scenario=scenario,
            filename=file.filename or "measurements.csv",
            content=content,
            unit_system=unit_system,
        )
        return {"scenario": updated, "summary": summary}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"解析量测数据失败: {exc}") from exc


@app.post("/api/export")
def export_data(req: ExportRequest):
    try:
        sim = run_simulation(req.scenario)
        file_bytes, media_type, filename = export_simulation(req.scenario, sim, req.options)
        return Response(
            content=file_bytes,
            media_type=media_type,
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"导出失败: {exc}") from exc


@app.get("/api/templates/xlsx")
def download_template_xlsx():
    scenario = create_sample_scenario()
    data = generate_template_xlsx(scenario)
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="microgrid_template.xlsx"'},
    )


@app.get("/api/templates/measurements-csv")
def download_measurements_template_csv(
    mode: str = Query("time_series"),
    unit_system: UnitSystem = Query("physical"),
):
    scenario = create_sample_scenario()
    is_ts = mode == "time_series"
    data = generate_measurements_template_csv(scenario, time_series=is_ts, unit_system=unit_system)
    fname = f"measurements_template_{mode}_{unit_system}.csv"
    return Response(
        content=data,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )
