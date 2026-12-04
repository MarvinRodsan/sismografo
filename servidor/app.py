"""Backend del sismógrafo: puente MQTT -> PostgreSQL + API y dashboard web (Flask).

La base de datos es la del equipo (db/01_esquema.sql): tablas con validaciones,
claves con bcrypt (pgcrypto) y vistas para las estadísticas.

Uso:
    python app.py                                   # inicia el servidor
    python app.py crear-usuario admin clave administrador
    python app.py crear-usuario operador1 clave operador
    python app.py reiniciar-bd                      # BORRA todo y recrea las tablas
    python app.py datos-prueba                      # carga db/02_datos_prueba.sql
"""
import csv
import io
import json
import os
import sys
import threading
import time
import uuid
from collections import deque
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from functools import wraps

import paho.mqtt.client as mqtt
import psycopg
from psycopg import conninfo
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from dotenv import load_dotenv
from flask import (Flask, Response, jsonify, redirect, render_template, request,
                   session, url_for)

load_dotenv()
DB_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/sismografo")
MQTT_HOST = os.getenv("MQTT_HOST", "broker.hivemq.com")
MQTT_PUERTO = int(os.getenv("MQTT_PUERTO", "1883"))
MQTT_USUARIO = os.getenv("MQTT_USUARIO") or None
MQTT_CLAVE = os.getenv("MQTT_CLAVE") or None
BASE = os.getenv("TOPICO_BASE", "sismografo/equipodsviii/esp32-01")
DISPOSITIVO = os.getenv("DISPOSITIVO", "esp32-01")
CARPETA_BD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "db")

app = Flask(__name__)
app.secret_key = os.getenv("FLASK_SECRET", "cambia_esto")

notificaciones = deque(maxlen=60)       # últimos mensajes de .../eventos
estado_mqtt = {"conectado": False}
_mapa_eventos = {}                      # ev_id del ESP32 -> id en la tabla eventos
_ultimo_t_s = {"valor": None}
_ultimo_uptime = {"valor": None}        # último uptime_s visto en .../estado
_ultimo_arranque = {"valor": None}      # hora (UTC) del último arranque del ESP32
_db_lock = threading.Lock()
_db_mqtt = {"con": None}

# Valores que aceptan los CHECK de 01_esquema.sql
NIVELES = {"reposo", "leve", "moderado", "fuerte"}
ESTADOS_ALARMA = NIVELES | {"confirmada"}
SEVERIDADES = {"leve", "moderado", "fuerte"}
ORIGENES = {"boton", "dashboard", "consola"}
FUENTES = {"simulador", "sensor"}


def db():
    return psycopg.connect(DB_URL, autocommit=True, row_factory=dict_row)


def db_puente():
    """Conexión persistente para el hilo MQTT (se reabre si se cae)."""
    con = _db_mqtt["con"]
    if con is None or con.closed:
        con = _db_mqtt["con"] = db()
    return con


def ts_de(msg):
    ts = msg.get("ts")
    if ts:
        try:
            return datetime.fromisoformat(ts.replace("Z", "+00:00"))
        except ValueError:
            pass
    return datetime.now(timezone.utc)


def solo(valor, permitidos, defecto=None):
    return valor if valor in permitidos else defecto


def a_json(filas):
    """Convierte fechas y decimales de PostgreSQL a algo que JSON entienda."""
    for f in filas:
        for k, v in f.items():
            if isinstance(v, (datetime, date)):
                f[k] = v.isoformat()
            elif isinstance(v, Decimal):
                f[k] = float(v)
            elif isinstance(v, timedelta):
                f[k] = v.total_seconds()
    return filas


# ======================= Puente MQTT -> PostgreSQL =======================
# Las consultas siguen db/03_consultas_backend.sql. La diferencia: el ESP32 manda
# ev_id, así que se actualiza el evento exacto; si no se conoce (servidor
# reiniciado a mitad de un evento) se usa la regla del archivo: el último abierto.
SQL_ULTIMO_ABIERTO = ("(SELECT id FROM eventos WHERE dispositivo_id = %(dispositivo)s AND fin IS NULL"
                      " ORDER BY inicio DESC LIMIT 1)")
SQL_ULTIMA_PENDIENTE = ("(SELECT id FROM eventos WHERE dispositivo_id = %(dispositivo)s"
                        " AND con_alarma AND NOT confirmado ORDER BY inicio DESC LIMIT 1)")


