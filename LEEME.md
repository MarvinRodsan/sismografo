# Sismógrafo con alerta — código completo

## Abrir en Visual Studio Code

1. Descomprime el zip y en VS Code usa **Archivo → Abrir carpeta…** sobre la carpeta `sismografo`.
2. VS Code te ofrecerá instalar las extensiones recomendadas (Python, dotenv): acéptalas.
3. Menú **Terminal → Ejecutar tarea…** tiene atajos listos:
   - *Base de datos: levantar PostgreSQL*
   - *Instalar librerías del servidor*
   - *Iniciar dashboard*
4. En **Ejecutar y depurar** (F5) están *Servidor del sismógrafo (dashboard)* y *Crear usuario administrador*.
5. Para subir el código al ESP32 sigue usando **Thonny**, que es lo más simple. La carpeta `esp32/` también trae la configuración para la extensión MicroPico, si prefieres hacerlo desde VS Code.

Estructura del dashboard:

```
servidor/
├── app.py                 backend: MQTT → PostgreSQL + API + páginas
├── templates/             base.html, login.html, index.html
└── static/
    ├── css/estilos.css    diseño (estilo helicorder, semáforo en pantalla)
    └── js/dashboard.js    sismograma en vivo, estado, controles, avisos
```

Dos carpetas:

- `esp32/` — firmware en MicroPython para el ESP32 ya armado (mismos pines, umbrales, tópicos y JSON del Entregable 1).
- `servidor/` — lo que corre en la PC: PostgreSQL, el backend en Python y el dashboard web.

---

## 1. Revisar el cableado (tabla 4.2)

| Componente | Pin | GPIO ESP32 |
|---|---|---|
| MPU-6050 | VCC / GND / SDA / SCL | 3V3 / GND / 21 / 22 |
| OLED SSD1306 | VCC / GND / SDA / SCL | 3V3 / GND / 21 / 22 (mismo bus) |
| LED verde / amarillo / rojo | ánodo con 220 Ω | 25 / 26 / 27 (cátodos a GND) |
| Buzzer | + / − | 32 / GND |
| Botón | un terminal / el otro | 33 / GND |

Si tu buzzer suena solo con conectarlo a 3.3 V (buzzer activo), cambia `BUZZER_ACTIVO = True` en `config.py`.

## 2. Subir el firmware al ESP32 (con Thonny)

