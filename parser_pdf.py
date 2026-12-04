# parser_pdf.py
"""
Parsea los PDFs de revision_detalle_imprimir.php (SISGO) y produce:
  <out>/_detalle.csv      - 1 fila por PDF (metadatos de cabecera)
  <out>/_defectos.csv     - N filas por PDF (tabla de defectos, MULTI-PÁGINA)
  <out>/_areas.csv        - N filas por PDF (resumen por área)
  <out>/_totales.csv      - 1 fila por PDF (totales, anchos, cuadre y completitud)
  <out>/autocoretotal.xlsx - las 4 anteriores + _indice si existe

Uso:
  python parser_pdf.py --out output
  python parser_pdf.py --file ruta/al.pdf            # escribe en _test/
  python parser_pdf.py --out output --sync-dashboard # copia a ../dashboard/data/
"""
import argparse
import csv
import logging
import re
import shutil
import sys
from pathlib import Path

import pandas as pd
import pdfplumber

log = logging.getLogger("parser")


# ============================================================
# CABECERA
# ============================================================
FIELD_PATTERNS = {
    "burro":              r"Burro\s*#\s*:\s*(\d+)",
    "defectos_total":     r"#Defectos\s*:\s*(\d+)",
    "longitud_m":         r"Long\s*\(m\)\s*:\s*([\d.]+)",
    "referencia":         r"Referencia\s*:\s*([\w\-]+)",
    "puntos_header":      r"#Puntos\s*:\s*(\d+)",
    "puntos_100m":        r"#Puntos/100m\s*:\s*([\d.]+)",
    "estilo":             r"ESTILO\s*:\s*(.+?)\s+(?:Calidad|Lote|Fecha|Telar|Puntos|Ancho)",
    "lote_cadena":        r"Lote-Cadena\s*:\s*(\d+)",
    "fecha_inicio":       r"Fecha/hora\s+inicio\s*:\s*([\d\-]+\s+[\d:]+)",
    "puntos_100m2":       r"Puntos/100m2\s*:\s*([\d.]+)",
    "telar":              r"Telar\s*:\s*(\d+)",
    "fecha_fin":          r"Fecha/hora\s+fin\s*:\s*([\d\-]+\s+[\d:]+)",
    "ancho_min":          r"Ancho\s+m[ií]nima\s*\(cm\)\s*:\s*([\d.]+)",
    "inspector":          r"Nombre\s+Inspector\s*:\s*(.+?)\s+Tiempo",
    "tiempo_inspeccion":  r"Tiempo\s+Inspeccion\s*:\s*([\d:]+)",
    "ancho_max":          r"Ancho\s+m[aá]ximo\s*\(cm\)\s*:\s*([\d.]+)",
    "ancho_pza":          r"Ancho\s+Pza\s*\(cm\)\s*:\s*([\d.]+)",
    "total_puntos_tabla": r"Total\s+Puntos\s*:\s*(\d+)",
}


def parse_header(text: str) -> dict:
    text_norm = re.sub(r"\s+", " ", text)
    row = {}
    for k, pat in FIELD_PATTERNS.items():
        m = re.search(pat, text_norm, re.IGNORECASE)
        row[k] = m.group(1).strip() if m else ""
    return row


# ============================================================
# TABLA DE DEFECTOS (MULTI-PÁGINA)
# ============================================================
DEFECT_SETTINGS = [
    {"vertical_strategy": "text", "horizontal_strategy": "text",
     "text_x_tolerance": 2, "text_y_tolerance": 2},
    {"vertical_strategy": "lines", "horizontal_strategy": "lines"},
    None,
]


def _looks_like_defect_table(table) -> bool:
    """Tabla con header tipo 'Posicion Puntos Codigo ...'."""
    if not table or not table[0]:
        return False
    header = " ".join(str(c) for c in table[0] if c).lower()
    return ("posicion" in header or "descripcion" in header) and "codigo" in header


