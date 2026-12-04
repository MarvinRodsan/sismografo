-- =====================================================================
--  Sismógrafo con alerta · Datos de prueba
--  Llena la base con datos parecidos a los de la simulación en Wokwi
--  para probar el dashboard sin tener el ESP32 conectado.
--
--  Uso:  psql -U postgres -d sismografo -f 02_datos_prueba.sql
--
--  OJO: borra las lecturas, eventos y estados que haya. No lo corran
--  sobre datos reales. La configuración y los usuarios no se tocan.
-- =====================================================================

BEGIN;

TRUNCATE lecturas, eventos, estado_dispositivo RESTART IDENTITY;
SELECT setseed(0.42);   -- mismos valores "aleatorios" en cada corrida


-- ---------------------------------------------------------------------
-- 1. Eventos
--    Hace 2 horas: los escenarios de la simulación (leve, moderado,
--    fuerte y dos moderados en modo noche).
--    Últimos 12 días: historial para las gráficas y estadísticas.
-- ---------------------------------------------------------------------
INSERT INTO eventos (dispositivo_id, inicio, fin, duracion_s, intensidad_max_g, severidad,
                     con_alarma, confirmado, confirmado_por, escalado, payload)
SELECT 'esp32-01',
       v.inicio,
       v.inicio + make_interval(secs => v.dur),
       v.dur,
       v.pico,
       v.sev,
       v.con_alarma,
       v.conf,
       v.por,
       v.esc,
       jsonb_build_object(
           'dispositivo', 'esp32-01',
           'ts',          to_char((v.inicio + make_interval(secs => v.dur)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'tipo',        'evento_fin',
           'nivel',       v.sev,
           'pico',        v.pico,
           'duracion',    v.dur)
FROM (VALUES
    -- inicio                                            dur   pico   severidad  alarma conf   por          escalado
    -- Escenarios de la simulación (teclas l, m, f y n + m)
    (now() - interval '2 hours' + interval '60 s',      5.0,  0.051, 'leve',     true,  true,  'boton',     false),
    (now() - interval '2 hours' + interval '120 s',     5.2,  0.108, 'moderado', true,  true,  'dashboard', false),
    (now() - interval '2 hours' + interval '180 s',     5.2,  0.243, 'fuerte',   true,  true,  'consola',   false),
    (now() - interval '2 hours' + interval '300 s',     5.0,  0.104, 'moderado', false, false, NULL,        false),
    (now() - interval '2 hours' + interval '360 s',     5.2,  0.106, 'moderado', false, false, NULL,        false),
    -- Alarma leve reciente que nadie ha confirmado (ya escaló a los 60 s)
    (now() - interval '20 minutes',                     2.9,  0.039, 'leve',     true,  false, NULL,        true),
    -- Historial
    (now() - interval '1 day 4 hours',                  2.6,  0.037, 'leve',     true,  true,  'dashboard', false),
    (now() - interval '2 days 1 hour',                  3.4,  0.092, 'moderado', true,  true,  'boton',     true),
    (now() - interval '3 days',                         2.2,  0.034, 'leve',     true,  true,  'boton',     false),
    (now() - interval '3 days 2 hours',                 2.8,  0.041, 'leve',     true,  true,  'dashboard', false),
    (now() - interval '5 days 6 hours',                 7.8,  0.186, 'fuerte',   true,  true,  'dashboard', true),
    (now() - interval '6 days 9 hours',                 2.4,  0.033, 'leve',     false, false, NULL,        false),
    (now() - interval '8 days 3 hours',                 4.1,  0.097, 'moderado', true,  true,  'boton',     false),
    (now() - interval '10 days 5 hours',                3.0,  0.045, 'leve',     true,  true,  'dashboard', false),
    (now() - interval '12 days 2 hours',                2.1,  0.031, 'leve',     true,  true,  'boton',     false)
) AS v(inicio, dur, pico, sev, con_alarma, conf, por, esc);


-- ---------------------------------------------------------------------
-- 2. Lecturas (una por segundo)
--    · 8 minutos seguidos alrededor de los escenarios de la simulación.
--    · Para cada evento del historial, sus segundos más 3 s antes y después.
--    Dentro de un evento: vibración senoidal de 4 Hz con el pico del evento.
--    Fuera: reposo, ruido de unos 0.003 g.
-- ---------------------------------------------------------------------
WITH segundos AS (
    SELECT generate_series(now() - interval '2 hours' - interval '60 s',
                           now() - interval '2 hours' + interval '420 s',
                           interval '1 s') AS ts
    UNION
    SELECT generate_series(e.inicio - interval '3 s', e.fin + interval '3 s', interval '1 s')
    FROM   eventos e
)
INSERT INTO lecturas (dispositivo_id, ts, pico_g, rms_g, nivel, estado_alarma, serie_g)
SELECT 'esp32-01',
       s.ts,
       round(p.pico::numeric, 4),
       round((p.pico * CASE WHEN e.id IS NULL THEN 0.75 ELSE 0.70 END)::numeric, 4),
       COALESCE(e.severidad, 'reposo'),
       CASE WHEN e.id IS NOT NULL AND e.con_alarma THEN e.severidad ELSE 'reposo' END,
       ARRAY(
           SELECT round((CASE WHEN e.id IS NULL
                              THEN p.pico * random()
                              ELSE p.pico * abs(sin(2 * pi() * 0.4 * k + p.fase))
                         END)::numeric, 4)::real
           FROM   generate_series(0, 9) AS k
       )
FROM   segundos s
LEFT   JOIN LATERAL (
         SELECT * FROM eventos ev
         WHERE  s.ts BETWEEN ev.inicio AND ev.fin
         ORDER  BY ev.inicio
         LIMIT  1
       ) e ON true
CROSS  JOIN LATERAL (
         -- r depende de s.ts para que PostgreSQL calcule un valor nuevo en cada segundo
         SELECT CASE WHEN e.id IS NULL
                     THEN 0.003 + r.v1 * 0.0015                     -- reposo
                     ELSE e.intensidad_max_g * (0.85 + 0.15 * r.v1)
                END   AS pico,
                r.v2  AS fase
         FROM  (SELECT random() + 0 * extract(epoch FROM s.ts) AS v1,
                       random() + 0 * extract(epoch FROM s.ts) AS v2) r
       ) p
ORDER  BY s.ts;

-- El segundo más fuerte de cada evento alcanza exactamente el pico del evento
UPDATE lecturas l
SET    pico_g = e.intensidad_max_g,
       rms_g  = round((e.intensidad_max_g * 0.70)::numeric, 4)
FROM   eventos e
WHERE  l.id = (SELECT l2.id FROM lecturas l2
               WHERE  l2.ts BETWEEN e.inicio AND e.fin
               ORDER  BY l2.pico_g DESC LIMIT 1);


-- ---------------------------------------------------------------------
-- 3. Estado del dispositivo
--    Una caída hace 3 días (Last Will) y reportes cada 10 s en los
--    últimos 10 minutos. La alarma leve de hace 20 min sigue pendiente.
-- ---------------------------------------------------------------------
INSERT INTO estado_dispositivo (dispositivo_id, ts, online, payload)
VALUES ('esp32-01', now() - interval '3 days 1 hour', false,
        '{"dispositivo": "esp32-01", "online": false}');

INSERT INTO estado_dispositivo (dispositivo_id, ts, online, uptime_s, mem_libre, rssi, armado,
                                modo_noche, estado_alarma, fuente, pendientes, reconexiones, payload)
SELECT 'esp32-01', t.ts, true, t.uptime, t.mem, t.rssi, true, false, 'leve', 'simulador', 0, 1,
       jsonb_build_object(
           'dispositivo', 'esp32-01',
           'ts',          to_char(t.ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'online', true, 'uptime_s', t.uptime, 'mem_libre', t.mem, 'rssi', t.rssi,
           'armado', true, 'modo_noche', false, 'estado_alarma', 'leve',
           'umbral_leve_g', 0.03, 'umbral_moderado_g', 0.08, 'umbral_fuerte_g', 0.15,
           'duracion_min_s', 2, 'pendientes', 0, 'reconexiones', 1, 'fuente', 'simulador')
FROM (
    SELECT ts,
           (extract(epoch FROM ts - (now() - interval '3 days')))::int AS uptime,
           (95000 + random() * 4000)::int                              AS mem,
           (-62 + random() * 7)::int                                   AS rssi
    FROM   generate_series(now() - interval '10 minutes', now(), interval '10 s') AS ts
) t;

COMMIT;

-- Resumen de lo cargado
SELECT 'lecturas' AS tabla, count(*) FROM lecturas
UNION ALL SELECT 'eventos', count(*) FROM eventos
UNION ALL SELECT 'estado_dispositivo', count(*) FROM estado_dispositivo;
