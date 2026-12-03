#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DESCARGADOR DE REVISIONES - PDFs
Descarga los PDFs de revisiones del SISGO para un rango de fechas.
"""
import argparse
import csv
import re
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import requests
from bs4 import BeautifulSoup
from config import BASE_URL, USERNAME, PASSWORD, AUTH_MODE, OUTPUT_DIR, DELAY_SEG, TIMEOUT

def build_session() -> requests.Session:
    s = requests.Session()
    s.headers.update({
        "User-Agent": "Mozilla/5.0 (compatible; SisgoRevisiones/1.0)",
        "Accept-Language": "es-ES,es;q=0.9",
    })
    if AUTH_MODE == "basic":
        s.auth = (USERNAME, PASSWORD)
    return s

def generar_fechas(ini: str, fin: str):
    d = datetime.strptime(ini, "%Y-%m-%d")
    f = datetime.strptime(fin, "%Y-%m-%d")
    fechas = []
    while d <= f:
        fechas.append((d.strftime("%Y%m%d"), d.strftime("%Y-%m-%d")))
        d += timedelta(days=1)
    return fechas

def slug(text: str, n: int = 20) -> str:
    s = re.sub(r"[^A-Za-z0-9]+", "_", text or "").strip("_")
    return s[:n] or "x"

def listar_revisiones(session: requests.Session, fecha_compacta: str):
    url = f"{BASE_URL}/revision2.php?fecha={fecha_compacta}"
    response = session.get(url, timeout=TIMEOUT)
    response.encoding = 'windows-1252'
    soup = BeautifulSoup(response.text, 'html.parser')
    
    tabla = soup.find('table', {'bgcolor': '#0066CC'})
    if not tabla:
        return []
        
    filas = tabla.find_all('tr')
    revisiones = []
    header_row = None
    
    for fila in filas:
        celdas = fila.find_all('td')
        if any(celda.find('span', class_='cabecera') for celda in celdas):
            texto = fila.get_text(strip=True)
            if '#' in texto and 'ID' in texto:
                header_row = fila
                break
                
    if not header_row:
        return []
        
    celdas_header = header_row.find_all('td')
    columnas = [celda.get_text(strip=True) for celda in celdas_header if celda.get_text(strip=True)]
    
    start_index = filas.index(header_row) + 1
    for fila in filas[start_index:]:
        celdas = fila.find_all('td')
        if len(celdas) < 3:
            continue
        if not celdas[0].get_text(strip=True).isdigit():
            continue
            
        rev = {}
        for i, celda in enumerate(celdas):
            if i < len(columnas):
                rev[columnas[i]] = celda.get_text(strip=True)
                
        revisiones.append({
            'id': rev.get('ID', ''),
            'referencia': rev.get('Referencia', ''),
            'estilo': rev.get('Estilo', ''),
            'lote': rev.get('Lote', ''),
            'revisador': rev.get('Revisador', ''),
            'telar': rev.get('Telar', ''),
            'burro': rev.get('# Burro', ''),
            'metros': rev.get('Mts Totales', ''),
            'trazabilidad': rev.get('Trazabilidad', ''),
            'turno': rev.get('Turno', ''),
            'fecha_inicio': rev.get('Fecha Inicio', ''),
            'fecha_fin': rev.get('Fecha Fin', ''),
            'tiempo_inspeccion': rev.get('Tiempo Inspeccion', ''),
        })
    return revisiones

def intentar_pdf(session: requests.Session, rev_id: str):
    url = f"{BASE_URL}/revision_detalle_imprimir.php?id={rev_id}"
    try:
        response = session.get(url, timeout=TIMEOUT)
        if response.status_code == 200 and response.content[:10].startswith(b'%PDF'):
            return response.content, 'pdf'
        elif response.status_code == 200:
            return response.content, 'html'
        return None, None
    except Exception:
        return None, None

def main():
    ap = argparse.ArgumentParser(description="Descarga PDFs de revisiones SISGO por rango de fecha.")
    ap.add_argument("--desde", required=True, help="YYYY-MM-DD")
    ap.add_argument("--hasta", required=True, help="YYYY-MM-DD")
    ap.add_argument("--out", default=OUTPUT_DIR)
    args = ap.parse_args()

    out_root = Path(args.out)
    out_root.mkdir(parents=True, exist_ok=True)
    indice_path = out_root / "_indice.csv"
    fields = ["fecha", "id", "referencia", "estilo", "lote", "revisador", 
              "telar", "burro", "metros", "trazabilidad", "turno", 
              "fecha_inicio", "fecha_fin", "tiempo_inspeccion", "archivo", "formato"]

    s = build_session()
    probe = s.get(f"{BASE_URL}/revision2.php", timeout=TIMEOUT)
    if probe.status_code == 401:
        sys.exit("401: credenciales incorrectas o Basic Auth rechazado")

    indice_rows = []
    total_pdf = total_html = total_err = 0

    for fecha_compacta, fecha_iso in generar_fechas(args.desde, args.hasta):
        print(f"\n=== {fecha_iso} ===")
        try:
            revisiones = listar_revisiones(s, fecha_compacta)
        except Exception as e:
            print(f"  ✗ no se pudo listar: {e}")
            total_err += 1
            continue
        print(f"  {len(revisiones)} revisiones encontradas")

        dia_dir = out_root / fecha_iso
        dia_dir.mkdir(exist_ok=True)

        for rev in revisiones:
            rev_id = rev['id']
            if not rev_id:
                continue
                
            base = (
                f"burro_{rev['burro'].zfill(3) if rev['burro'] else '000'}_"
                f"telar_{slug(rev['telar'].replace('TELAR #', ''), 4)}_"
                f"ref_{slug(rev['referencia'], 20)}_"
                f"id_{rev_id}"
            )
            existentes = list(dia_dir.glob(f"{base}.*"))
            if existentes:
                target = existentes[0]
                print(f"  · {target.name} (ya existe)")
                rev["archivo"] = str(target.relative_to(out_root))
                rev["formato"] = target.suffix.lstrip(".")
                indice_rows.append({**rev, "fecha": fecha_iso})
                continue

            content, ext = intentar_pdf(s, rev_id)
            if content is None:
                print(f"  ✗ id={rev_id} sin respuesta")
                total_err += 1
                continue

            target = dia_dir / f"{base}.{ext}"
            target.write_bytes(content)
            print(f"  ✓ {target.name}  ({len(content) // 1024} KB)")
            rev["archivo"] = str(target.relative_to(out_root))
            rev["formato"] = ext
            indice_rows.append({**rev, "fecha": fecha_iso})
            
            if ext == "pdf":
                total_pdf += 1
            else:
                total_html += 1
            time.sleep(DELAY_SEG)

    with indice_path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(indice_rows)

    print(f"\n{'=' * 60}")
    print(f"Total: {len(indice_rows)} revisiones ({total_pdf} PDF, {total_html} HTML, {total_err} errores)")
    print(f"Índice: {indice_path}")
    print(f"Salida : {out_root.resolve()}")

if __name__ == "__main__":
    main()
