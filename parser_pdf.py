#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import argparse, csv, logging, re, shutil, sys
from pathlib import Path
import pandas as pd, pdfplumber

log = logging.getLogger("parser")

# Función ROBUSTA para extraer ID del nombre del archivo
def id_from_filename(path):
    """Extrae el ID del nombre del archivo. 
    Ejemplo: 'burro_123_telar_23_ref_0115_42405_id_3643.pdf' -> '3643'
    """
    name = Path(path).stem  # Quita .pdf
    parts = name.split("_")
    for i, part in enumerate(parts):
        if part.lower() == "id" and i + 1 < len(parts):
            if parts[i + 1].isdigit():
                return parts[i + 1]
    # Fallback: si no encuentra "id_", toma el último número
    for part in reversed(parts):
        if part.isdigit():
            return part
    return ""

# ... [resto del parser igual, solo cambia esta función] ...
