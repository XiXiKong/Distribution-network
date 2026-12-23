@echo off
chcp 65001 >nul
echo ======================================================
echo   配电网并网微电网稳态潮流仿真平台 - 一键启动
echo ======================================================
echo [1/2] 启动 Python FastAPI 仿真计算后端 (http://127.0.0.1:8000) ...
start "DistNet-Backend" cmd /k "cd /d %~dp0backend && .venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload"

echo [2/2] 启动 React 可视化前端 (http://localhost:5173) ...
start "DistNet-Frontend" cmd /k "cd /d %~dp0frontend && npm run dev"

timeout /t 3 >nul
start http://localhost:5173
echo 已启动完成！若浏览器未自动打开，请访问 http://localhost:5173
