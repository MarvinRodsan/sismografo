# Prueba de la corrección de alarmas pendientes con mensajes simulados del ESP32,
# en una base APARTE (sismografo_prueba). No toca la base real.
import os, sys
from datetime import datetime, timedelta, timezone
os.environ["DATABASE_URL"] = "postgresql://postgres:<CLAVE_OCULTA>@localhost:5432/sismografo_prueba"
sys.path.insert(0, sys.argv[1]); os.chdir(sys.argv[1])
import app
app.preparar_bd()
with app.db() as con:
    con.execute("TRUNCATE eventos, estado_dispositivo RESTART IDENTITY")
base = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(minutes=10)
def iso(seg): return (base + timedelta(seconds=seg)).isoformat().replace("+00:00", "Z")
def est(seg, up): return {"dispositivo": "esp32-01", "ts": iso(seg), "t_s": up, "online": True, "uptime_s": up,
                         "estado_alarma": "reposo", "umbral_leve_g": 0.03, "umbral_moderado_g": 0.08, "umbral_fuerte_g": 0.15}
def ev(seg, t_s, tipo, **k): return {"dispositivo": "esp32-01", "ts": iso(seg), "t_s": t_s, "tipo": tipo, **k}
def enviar(m, cual):
    with app.db() as con, con.cursor() as cur:
        (app.guardar_estado if cual == "estado" else app.guardar_evento)(cur, m)
def tabla(titulo):
    print("\n" + titulo)
    with app.db() as con:
        for f in con.execute("SELECT id, to_char(inicio,'HH24:MI:SS') ini, to_char(fin,'HH24:MI:SS') fin,"
                             " round(duracion_s::numeric,1) dur, severidad, con_alarma, confirmado, confirmado_por"
                             " FROM eventos ORDER BY id"):
            print("   ", dict(f))
        print("    pendientes en v_alarmas_pendientes:",
              [r["id"] for r in con.execute("SELECT id FROM v_alarmas_pendientes ORDER BY id")])

# --- Arranque A del ESP32 (a los 0 s) ---
enviar(est(10, 10), "estado")
print("arranque A registrado:", app._ultimo_arranque["valor"])
# Evento X: alarma leve que NADIE confirma y queda abierta (el ESP32 se reinicia a mitad)
enviar(ev(60, 58.0, "evento_inicio", ev_id=1, nivel="leve", pico=0.05, duracion=2.0), "eventos")
enviar(ev(60, 58.4, "alarma", ev_id=1, nivel="leve", pico=0.05), "eventos")
tabla("1) Antes del reinicio (evento X abierto y pendiente):")

# --- Reinicio: arranque B a los 120 s (estado con uptime menor) ---
enviar(est(128, 8), "estado")
print("arranque B registrado:", app._ultimo_arranque["valor"])
tabla("2) Tras detectar el reinicio (X cerrado, sigue pendiente):")

# --- Secuencia del defecto: leve (ev 1) -> fin -> fuerte (ev 2) -> confirmada ---
enviar(ev(150, 30.0, "evento_inicio", ev_id=1, nivel="leve", pico=0.036, duracion=2.0), "eventos")
enviar(ev(150, 30.4, "alarma", ev_id=1, nivel="leve", pico=0.036), "eventos")
enviar(ev(153, 33.4, "evento_fin", ev_id=1, nivel="leve", pico=0.036, duracion=3.4), "eventos")
# un evento silencioso (enfriamiento/modo noche) que NO debe confirmarse
enviar(ev(160, 40.0, "evento_inicio", ev_id=2, nivel="leve", pico=0.04, duracion=2.0), "eventos")
enviar(ev(160, 40.2, "sin_alarma", ev_id=2, nivel="leve", motivo="ya hay una alarma de nivel igual o mayor"), "eventos")
enviar(ev(163, 43.0, "evento_fin", ev_id=2, nivel="leve", pico=0.04, duracion=3.0), "eventos")
enviar(ev(170, 50.0, "evento_inicio", ev_id=3, nivel="fuerte", pico=0.206, duracion=2.0), "eventos")
enviar(ev(170, 50.5, "alarma", ev_id=3, nivel="fuerte", pico=0.206), "eventos")
enviar(ev(186, 66.0, "evento_fin", ev_id=3, nivel="fuerte", pico=1.622, duracion=16.4), "eventos")
tabla("3) Antes de confirmar (leve y fuerte del arranque B pendientes):")
enviar(ev(200, 80.0, "confirmada", ev_id=3, nivel="fuerte", origen="dashboard"), "eventos")
tabla("4) Tras confirmar desde el dashboard:")

with app.db() as con:
    r = {f["id"]: f for f in con.execute("SELECT id, fin, con_alarma, confirmado, confirmado_por FROM eventos")}
ok = (r[1]["fin"] is not None and r[1]["con_alarma"] and not r[1]["confirmado"]          # X: cerrado y pendiente
      and r[2]["confirmado"] and r[2]["confirmado_por"] == "dashboard"                  # leve del arranque B
      and r[4]["confirmado"] and r[4]["confirmado_por"] == "dashboard"                  # fuerte del arranque B
      and not r[3]["con_alarma"] and not r[3]["confirmado"])                            # silencioso intacto
print("\nRESULTADO:", "PASA" if ok else "FALLA")