1. Si la placa no tiene MicroPython: Thonny → *Herramientas → Opciones → Intérprete* → "MicroPython (ESP32)" → *Instalar o actualizar MicroPython* (v1.22 o más reciente).
2. Edita `secretos.py` con el nombre y la clave de tu Wi-Fi (el broker público no lleva usuario ni clave: deja `None`).
3. En `config.py`, deja `MQTT_BROKER = "broker.hivemq.com"` y `FUENTE = "sensor"`.
4. Sube **todos** los `.py` de `esp32/` a la raíz de la placa (clic derecho → *Subir a /*). El que arranca es `main.py`.
5. Deja el sensor **quieto** y presiona *Reset* o *Run*: primero calibra (100 lecturas) y después empieza a medir.

La primera línea de la consola muestra los dispositivos I2C. Debe salir `['0x3c', '0x68']`. Si falta `0x68`, revisa el MPU-6050. Si falta `0x3c`, revisa la OLED (el programa sigue funcionando sin pantalla).

Si aparece "Falta umqtt.simple", en la consola de Thonny, ya conectada al Wi-Fi, escribe:
```python
import mip; mip.install("umqtt.simple")
```

### Teclas de la consola
`c` confirmar · `n` modo noche · `x` armar/desarmar · `k` recalibrar · `e` historial · `w` cortar/restablecer red · `j` ver los JSON · `h` ayuda.
Con `FUENTE = "simulador"`: `r` reposo · `g` golpe · `p` pasos · `l` leve · `m` moderado · `f` fuerte · `d` demo.

### Probar sin la PC (broker público, como en Wokwi)
En `config.py`: `MQTT_BROKER = "broker.hivemq.com"`. En `secretos.py`: `MQTT_USUARIO = None` y `MQTT_CLAVE = None`.

## 3. Levantar el servidor en la PC (sin Docker)

Necesitas **PostgreSQL** instalado en Windows (trae pgAdmin) y Python 3.10 o más reciente. El broker es el público `broker.hivemq.com`, así que no hay que instalar Mosquitto.

La base de datos es la del equipo, en `servidor/db/`:

| Archivo | Qué es |
|---|---|
| `01_esquema.sql` | Las 5 tablas con sus validaciones, las vistas de estadísticas y el usuario `admin` / `contra123` |
| `02_datos_prueba.sql` | Datos de la simulación para ver el dashboard lleno (borra lecturas y eventos) |
| `03_consultas_backend.sql` | Las consultas que usa `app.py` (referencia, no se corre) |
| `instalar_bd.bat` / `LEEME_bd.txt` | Instalador y guía para hacerlo desde pgAdmin o psql |

Pasos:

1. Instala PostgreSQL (puerto **5432**) y anota la clave del usuario `postgres`.
2. En `servidor`, copia `.env.example` como `.env` y pon esa clave en `DATABASE_URL`.
3. Instala las librerías e inicia:

```powershell
cd servidor
pip install -r requirements.txt
python app.py                 # la primera vez crea la base y corre 01_esquema.sql
```

Entra a `http://localhost:5000` con **admin / contra123** y cambia la clave antes de la demo:
`python app.py crear-usuario admin OtraClave administrador`.

Otros comandos:
- `python app.py datos-prueba` carga `02_datos_prueba.sql` (borra lecturas y eventos).
- `python app.py reiniciar-bd` borra todo y vuelve a correr `01_esquema.sql`.

También puedes crear la base con `db\instalar_bd.bat` o desde pgAdmin (ver `db/LEEME_bd.txt`); `app.py` la detecta y no la toca.

Si sale "No pude conectar a PostgreSQL", el mensaje dice si es la clave del `.env` o el servicio apagado (tecla Win > *Servicios* > `postgresql-x64-…` > Iniciar).

**Qué guarda cada tabla:** `lecturas` (1 por segundo), `eventos` (con alarma, silenciosos, confirmados y escalados), `estado_dispositivo` (cada 10 s y el Last Will), `configuracion` (los ajustes del dashboard, validados por la base antes de enviarlos al ESP32) y `usuarios` (claves con bcrypt).

**Estadísticas en el dashboard:** total de eventos, alarmas sin confirmar, intensidad máxima, duración y RMS promedio, día con más actividad, eventos por día, curva de RMS (día, semana o mes), top 5 de vibraciones e historial filtrado por 24 h, 7 o 30 días.

**Roles:** el *administrador* cambia umbrales, duración, modo noche, armado y calibración. El *operador* solo confirma alarmas.

## 4. Prueba rápida con el equipo armado

1. **Reposo:** sin tocar nada, la OLED muestra REPOSO, el LED verde está encendido y el pico queda muy por debajo de 0.03 g.
2. **Golpe:** un golpe seco en la mesa sale como "Descartado" en la consola, sin alarma.
3. **Vibración sostenida:** mueve la mesa (o el protoboard) de forma continua más de 2 s y se activa la alarma según la intensidad.
4. Confirma con el **botón** o desde el dashboard: el buzzer se calla y el LED queda fijo.
5. Si no confirmas en 60 s, la alarma escala: LED rojo intermitente y buzzer continuo.

Los umbrales (0.03 / 0.08 / 0.15 g) son valores iniciales. Si el ruido real del sensor da falsas alarmas, súbelos desde el dashboard; quedan guardados en la placa (`ajustes.json`).

## Archivos del ESP32

| Archivo | Qué hace |
|---|---|
| `main.py` | Arranque, ciclo de muestreo a 50 Hz, OLED, botón, consola y comandos |
| `config.py` | Pines, umbrales, tiempos y datos del broker |
| `secretos.py` | Wi-Fi y credenciales MQTT (no subir a GitHub) |
| `sensor.py` | Driver del MPU-6050 (±2 g, filtro interno de 21 Hz, calibración) |
| `procesamiento.py` | Filtro pasa-altos de 0.5 Hz, magnitud, ventanas de 1 s y bloques de 0.2 s |
| `alarmas.py` | Detección de eventos, máquina de estados, histéresis, enfriamiento, escalamiento, LEDs y buzzer |
| `red.py` | Wi-Fi, MQTT, Last Will, eventos pendientes sin conexión, hora NTP |
| `simulador.py` | Señales sintéticas de los escenarios de prueba |
| `ssd1306.py` | Driver de la OLED (refresca por páginas para no frenar el muestreo) |
