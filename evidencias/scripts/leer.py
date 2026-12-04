# Lee la consola del ESP32 sin tocar DTR/RTS (igual que mpremote: ambas activas).
# Uso: leer.py PUERTO SEGUNDOS SALIDA [softreset|"cmd:texto"]
import serial, sys, time
port, secs, out = sys.argv[1], float(sys.argv[2]), sys.argv[3]
accion = sys.argv[4] if len(sys.argv) > 4 else ""
s = serial.Serial(port, 115200, timeout=0.2)   # dtr=True, rts=True por defecto
if accion == "softreset":
    s.write(b"\r\x03\x03"); time.sleep(0.4); s.read(8192); s.write(b"\x04")
elif accion.startswith("cmd:"):
    s.write(accion[4:].encode() + b"\r")
t0 = time.time(); buf = b""
with open(out, "ab") as f:
    while time.time() - t0 < secs:
        d = s.read(4096)
        if d: f.write(d); f.flush(); buf += d; sys.stdout.write(d.decode("utf-8","replace")); sys.stdout.flush()
s.close()
