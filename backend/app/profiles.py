from __future__ import annotations

import math
from typing import List
from .models import ProfileCategory

# Typical 24-hour normalized profiles (00:00 .. 23:00)
DEFAULT_24H_TIMESTAMPS: List[str] = [f"{h:02d}:00" for h in range(24)]

# Normalized residential / mixed distribution load curve (mean ~ 0.72, peak 1.0 at 19:00-20:00)
_LOAD_24H = [
    0.55, 0.50, 0.46, 0.44, 0.45, 0.50,
    0.62, 0.74, 0.80, 0.78, 0.76, 0.79,
    0.82, 0.77, 0.74, 0.75, 0.80, 0.89,
    0.96, 1.00, 0.97, 0.88, 0.75, 0.63,
]

# Commercial / industrial daytime load curve (peak 1.0 at 10:00-15:00)
_COMMERCIAL_24H = [
    0.35, 0.32, 0.30, 0.30, 0.32, 0.38,
    0.52, 0.72, 0.90, 0.98, 1.00, 0.96,
    0.88, 0.94, 0.99, 0.97, 0.92, 0.82,
    0.68, 0.58, 0.50, 0.45, 0.40, 0.37,
]

# Clear-sky photovoltaic generation curve (peak 1.0 at 12:00-13:00, 0 at night)
_PV_GEN_24H = [
    0.00, 0.00, 0.00, 0.00, 0.00, 0.02,
    0.10, 0.28, 0.50, 0.72, 0.88, 0.97,
    1.00, 0.96, 0.86, 0.70, 0.48, 0.24,
    0.06, 0.00, 0.00, 0.00, 0.00, 0.00,
]

# Battery energy storage dispatch profile: charge (-0.5) midday, discharge (+1.0) evening peak
_STORAGE_24H = [
    0.10, 0.05, 0.00, 0.00, 0.00, 0.05,
    0.15, 0.20, 0.00, -0.25, -0.45, -0.55,
    -0.60, -0.50, -0.30, 0.00, 0.25, 0.60,
    0.90, 1.00, 0.85, 0.55, 0.30, 0.15,
]


def _interp_periodic(curve: List[float], hour_frac: float) -> float:
    n = len(curve)
    h = hour_frac % n
    i0 = int(math.floor(h)) % n
    i1 = (i0 + 1) % n
    frac = h - math.floor(h)
    return curve[i0] * (1.0 - frac) + curve[i1] * frac


def _parse_hour_fraction(ts: str, step_idx: int, total_steps: int) -> float:
    """Try to parse HH:MM from timestamp string, otherwise map step linearly across 24h."""
    text = ts.strip()
    # Look for HH:MM pattern (e.g. "08:30" or "2026-01-01 08:30:00")
    parts = text.replace("T", " ").split(" ")
    for token in reversed(parts):
        if ":" in token:
            sub = token.split(":")
            try:
                hh = float(sub[0])
                mm = float(sub[1]) if len(sub) > 1 else 0.0
                ss = float(sub[2]) if len(sub) > 2 else 0.0
                return hh + mm / 60.0 + ss / 3600.0
            except ValueError:
                pass
    if total_steps <= 1:
        return 12.0
    return (step_idx / float(total_steps)) * 24.0


def get_profile_multiplier(
    category: ProfileCategory,
    timestamp: str,
    step_idx: int,
    total_steps: int,
) -> float:
    if category == "flat":
        return 1.0
    hour_frac = _parse_hour_fraction(timestamp, step_idx, total_steps)
    if category == "load":
        return _interp_periodic(_LOAD_24H, hour_frac)
    if category == "commercial":
        return _interp_periodic(_COMMERCIAL_24H, hour_frac)
    if category == "pv_gen":
        return _interp_periodic(_PV_GEN_24H, hour_frac)
    if category == "storage":
        return _interp_periodic(_STORAGE_24H, hour_frac)
    return 1.0
