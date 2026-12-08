#!/usr/bin/env python3
import os, sys, subprocess, shutil
from datetime import datetime, timedelta
from pathlib import Path

hoy = datetime.now()
ayer = hoy - timedelta(days=1)
FECHA_INICIO = "2026-12-01"
FECHA_FIN = ayer.strftime("%Y-%m-%d")

print("=" * 70)
print("🚀 PIPELINE UNIFICADO APP_REVISIONES")
print(f"📅 Rango: {FECHA_INICIO} al {FECHA_FIN}")
print("=" * 70)

def ejecutar_script(nombre_script, args=None):
    print(f"\n▶️  Ejecutando {nombre_script}...")
    cmd = [sys.executable, nombre_script]
    if args: cmd.extend(args)
    try:
        subprocess.run(cmd, check=True)
        print(f"  ✅ {nombre_script} completado")
        return True
    except subprocess.CalledProcessError as e:
        print(f"  ❌ {nombre_script} falló: {e}")
        return False

def hacer_git_push(mensaje):
    print("\n📤 Subiendo a GitHub...")
    try:
        carpetas = []
        if Path('output').exists(): carpetas.append('output/')
        if Path('dashboard/data').exists(): carpetas.append('dashboard/data/')
        if not carpetas:
            print("  ℹ️  No hay carpetas para agregar")
            return
        subprocess.run(['git', 'add'] + carpetas, check=True)
        subprocess.run(['git', 'commit', '-m', mensaje], check=True)
        subprocess.run(['git', 'push', 'origin', 'main'], check=True)
        print("  ✅ git push completado")
    except subprocess.CalledProcessError as e:
        print(f"  ⚠️  Git: {e}")

def main():
    print("\n🔧 PASO 1: Descargando PDFs...")
    ejecutar_script('revisiones.py', ['--desde', FECHA_INICIO, '--hasta', FECHA_FIN])

    print("\n📄 PASO 2: Parseando PDFs...")
    ejecutar_script('parser_pdf.py', ['--out', 'output', '--sync-dashboard'])

    print("\n📊 PASO 3: Generando resúmenes...")
    ejecutar_script('resumen.py', ['--out', 'output'])

    print("\n🔄 PASO 4: Sincronizando al dashboard...")
    dash_data = Path('dashboard/data')
    dash_data.mkdir(parents=True, exist_ok=True)
    for archivo in ['resumen_telar.csv', 'resumen_area.csv', 'resumen_top_lotes.csv',
                    'resumen_diario.csv', 'resumen_estilo.csv', 'resumen_top_defectos.csv']:
        src = Path('output') / archivo
        if src.exists():
            shutil.copy2(src, dash_data / archivo)
            print(f"  ✅ Copiado: {archivo}")

    print("\n" + "=" * 70)
    print("✨ PIPELINE COMPLETADO")
    print("=" * 70)
    hacer_git_push(f"Actualizacion: {FECHA_INICIO} a {FECHA_FIN}")

if __name__ == '__main__':
    try: main()
    except KeyboardInterrupt: print("\n⚠️  Interrumpido")
    except Exception as e: print(f"\n❌ ERROR: {e}")