def _looks_like_defect_row(r) -> bool:
    """Fila con forma de defecto: posición numérica + código numérico."""
    if not r or len(r) < 4:
        return False
    pos = str(r[0] or "").strip()
    if not pos.isdigit():
        return False
    cod = str(r[2] or "").strip() if len(r) > 2 else ""
    if not cod.isdigit():
        return False
    return True


def _looks_like_defect_table_continued(t) -> bool:
    """Tabla sin header pero con >=3 filas que parecen defectos (pág. 2+)."""
    if not t or len(t) < 3:
        return False
    n = sum(1 for r in t[:6] if _looks_like_defect_row(r))
    return n >= 3


def _extract_defectos_from_tables(pdf) -> list:
    """Acumula defectos a través de TODAS las páginas. Elige la config que más filas captura."""
    best = []
    for settings in DEFECT_SETTINGS:
        try:
            out = []
            for page in pdf.pages:
                tables = (page.extract_tables(settings) if settings
                          else page.extract_tables())
                for t in tables or []:
                    if not t or not t[0]:
                        continue
                    if _looks_like_defect_table(t):
                        data_rows = t[1:]
                    elif _looks_like_defect_table_continued(t):
                        data_rows = t
                    else:
                        continue

                    for r in data_rows:
                        if not _looks_like_defect_row(r):
                            continue
                        comentarios = " | ".join(
                            str(c).strip() for c in r[6:]
                            if c and str(c).strip()
                        ) if len(r) > 6 else ""
                        out.append({
                            "posicion":     str(r[0]).strip(),
                            "puntos":       str(r[1]).strip() if len(r) > 1 and r[1] else "",
                            "codigo":       str(r[2]).strip() if len(r) > 2 and r[2] else "",
                            "descripcion":  str(r[3]).strip() if len(r) > 3 and r[3] else "",
                            "long_defecto": str(r[4]).strip() if len(r) > 4 and r[4] else "",
                            "tot_puntos":   str(r[5]).strip() if len(r) > 5 and r[5] else "",
                            "comentarios":  comentarios,
                        })
            if len(out) > len(best):
                best = out
        except Exception as e:
            log.debug("  settings %s falló: %s", settings, e)
    return best


def _extract_defectos_from_text(text: str) -> list:
    """Fallback de regex sobre texto plano (solo página 1)."""
    m = re.search(r"Comentarios(.*?)Total\s+Puntos", text, re.DOTALL)
    if not m:
        return []
    block = re.sub(r"\s+", " ", m.group(1))
    rows = []
    for match in re.finditer(
        r"(\d{1,4})\s+(\d)\s+(\d{1,2})\s+"
        r"([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9\s\.\(\)/]+?)\s+(\d{1,2})(?=\s|$)",
        block,
    ):
        rows.append({
            "posicion":     match.group(1),
            "puntos":       match.group(2),
            "codigo":       match.group(3),
            "descripcion":  match.group(4).strip(),
            "long_defecto": match.group(5),
            "tot_puntos":   "",
            "comentarios":  "",
        })
    return rows


def parse_defectos(pdf, text: str) -> tuple:
    rows = _extract_defectos_from_tables(pdf)
    if rows:
        return rows, "tablas"
    rows = _extract_defectos_from_text(text)
    if rows:
        return rows, "regex-texto"
    return [], "fallo"


# ============================================================
# ÁREAS (7 conocidas)
# ============================================================
AREAS_NAME_RE = re.compile(
    r"\b(Costuras|EMPORIO|Hiland[eé]r[ií]a|MATERIA\s+PRIMA|"
    r"Planta\s+Acabado|Procesos\s+H[uú]medos|Tejedur[ií]a)\b",
    re.IGNORECASE,
)

