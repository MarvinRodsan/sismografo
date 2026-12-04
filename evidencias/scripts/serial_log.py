import serial, sys, time
port, secs, out = sys.argv[1], float(sys.argv[2]), sys.argv[3]
reset = len(sys.argv) > 4 and sys.argv[4] == "reset"
s = serial.Serial(port, 115200, timeout=0.2)
if reset:
    s.dtr = False; s.rts = True; time.sleep(0.2); s.rts = False   # EN bajo -> alto = reinicio por hardware
t0 = time.time(); buf = b""
with open(out, "ab") as f:
    while time.time() - t0 < secs:
        d = s.read(4096)
        if d:
            f.write(d); f.flush(); buf += d
s.close()
sys.stdout.write(buf.decode("utf-8", "replace"))
