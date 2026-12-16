"""Three-way optimistic merge for trip payloads."""
from __future__ import annotations

import copy
from typing import Any

TOP_SCALAR_KEYS = (
    "title",
    "destination",
    "destinations",
    "stayDays",
    "routeMode",
    "startDate",
    "endDate",
    "people",
    "style",
    "companions",
    "summary",
    "notes",
    "tips",
    "budget",
    "pack",
    "reminds",
)


def merge_trip_payload(
    base: dict[str, Any] | None,
    server: dict[str, Any],
    client: dict[str, Any],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """
    Merge `client` into `server` using optional `base` snapshot.
    Non-overlapping day/field edits merge automatically; overlapping edits emit conflicts.
    """
    merged = copy.deepcopy(server)
    conflicts: list[dict[str, Any]] = []

    if base is None:
        # Without base snapshot, detect top-level/day differences as conflicts unless identical
        for k in TOP_SCALAR_KEYS:
            sv = server.get(k)
            cv = client.get(k)
            if cv is not None and cv != sv:
                if sv in (None, "", [], {}):
                    merged[k] = copy.deepcopy(cv)
                else:
                    conflicts.append({"scope": "field", "key": k, "server": sv, "client": cv})
        s_days = server.get("days") or []
        c_days = client.get("days") or []
        max_d = max(len(s_days), len(c_days))
        out_days: list[Any] = []
        for i in range(max_d):
            sd = s_days[i] if i < len(s_days) else None
            cd = c_days[i] if i < len(c_days) else None
            if sd == cd:
                if sd is not None:
                    out_days.append(copy.deepcopy(sd))
            elif sd is None and cd is not None:
                out_days.append(copy.deepcopy(cd))
            elif cd is None and sd is not None:
                out_days.append(copy.deepcopy(sd))
            else:
                conflicts.append({"scope": "day", "day_index": i, "server": sd, "client": cd})
                out_days.append(copy.deepcopy(sd))
        merged["days"] = out_days
        return merged, conflicts

    # 3-way top-level merge
    for k in TOP_SCALAR_KEYS:
        bv = base.get(k)
        sv = server.get(k)
        cv = client.get(k)
        if cv == sv:
            continue
        if sv == bv:
            if k in client:
                merged[k] = copy.deepcopy(cv)
        elif cv == bv:
            merged[k] = copy.deepcopy(sv)
        else:
            conflicts.append({"scope": "field", "key": k, "base": bv, "server": sv, "client": cv})

    # 3-way day-level merge
    b_days = base.get("days") or []
    s_days = server.get("days") or []
    c_days = client.get("days") or []
    max_d = max(len(b_days), len(s_days), len(c_days))
    out_days = []
    for i in range(max_d):
        bd = b_days[i] if i < len(b_days) else None
        sd = s_days[i] if i < len(s_days) else None
        cd = c_days[i] if i < len(c_days) else None
        if sd == cd:
            if sd is not None:
                out_days.append(copy.deepcopy(sd))
        elif sd == bd:
            if cd is not None:
                out_days.append(copy.deepcopy(cd))
        elif cd == bd:
            if sd is not None:
                out_days.append(copy.deepcopy(sd))
        else:
            conflicts.append(
                {"scope": "day", "day_index": i, "base": bd, "server": sd, "client": cd}
            )
            if sd is not None:
                out_days.append(copy.deepcopy(sd))
            elif cd is not None:
                out_days.append(copy.deepcopy(cd))

    merged["days"] = out_days
    return merged, conflicts