AREA_LINE_RE = re.compile(
    r"^\s*(?:(\d+)\s*-\s*)?"
    r"(.+?)\s+"
    r"(\d+)\s+"
    r"([\d.]+)\s+"
    r"(?:(\d+)\s+)?"
    r"(\d+)\s*$"
)
AREA_PEGADO_RE = re.compile(
    r"^\s*(?:(\d+)\s*-\s*)?"
    r"(.+?)"
    r"(\d+)\s+"
    r"([\d.]+)\s+"
    r"(\d*)\s+"
    r"(\d+)\s*$"
)
AREA_COMPACT_RE = re.compile(
    r"^\s*(?:(\d+)\s*-\s*)?(.+?)\s+(\d+)([\d.]+)\s*$"
)
AREA_TOTAL_RE = re.compile(
    r"^\s*TOTAL\s+(\d+)\s+([\d.]+)\s+(\d*)\s+(\d+)\s*$",
    re.IGNORECASE,
)

AREA_KEYS = (
    "costuras", "emporio", "hilanderia", "materia_prima",
    "planta_acabado", "procesos_humedos", "tejeduria",
)


def _norm_area(s: str) -> str:
    s = s.lower()
    for a, b in [("á", "a"), ("é", "e"), ("í", "i"), ("ó", "o"), ("ú", "u")]:
        s = s.replace(a, b)
    s = " ".join(s.split())
    return {
        "costuras":         "costuras",
        "emporio":          "emporio",
        "hilanderia":       "hilanderia",
        "materia prima":    "materia_prima",
        "planta acabado":   "planta_acabado",
        "procesos humedos": "procesos_humedos",
        "tejeduria":        "tejeduria",
    }.get(s, s.replace(" ", "_"))


def _bloques_por_area(text: str):
    text = text.replace("\t", " ").replace("\xa0", " ")
    hits = [(m.group(1), m.start(), m.end())
            for m in AREAS_NAME_RE.finditer(text)]
    for i, (area, _start, end) in enumerate(hits):
        block_end = hits[i + 1][1] if i + 1 < len(hits) else len(text)
        yield area, text[end:block_end]


def _parsear_cola_numerica(line: str, area: str) -> dict | None:
    m = re.match(
        r"^\s*(?:(\d+)\s*-\s*)?(.+?)\s+"
        r"((?:\d[\d.]*\s+){2,}\d[\d.]*)\s*$",
        line,
    )
    if not m:
        return None
    codigo = m.group(1) or ""
    head = m.group(2).strip()
    tail_nums = re.findall(r"\d+\.\d+|\d+", m.group(3))
    if len(tail_nums) < 3:
        return None
    if len(tail_nums) >= 4:
        fr, pts100, metros, ptsdef = tail_nums[-4:]
    else:
        fr, pts100, ptsdef = tail_nums[-3:]
        metros = "0"
    m_pegado = re.match(r"^(.*?)(\d)$", head)
    if m_pegado and m_pegado.group(2) == fr:
        head = m_pegado.group(1)
    return {
        "area":             area,
        "codigo":           codigo,
        "defecto":          head.strip(),
        "frecuencia":       fr,
        "pts_100m2":        pts100,
        "metros_defectos":  metros,
        "pts_por_defecto":  ptsdef,
    }


def parse_areas(text: str) -> list:
    rows = []
    for area, block in _bloques_por_area(text):
        for raw in block.split("\n"):
            line = raw.strip()
            if not line:
                continue
            low = line.lower()
            if (low.startswith("frecuencia") or low.startswith("total")
                    or low.startswith("observac")
                    or low.startswith("pts") or low.startswith("metros")):
                continue

            mm = AREA_LINE_RE.match(line)
            if mm and mm.group(6):
                rows.append({
                    "area":             area,
                    "codigo":           mm.group(1) or "",
                    "defecto":          mm.group(2).strip(),
                    "frecuencia":       mm.group(3),
                    "pts_100m2":        mm.group(4),
                    "metros_defectos":  mm.group(5) or "0",
                    "pts_por_defecto":  mm.group(6),
                })
                continue

            m2 = AREA_PEGADO_RE.match(line)
            if m2 and m2.group(6):
                rows.append({
                    "area":             area,
                    "codigo":           m2.group(1) or "",
                    "defecto":          m2.group(2).strip(),
                    "frecuencia":       m2.group(3),
                    "pts_100m2":        m2.group(4),
                    "metros_defectos":  m2.group(5) or "0",
                    "pts_por_defecto":  m2.group(6),
                })
                continue

            res = _parsear_cola_numerica(line, area)
            if res:
                rows.append(res)
                continue

            m3 = AREA_COMPACT_RE.match(line)
            if m3:
                tail = m3.group(3) + m3.group(4)
                nums = re.findall(r"\d+\.\d+|\d+", tail)
                if len(nums) >= 3:
                    fr = nums[0]
                    pts100 = nums[1]
                    if len(nums) == 3:
                        metros, ptsdef = "0", nums[2]
                    else:
                        metros, ptsdef = nums[2], nums[3]
                    rows.append({
                        "area":             area,
                        "codigo":           m3.group(1) or "",
                        "defecto":          m3.group(2).strip(),
                        "frecuencia":       fr,
                        "pts_100m2":        pts100,
                        "metros_defectos":  metros,
                        "pts_por_defecto":  ptsdef,
                    })
    return rows