def guardar_lectura(cur, m):
    nivel = solo(m.get("nivel"), NIVELES)
    estado = solo(m.get("estado_alarma"), ESTADOS_ALARMA)
    if nivel is None or estado is None or m.get("pico_g") is None or m.get("rms_g") is None:
        print("[bd] Lectura ignorada (datos incompletos):", m)
        return
    serie = m.get("serie_g")
    cur.execute(
        "INSERT INTO lecturas (dispositivo_id, ts, pico_g, rms_g, nivel, estado_alarma, serie_g)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s)",
        (m.get("dispositivo", DISPOSITIVO), ts_de(m), max(0, m["pico_g"]), max(0, m["rms_g"]),
         nivel, estado, serie[:10] if serie else None))


def registrar_arranque(cur, m, segundos, reinicio):
    """Guarda la hora del último arranque del ESP32 (hora del mensaje - segundos
    desde que arrancó). Si es un reinicio detectado, cierra los eventos que
    quedaron abiertos de antes; sus alarmas sin confirmar siguen pendientes,
    porque nadie las confirmó."""
    arranque = ts_de(m) - timedelta(seconds=float(segundos or 0))
    previo = _ultimo_arranque["valor"]
    if previo is not None and abs((arranque - previo).total_seconds()) < 5:
        return                          # ya registrado (por el estado o por un evento)
    _ultimo_arranque["valor"] = arranque
    if not reinicio:
        return
    ahora = datetime.now(timezone.utc)
    cur.execute("UPDATE eventos SET fin = GREATEST(%(ahora)s, inicio),"
                " duracion_s = EXTRACT(EPOCH FROM GREATEST(%(ahora)s, inicio) - inicio)"
                " WHERE dispositivo_id = %(d)s AND fin IS NULL AND inicio < %(arranque)s",
                {"ahora": ahora, "arranque": arranque, "d": m.get("dispositivo", DISPOSITIVO)})
    print("[bd] El ESP32 se reinició (arranque %s); eventos abiertos cerrados: %d"
          % (arranque.isoformat(timespec="seconds"), cur.rowcount))


def guardar_evento(cur, m):
    tipo = m.get("tipo")
    t_s = m.get("t_s")
    # Si el ESP32 se reinició, sus ev_id vuelven a empezar en 1
    if t_s is not None and _ultimo_t_s["valor"] is not None and t_s < _ultimo_t_s["valor"]:
        _mapa_eventos.clear()
        registrar_arranque(cur, m, t_s, True)
    if t_s is not None:
        _ultimo_t_s["valor"] = t_s

    p = {"dispositivo": m.get("dispositivo", DISPOSITIVO), "ts": ts_de(m),
         "nivel": solo(m.get("nivel"), SEVERIDADES), "pico": m.get("pico"),
         "duracion": m.get("duracion"), "origen": solo(m.get("origen"), ORIGENES),
         "payload": Jsonb(m)}
    fila = _mapa_eventos.get(m.get("ev_id"))
    abierto = "%(id)s" if fila else SQL_ULTIMO_ABIERTO
    pendiente = "%(id)s" if fila else SQL_ULTIMA_PENDIENTE
    p["id"] = fila

    if tipo == "evento_inicio":
        if p["nivel"] is None or p["pico"] is None:
            print("[bd] evento_inicio ignorado (nivel o pico inválido):", m)
            return
        cur.execute(
            "INSERT INTO eventos (dispositivo_id, inicio, intensidad_max_g, severidad, payload)"
            " VALUES (%(dispositivo)s, %(ts)s - make_interval(secs => %(dur)s), %(pico)s, %(nivel)s,"
            " %(payload)s) RETURNING id", {**p, "dur": float(p["duracion"] or 0)})
        _mapa_eventos[m.get("ev_id")] = cur.fetchone()["id"]
    elif tipo == "evento_sube" and p["nivel"]:
        cur.execute("UPDATE eventos SET severidad = %(nivel)s,"
                    " intensidad_max_g = GREATEST(intensidad_max_g, COALESCE(%(pico)s, 0))"
                    " WHERE id = " + abierto, p)
    elif tipo == "alarma":
        # El evento sí hizo sonar la alarma (aunque antes se hubiera registrado en silencio)
        cur.execute("UPDATE eventos SET con_alarma = true WHERE id = " + abierto, p)
    elif tipo == "sin_alarma":
        # Modo noche, desarmado, enfriamiento o ya había otra alarma: registro silencioso
        cur.execute("UPDATE eventos SET con_alarma = false"
                    " WHERE id = " + abierto + " AND NOT confirmado AND NOT escalado", p)
    elif tipo == "escalamiento":
        cur.execute("UPDATE eventos SET escalado = true, con_alarma = true WHERE id = " + pendiente, p)
    elif tipo == "confirmada":
        cur.execute("UPDATE eventos SET confirmado = true, con_alarma = true,"
                    " confirmado_por = %(origen)s WHERE id = " + pendiente, p)
        # El ESP32 tiene una sola alarma activa: confirmarla silencia también las
        # alarmas de los eventos anteriores que subieron de nivel (desde su arranque)
        desde = _ultimo_arranque["valor"] or datetime.now(timezone.utc) - timedelta(hours=1)
        cur.execute("UPDATE eventos SET confirmado = true, con_alarma = true, confirmado_por = %(origen)s"
                    " WHERE dispositivo_id = %(dispositivo)s AND con_alarma AND NOT confirmado"
                    " AND inicio >= %(desde)s", {**p, "desde": desde})
    elif tipo == "evento_fin":
        cur.execute("UPDATE eventos SET fin = GREATEST(%(ts)s, inicio), duracion_s = %(duracion)s,"
                    " intensidad_max_g = GREATEST(intensidad_max_g, COALESCE(%(pico)s, 0)),"
                    " severidad = COALESCE(%(nivel)s, severidad),"
                    " payload = payload || jsonb_build_object('fin', %(payload)s::jsonb)"
                    " WHERE id = " + abierto, p)
    # descartado, alarma_fin y comando no cambian la base: solo van al dashboard


