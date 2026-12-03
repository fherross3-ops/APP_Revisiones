#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PIPELINE UNIFICADO APP_REVISIONES
Automatiza: Fechas dinamicas -> Descarga PDFs -> Parseo a CSV -> Resumenes -> Git Push
"""
import os
import sys
import subprocess
import shutil
from datetime import datetime, timedelta
from pathlib import Path

# ==========================================
# 1. CONFIGURACIÓN DE FECHAS AUTOMÁTICAS
# ==========================================
hoy = datetime.now()
ayer = hoy - timedelta(days=1)
inicio_mes = ayer.replace(day=1)

FECHA_INICIO = inicio_mes.strftime("%Y-%m-%d")
FECHA_FIN = ayer.strftime("%Y-%m-%d")

print("=" * 70)
print("🚀 PIPELINE UNIFICADO APP_REVISIONES")
print(f"📅 Rango automatico: {FECHA_INICIO} al {FECHA_FIN}")
print("=" * 70)

# ==========================================
# 2. FUNCIONES AUXILIARES
# ==========================================
def ejecutar_script(nombre_script, args=None):
    print(f"\n▶️  Ejecutando {nombre_script}...")
    cmd = [sys.executable, nombre_script]
    if args:
        cmd.extend(args)
    try:
        subprocess.run(cmd, check=True)
        print(f"  ✅ {nombre_script} completado exitosamente")
        return True
    except subprocess.CalledProcessError as e:
        print(f"  ❌ {nombre_script} fallo con codigo {e.returncode}")
        return False
    except Exception as e:
        print(f"  ❌ Error ejecutando {nombre_script}: {e}")
        return False

def hacer_git_push(mensaje):
    print("\n📤 Subiendo cambios a GitHub (modo seguro)...")
    try:
        status = subprocess.run(['git', 'status', '--porcelain'], capture_output=True, text=True, check=True)
        if not status.stdout.strip():
            print("  ℹ️  No hay cambios para subir")
            return
    except Exception:
        pass
    
    try:
        carpetas_existentes = []
        if Path('output').exists():
            carpetas_existentes.append('output/')
        if Path('dashboard/data').exists():
            carpetas_existentes.append('dashboard/data/')
        
        if not carpetas_existentes:
            print("  ℹ️  No hay carpetas para agregar")
            return
        
        subprocess.run(['git', 'add'] + carpetas_existentes, check=True)
        print(f"  ✅ git add completado ({', '.join(carpetas_existentes)})")
        
        subprocess.run(['git', 'commit', '-m', mensaje], check=True)
        print("  ✅ git commit completado")
        
        subprocess.run(['git', 'push', 'origin', 'main'], check=True)
        print("  ✅ git push completado (sin --force)")
    except subprocess.CalledProcessError as e:
        print(f"  ⚠️  Git: {e}")
    except Exception as e:
        print(f"  ❌ Error en Git: {e}")

# ==========================================
# 3. EJECUCIÓN DEL PIPELINE
# ==========================================
def main():
    print("\n🔧 PASO 1: Descargando PDFs del SISGO...")
    ejecutar_script('revisiones.py', ['--desde', FECHA_INICIO, '--hasta', FECHA_FIN])

    print("\n📄 PASO 2: Parseando PDFs a CSV...")
    ejecutar_script('parser_pdf.py', ['--out', 'output', '--sync-dashboard'])

    print("\n📊 PASO 3: Generando resúmenes accionables...")
    ejecutar_script('resumen.py', ['--out', 'output'])

    print("\n🔄 PASO 4: Sincronizando resúmenes al dashboard...")
    dash_data = Path('dashboard/data')
    dash_data.mkdir(parents=True, exist_ok=True)
    archivos_resumen = [
        'resumen_telar.csv', 'resumen_area.csv', 'resumen_top_lotes.csv',
        'resumen_diario.csv', 'resumen_estilo.csv', 'resumen_top_defectos.csv'
    ]
    for archivo in archivos_resumen:
        src = Path('output') / archivo
        if src.exists():
            shutil.copy2(src, dash_data / archivo)
            print(f"  ✅ Copiado: {archivo}")
        else:
            print(f"  ⚠️  No se encontro: {archivo}")

    print("\n" + "=" * 70)
    print("✨ PIPELINE COMPLETADO")
    print("=" * 70)
    
    mensaje_commit = f"Actualizacion automatica APP_Revisiones: {FECHA_INICIO} a {FECHA_FIN}"
    hacer_git_push(mensaje_commit)
    
    print("\n" + "=" * 70)
    print("🎉 ¡TODO LISTO! Netlify se actualizara automaticamente.")
    print("=" * 70)

if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print("\n⚠️  Interrumpido por el usuario.")
    except Exception as e:
        print(f"\n❌ ERROR CRITICO: {e}")
