# Sesion serie unica con el ESP32. El puerto no se cierra a proposito (en esta PC,
# al cerrarlo la placa queda detenida). Si el USB se desconecta, espera y reabre.
# Uso: sesion.py PUERTO LOG CMD.TXT [CARPETA_RESPALDO local1 remoto1 [local2 remoto2 ...]]
#  1) detiene main.py con Ctrl-C (si no puede, espera a que se reconecte el USB)
#  2) respalda TODOS los archivos de la placa (con SHA-256) y sube los indicados
#     (temporal + SHA-256 + renombrar)
#  3) soft reset y queda como logger. cmd.txt: texto -> serie; "@ENRESET" -> pulso EN
import serial, sys, time, os, datetime, hashlib
port, out, cmdf = sys.argv[1], sys.argv[2], sys.argv[3]
respaldo = sys.argv[4] if len(sys.argv) >= 5 else None
pares = list(zip(sys.argv[5::2], sys.argv[6::2]))
f = open(out, "a", encoding="utf-8", buffering=1)
def w(t): f.write("%s %s\n" % (datetime.datetime.now().strftime("%H:%M:%S"), t))

def abrir():
    while True:
        try:
            x = serial.Serial(port, 115200, timeout=0.05)
            w("----- puerto %s abierto -----" % port)
            return x
        except serial.SerialException:
            time.sleep(0.3)

w("===== sesion iniciada =====")
s = abrir()

def leer(seg):
    b = b""; t0 = time.time()
    while time.time() - t0 < seg:
        b += s.read(4096)
    return b

def interrumpir():
    b = b""; t0 = time.time()
    while time.time() - t0 < 12:
        s.write(b"\x03"); b += leer(0.1)
        if b.rstrip().endswith(b">>>"):
            b += leer(0.3)
            if b.rstrip().endswith(b">>>"):
                return True, b
    return False, b

def esperar_replug():
    global s
    w("NO SE PUDO DETENER main.py; espero a que se desconecte y reconecte el USB")
    try:
        while True:
            d = s.read(4096)
            if d:
                w("(recibido) " + d.decode("utf-8", "replace").strip())
    except (serial.SerialException, OSError):
        w("----- USB desconectado -----")
        try: s.close()
        except Exception: pass
    s = abrir()

def raw_exec(code, espera=20):
    s.write(code.encode()); s.write(b"\x04")
    b = b""; t0 = time.time()
    while time.time() - t0 < espera:
        b += s.read(8192)
        if b.count(b"\x04") >= 2 and b.endswith(b">"):
            break
    if not b.startswith(b"OK"):
        raise RuntimeError("raw exec sin OK: %r" % b[:200])
    o, e = b[2:].split(b"\x04")[:2]
    if e.strip():
        raise RuntimeError("error en la placa: %s" % e.decode("utf-8", "replace"))
    return o.decode("utf-8", "replace")

if respaldo:
    while True:
        ok, b = interrumpir()
        w("arranque/interrupcion:\n" + b.decode("utf-8", "replace"))
        if ok:
            break
        esperar_replug()
    s.write(b"\r\x01"); b = leer(0.5)
    if b"raw REPL" not in b:
        w("no entro a raw REPL: %r" % b); sys.exit(3)
    # 1) respaldo de todo lo que hay en la placa, antes de subir nada
    os.makedirs(respaldo, exist_ok=True)
    nombres = eval(raw_exec("import os\nprint(repr([n for n in os.listdir() if not os.stat(n)[0] & 0x4000]))").strip())
    for n in nombres:
        hx = raw_exec("import binascii\nf=open(%r,'rb')\nwhile True:\n d=f.read(512)\n if not d: break\n print(binascii.hexlify(d).decode(),end='')\nf.close()" % n).strip()
        datos_placa = bytes.fromhex(hx)
        open(os.path.join(respaldo, n), "wb").write(datos_placa)
        w("respaldo %s (%d bytes) sha256 %s" % (n, len(datos_placa), hashlib.sha256(datos_placa).hexdigest()))
    # 2) subir cada archivo: temporal -> SHA-256 -> renombrar
    for local, remoto in pares:
        datos = open(local, "rb").read()
        tmp = remoto + ".nuevo"
        raw_exec("f=open(%r,'wb')" % tmp)
        for i in range(0, len(datos), 256):
            raw_exec("f.write(%r)" % datos[i:i + 256])
        raw_exec("f.close()")
        h = raw_exec("import hashlib,binascii\nf=open(%r,'rb');h=hashlib.sha256(f.read());f.close()\nprint(binascii.hexlify(h.digest()).decode())" % tmp).strip()
        loc = hashlib.sha256(datos).hexdigest()
        w("SHA-256 %s local %s / placa %s" % (remoto, loc, h))
        if h != loc:
            raw_exec("import os\nos.remove(%r)" % tmp)
            w("HASH DISTINTO en %s: borro el temporal y no subo nada mas" % remoto); sys.exit(4)
        raw_exec("import os\nos.rename(%r,%r)" % (tmp, remoto))
        w("SUBIDO %s (%s bytes) y verificado" % (remoto, raw_exec("import os\nprint(os.stat(%r)[6])" % remoto).strip()))
    s.write(b"\x02"); leer(0.3)
    w("----- soft reset (Ctrl-D) -----"); s.write(b"\x04")

linea = b""
while True:
    try:
        d = s.read(4096)
    except (serial.SerialException, OSError) as e:
        w("----- puerto perdido (%s) -----" % e)
        try: s.close()
        except Exception: pass
        s = abrir(); linea = b""; continue
    if d:
        linea += d
        while b"\n" in linea:
            l, linea = linea.split(b"\n", 1)
            w(l.decode("utf-8", "replace").rstrip("\r"))
    if os.path.exists(cmdf):
        c = open(cmdf, "rb").read(); os.remove(cmdf)
        if c.strip() == b"@ENRESET":
            w("----- pulso EN (reinicio por hardware) -----")
            s.dtr = False; s.rts = True; time.sleep(0.2); s.rts = False
        else:
            w(">>> enviado por serie: %r" % c); s.write(c)