def guardar_estado(cur, m):
    disp = m.get("dispositivo", DISPOSITIVO)
    if m.get("online") is False and "uptime_s" not in m:          # Last Will
        cur.execute("INSERT INTO estado_dispositivo (dispositivo_id, online, payload)"
                    " VALUES (%s, false, %s)", (disp, Jsonb(m)))
        return
    up = m.get("uptime_s")
    if up is not None:
        if _ultimo_uptime["valor"] is not None and up < _ultimo_uptime["valor"]:
            registrar_arranque(cur, m, up, True)            # el ESP32 se reinició
        elif _ultimo_arranque["valor"] is None:
            registrar_arranque(cur, m, up, False)           # primer estado desde que arrancó el servidor
        _ultimo_uptime["valor"] = up
    cur.execute(
        "INSERT INTO estado_dispositivo (dispositivo_id, ts, online, uptime_s, mem_libre, rssi, armado,"
        " modo_noche, estado_alarma, fuente, pendientes, reconexiones, payload)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
        (disp, ts_de(m), bool(m.get("online", True)), m.get("uptime_s"), m.get("mem_libre"),
         m.get("rssi"), m.get("armado"), m.get("modo_noche"),
         solo(m.get("estado_alarma"), ESTADOS_ALARMA), solo(m.get("fuente"), FUENTES),
         m.get("pendientes"), m.get("reconexiones"), Jsonb(m)))
    if "umbral_leve_g" in m:
        # El ESP32 informa los ajustes que tiene aplicados: la tabla queda igual a la placa
        cur.execute(
            "INSERT INTO configuracion (dispositivo_id, umbral_leve, umbral_moderado, umbral_fuerte,"
            " duracion_min_s, modo_noche, armado) VALUES (%s,%s,%s,%s,%s,%s,%s)"
            " ON CONFLICT (dispositivo_id) DO UPDATE SET umbral_leve=EXCLUDED.umbral_leve,"
            " umbral_moderado=EXCLUDED.umbral_moderado, umbral_fuerte=EXCLUDED.umbral_fuerte,"
            " duracion_min_s=EXCLUDED.duracion_min_s, modo_noche=EXCLUDED.modo_noche,"
            " armado=EXCLUDED.armado"
            " WHERE (configuracion.umbral_leve, configuracion.umbral_moderado, configuracion.umbral_fuerte,"
            "        configuracion.duracion_min_s, configuracion.modo_noche, configuracion.armado)"
            "   IS DISTINCT FROM (EXCLUDED.umbral_leve, EXCLUDED.umbral_moderado, EXCLUDED.umbral_fuerte,"
            "        EXCLUDED.duracion_min_s, EXCLUDED.modo_noche, EXCLUDED.armado)",
            (disp, m["umbral_leve_g"], m["umbral_moderado_g"], m["umbral_fuerte_g"],
             m.get("duracion_min_s", 2), bool(m.get("modo_noche")), bool(m.get("armado", True))))


