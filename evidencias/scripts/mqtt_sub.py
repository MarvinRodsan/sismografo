import json, sys, datetime, paho.mqtt.client as mqtt
out = open(sys.argv[1], "a", encoding="utf-8", buffering=1)
def on_connect(c, u, f, rc, p=None):
    out.write(json.dumps({"pc": datetime.datetime.now().isoformat(timespec="milliseconds"), "evento": "conectado", "rc": str(rc)}) + "\n")
    c.subscribe("sismografo/equipodsviii/esp32-01/#", qos=1)
def on_message(c, u, m):
    try: carga = json.loads(m.payload.decode())
    except Exception: carga = m.payload.decode("utf-8", "replace")
    out.write(json.dumps({"pc": datetime.datetime.now().isoformat(timespec="milliseconds"), "topico": m.topic, "qos": m.qos, "retain": bool(m.retain), "carga": carga}, ensure_ascii=False) + "\n")
c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="pruebas-informe-ds8")
c.on_connect = on_connect; c.on_message = on_message
c.connect("broker.hivemq.com", 1883, 30); c.loop_forever()