def parse_area_totals(text: str) -> dict:
    out = {k: 0 for k in AREA_KEYS}
    for area, block in _bloques_por_area(text):
        key = _norm_area(area)
        for line in block.split("\n"):
            mm = AREA_TOTAL_RE.match(line.strip())
            if mm:
                try:
                    out[key] = int(mm.group(4))
                except ValueError:
                    pass
                break
    return out


# ============================================================
# TOTALES POR REVISIÓN
# ============================================================
def build_totales(detalle: dict, areas: list, pdf_totales: dict,
                  n_defectos_capturados: int = 0) -> dict:
    calc = {k: 0 for k in AREA_KEYS}
    for a in areas:
        try:
            v = int(a["pts_por_defecto"])
        except (ValueError, TypeError):
            v = 0
        k = _norm_area(a["area"])
        calc[k] = calc.get(k, 0) + v

    suma_pdf = sum(pdf_totales.values())
    suma_calc = sum(calc.values())
    total_pdf = int(detalle.get("total_puntos_tabla") or 0)
    defectos_header = int(detalle.get("defectos_total") or 0)

    if total_pdf == 0:
        cuadra = "OK" if suma_calc == 0 else "SIN-TOTAL"
    else:
        cuadra = "OK" if total_pdf == suma_calc else "NO"

    if defectos_header == 0:
        completos = "OK"
    else:
        completos = "OK" if defectos_header == n_defectos_capturados else "NO"

    return {
        "puntos_header":              detalle.get("puntos_header", ""),
        "defectos_header":            defectos_header,
        "defectos_capturados":        n_defectos_capturados,
        "defectos_completos":         completos,
        "total_puntos_tabla":         total_pdf,
        "pdf_pts_costuras":           pdf_totales.get("costuras", 0),
        "pdf_pts_emporio":            pdf_totales.get("emporio", 0),
        "pdf_pts_hilanderia":         pdf_totales.get("hilanderia", 0),
        "pdf_pts_materia_prima":      pdf_totales.get("materia_prima", 0),
        "pdf_pts_planta_acabado":     pdf_totales.get("planta_acabado", 0),
        "pdf_pts_humedos":            pdf_totales.get("procesos_humedos", 0),
        "pdf_pts_tejeduria":          pdf_totales.get("tejeduria", 0),
        "pdf_suma":                   suma_pdf,
        "calc_pts_costuras":          calc.get("costuras", 0),
        "calc_pts_emporio":           calc.get("emporio", 0),
        "calc_pts_hilanderia":        calc.get("hilanderia", 0),
        "calc_pts_materia_prima":     calc.get("materia_prima", 0),
        "calc_pts_planta_acabado":    calc.get("planta_acabado", 0),
        "calc_pts_humedos":           calc.get("procesos_humedos", 0),
        "calc_pts_tejeduria":         calc.get("tejeduria", 0),
        "calc_suma":                  suma_calc,
        "cuadra":                     cuadra,
        "descuadre_pts":              total_pdf - suma_calc,
        "ancho_pza":                  detalle.get("ancho_pza", ""),
        "ancho_min":                  detalle.get("ancho_min", ""),
        "ancho_max":                  detalle.get("ancho_max", ""),
    }