def al_conectar(cliente, userdata, flags, reason_code, properties):
    estado_mqtt["conectado"] = reason_code == 0
    print("MQTT conectado a %s" % MQTT_HOST if reason_code == 0 else "MQTT rechazado: %s" % reason_code)
    cliente.subscribe(BASE + "/#", qos=1)


def al_desconectar(cliente, userdata, flags, reason_code, properties):
    estado_mqtt["conectado"] = False


def al_mensaje(cliente, userdata, msg):
    sub = msg.topic.rsplit("/", 1)[-1]
    if sub == "comandos":
        return
    try:
        m = json.loads(msg.payload)
    except ValueError:
        print("JSON inválido en", msg.topic)
        return
    if sub == "eventos":
        notificaciones.appendleft({"recibido": datetime.now().strftime("%H:%M:%S"), **m})
    with _db_lock:
        for intento in range(2):
            try:
                with db_puente().cursor() as cur:
                    if sub == "lecturas":
                        guardar_lectura(cur, m)
                    elif sub == "eventos":
                        guardar_evento(cur, m)
                    elif sub == "estado":
                        guardar_estado(cur, m)
                break
            except psycopg.OperationalError as e:
                print("Base de datos no disponible:", e)
                _db_mqtt["con"] = None
                time.sleep(1)
            except psycopg.Error as e:
                # Un CHECK de la base rechazó el dato: se avisa y se sigue con el resto
                print("[bd] %s rechazado: %s | %s" % (sub, str(e).splitlines()[0], m))
                break


cliente_mqtt = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                           client_id="servidor-sismografo-" + uuid.uuid4().hex[:8])
if MQTT_USUARIO:
    cliente_mqtt.username_pw_set(MQTT_USUARIO, MQTT_CLAVE)
cliente_mqtt.on_connect = al_conectar
cliente_mqtt.on_disconnect = al_desconectar
cliente_mqtt.on_message = al_mensaje


# ======================= Autenticación =======================
def requiere_login(rol=None):
    def deco(f):
        @wraps(f)
        def envuelta(*a, **k):
            if "usuario" not in session:
                if request.path.startswith("/api/"):
                    return jsonify(error="no autenticado"), 401
                return redirect(url_for("login"))
            if rol and session.get("rol") != rol:
                return jsonify(error="se requiere rol " + rol), 403
            return f(*a, **k)
        return envuelta
    return deco


@app.route("/login", methods=["GET", "POST"])
def login():
    error = None
    if request.method == "POST":
        # [login] de 03_consultas_backend.sql: bcrypt lo verifica PostgreSQL
        with db() as con:
            u = con.execute("SELECT id, usuario, rol FROM usuarios"
                            " WHERE usuario = %(usuario)s AND hash_clave = crypt(%(clave)s, hash_clave)",
                            {"usuario": request.form.get("usuario", ""),
                             "clave": request.form.get("clave", "")}).fetchone()
        if u:
            session["usuario"], session["rol"] = u["usuario"], u["rol"]
            return redirect(url_for("inicio"))
        error = "Usuario o contraseña incorrectos"
    return render_template("login.html", error=error)


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


# ======================= Dashboard y API =======================
@app.route("/")
@requiere_login()
def inicio():
    return render_template("index.html", usuario=session["usuario"], rol=session["rol"])


@app.route("/api/vivo")
@requiere_login()
def api_vivo():
    seg = min(int(request.args.get("segundos", 60)), 600)
    with db() as con:
        filas = con.execute(
            "SELECT ts, pico_g, rms_g, nivel, estado_alarma, serie_g FROM lecturas"
            " WHERE dispositivo_id=%s AND ts > now() - make_interval(secs => %s) ORDER BY ts",
            (DISPOSITIVO, float(seg))).fetchall()
    return jsonify(a_json(filas))


