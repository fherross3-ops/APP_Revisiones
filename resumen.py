#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Genera resúmenes accionables a partir de los CSV del parser.
Protección activada: maneja casos donde longitud_m = 0 sin generar NaN o inf.
"""
import argparse
import sys
from pathlib import Path
import pandas as pd
import numpy as np

def _leer_csv(path: Path) -> pd.DataFrame:
    if not path.exists():
        sys.exit(f"Falta {path}. Corre parser_pdf.py primero.")
    return pd.read_csv(path, encoding="utf-8-sig", dtype=str)

def _num(s: pd.Series) -> pd.Series:
    return pd.to_numeric(s, errors="coerce").fillna(0)

def cargar(root: Path, desde: str | None, hasta: str | None):
    det = _leer_csv(root / "_detalle.csv")
    defs = _leer_csv(root / "_defectos.csv")
    are = _leer_csv(root / "_areas.csv")
    tot = _leer_csv(root / "_totales.csv")
    
    det["fecha"] = det["fecha_inicio"].str.slice(0, 10)
    if desde: det = det[det["fecha"] >= desde]
    if hasta: det = det[det["fecha"] <= hasta]
        
    ids = set(det["id_revision"])
    defs = defs[defs["id_revision"].isin(ids)]
    are = are[are["id_revision"].isin(ids)]
    tot = tot[tot["id_revision"].isin(ids)]
    
    for c in ("longitud_m", "puntos_header", "puntos_100m", "puntos_100m2", "defectos_total", "ancho_pza", "ancho_min", "ancho_max"):
        det[c] = _num(det[c])
        
    are["pts_por_defecto"] = _num(are["pts_por_defecto"]).fillna(0).astype(int)
    are["frecuencia"] = _num(are["frecuencia"]).fillna(0).astype(int)
    return det, defs, are, tot

def _ponderado_100m2(df: pd.DataFrame, group_col: str) -> pd.Series:
    d = df.copy()
    d["_pts_x_m"] = d["puntos_100m2"] * d["longitud_m"]
    g = d.groupby(group_col)
    suma_metros = g["longitud_m"].sum()
    # Si la suma de metros es 0, usamos el promedio simple para evitar NaN
    return np.where(suma_metros > 0, (g["_pts_x_m"].sum() / suma_metros).round(4), g["puntos_100m2"].mean().round(4))

def _puntos_100m_pond(df: pd.DataFrame, group_col: str) -> pd.Series:
    g = df.groupby(group_col)
    suma_metros = g["longitud_m"].sum()
    # Si la suma de metros es 0, usamos el promedio simple de puntos_100m para evitar inf
    return np.where(suma_metros > 0, (g["puntos_header"].sum() / (suma_metros / 100)).round(4), g["puntos_100m"].mean().round(4))

def _top_defecto_por(det: pd.DataFrame, are: pd.DataFrame, grupo: str) -> tuple:
    if are.empty: return pd.Series(dtype=str), pd.Series(dtype=str)
    a = are.merge(det[["id_revision", grupo]], on="id_revision", how="left")
    a["defecto_fmt"] = a["codigo"].fillna("") + " - " + a["defecto"].fillna("")
    
    f_freq = (a.groupby([grupo, "defecto_fmt"])["frecuencia"].sum().reset_index()
               .sort_values([grupo, "frecuencia"], ascending=[True, False]).groupby(grupo).first()["defecto_fmt"])
    f_pts = (a.groupby([grupo, "defecto_fmt"])["pts_por_defecto"].sum().reset_index()
              .sort_values([grupo, "pts_por_defecto"], ascending=[True, False]).groupby(grupo).first()["defecto_fmt"])
    return f_freq, f_pts

def _area_top_por(det: pd.DataFrame, are: pd.DataFrame, grupo: str) -> pd.Series:
    if are.empty: return pd.Series(dtype=str)
    a = are.merge(det[["id_revision", grupo]], on="id_revision", how="left")
    return (a.groupby([grupo, "area"])["pts_por_defecto"].sum().reset_index()
             .sort_values([grupo, "pts_por_defecto"], ascending=[True, False]).groupby(grupo).first()["area"])

def _alerta(n_rev: int, pts_100m2_pond: float) -> str:
    if n_rev < 3: return "POCO_DATO"
    if pts_100m2_pond is not None and pts_100m2_pond > 30: return "FUERA_DE_RANGO"
    return "OK"

def resumen_telar(det: pd.DataFrame, are: pd.DataFrame) -> pd.DataFrame:
    g = det.groupby("telar")
    base = pd.DataFrame({
        "n_revisiones": g.size(), 
        "metros_totales": g["longitud_m"].sum(),
        "puntos_total": g["puntos_header"].sum(), 
        "defectos_total": g["defectos_total"].sum(),
        "puntos_100m2_mean": g["puntos_100m2"].mean().round(4),
    })
    base["puntos_100m2_pond"] = _ponderado_100m2(det, "telar")
    base["puntos_100m_pond"] = _puntos_100m_pond(det, "telar")
    base["cuadra_pct"] = det.groupby("telar")["cuadra"].apply(lambda s: (s == "OK").mean() * 100).round(1)
    
    top_freq, top_pts = _top_defecto_por(det, are, "telar")
    base["top_defecto_freq"] = top_freq
    base["top_defecto_pts"] = top_pts
    base["top_area"] = _area_top_por(det, are, "telar")
    
    base = base.sort_values("puntos_total", ascending=False)
    base.insert(0, "rank_peor", range(1, len(base) + 1))
    base["alerta"] = [_alerta(int(n), float(p) if pd.notna(p) else None) for n, p in zip(base["n_revisiones"], base["puntos_100m2_pond"])]
    return base.reset_index()

def resumen_estilo(det: pd.DataFrame, are: pd.DataFrame) -> pd.DataFrame:
    g = det.groupby("estilo")
    base = pd.DataFrame({
        "n_revisiones": g.size(), 
        "metros_totales": g["longitud_m"].sum(),
        "puntos_total": g["puntos_header"].sum(), 
        "puntos_100m2_mean": g["puntos_100m2"].mean().round(4),
        "telares_distintos": g["telar"].nunique(),
    })
    base["puntos_100m2_pond"] = _ponderado_100m2(det, "estilo")
    base["puntos_100m_pond"] = _puntos_100m_pond(det, "estilo")
    
    top_freq, top_pts = _top_defecto_por(det, are, "estilo")
    base["top_defecto_freq"] = top_freq
    base["top_defecto_pts"] = top_pts
    
    base = base.sort_values("puntos_100m2_pond", ascending=False)
    base.insert(0, "rank_calidad", range(1, len(base) + 1))
    base["alerta"] = [_alerta(int(n), float(p) if pd.notna(p) else None) for n, p in zip(base["n_revisiones"], base["puntos_100m2_pond"])]
    return base.reset_index()

def resumen_area(are: pd.DataFrame) -> pd.DataFrame:
    if are.empty:
        return pd.DataFrame(columns=["area", "frecuencia", "pts_total", "pts_100m2_prom", "pct_del_total"])
    are = are.copy()
    are["pts_100m2"] = _num(are["pts_100m2"])
    base = (are.groupby("area").agg(
        frecuencia=("frecuencia", "sum"), pts_total=("pts_por_defecto", "sum"),
        pts_100m2_prom=("pts_100m2", "mean"), n_filas=("area", "size"),
    ).reset_index())
    base["pts_100m2_prom"] = base["pts_100m2_prom"].round(4)
    total = base["pts_total"].sum() or 1
    base["pct_del_total"] = (base["pts_total"] / total * 100).round(2)
    return base.sort_values("pts_total", ascending=False)

def resumen_top_defectos(are: pd.DataFrame, det: pd.DataFrame, top_n: int = 20) -> pd.DataFrame:
    if are.empty: return pd.DataFrame()
    a = are.merge(det[["id_revision", "telar"]], on="id_revision", how="left")
    out = (a.groupby(["area", "codigo", "defecto"]).agg(
        frecuencia_total=("frecuencia", "sum"), pts_total=("pts_por_defecto", "sum"),
        telares_afectados=("telar", lambda s: s.nunique()), lotes_afectados=("id_revision", "nunique"),
    ).reset_index())
    out["defecto_fmt"] = out["codigo"].fillna("") + " - " + out["defecto"].fillna("")
    out = out.sort_values("pts_total", ascending=False).head(top_n)
    out.insert(0, "rank", range(1, len(out) + 1))
    return out[["rank", "area", "codigo", "defecto_fmt", "frecuencia_total", "pts_total", "telares_afectados", "lotes_afectados"]]

def resumen_top_lotes(det: pd.DataFrame, n: int = 10) -> pd.DataFrame:
    cols = ["id_revision", "fecha", "telar", "estilo", "referencia", "burro", "longitud_m", "puntos_header", "puntos_100m", "puntos_100m2", "defectos_total", "ancho_pza", "fecha_inicio"]
    d = det[cols].copy()
    d["puntos_100m2"] = _num(d["puntos_100m2"])
    d = d.sort_values("puntos_100m2", ascending=False).head(n)
    d.insert(0, "rank", range(1, len(d) + 1))
    return d

def resumen_diario(det: pd.DataFrame) -> pd.DataFrame:
    g = det.groupby("fecha")
    base = pd.DataFrame({
        "n_revisiones": g.size(), 
        "metros_totales": g["longitud_m"].sum(),
        "puntos_total": g["puntos_header"].sum(), 
        "puntos_100m2_mean": g["puntos_100m2"].mean().round(4),
    })
    base["puntos_100m2_pond"] = _ponderado_100m2(det, "fecha")
    base["puntos_100m_pond"] = _puntos_100m_pond(det, "fecha")
    return base.reset_index()

def main():
    ap = argparse.ArgumentParser(description="Resúmenes por telar/estilo/área a partir de los CSV del parser.")
    ap.add_argument("--out", default="output", help="Carpeta donde están los CSV del parser")
    ap.add_argument("--desde", help="YYYY-MM-DD")
    ap.add_argument("--hasta", help="YYYY-MM-DD")
    ap.add_argument("--top-lotes", type=int, default=10)
    ap.add_argument("--min-rev", type=int, default=1)
    args = ap.parse_args()

    root = Path(args.out)
    det, defs, are, tot = cargar(root, args.desde, args.hasta)
    if det.empty: sys.exit("No hay datos para el rango indicado.")

    det = det.merge(tot[["id_revision", "cuadra"]], on="id_revision", how="left")

    r_telar = resumen_telar(det, are)
    r_estilo = resumen_estilo(det, are)
    r_area = resumen_area(are)
    r_topdef = resumen_top_defectos(are, det)
    r_lotes = resumen_top_lotes(det, n=args.top_lotes)
    r_diario = resumen_diario(det)

    if args.min_rev > 1:
        r_telar = r_telar[r_telar["n_revisiones"] >= args.min_rev].copy()
        r_telar["rank_peor"] = range(1, len(r_telar) + 1)
        r_estilo = r_estilo[r_estilo["n_revisiones"] >= args.min_rev].copy()
        r_estilo["rank_calidad"] = range(1, len(r_estilo) + 1)

    salidas = {
        "resumen_telar.csv": r_telar, "resumen_estilo.csv": r_estilo, "resumen_area.csv": r_area,
        "resumen_top_defectos.csv": r_topdef, "resumen_top_lotes.csv": r_lotes, "resumen_diario.csv": r_diario,
    }
    
    print("\nArchivos generados:")
    for nombre, df in salidas.items():
        df.to_csv(root / nombre, index=False, encoding="utf-8-sig")
        print(f"  ✓ {nombre:30s}  {len(df)} filas")

    try:
        xlsx = root / "autocoretotal_resumen.xlsx"
        with pd.ExcelWriter(xlsx, engine="openpyxl") as w:
            r_telar.to_excel(w, sheet_name="telares", index=False)
            r_estilo.to_excel(w, sheet_name="estilos", index=False)
            r_area.to_excel(w, sheet_name="areas", index=False)
            r_topdef.to_excel(w, sheet_name="top_defectos", index=False)
            r_lotes.to_excel(w, sheet_name="top_lotes", index=False)
            r_diario.to_excel(w, sheet_name="diario", index=False)
        print(f"  ✓ {xlsx.name}")
    except Exception as e:
        print(f"  ⚠ no se pudo generar XLSX: {e}")

    print(f"\n{'=' * 60}")
    print(f"Top 5 telares por puntos_total (peor → mejor) [min_rev={args.min_rev}]")
    if not r_telar.empty:
        print(r_telar.head(5)[["rank_peor", "telar", "n_revisiones", "metros_totales", "puntos_total", "puntos_100m2_pond", "puntos_100m_pond", "alerta"]].to_string(index=False))

if __name__ == "__main__":
    main()
