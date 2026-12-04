import serial, sys, time
s = serial.Serial(sys.argv[1], 115200, timeout=0.2)
buf = b""; t0 = time.time()
while time.time() - t0 < 4: buf += s.read(4096)
lines = [
 "from machine import I2C, SoftI2C, Pin",
 "def t(b, n):\r try:\r  print(n, 'MPU', hex(b.readfrom_mem(0x68,0x75,1)[0]))\r except OSError as e:\r  print(n, 'MPU ERR', e)\r\r",
 "t(SoftI2C(scl=Pin(22), sda=Pin(21), freq=100000), 'SoftI2C')",
 "t(I2C(1, scl=Pin(22), sda=Pin(21), freq=100000), 'I2C(1)')",
 "t(I2C(0, scl=Pin(22), sda=Pin(21), freq=100000), 'I2C(0)')",
 "import sys; print([k for k in sys.modules])",
]
for l in lines:
    s.write(l.encode() + b"\r"); time.sleep(0.8); buf += s.read(4096)
t0 = time.time()
while time.time() - t0 < 1: buf += s.read(4096)
s.close(); open(sys.argv[2], "wb").write(buf); print(buf.decode("utf-8","replace"))
