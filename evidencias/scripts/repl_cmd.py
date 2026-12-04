import serial, sys, time
port, secs, out, cmd = sys.argv[1], float(sys.argv[2]), sys.argv[3], sys.argv[4]
s = serial.Serial(port, 115200, timeout=0.2); s.dtr = False; s.rts = False
s.write(b"\r\x03\x03"); time.sleep(0.4); s.read(8192)
s.write(b"\x02"); time.sleep(0.2); s.read(8192)          # REPL normal
s.write(cmd.encode() + b"\r")
t0 = time.time(); buf = b""
with open(out, "ab") as f:
    while time.time() - t0 < secs:
        d = s.read(4096)
        if d: f.write(d); f.flush(); buf += d
s.close(); sys.stdout.write(buf.decode("utf-8", "replace"))
