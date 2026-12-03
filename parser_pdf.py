#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import argparse, csv, logging, re, shutil, sys
from pathlib import Path
import pandas as pd, pdfplumber

log = logging.getLogger("parser")

FIELD_PATTERNS = {
    "burro": r"Burro\s*#\s*:\s*(\d+)",
    "defectos_total": r"#Defectos\s*:\s*(\d+)",
    "longitud_m": r"Long\s*\(?m\)?\s*:\s*([\d.]+)",
    "referencia": r"Referencia\s*:\s*([\w-]+)",
    "puntos_header": r"#Puntos\s*:\s*(\d+)",
    "puntos_100m": r"#Puntos/100m\s*:\s*([\d.]+)",
    "estilo": r"ESTILO\s*:\s*(.+?)\s+(?:Calidad|Lote|Fecha|Telar|Puntos|Ancho)",
    "lote_cadena": r"Lote-Cadena\s*:\s*(\d+)",
    "lote": r"Lote(?:-Cadena)?\s*:\s*(\d{6})",
    "fecha_inicio": r"Fecha/hora\s+inicio\s*:\s*([\d-]+\s+[\d:]+)",
    "puntos_100m2": r"Puntos/100m2\s*:\s*([\d.]+)",
    "telar": r"Telar\s*:\s*(\d+)",
    "fecha_fin": r"Fecha/hora\s+fin\s*:\s*([\d-]+\s+[\d:]+)",
    "ancho_min": r"Ancho\s+m[ií]nima\s*(cm)\s*:\s*([\d.]+)",
    "inspector": r"Nombre\s+Inspector\s*:\s*(.+?)\s+Tiempo",
    "tiempo_inspeccion": r"Tiempo\s+Inspeccion\s*:\s*([\d:]+)",
    "ancho_max": r"Ancho\s+m[aá]ximo\s*(cm)\s*:\s*([\d.]+)",
    "ancho_pza": r"Ancho\s+Pza\s*(cm)\s*:\s*([\d.]+)",
    "total_puntos_tabla": r"Total\s+Puntos\s*:\s*(\d+)",
}

def parse_header(text: str) -> dict:
    text_norm = re.sub(r"\s+", " ", text)
    row = {}
    for k, pat in FIELD_PATTERNS.items():
        m = re.search(pat, text_norm, re.IGNORECASE)
        row[k] = m.group(1).strip() if m else ""
    if not row.get("lote") and row.get("lote_cadena"):
        row["lote"] = row["lote_cadena"][:6]
    return row

DEFECT_SETTINGS = [
    {"vertical_strategy": "text", "horizontal_strategy": "text", "text_x_tolerance": 2, "text_y_tolerance": 2},
    {"vertical_strategy": "lines", "horizontal_strategy": "lines"}, None
]

def _looks_like_defect_table(table) -> bool:
    if not table or not table[0]: return False
    header = " ".join(str(c) for c in table[0] if c).lower()
    return ("posicion" in header or "descripcion" in header) and "codigo" in header

def _looks_like_defect_row(r) -> bool:
    if not r or len(r) < 4: return False
    return str(r[0] or "").strip().isdigit() and (str(r[2] or "").strip().isdigit() if len(r) > 2 else False)

def _looks_like_defect_table_continued(t) -> bool:
    if not t or len(t) < 3: return False
    return sum(1 for r in t[:6] if _looks_like_defect_row(r)) >= 3

def _extract_defectos_from_tables(pdf) -> list:
    best = []
    for settings in DEFECT_SETTINGS:
        try:
            out = []
            for page in pdf.pages:
                tables = page.extract_tables(settings) if settings else page.extract_tables()
                for t in tables or []:
                    if not t or not t[0]: continue
                    data_rows = t[1:] if _looks_like_defect_table(t) else (t if _looks_like_defect_table_continued(t) else [])
                    for r in data_rows:
                        if not _looks_like_defect_row(r): continue
                        comentarios = " | ".join(str(c).strip() for c in r[6:] if c and str(c).strip()) if len(r) > 6 else ""
                        out.append({"posicion": str(r[0]).strip(), "puntos": str(r[1]).strip() if len(r)>1 and r[1] else "",
                                    "codigo": str(r[2]).strip() if len(r)>2 and r[2] else "", "descripcion": str(r[3]).strip() if len(r)>3 and r[3] else "",
                                    "long_defecto": str(r[4]).strip() if len(r)>4 and r[4] else "", "tot_puntos": str(r[5]).strip() if len(r)>5 and r[5] else "", "comentarios": comentarios})
            if len(out) > len(best): best = out
        except Exception: pass
    return best

def parse_defectos(pdf, text: str) -> tuple:
    rows = _extract_defectos_from_tables(pdf)
    return (rows, "tablas") if rows else ([], "fallo")

