import serial, sys, time
s = serial.Serial(sys.argv[1], 115200, timeout=0.2)
buf = b""; t0 = time.time()
while time.time() - t0 < 4: buf += s.read(4096)
buf += b"\n----- Ctrl-D (soft reset) -----\n"; s.write(b"\x04")
t0 = time.time()
with open(sys.argv[2], "wb") as f:
    while time.time() - t0 < float(sys.argv[3]):
        d = s.read(4096)
        if d: buf += d
    f.write(buf)
s.close(); print(buf.decode("utf-8","replace"))
