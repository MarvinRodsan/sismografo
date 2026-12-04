import serial, sys, time
s = serial.Serial(sys.argv[1], 115200, timeout=0.2)
buf = b""; t0 = time.time()
while time.time() - t0 < 5: buf += s.read(4096)
if buf.rstrip().endswith(b">>>"):
    buf += b"\n----- main.py se detuvo: Ctrl-D (soft reset) -----\n"; s.write(b"\x04")
t0 = time.time()
while time.time() - t0 < float(sys.argv[3]):
    d = s.read(4096)
    if d: buf += d
s.close(); open(sys.argv[2], "wb").write(buf); print(buf.decode("utf-8","replace"))
