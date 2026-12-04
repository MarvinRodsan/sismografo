import json, time, paho.mqtt.client as mqtt
res = []
def on_connect(c, u, f, rc, p=None):
    c.subscribe([("sismografo/equipodsviii/esp32-01/estado", 1), ("sismografo/equipodsviii/esp32-01/lecturas", 0)])
def on_message(c, u, m):
    res.append((round(time.time() - t0, 2), m.topic.split("/")[-1], m.retain, m.qos, json.loads(m.payload)))
c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="prueba-retenido-%d" % int(time.time()))
c.on_connect = on_connect; c.on_message = on_message
t0 = time.time(); c.connect("broker.hivemq.com", 1883, 30); c.loop_start(); time.sleep(3); c.loop_stop()
for seg, top, ret, qos, carga in res[:4]:
    print("t=%.2f s tópico=%s retain=%s qos=%s %s" % (seg, top, ret, qos, {k: carga.get(k) for k in ("online", "uptime_s", "estado_alarma", "t_s")}))
