import serial, sys, time
s = serial.Serial(sys.argv[1], 115200, timeout=0.2)
buf = b""; t0 = time.time()
while time.time() - t0 < 4: buf += s.read(4096)
lines = [
 "from machine import SoftI2C, Pin, PWM",
 "def t(n):\r try:\r  b = SoftI2C(scl=Pin(22), sda=Pin(21), freq=100000); print(n, 'MPU', hex(b.readfrom_mem(0x68,0x75,1)[0]))\r except OSError as e:\r  print(n, 'MPU ERR', e)\r\r",
 "t('1 estado tras crash:')",
 "print('niveles SDA/SCL:', Pin(21, Pin.IN).value(), Pin(22, Pin.IN).value())",
 "PWM(Pin(32)).deinit(); Pin(32, Pin.IN); t('2 sin PWM buzzer:')",
 "[Pin(p, Pin.IN) for p in (25,26,27)]; t('3 sin LEDs:')",
]
for l in lines:
    s.write(l.encode() + b"\r"); time.sleep(0.8); buf += s.read(4096)
t0 = time.time()
while time.time() - t0 < 1: buf += s.read(4096)
s.close(); open(sys.argv[2], "wb").write(buf); print(buf.decode("utf-8","replace"))