AREAS_NAME_RE = re.compile(r"\b(Costuras|EMPORIO|Hiland[eé]r[ií]a|MATERIA\s+PRIMA|Planta\s+Acabado|Procesos\s+H[uú]medos|Tejedur[ií]a)\b", re.IGNORECASE)
AREA_KEYS = ("costuras", "emporio", "hilanderia", "materia_prima", "planta_acabado", "procesos_humedos", "tejeduria")

def norm_area(s: str) -> str:
    s = s.lower().replace("á","a").replace("é","e").replace("í","i").replace("ó","o").replace("ú","u")
    s = " ".join(s.split())
    return {"costuras":"costuras","emporio":"emporio","hilanderia":"hilanderia","materia prima":"materia_prima","planta acabado":"planta_acabado","procesos humedos":"procesos_humedos","tejeduria":"tejeduria"}.get(s, s.replace(" ", "_"))

def _bloques_por_area(text: str):
    text = text.replace("\t", " ").replace("\xa0", " ")
    hits = [(m.group(1), m.start(), m.end()) for m in AREAS_NAME_RE.finditer(text)]
    for i, (area, _start, end) in enumerate(hits):
        yield area, text[end:hits[i+1][1] if i+1 < len(hits) else len(text)]

def parse_areas(text: str) -> list:
    rows = []
    for area, block in _bloques_por_area(text):
        for raw in block.split("\n"):
            line = raw.strip()
            if not line or line.lower().startswith(("frecuencia", "total", "observac", "pts", "metros")): continue
            m = re.match(r"^\s*(?:(\d+)\s*-\s*)?(.+?)\s+(\d+)\s+([\d.]+)\s+(?:(\d+)\s+)?(\d+)\s*$", line)
            if m and m.group(6):
                rows.append({"area": area, "codigo": m.group(1) or "", "defecto": m.group(2).strip(), "frecuencia": m.group(3), "pts_100m2": m.group(4), "metros_defectos": m.group(5) or "0", "pts_por_defecto": m.group(6)})
    return rows

def parse_area_totals(text: str) -> dict:
    out = {k: 0 for k in AREA_KEYS}
    for area, block in _bloques_por_area(text):
        key = norm_area(area)
        for line in block.split("\n"):
            mm = re.match(r"^\s*TOTAL\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s*$", line.strip(), re.IGNORECASE)
            if mm:
                try: out[key] = int(mm.group(4))
                except ValueError: pass
                break
    return out

def build_totales(detalle: dict, areas: list, pdf_totales: dict, n_defectos_capturados: int = 0) -> dict:
    calc = {k: 0 for k in AREA_KEYS}
    for a in areas:
        try: v = int(a["pts_por_defecto"])
        except (ValueError, TypeError): v = 0
        calc[norm_area(a["area"])] = calc.get(norm_area(a["area"]), 0) + v

    total_pdf = int(detalle.get("total_puntos_tabla") or 0)
    defectos_header = int(detalle.get("defectos_total") or 0)
    cuadra = "OK" if total_pdf == 0 and sum(calc.values()) == 0 else ("OK" if total_pdf == sum(calc.values()) else "NO")
    completos = "OK" if defectos_header == 0 or defectos_header == n_defectos_capturados else "NO"

    return {"puntos_header": detalle.get("puntos_header", ""), "defectos_header": defectos_header, "defectos_capturados": n_defectos_capturados,
            "defectos_completos": completos, "total_puntos_tabla": total_pdf, "pdf_pts_costuras": pdf_totales.get("costuras", 0),
            "pdf_pts_emporio": pdf_totales.get("emporio", 0), "pdf_pts_hilanderia": pdf_totales.get("hilanderia", 0),
            "pdf_pts_materia_prima": pdf_totales.get("materia_prima", 0), "pdf_pts_planta_acabado": pdf_totales.get("planta_acabado", 0),
            "pdf_pts_humedos": pdf_totales.get("procesos_humedos", 0), "pdf_pts_tejeduria": pdf_totales.get("tejeduria", 0),
            "pdf_suma": sum(pdf_totales.values()), "calc_pts_costuras": calc.get("costuras", 0), "calc_pts_emporio": calc.get("emporio", 0),
            "calc_pts_hilanderia": calc.get("hilanderia", 0), "calc_pts_materia_prima": calc.get("materia_prima", 0),
            "calc_pts_planta_acabado": calc.get("planta_acabado", 0), "calc_pts_humedos": calc.get("procesos_humedos", 0),
            "calc_pts_tejeduria": calc.get("tejeduria", 0), "calc_suma": sum(calc.values()), "cuadra": cuadra,
            "descuadre_pts": total_pdf - sum(calc.values()), "ancho_pza": detalle.get("ancho_pza", ""),
            "ancho_min": detalle.get("ancho_min", ""), "ancho_max": detalle.get("ancho_max", "")}

def id_from_filename(path: Path) -> str:
    m = re.search(r"id(\d+)\.pdf$", path.name) # ← CORREGIDO: Sin etiquetas HTML
    return m.group(1) if m else ""