@app.route("/api/estado")
@requiere_login()
def api_estado():
    with db() as con:
        e = con.execute("SELECT * FROM v_estado_actual WHERE dispositivo_id=%s", (DISPOSITIVO,)).fetchone()
        completo = con.execute("SELECT payload FROM estado_dispositivo WHERE dispositivo_id=%s AND online"
                               " ORDER BY id DESC LIMIT 1", (DISPOSITIVO,)).fetchone()
        ultima = con.execute("SELECT max(ts) AS t FROM estado_dispositivo WHERE dispositivo_id=%s AND online",
                             (DISPOSITIVO,)).fetchone()["t"]
        cfg = con.execute("SELECT * FROM configuracion WHERE dispositivo_id=%s", (DISPOSITIVO,)).fetchone()
    datos = dict(completo["payload"]) if completo else {}   # último estado completo conocido
    if e:
        datos["online"] = e["online"]                     # Last Will => online: false
        if e["online"] and e["hace"].total_seconds() > 35:
            datos["online"] = False                       # sin reportes recientes
    datos["ultima_conexion"] = ultima.isoformat() if ultima else None
    datos["broker_conectado"] = estado_mqtt["conectado"]
    if cfg:
        datos["enfriamiento_s"] = cfg["enfriamiento_s"]
        datos["escalamiento_s"] = cfg["escalamiento_s"]
    return jsonify(datos)


@app.route("/api/eventos")
@requiere_login()
def api_eventos():
    lim = min(int(request.args.get("limite", 20)), 200)
    with db() as con:
        filas = con.execute(
            "SELECT id, inicio, fin, duracion_s, intensidad_max_g, severidad, con_alarma, confirmado,"
            " confirmado_por, escalado FROM eventos WHERE dispositivo_id=%s ORDER BY inicio DESC LIMIT %s",
            (DISPOSITIVO, lim)).fetchall()
    return jsonify(a_json(filas))


RANGOS = {"dia": "1 day", "semana": "7 days", "mes": "30 days"}


@app.route("/api/historial")
@requiere_login()
def api_historial():
    """[historial_eventos] de 03_consultas_backend.sql, de 10 en 10."""
    rango = RANGOS.get(request.args.get("rango"), "7 days")
    pagina = max(0, int(request.args.get("pagina", 0)))
    p = {"dispositivo": DISPOSITIVO, "rango": rango, "limite": 10, "desde": pagina * 10}
    with db() as con:
        total = con.execute("SELECT count(*) AS n FROM eventos WHERE dispositivo_id = %(dispositivo)s"
                            " AND inicio >= now() - %(rango)s::interval", p).fetchone()["n"]
        filas = con.execute(
            "SELECT id, inicio, fin, intensidad_max_g AS pico_g, duracion_s, severidad,"
            "       confirmado_por, escalado,"
            "       CASE WHEN NOT con_alarma THEN 'silenciosa'"
            "            WHEN confirmado     THEN 'confirmada'"
            "            ELSE 'pendiente' END AS estado_alarma"
            " FROM eventos WHERE dispositivo_id = %(dispositivo)s"
            "   AND inicio >= now() - %(rango)s::interval"
            " ORDER BY inicio DESC LIMIT %(limite)s OFFSET %(desde)s", p).fetchall()
    return jsonify(total=total, pagina=pagina, por_pagina=10, eventos=a_json(filas))


@app.route("/api/estadisticas")
@requiere_login()
def api_estadisticas():
    """Vistas de 01_esquema.sql: estadísticas, top 5, eventos por día y alarmas pendientes."""
    unidad = {"dia": "hour", "semana": "day", "mes": "day"}
    vista = request.args.get("vista", "semana")
    if vista not in unidad:
        vista = "semana"
    p = {"dispositivo": DISPOSITIVO, "unidad": unidad[vista], "rango": RANGOS[vista]}
    with db() as con:
        est = con.execute("SELECT * FROM v_estadisticas WHERE dispositivo_id = %(dispositivo)s", p).fetchone()
        top5 = con.execute("SELECT * FROM v_top5_eventos WHERE dispositivo_id = %(dispositivo)s", p).fetchall()
        por_dia = con.execute("SELECT * FROM v_eventos_por_dia WHERE dispositivo_id = %(dispositivo)s"
                              " AND dia > (now() AT TIME ZONE 'America/Panama')::date - 14 ORDER BY dia", p).fetchall()
        pendientes = con.execute("SELECT count(*) AS n FROM v_alarmas_pendientes"
                                 " WHERE dispositivo_id = %(dispositivo)s", p).fetchone()["n"]
        # [curva_rms] de 03_consultas_backend.sql
        curva = con.execute(
            "SELECT date_trunc(%(unidad)s, ts AT TIME ZONE 'America/Panama') AS periodo,"
            "       round(avg(rms_g)::numeric, 4) AS rms_promedio_g, max(pico_g) AS pico_max_g"
            " FROM lecturas WHERE dispositivo_id = %(dispositivo)s AND ts >= now() - %(rango)s::interval"
            " GROUP BY periodo ORDER BY periodo", p).fetchall()
    return jsonify(resumen=a_json([dict(est)])[0] if est else {}, pendientes=pendientes,
                   top5=a_json(top5), por_dia=a_json(por_dia), curva=a_json(curva), vista=vista)


