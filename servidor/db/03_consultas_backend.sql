-- =====================================================================
--  Sismógrafo con alerta · Consultas del backend en Python
--
--  Estas son las consultas que el backend ejecuta al recibir cada
--  mensaje MQTT y las que usa el dashboard. Están escritas para
--  psycopg (versión 3): los parámetros van como %(nombre)s y se pasan
--  en un diccionario, casi siempre el mismo JSON recibido:
--
--      import json, psycopg
--      from psycopg.types.json import Jsonb
--      datos = json.loads(msg.payload)
--      datos["payload"] = Jsonb(datos)
--      with psycopg.connect("dbname=sismografo user=postgres password=...") as con:
--          con.execute(SQL_GUARDAR_LECTURA, datos)
--
--  Este archivo no se ejecuta con psql: es la referencia para copiar
--  cada consulta al código.
--
--  Cómo se identifica el evento: el JSON no trae id de evento, así que
--  · evento_sube, sin_alarma y evento_fin  -> el último evento abierto (fin IS NULL)
--  · escalamiento y confirmada             -> la última alarma pendiente
-- =====================================================================


-- ---------------------------------------------------------------------
-- Tópico …/lecturas  (1 por segundo, QoS 0)
-- {"dispositivo","ts","t_s","pico_g","rms_g","nivel","estado_alarma","serie_g"}
-- ---------------------------------------------------------------------
-- [guardar_lectura]
INSERT INTO lecturas (dispositivo_id, ts, pico_g, rms_g, nivel, estado_alarma, serie_g)
VALUES (%(dispositivo)s, COALESCE(%(ts)s::timestamptz, now()),
        %(pico_g)s, %(rms_g)s, %(nivel)s, %(estado_alarma)s, %(serie_g)s);


-- ---------------------------------------------------------------------
-- Tópico …/eventos  (QoS 1), según el campo "tipo"
-- ---------------------------------------------------------------------

-- [evento_inicio]  {"tipo":"evento_inicio","nivel","pico","duracion"}
-- Llega cuando el evento ya cumplió la duración mínima (2 s), así que
-- el inicio real es ts − duracion.
INSERT INTO eventos (dispositivo_id, inicio, intensidad_max_g, severidad, payload)
VALUES (%(dispositivo)s,
        COALESCE(%(ts)s::timestamptz, now()) - make_interval(secs => %(duracion)s),
        %(pico)s, %(nivel)s, %(payload)s)
RETURNING id;

-- [evento_sube]  {"tipo":"evento_sube","nivel","pico"}
UPDATE eventos
SET    severidad        = %(nivel)s,
       intensidad_max_g = GREATEST(intensidad_max_g, %(pico)s)
WHERE  id = (SELECT id FROM eventos
             WHERE  dispositivo_id = %(dispositivo)s AND fin IS NULL
             ORDER  BY inicio DESC LIMIT 1);

-- [sin_alarma]  {"tipo":"sin_alarma"}  (modo noche: se registra en silencio)
UPDATE eventos
SET    con_alarma = false
WHERE  id = (SELECT id FROM eventos
             WHERE  dispositivo_id = %(dispositivo)s AND fin IS NULL
             ORDER  BY inicio DESC LIMIT 1);

-- [escalamiento]  {"tipo":"escalamiento"}
UPDATE eventos
SET    escalado = true
WHERE  id = (SELECT id FROM eventos
             WHERE  dispositivo_id = %(dispositivo)s AND con_alarma AND NOT confirmado
             ORDER  BY inicio DESC LIMIT 1);

-- [confirmada]  {"tipo":"confirmada","origen":"boton"|"dashboard"|"consola"}
UPDATE eventos
SET    confirmado     = true,
       confirmado_por = %(origen)s
WHERE  id = (SELECT id FROM eventos
             WHERE  dispositivo_id = %(dispositivo)s AND con_alarma AND NOT confirmado
             ORDER  BY inicio DESC LIMIT 1);

-- [evento_fin]  {"tipo":"evento_fin","nivel","pico","duracion"}
UPDATE eventos
SET    fin              = COALESCE(%(ts)s::timestamptz, now()),
       duracion_s       = %(duracion)s,
       intensidad_max_g = GREATEST(intensidad_max_g, %(pico)s)
WHERE  id = (SELECT id FROM eventos
             WHERE  dispositivo_id = %(dispositivo)s AND fin IS NULL
             ORDER  BY inicio DESC LIMIT 1);

-- Los tipos «descartado», «alarma», «alarma_fin» y «comando» no cambian
-- la base; el backend solo los reenvía al dashboard.