def parse_one(path: Path):
    try:
        with pdfplumber.open(path) as pdf:
            text = "\n".join((p.extract_text() or "") for p in pdf.pages)
            detalle = parse_header(text)
            defectos, metodo_def = parse_defectos(pdf, text)
    except Exception as e:
        log.error("  ✗ %s → %s", path.name, e)
        return None

    areas = parse_areas(text)
    pdf_totales = parse_area_totals(text)
    totales = build_totales(detalle, areas, pdf_totales, len(defectos))
    rid = id_from_filename(path)
    
    for r in defectos: r["id_revision"] = rid
    for r in areas: r["id_revision"] = rid
    detalle["id_revision"] = rid
    detalle["archivo"] = str(path)
    totales["id_revision"] = rid
    totales["archivo"] = str(path)
    return detalle, defectos, areas, totales

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="output")
    ap.add_argument("--file", help="Procesar un solo PDF")
    ap.add_argument("--test-out", default="_test")
    ap.add_argument("--sync-dashboard", action="store_true")
    args = ap.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(levelname)-7s %(message)s")
    root = Path(args.test_out if args.file else args.out)
    root.mkdir(exist_ok=True)
    pdfs = [Path(args.file)] if args.file else list(root.rglob("*.pdf"))
    if not pdfs: sys.exit("No se encontraron PDFs")

    det_rows, def_rows, are_rows, tot_rows = [], [], [], []
    for p in pdfs:
        res = parse_one(p)
        if res:
            d, defs, a, t = res
            det_rows.append(d); def_rows.extend(defs); are_rows.extend(a); tot_rows.append(t)

    DETALLE_COLS = ["id_revision", "archivo", "burro", "referencia", "estilo", "lote", "lote_cadena", "telar", "longitud_m", "defectos_total", "puntos_header", "puntos_100m", "puntos_100m2", "ancho_pza", "ancho_min", "ancho_max", "fecha_inicio", "fecha_fin", "tiempo_inspeccion", "inspector", "total_puntos_tabla"]
    DEFECTOS_COLS = ["id_revision", "posicion", "puntos", "codigo", "descripcion", "long_defecto", "tot_puntos", "comentarios"]
    AREAS_COLS = ["id_revision", "area", "codigo", "defecto", "frecuencia", "pts_100m2", "metros_defectos", "pts_por_defecto"]
    TOTALES_COLS = ["id_revision", "archivo", "puntos_header", "defectos_header", "defectos_capturados", "defectos_completos", "total_puntos_tabla", "pdf_pts_costuras", "pdf_pts_emporio", "pdf_pts_hilanderia", "pdf_pts_materia_prima", "pdf_pts_planta_acabado", "pdf_pts_humedos", "pdf_pts_tejeduria", "pdf_suma", "calc_pts_costuras", "calc_pts_emporio", "calc_pts_hilanderia", "calc_pts_materia_prima", "calc_pts_planta_acabado", "calc_pts_humedos", "calc_pts_tejeduria", "calc_suma", "cuadra", "descuadre_pts", "ancho_pza", "ancho_min", "ancho_max"]

    def escribir_csv(nombre, cols, rows):
        with (root / nombre).open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
            w.writeheader(); w.writerows(rows)
        log.info("CSV %-22s %5d filas", nombre, len(rows))

    escribir_csv("_detalle.csv", DETALLE_COLS, det_rows)
    escribir_csv("_defectos.csv", DEFECTOS_COLS, def_rows)
    escribir_csv("_areas.csv", AREAS_COLS, are_rows)
    escribir_csv("_totales.csv", TOTALES_COLS, tot_rows)

    if not args.file:
        try:
            with pd.ExcelWriter(root / "autocoretotal.xlsx", engine="openpyxl") as w:
                pd.DataFrame(det_rows).to_excel(w, sheet_name="detalle", index=False)
                pd.DataFrame(def_rows).to_excel(w, sheet_name="defectos", index=False)
                pd.DataFrame(are_rows).to_excel(w, sheet_name="areas", index=False)
                pd.DataFrame(tot_rows).to_excel(w, sheet_name="totales", index=False)
        except Exception as e: log.warning("No se pudo escribir XLSX: %s", e)

    if args.sync_dashboard and not args.file:
        dash = Path("dashboard/data")
        dash.mkdir(exist_ok=True)
        for nombre in ("_detalle.csv", "_defectos.csv", "_areas.csv", "_totales.csv"):
            src = root / nombre
            if src.exists(): shutil.copy2(src, dash / nombre)
        log.info("Sync → %s", dash.resolve())

    print(f"\nProcesados: {len(det_rows)} PDFs | Cuadran: {sum(1 for t in tot_rows if t['cuadra']=='OK')} / {len(tot_rows)}")

if __name__ == "__main__":
    main()
