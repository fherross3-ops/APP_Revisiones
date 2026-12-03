import os
from dotenv import load_dotenv

load_dotenv()

# Credenciales SISGO
USERNAME = os.getenv('USUARIO', 'tu_usuario_aqui')
PASSWORD = os.getenv('PASSWORD', 'tu_password_aqui')

# Configuración de conexión
BASE_URL = "http://172.30.1.13/SISGO/produccion"
AUTH_MODE = "basic"

# Configuración de ejecución
OUTPUT_DIR = "output"
DELAY_SEG = 0.5
TIMEOUT = 30
