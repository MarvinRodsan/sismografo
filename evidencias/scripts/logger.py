# Mantiene el puerto del ESP32 abierto (abrir/cerrar el puerto reinicia esta placa),
# guarda todo lo que imprime con la hora de la PC y se reconecta solo si el USB
# se desconecta. Si main.py se detiene en el REPL (I2C trabado tras un reinicio),
# envía Ctrl-D (soft reset). Si existe cmd.txt, envía su contenido y lo borra.
import serial, sys, time, os, datetime
port, out, cmdf = sys.argv[1], sys.argv[2], sys.argv[3]
f = open(out, "a", encoding="utf-8", buffering=1)
def w(t): f.write("%s %s\n" % (datetime.datetime.now().strftime("%H:%M:%S"), t))
w("===== logger iniciado =====")
while True:
    try:
        s = serial.Serial(port, 115200, timeout=0.2)
    except serial.SerialException:
        time.sleep(0.5); continue
    w("----- puerto %s abierto -----" % port)
    linea = b""; ultimo = time.time(); softresets = 0
    try:
        while True:
            d = s.read(4096)
            if d:
                ultimo = time.time(); linea += d
                while b"\n" in linea:
                    l, linea = linea.split(b"\n", 1)
                    w(l.decode("utf-8", "replace").rstrip("\r"))
            if linea.rstrip().endswith(b">>>") and time.time() - ultimo > 1.5:
                linea = b""; softresets += 1
                if softresets > 3:
                    w("----- main.py se detuvo 4 veces; no envio mas Ctrl-D -----"); ultimo = time.time() + 1e9; continue
                w("----- main.py detenido (REPL); envio Ctrl-D (soft reset) -----")
                s.write(b"\x04"); ultimo = time.time()
            if os.path.exists(cmdf):
                c = open(cmdf, "rb").read(); os.remove(cmdf)
                w(">>> enviado por serie: %r" % c); s.write(c)
    except (serial.SerialException, OSError) as e:
        w("----- puerto perdido (%s); espero a que vuelva -----" % e)
        try: s.close()
        except Exception: pass
        time.sleep(0.5)