@app.route("/api/notificaciones")
@requiere_login()
def api_notificaciones():
    return jsonify(list(notificaciones)[:30])


COMANDOS_ADMIN = {"set_umbrales", "set_duracion", "modo_noche", "armar", "calibrar", "escenario"}

# Dashboard -> base de datos -> tópico …/comandos (03_consultas_backend.sql):
# primero se guarda el cambio; si la base lo acepta, se publica el comando.
SQL_CAMBIOS = {
    "set_umbrales": "UPDATE configuracion SET umbral_leve = %(leve)s, umbral_moderado = %(moderado)s,"
                    " umbral_fuerte = %(fuerte)s WHERE dispositivo_id = %(dispositivo)s RETURNING *",
    "set_duracion": "UPDATE configuracion SET duracion_min_s = %(valor)s"
                    " WHERE dispositivo_id = %(dispositivo)s RETURNING *",
    "modo_noche": "UPDATE configuracion SET modo_noche = %(valor)s"
                  " WHERE dispositivo_id = %(dispositivo)s RETURNING *",
    "armar": "UPDATE configuracion SET armado = %(valor)s WHERE dispositivo_id = %(dispositivo)s RETURNING *",
}


@app.route("/api/comando", methods=["POST"])
@requiere_login()
def api_comando():
    cmd = request.get_json(silent=True) or {}
    nombre = cmd.get("cmd")
    if nombre not in COMANDOS_ADMIN | {"confirmar", "silenciar"}:
        return jsonify(ok=False, error="comando desconocido"), 400
    if nombre in COMANDOS_ADMIN and session.get("rol") != "administrador":
        return jsonify(ok=False, error="solo un administrador puede cambiar la configuración"), 403
    if nombre in SQL_CAMBIOS:
        try:
            with db() as con:
                if con.execute(SQL_CAMBIOS[nombre], {"dispositivo": DISPOSITIVO, **cmd}).fetchone() is None:
                    con.execute("INSERT INTO configuracion (dispositivo_id) VALUES (%s)", (DISPOSITIVO,))
                    con.execute(SQL_CAMBIOS[nombre], {"dispositivo": DISPOSITIVO, **cmd})
        except psycopg.errors.CheckViolation:
            return jsonify(ok=False, error="La base de datos rechazó el valor: revisa que leve < moderado"
                                           " < fuerte y que la duración esté entre 0.4 y 10 s."), 400
        except (psycopg.Error, KeyError) as e:
            return jsonify(ok=False, error="No se pudo guardar el cambio (%s)." % str(e).splitlines()[0]), 400
    info = cliente_mqtt.publish(BASE + "/comandos", json.dumps(cmd), qos=1)
    return jsonify(ok=info.rc == mqtt.MQTT_ERR_SUCCESS, enviado=cmd)