# ============================================================
# ORQUESTACIÓN
# ============================================================
def id_from_filename(path: Path) -> str:
    m = re.search(r"_id_(\d+)\.pdf$", path.name)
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
    for r in defectos:
        r["id_revision"] = rid
    for r in areas:
        r["id_revision"] = rid
    detalle["id_revision"] = rid
    detalle["archivo"] = str(path)
    totales["id_revision"] = rid
    totales["archivo"] = str(path)

    extra = ""
    if totales["defectos_completos"] != "OK":
        extra = f" ⚠ DEF {totales['defectos_capturados']}/{totales['defectos_header']}"
    log.info("  %-45s def=%2d(%s) areas=%2d %s (Δ=%d)%s",
             path.name, len(defectos), metodo_def,
             len(areas), totales["cuadra"], totales["descuadre_pts"], extra)
    return detalle, defectos, areas, totales


def walk_pdfs(root: Path):
    for p in sorted(root.rglob("*.pdf")):
        yield p


# ============================================================
# MAIN
# ============================================================
def main():
    ap = argparse.ArgumentParser(
        description="Parsea PDFs de revisión SISGO a CSV/XLSX."
    )
    ap.add_argument("--out", default="output",
                    help="Carpeta de los PDFs y destino de los CSV")
    ap.add_argument("--file", help="Procesar un solo PDF (ruta)")
    ap.add_argument("--test-out", default="_test",
                    help="Carpeta para --file (default: _test) — nunca pisa output/")
    ap.add_argument("--sync-dashboard", action="store_true",
                    help="Copiar los 4 CSV a ../dashboard/data/ si existe")
    args = ap.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(message)s",
        datefmt="%H:%M:%S",
    )

    # Determinar carpeta de salida
    if args.file:
        root = Path(args.test_out)
        root.mkdir(exist_ok=True)
        pdfs = [Path(args.file)]
        log.info("Modo test: salida en %s", root)
    else:
        root = Path(args.out)
        pdfs = list(walk_pdfs(root))

    if not pdfs:
        sys.exit(f"No se encontraron PDFs en {root if not args.file else args.file}")

    detalle_rows, defectos_rows, areas_rows, totales_rows = [], [], [], []
    for p in pdfs:
        res = parse_one(p)
        if not res:
            continue
        d, defs, a, t = res
        detalle_rows.append(d)
        defectos_rows.extend(defs)
        areas_rows.extend(a)
        totales_rows.append(t)

    # --- columnas ---
    DETALLE_COLS = [
        "id_revision", "archivo",
        "burro", "referencia", "estilo", "lote_cadena", "telar",
        "longitud_m", "defectos_total", "puntos_header", "puntos_100m",
        "puntos_100m2", "ancho_pza", "ancho_min", "ancho_max",
        "fecha_inicio", "fecha_fin", "tiempo_inspeccion",
        "inspector", "total_puntos_tabla",
    ]
    DEFECTOS_COLS = [
        "id_revision", "posicion", "puntos", "codigo", "descripcion",
        "long_defecto", "tot_puntos", "comentarios",
    ]
    AREAS_COLS = [
        "id_revision", "area", "codigo", "defecto",
        "frecuencia", "pts_100m2", "metros_defectos", "pts_por_defecto",
    ]
    TOTALES_COLS = [
        "id_revision", "archivo",
        "puntos_header",
        "defectos_header", "defectos_capturados", "defectos_completos",
        "total_puntos_tabla",
        "pdf_pts_costuras", "pdf_pts_emporio", "pdf_pts_hilanderia",
        "pdf_pts_materia_prima", "pdf_pts_planta_acabado",
        "pdf_pts_humedos", "pdf_pts_tejeduria", "pdf_suma",
        "calc_pts_costuras", "calc_pts_emporio", "calc_pts_hilanderia",
        "calc_pts_materia_prima", "calc_pts_planta_acabado",
        "calc_pts_humedos", "calc_pts_tejeduria", "calc_suma",
        "cuadra", "descuadre_pts",
        "ancho_pza", "ancho_min", "ancho_max",
    ]

    def escribir_csv(nombre, cols, rows):
        path = root / nombre
        with path.open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)
        log.info("CSV   %-22s  %5d filas", nombre, len(rows))

    escribir_csv("_detalle.csv",  DETALLE_COLS,  detalle_rows)
    escribir_csv("_defectos.csv", DEFECTOS_COLS, defectos_rows)
    escribir_csv("_areas.csv",    AREAS_COLS,    areas_rows)
    escribir_csv("_totales.csv",  TOTALES_COLS,  totales_rows)

    # --- Excel (solo en modo --out, no en test) ---
    if not args.file:
        try:
            xlsx = root / "autocoretotal.xlsx"
            with pd.ExcelWriter(xlsx, engine="openpyxl") as w:
                pd.DataFrame(detalle_rows).to_excel(
                    w, sheet_name="detalle", index=False)
                pd.DataFrame(defectos_rows).to_excel(
                    w, sheet_name="defectos", index=False)
                pd.DataFrame(areas_rows).to_excel(
                    w, sheet_name="areas", index=False)
                pd.DataFrame(totales_rows).to_excel(
                    w, sheet_name="totales", index=False)
                if (root / "_indice.csv").exists():
                    pd.read_csv(root / "_indice.csv",
                                encoding="utf-8-sig").to_excel(
                        w, sheet_name="indice", index=False)
            log.info("XLSX  %-22s  %s", xlsx.name, xlsx)
        except Exception as e:
            log.warning("No se pudo escribir XLSX: %s", e)

    # --- Sincronizar al dashboard ---
    if args.sync_dashboard and not args.file:
        dash = Path("../dashboard/data")
        if dash.parent.exists():
            dash.mkdir(exist_ok=True)
            for nombre in ("_detalle.csv", "_defectos.csv",
                           "_areas.csv", "_totales.csv"):
                src = root / nombre
                if src.exists():
                    shutil.copy2(src, dash / nombre)
            log.info("Sync  → %s", dash.resolve())
        else:
            log.warning("Sync  → no existe ../dashboard/, se omite")

    # --- resumen final ---
    no_ok = [t for t in totales_rows if t["cuadra"] != "OK"]
    no_completos = [t for t in totales_rows if t["defectos_completos"] != "OK"]
    print(f"\n{'=' * 60}")
    print(f"Procesados: {len(detalle_rows)} PDFs")
    print(f"  _detalle.csv   : {len(detalle_rows)} filas")
    print(f"  _defectos.csv  : {len(defectos_rows)} filas")
    print(f"  _areas.csv     : {len(areas_rows)} filas")
    print(f"  _totales.csv   : {len(totales_rows)} filas")
    print(f"  cuadran        : "
          f"{len(totales_rows) - len(no_ok)} / {len(totales_rows)}")
    print(f"  defectos OK    : "
          f"{len(totales_rows) - len(no_completos)} / {len(totales_rows)}")

    if no_ok:
        print(f"\n  DESCUADRES ({len(no_ok)}):")
        for t in no_ok:
            print(f"    id={t['id_revision']:>5}  "
                  f"total={t['total_puntos_tabla']:>5}  "
                  f"pdf={t['pdf_suma']:>5}  "
                  f"calc={t['calc_suma']:>5}  "
                  f"Δ={t['descuadre_pts']}")

    if no_completos:
        print(f"\n  DEFECTOS TRUNCADOS ({len(no_completos)}):")
        for t in no_completos:
            print(f"    id={t['id_revision']:>5}  "
                  f"header={t['defectos_header']:>3}  "
                  f"capturados={t['defectos_capturados']:>3}")


if __name__ == "__main__":
    main()