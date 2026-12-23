import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  BranchModel,
  BranchStepResult,
  BusModel,
  BusStepResult,
  NetworkScenario,
  PowerFlowStepResult,
  UnitSystem,
} from '../types';

interface Props {
  scenario: NetworkScenario;
  step: PowerFlowStepResult | null;
  unitSystem: UnitSystem;
  selectedBusId: string | null;
  selectedBranchId: string | null;
  onSelectBus: (busId: string) => void;
  onSelectBranch: (branchId: string) => void;
  onMoveBus: (busId: string, x: number, y: number) => void;
  // Time-series playback
  isTimeSeries: boolean;
  timestamps: string[];
  stepIndex: number;
  onStepChange: (idx: number) => void;
}

function voltageColor(vPu: number, vMin: number, vMax: number): string {
  if (vPu < vMin - 1e-6 || vPu > vMax + 1e-6) return '#f43f5e';
  if (vPu < vMin + 0.02 || vPu > vMax - 0.02) return '#f59e0b';
  return '#10b981';
}

function busTypeStroke(busType: string): string {
  if (busType === 'SLACK') return '#f59e0b';
  if (busType === 'PV') return '#10b981';
  return '#38bdf8';
}

export const TopologyCanvas: React.FC<Props> = ({
  scenario,
  step,
  unitSystem,
  selectedBusId,
  selectedBranchId,
  onSelectBus,
  onSelectBranch,
  onMoveBus,
  isTimeSeries,
  timestamps,
  stepIndex,
  onStepChange,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [pan, setPan] = useState({ x: 20, y: 15 });
  const [zoom, setZoom] = useState(1.0);
  const [draggingBus, setDraggingBus] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0, origX: 0, origY: 0 });
  const [playing, setPlaying] = useState(false);

  const busMap = useMemo(() => {
    const m = new Map<string, BusModel>();
    scenario.buses.forEach((b) => m.set(b.bus_id, b));
    return m;
  }, [scenario.buses]);

  const busResMap = useMemo(() => {
    const m = new Map<string, BusStepResult>();
    step?.buses.forEach((b) => m.set(b.bus_id, b));
    return m;
  }, [step]);

  const brResMap = useMemo(() => {
    const m = new Map<string, BranchStepResult>();
    step?.branches.forEach((br) => m.set(br.branch_id, br));
    return m;
  }, [step]);

  // Auto-stop playback when switching back to single-point
  useEffect(() => {
    if (!isTimeSeries) setPlaying(false);
  }, [isTimeSeries]);

  useEffect(() => {
    if (!playing || !isTimeSeries || timestamps.length <= 1) return;
    const timer = window.setInterval(() => {
      onStepChange((stepIndex + 1) % timestamps.length);
    }, 800);
    return () => window.clearInterval(timer);
  }, [playing, isTimeSeries, timestamps.length, stepIndex, onStepChange]);

  const fitToView = () => {
    if (!svgRef.current || scenario.buses.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const xs = scenario.buses.map((b) => b.x);
    const ys = scenario.buses.map((b) => b.y);
    const minX = Math.min(...xs) - 110;
    const maxX = Math.max(...xs) + 110;
    const minY = Math.min(...ys) - 90;
    const maxY = Math.max(...ys) + 120;
    const w = Math.max(maxX - minX, 300);
    const h = Math.max(maxY - minY, 260);
    const scale = Math.min(rect.width / w, rect.height / h, 1.35);
    const nx = (rect.width - w * scale) / 2 - minX * scale;
    const ny = (rect.height - h * scale) / 2 - minY * scale;
    setZoom(Math.max(0.45, Math.min(scale, 1.4)));
    setPan({ x: nx, y: ny });
  };

  useEffect(() => {
    fitToView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario.buses.length]);

  const clientToWorld = (cx: number, cy: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (cx - rect.left - pan.x) / zoom,
      y: (cy - rect.top - pan.y) / zoom,
    };
  };

  const handleSvgMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('[data-node="bus"]')) return;
    if ((e.target as Element).closest('[data-edge="branch"]')) return;
    setPanning(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, origX: pan.x, origY: pan.y };
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (draggingBus) {
      const world = clientToWorld(e.clientX, e.clientY);
      onMoveBus(draggingBus, Math.round(world.x), Math.round(world.y));
    } else if (panning) {
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      setPan({ x: dragStartRef.current.origX + dx, y: dragStartRef.current.origY + dy });
    }
  };

  const handleMouseUp = () => {
    setDraggingBus(null);
    setPanning(false);
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    setZoom((z) => Math.max(0.35, Math.min(2.4, z * factor)));
  };

  const isPu = unitSystem === 'pu';
  const slackBus = scenario.buses.find((b) => b.bus_type === 'SLACK');

  return (
    <div className="canvas-wrapper">
      {/* Top-left Zoom Controls */}
      <div className="canvas-toolbar">
        <button className="btn btn-sm" onClick={() => setZoom((z) => Math.min(2.4, z * 1.18))} title="放大">
          <ZoomIn size={14} />
        </button>
        <button className="btn btn-sm" onClick={() => setZoom((z) => Math.max(0.35, z / 1.18))} title="缩小">
          <ZoomOut size={14} />
        </button>
        <button className="btn btn-sm" onClick={fitToView} title="自适应视图">
          <Maximize2 size={14} /> 自适应
        </button>
      </div>

      {/* Top-right Legend */}
      <div className="canvas-legend">
        <div className="legend-item">
          <span className="legend-dot" style={{ background: '#f59e0b' }} />
          PCC / 平衡节点
        </div>
        <div className="legend-item">
          <span className="legend-dot" style={{ background: '#10b981' }} />
          PV 节点
        </div>
        <div className="legend-item">
          <span className="legend-dot" style={{ background: '#38bdf8' }} />
          PQ 节点
        </div>
        <div className="legend-item">
          <span className="legend-dot" style={{ background: '#8b5cf6' }} />
          数据已覆盖
        </div>
        <div className="legend-item">
          <span className="legend-dot" style={{ background: '#f43f5e' }} />
          电压越限
        </div>
      </div>

      <svg
        ref={svgRef}
        width="100%"
        height="100%"
        style={{ cursor: panning ? 'grabbing' : draggingBus ? 'move' : 'grab' }}
        onMouseDown={handleSvgMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
      >
        <defs>
          <filter id="glow-amber" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="glow-selected" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* External Main Grid emblem connected to PCC / Slack */}
          {slackBus && (
            <g transform={`translate(${slackBus.x - 105}, ${slackBus.y})`}>
              <line x1={38} y1={0} x2={82} y2={0} stroke="#f59e0b" strokeWidth={3} strokeDasharray="4 3" />
              <rect
                x={-36}
                y={-26}
                width={74}
                height={52}
                rx={8}
                fill="#1e1b13"
                stroke="#f59e0b"
                strokeWidth={1.8}
              />
              <text x={1} y={-6} textAnchor="middle" fill="#fbbf24" fontSize={11} fontWeight={700}>
                主电网
              </text>
              <text x={1} y={10} textAnchor="middle" fill="#cbd5e1" fontSize={9.5}>
                Main Grid
              </text>
              <text x={1} y={21} textAnchor="middle" fill="#94a3b8" fontSize={8.5}>
                {slackBus.base_kv} kV
              </text>
            </g>
          )}

          {/* Branches */}
          {scenario.branches.map((br: BranchModel) => {
            const bf = busMap.get(br.from_bus);
            const bt = busMap.get(br.to_bus);
            if (!bf || !bt) return null;

            const res = brResMap.get(br.branch_id);
            const isSelected = selectedBranchId === br.branch_id;
            const pFrom = res?.p_from_kw ?? 0;
            const reversed = pFrom < -1e-4;
            const x1 = reversed ? bt.x : bf.x;
            const y1 = reversed ? bt.y : bf.y;
            const x2 = reversed ? bf.x : bt.x;
            const y2 = reversed ? bf.y : bt.y;

            const mx = (bf.x + bt.x) / 2;
            const my = (bf.y + bt.y) / 2;
            const angleDeg = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
            const loading = res?.loading_pct ?? 0;

            let strokeColor = '#475569';
            if (br.in_service) {
              if (br.is_pcc_feeder) strokeColor = '#f59e0b';
              else if (loading > 85) strokeColor = '#f43f5e';
              else if (loading > 60) strokeColor = '#fbbf24';
              else strokeColor = '#38bdf8';
            }

            const pFlowLabel = res
              ? isPu
                ? `${Math.abs(res.p_from_pu).toFixed(3)} pu`
                : `${Math.abs(res.p_from_kw).toFixed(0)} kW`
              : '';

            return (
              <g
                key={br.branch_id}
                data-edge="branch"
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectBranch(br.branch_id);
                }}
              >
                {/* Wide invisible hit target */}
                <line x1={bf.x} y1={bf.y} x2={bt.x} y2={bt.y} stroke="transparent" strokeWidth={18} />

                {/* Base line */}
                <line
                  x1={bf.x}
                  y1={bf.y}
                  x2={bt.x}
                  y2={bt.y}
                  stroke={isSelected ? '#e0f2fe' : strokeColor}
                  strokeWidth={br.is_pcc_feeder ? 5 : isSelected ? 4 : 2.6}
                  strokeOpacity={br.in_service ? 0.35 : 0.45}
                  strokeDasharray={br.in_service ? undefined : '6 6'}
                  filter={br.is_pcc_feeder ? 'url(#glow-amber)' : undefined}
                />

                {/* Animated active power flow dash */}
                {br.in_service && Math.abs(pFrom) > 0.1 && (
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={strokeColor}
                    strokeWidth={br.is_pcc_feeder ? 3.2 : 2.2}
                    className="animated-flow"
                  />
                )}

                {/* Directional arrow at midpoint */}
                {br.in_service && Math.abs(pFrom) > 0.1 && (
                  <g transform={`translate(${mx}, ${my}) rotate(${angleDeg})`}>
                    <polygon points="7,0 -4,-4.5 -4,4.5" fill={strokeColor} />
                  </g>
                )}

                {/* Midpoint info pill */}
                <g transform={`translate(${mx}, ${my - (br.is_pcc_feeder ? 19 : 14)})`}>
                  <rect
                    x={br.is_pcc_feeder ? -48 : -34}
                    y={-10}
                    width={br.is_pcc_feeder ? 96 : 68}
                    height={18}
                    rx={4}
                    fill={br.is_pcc_feeder ? '#2b1e0a' : '#0f172a'}
                    stroke={isSelected ? '#38bdf8' : br.is_pcc_feeder ? '#f59e0b' : '#273549'}
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={2.5}
                    textAnchor="middle"
                    fill={br.in_service ? (br.is_pcc_feeder ? '#fbbf24' : '#cbd5e1') : '#94a3b8'}
                    fontSize={9.5}
                    fontWeight={br.is_pcc_feeder ? 700 : 500}
                  >
                    {br.in_service
                      ? br.is_pcc_feeder
                        ? `PCC馈线 ${pFlowLabel}`
                        : `${pFlowLabel}`
                      : `${br.branch_id} (断开)`}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Buses */}
          {scenario.buses.map((bus: BusModel) => {
            const res = busResMap.get(bus.bus_id);
            const isSelected = selectedBusId === bus.bus_id;
            const vPu = res?.v_pu ?? bus.default_v_pu;
            const vCol = voltageColor(
              vPu,
              bus.v_min_pu || scenario.solver_settings.v_min_pu,
              bus.v_max_pu || scenario.solver_settings.v_max_pu
            );
            const typeCol = busTypeStroke(bus.bus_type);
            const qLimited = res && res.q_limit_status !== 'OK';

            return (
              <g
                key={bus.bus_id}
                data-node="bus"
                transform={`translate(${bus.x}, ${bus.y})`}
                style={{ cursor: 'pointer' }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  onSelectBus(bus.bus_id);
                  setDraggingBus(bus.bus_id);
                }}
              >
                {/* Selection halo */}
                {isSelected && (
                  <circle
                    r={32}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth={2.2}
                    strokeDasharray="4 3"
                    filter="url(#glow-selected)"
                  />
                )}

                {/* Outer voltage status ring */}
                <circle r={24} fill="#0f172a" stroke={vCol} strokeWidth={3.2} />

                {/* Inner bus type fill */}
                <circle r={19} fill="#172033" stroke={typeCol} strokeWidth={1.6} />

                {/* Bus ID */}
                <text x={0} y={-2} textAnchor="middle" fill="#f8fafc" fontSize={11.5} fontWeight={700}>
                  {bus.bus_id}
                </text>
                <text x={0} y={10.5} textAnchor="middle" fill={typeCol} fontSize={8.5} fontWeight={700}>
                  {qLimited ? 'PV→PQ' : bus.bus_type}
                </text>

                {/* Override indicator dot */}
                {res?.is_overridden && (
                  <circle cx={19} cy={-17} r={5.5} fill="#8b5cf6" stroke="#0f172a" strokeWidth={1.5}>
                    <title>用户数据已覆盖默认值</title>
                  </circle>
                )}

                {/* Bus Name above */}
                <text x={0} y={-30} textAnchor="middle" fill="#cbd5e1" fontSize={10.5} fontWeight={600}>
                  {bus.name.length > 12 ? bus.name.slice(0, 12) + '…' : bus.name}
                </text>

                {/* Live telemetry card below bus */}
                {res && (
                  <g transform="translate(0, 34)">
                    <rect
                      x={-54}
                      y={-4}
                      width={108}
                      height={34}
                      rx={5}
                      fill="rgba(15, 23, 42, 0.92)"
                      stroke={res.v_violation !== 'OK' ? '#f43f5e' : '#26354d'}
                      strokeWidth={1}
                    />
                    <text x={0} y={9} textAnchor="middle" fill={vCol} fontSize={10} fontWeight={700}>
                      {isPu ? `V=${res.v_pu.toFixed(4)} pu` : `V=${res.v_kv.toFixed(3)} kV`}
                    </text>
                    <text x={0} y={23} textAnchor="middle" fill="#94a3b8" fontSize={9}>
                      {isPu
                        ? `P=${res.p_pu.toFixed(3)}  I=${res.i_pu.toFixed(3)}`
                        : `P=${res.p_kw.toFixed(0)}kW  I=${res.i_a.toFixed(1)}A`}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* Time-Series Playback Bar */}
      {isTimeSeries && timestamps.length > 1 && (
        <div className="playback-bar">
          <button
            className="btn btn-sm"
            onClick={() => onStepChange((stepIndex - 1 + timestamps.length) % timestamps.length)}
            title="上一时刻"
          >
            <SkipBack size={13} />
          </button>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => setPlaying((p) => !p)}
            title={playing ? '暂停播放' : '自动播放时序潮流'}
          >
            {playing ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => onStepChange((stepIndex + 1) % timestamps.length)}
            title="下一时刻"
          >
            <SkipForward size={13} />
          </button>

          <input
            type="range"
            className="playback-slider"
            min={0}
            max={timestamps.length - 1}
            value={stepIndex}
            onChange={(e) => onStepChange(Number(e.target.value))}
          />

          <div style={{ minWidth: 110, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
            <span style={{ color: '#38bdf8', fontWeight: 700 }}>{timestamps[stepIndex]}</span>
            <span style={{ color: '#64748b', marginLeft: 6, fontSize: 11 }}>
              ({stepIndex + 1}/{timestamps.length})
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
