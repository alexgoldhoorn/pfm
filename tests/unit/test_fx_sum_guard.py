"""Guard: no sum of ``total_amount`` across rows without converting to EUR.

``total_amount`` is in each transaction's own currency. Adding rows of
different currencies as if they were euros made the implied-cash
reconciliation thousands off for months, unnoticed. Every ``+= …total_amount``
or ``sum(…total_amount…)`` in ``portf_manager/`` and ``portf_server/`` must go
through ``services.fx_convert.amount_eur``, or be listed below with the reason
it is safe (one asset's own rows, already-converted rows, not a sum of rows).
"""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCANNED = ("portf_manager", "portf_server")

# (path, enclosing function, summed target or "sum") -> why it is safe.
ALLOWED: dict[tuple[str, str, str], str] = {
    (
        "portf_manager/cli.py",
        "PortfolioManagerCLI.show_portfolio_value",
        "pos[asset_id]['cost_basis']",
    ): "per-asset cost basis, shown in the asset's own currency",
    (
        "portf_manager/models.py",
        "Asset.calculate_average_cost",
        "total_cost",
    ): "one asset's buys, average cost in that asset's currency",
    (
        "portf_manager/models.py",
        "Asset.calculate_total_dividends",
        "total_dividends",
    ): "one asset's dividends (legacy model), in that asset's currency",
    (
        "portf_manager/models.py",
        "Portfolio._get_assets_with_positions",
        "position['total_cost']",
    ): "per-asset position cost in the asset's currency",
    (
        "portf_server/routers/imports.py",
        "_save_import",
        "total_amount",
    ): "adds one row's fees to that row's own total, not a sum of rows",
}


def _qualname(stack: list[ast.AST]) -> str:
    return ".".join(
        n.name
        for n in stack
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
    )


def _scan_source(src: str, rel: str) -> list[tuple[str, str, str, int]]:
    """``(path, function, target, line)`` of each unconverted sum in *src*."""
    out = []

    def visit(node: ast.AST, stack: list[ast.AST]) -> None:
        hit = None
        if isinstance(node, ast.AugAssign) and isinstance(node.op, ast.Add):
            seg = ast.get_source_segment(src, node.value) or ""
            target = ast.get_source_segment(src, node.target) or ""
            if "total_amount" in seg or target == "total_amount":
                hit = (target.replace('"', "'"), seg)
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "sum"
        ):
            seg = ast.get_source_segment(src, node) or ""
            if "total_amount" in seg:
                hit = ("sum", seg)
        if hit and "amount_eur(" not in hit[1]:
            out.append((rel, _qualname(stack), hit[0], node.lineno))
        for child in ast.iter_child_nodes(node):
            visit(child, stack + [node])

    visit(ast.parse(src), [])
    return out


def _findings() -> list[tuple[str, str, str, int]]:
    """Unconverted sums across ``portf_manager/`` and ``portf_server/``."""
    out = []
    for top in SCANNED:
        for path in sorted((ROOT / top).rglob("*.py")):
            src = path.read_text(encoding="utf-8")
            if "total_amount" in src:
                out += _scan_source(src, path.relative_to(ROOT).as_posix())
    return out


def test_scanner_catches_both_shapes_and_accepts_the_helper():
    src = (
        "def f(txns, fx):\n"
        "    t = 0\n"
        "    for tx in txns:\n"
        "        t += float(tx['total_amount'])\n"
        "    s = sum(tx.get('total_amount') or 0 for tx in txns)\n"
        "    ok = sum(amount_eur(tx, fx) for tx in txns)\n"
        "    for tx in txns:\n"
        "        ok += amount_eur(tx, fx)\n"
    )
    found = [(fn, target, line) for _, fn, target, line in _scan_source(src, "x")]
    assert found == [("f", "t", 4), ("f", "sum", 5)]


def test_every_total_amount_sum_converts_to_eur():
    bad = [
        f"{p}:{line} in {fn or '<module>'}: {target}"
        for p, fn, target, line in _findings()
        if (p, fn, target) not in ALLOWED
    ]
    assert not bad, (
        "Sum of total_amount without FX: route it through "
        "services.fx_convert.amount_eur, or add it to ALLOWED with a reason:\n"
        + "\n".join(bad)
    )


def test_allowlist_has_no_stale_entries():
    found = {(p, fn, target) for p, fn, target, _ in _findings()}
    stale = [k for k in ALLOWED if k not in found]
    assert not stale, f"ALLOWED entries no longer match any code: {stale}"


def test_every_allowlist_entry_has_a_reason():
    assert all(reason.strip() for reason in ALLOWED.values())
