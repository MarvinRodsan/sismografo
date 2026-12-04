import serial, sys, time
port, secs, out = sys.argv[1], float(sys.argv[2]), sys.argv[3]
s = serial.Serial(port, 115200, timeout=0.2); s.dtr = False; s.rts = False
s.write(b"\r\x03\x03"); time.sleep(0.3); s.read(4096); s.write(b"\x04")   # Ctrl-C y Ctrl-D = soft reset
t0 = time.time(); buf = b""
with open(out, "ab") as f:
    while time.time() - t0 < secs:
        d = s.read(4096)
        if d: f.write(d); f.flush(); buf += d
s.close(); sys.stdout.write(buf.decode("utf-8", "replace"))