@app.route("/api/exportar.csv")
@requiere_login()
def api_exportar():
    tabla = request.args.get("tabla", "eventos")
    consultas = {
        "eventos": "SELECT id, dispositivo_id, inicio, fin, duracion_s, intensidad_max_g, severidad,"
                   " con_alarma, confirmado, confirmado_por, escalado FROM eventos ORDER BY inicio",
        "lecturas": "SELECT id, dispositivo_id, ts, pico_g, rms_g, nivel, estado_alarma FROM lecturas ORDER BY ts",
        "estadisticas": "SELECT * FROM v_estadisticas",
        "por_dia": "SELECT * FROM v_eventos_por_dia ORDER BY dia",
    }
    if tabla not in consultas:
        return "tabla no válida", 400
    salida = io.StringIO()
    with db() as con:
        cur = con.execute(consultas[tabla])
        w = csv.writer(salida)
        w.writerow([d.name for d in cur.description])
        for fila in cur:
            w.writerow(list(fila.values()))
    return Response(salida.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=%s.csv" % tabla})


# ======================= Base de datos =======================
def correr_sql(archivo):
    with open(os.path.join(CARPETA_BD, archivo), encoding="utf-8") as f:
        texto = f.read()
    with psycopg.connect(DB_URL, autocommit=True) as con:
        con.execute(texto)


def preparar_bd():
    """Crea la base 'sismografo' si no existe y, si está vacía, corre 01_esquema.sql.
    Nunca borra datos: si las tablas ya están, solo revisa que sean las del equipo."""
    datos = conninfo.conninfo_to_dict(DB_URL)
    nombre = datos.get("dbname") or "sismografo"
    try:
        con = db()
    except psycopg.OperationalError as e:
        texto = str(e)
        if "does not exist" in texto or "no existe" in texto:
            datos["dbname"] = "postgres"
            with psycopg.connect(conninfo.make_conninfo(**datos), autocommit=True) as adm:
                adm.execute('CREATE DATABASE "%s"' % nombre.replace('"', ""))
            print("[bd] Base de datos '%s' creada" % nombre)
            con = db()
        else:
            print("\n[bd] No pude conectar a PostgreSQL.")
            if "password" in texto or "contrase" in texto or "autentifica" in texto:
                print("     La contraseña de DATABASE_URL en el .env no es la correcta.")
            else:
                print("     Revisa que PostgreSQL esté instalado y su servicio encendido")
                print("     (Windows: tecla Win > 'Servicios' > postgresql-x64-... > Iniciar).")
            print("     DATABASE_URL usa: %s@%s:%s/%s\n" % (datos.get("user"), datos.get("host"),
                                                          datos.get("port", "5432"), nombre))
            raise SystemExit(1)
    with con:
        hay = con.execute("SELECT to_regclass('public.eventos') IS NOT NULL AS t").fetchone()["t"]
        if hay:
            nuevo = con.execute("SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'eventos'"
                                " AND column_name = 'con_alarma'").fetchone()["n"]
            vistas = con.execute("SELECT to_regclass('public.v_estadisticas') IS NOT NULL AS t").fetchone()["t"]
    if not hay:
        correr_sql("01_esquema.sql")
        print("[bd] Tablas y vistas creadas (01_esquema.sql). Usuario inicial: admin / contra123")
    elif not (nuevo and vistas):
        print("\n[bd] La base '%s' tiene tablas de una versión anterior." % nombre)
        print("     Corre:  python app.py reiniciar-bd   (borra los datos y crea las tablas nuevas)\n")
        raise SystemExit(1)
    else:
        print("[bd] Base de datos '%s' lista" % nombre)


def crear_usuario(usuario, clave, rol="operador"):
    # [crear_usuario] de 03_consultas_backend.sql, actualizando la clave si ya existe
    with db() as con:
        con.execute("INSERT INTO usuarios (usuario, hash_clave, rol)"
                    " VALUES (%(u)s, crypt(%(c)s, gen_salt('bf', 10)), %(r)s)"
                    " ON CONFLICT (usuario) DO UPDATE SET hash_clave = EXCLUDED.hash_clave, rol = EXCLUDED.rol",
                    {"u": usuario, "c": clave, "r": rol})
    print("Usuario '%s' (%s) listo" % (usuario, rol))


# ======================= Arranque =======================
if __name__ == "__main__":
    orden = sys.argv[1] if len(sys.argv) > 1 else ""
    if orden == "reiniciar-bd":
        if input("Esto BORRA todas las lecturas, eventos y usuarios. Escribe SI para seguir: ").strip() != "SI":
            sys.exit("Cancelado.")
        try:
            db().close()
        except psycopg.OperationalError:
            preparar_bd()          # crea la base si no existe (y sus tablas)
        correr_sql("01_esquema.sql")
        print("[bd] Base recreada. Usuario inicial: admin / contra123")
        sys.exit(0)
    preparar_bd()
    if orden == "datos-prueba":
        correr_sql("02_datos_prueba.sql")
        print("[bd] Datos de prueba cargados (02_datos_prueba.sql)")
        sys.exit(0)
    if orden == "crear-usuario" and len(sys.argv) >= 4:
        crear_usuario(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else "operador")
        sys.exit(0)
    cliente_mqtt.connect_async(MQTT_HOST, MQTT_PUERTO, keepalive=30)
    cliente_mqtt.loop_start()
    app.run(host="0.0.0.0", port=int(os.getenv("PUERTO_WEB", "5000")), debug=False)
