import serial, sys, time
s = serial.Serial(sys.argv[1], 115200, timeout=0.2)
buf = b""; t0 = time.time()
while time.time() - t0 < 4: buf += s.read(4096)
lines = LINES if False else [
 "from machine import I2C, Pin",
 "i2c = I2C(0, scl=Pin(22), sda=Pin(21), freq=100000)",
 "print('scan', [hex(a) for a in i2c.scan()])",
 "print('MPU', hex(i2c.readfrom_mem(0x68,0x75,1)[0]))",
 "i2c.writeto(0x3c, bytes([0,0xAE])); print('OLED OK')",
]
for l in lines:
    s.write(l.encode() + b"\r"); time.sleep(0.6); buf += s.read(4096)
t0 = time.time()
while time.time() - t0 < 1: buf += s.read(4096)
s.close(); open(sys.argv[2], "wb").write(buf); print(buf.decode("utf-8","replace"))