-- ---------------------------------------------------------------------
-- Tópico …/estado  (cada 10 s, QoS 1, retained)
-- ---------------------------------------------------------------------
-- [guardar_estado]
INSERT INTO estado_dispositivo (dispositivo_id, ts, online, uptime_s, mem_libre, rssi, armado,
                                modo_noche, estado_alarma, fuente, pendientes, reconexiones, payload)
VALUES (%(dispositivo)s, COALESCE(%(ts)s::timestamptz, now()), %(online)s, %(uptime_s)s,
        %(mem_libre)s, %(rssi)s, %(armado)s, %(modo_noche)s, %(estado_alarma)s, %(fuente)s,
        %(pendientes)s, %(reconexiones)s, %(payload)s);

-- [guardar_last_will]  {"dispositivo":"esp32-01","online":false}
INSERT INTO estado_dispositivo (dispositivo_id, online, payload)
VALUES (%(dispositivo)s, false, %(payload)s);


-- ---------------------------------------------------------------------
-- Dashboard -> base de datos -> tópico …/comandos
-- Primero se guarda el cambio; si sale bien, el backend publica el comando.
-- ---------------------------------------------------------------------
-- [cambiar_umbrales]  luego publica {"cmd":"set_umbrales","leve","moderado","fuerte"}
UPDATE configuracion
SET    umbral_leve = %(leve)s, umbral_moderado = %(moderado)s, umbral_fuerte = %(fuerte)s
WHERE  dispositivo_id = %(dispositivo)s
RETURNING *;

-- [cambiar_duracion]  luego publica {"cmd":"set_duracion","valor"}
UPDATE configuracion SET duracion_min_s = %(valor)s
WHERE  dispositivo_id = %(dispositivo)s RETURNING *;

-- [cambiar_modo_noche]  luego publica {"cmd":"modo_noche","valor"}
UPDATE configuracion SET modo_noche = %(valor)s
WHERE  dispositivo_id = %(dispositivo)s RETURNING *;

-- [cambiar_armado]  luego publica {"cmd":"armar","valor"}
UPDATE configuracion SET armado = %(valor)s
WHERE  dispositivo_id = %(dispositivo)s RETURNING *;

-- [leer_configuracion]
SELECT * FROM configuracion WHERE dispositivo_id = %(dispositivo)s;


-- ---------------------------------------------------------------------
-- Dashboard: consultas de lectura
-- ---------------------------------------------------------------------
-- [login]  devuelve una fila solo si el usuario y la clave son correctos
SELECT id, usuario, rol
FROM   usuarios
WHERE  usuario = %(usuario)s AND hash_clave = crypt(%(clave)s, hash_clave);

-- [crear_usuario]
INSERT INTO usuarios (usuario, hash_clave, rol)
VALUES (%(usuario)s, crypt(%(clave)s, gen_salt('bf', 10)), %(rol)s)
RETURNING id;

-- [historial_eventos]  rango: '1 day', '7 days' o '30 days'; paginación de 10 en 10
SELECT id, inicio, fin, intensidad_max_g AS pico_g, duracion_s, severidad,
       CASE WHEN NOT con_alarma THEN 'silenciosa'
            WHEN confirmado     THEN 'confirmada'
            ELSE 'pendiente' END AS estado_alarma
FROM   eventos
WHERE  dispositivo_id = %(dispositivo)s
  AND  inicio >= now() - %(rango)s::interval
ORDER  BY inicio DESC
LIMIT  %(limite)s OFFSET %(desde)s;

-- [sismograma]  últimos N segundos para la gráfica en vivo (o un evento del historial)
SELECT ts, pico_g, rms_g, nivel, serie_g
FROM   lecturas
WHERE  dispositivo_id = %(dispositivo)s
  AND  ts BETWEEN %(desde_ts)s AND %(hasta_ts)s
ORDER  BY ts;

-- [curva_rms]  promedio de RMS por hora (vista «día») o por día (vistas «semana» y «mes»)
SELECT date_trunc(%(unidad)s, ts AT TIME ZONE 'America/Panama') AS periodo,
       round(avg(rms_g)::numeric, 4) AS rms_promedio_g,
       max(pico_g)                   AS pico_max_g
FROM   lecturas
WHERE  dispositivo_id = %(dispositivo)s
  AND  ts >= now() - %(rango)s::interval
GROUP  BY periodo
ORDER  BY periodo;

-- Vistas listas (01_esquema.sql):
--   SELECT * FROM v_estado_actual      WHERE dispositivo_id = %(dispositivo)s;
--   SELECT * FROM v_alarmas_pendientes WHERE dispositivo_id = %(dispositivo)s;
--   SELECT * FROM v_top5_eventos;
--   SELECT * FROM v_eventos_por_dia    WHERE dispositivo_id = %(dispositivo)s ORDER BY dia DESC;
--   SELECT * FROM v_estadisticas       WHERE dispositivo_id = %(dispositivo)s;
