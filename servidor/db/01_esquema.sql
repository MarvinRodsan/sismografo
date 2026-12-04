-- =====================================================================
--  Sismógrafo con alerta · Base de datos PostgreSQL
--  Proyecto N° 2 · Desarrollo de Software VIII · Grupo 1GS134
--
--  Modelo de datos del Entregable 1 (versión corregida):
--    lecturas · eventos · configuracion · estado_dispositivo · usuarios
--
--  Origen de los datos (broker Mosquitto en la PC):
--    sismografo/equipo-dsviii/esp32-01/lecturas  -> lecturas            (QoS 0, 1 por segundo)
--    sismografo/equipo-dsviii/esp32-01/eventos   -> eventos             (QoS 1)
--    sismografo/equipo-dsviii/esp32-01/estado    -> estado_dispositivo  (QoS 1, retained, cada 10 s)
--    sismografo/equipo-dsviii/esp32-01/comandos  <- configuracion       (QoS 1, desde el dashboard)
--
--  Uso (desde la terminal, en la PC servidor):
--    psql -U postgres -c "CREATE DATABASE sismografo;"
--    psql -U postgres -d sismografo -f 01_esquema.sql
--
--  El script se puede volver a ejecutar: borra y recrea todo (¡se pierden los datos!).
-- =====================================================================

BEGIN;

SET client_min_messages = warning;

DROP VIEW  IF EXISTS v_estadisticas, v_eventos_por_dia, v_top5_eventos,
                     v_alarmas_pendientes, v_estado_actual CASCADE;
DROP TABLE IF EXISTS lecturas, eventos, configuracion, estado_dispositivo, usuarios CASCADE;
DROP FUNCTION IF EXISTS fn_marcar_actualizado() CASCADE;

-- pgcrypto se usa solo para crear el usuario inicial con la clave cifrada (bcrypt).
CREATE EXTENSION IF NOT EXISTS pgcrypto;


-- ---------------------------------------------------------------------
-- 1. lecturas: un registro por cada ventana de 1 s (50 muestras a 50 Hz)
--    Viene del tópico …/lecturas
-- ---------------------------------------------------------------------
CREATE TABLE lecturas (
    id              SERIAL       PRIMARY KEY,
    dispositivo_id  TEXT         NOT NULL,                 -- "dispositivo" del JSON (esp32-01)
    ts              TIMESTAMPTZ  NOT NULL DEFAULT now(),   -- si el JSON trae ts = null, se usa la hora de llegada
    pico_g          REAL         NOT NULL CHECK (pico_g >= 0),
    rms_g           REAL         NOT NULL CHECK (rms_g  >= 0),
    nivel           TEXT         NOT NULL
                    CHECK (nivel IN ('reposo', 'leve', 'moderado', 'fuerte')),
    estado_alarma   TEXT         NOT NULL
                    CHECK (estado_alarma IN ('reposo', 'leve', 'moderado', 'fuerte', 'confirmada')),
    serie_g         REAL[],                                -- 10 puntos por segundo para redibujar el sismograma
    CONSTRAINT lecturas_serie_10 CHECK (serie_g IS NULL OR cardinality(serie_g) <= 10)
);

COMMENT ON TABLE  lecturas         IS 'Resumen de cada ventana de 1 s publicado en …/lecturas.';
COMMENT ON COLUMN lecturas.pico_g  IS 'Valor pico de la magnitud en la ventana, en g.';
COMMENT ON COLUMN lecturas.rms_g   IS 'Valor RMS de la ventana, en g (informativo).';
COMMENT ON COLUMN lecturas.serie_g IS '10 puntos por segundo para el sismograma del historial.';

CREATE INDEX idx_lecturas_disp_ts ON lecturas (dispositivo_id, ts DESC);


-- ---------------------------------------------------------------------
-- 2. eventos: cada evento sísmico validado (≥ 2 s sobre el umbral)
--    Viene del tópico …/eventos.
--    · evento_inicio            -> INSERT (fin y duracion_s quedan en NULL)
--    · sin_alarma               -> UPDATE con_alarma = false (modo noche: registro silencioso)
--    · evento_sube              -> UPDATE severidad e intensidad_max_g
--    · escalamiento             -> UPDATE escalado = true
--    · confirmada               -> UPDATE confirmado = true, confirmado_por = origen
--    · evento_fin               -> UPDATE fin y duracion_s
--    Equivalencias JSON -> tabla: pico -> intensidad_max_g, duracion -> duracion_s,
--    nivel -> severidad, origen -> confirmado_por.
--    Los eventos «descartado» (< 2 s) no se guardan aquí.
-- ---------------------------------------------------------------------
CREATE TABLE eventos (
    id                SERIAL       PRIMARY KEY,
    dispositivo_id    TEXT         NOT NULL,
    inicio            TIMESTAMPTZ  NOT NULL,
    fin               TIMESTAMPTZ,                         -- NULL mientras el evento sigue activo
    duracion_s        REAL         CHECK (duracion_s IS NULL OR duracion_s >= 0),
    intensidad_max_g  REAL         NOT NULL CHECK (intensidad_max_g >= 0),
    severidad         TEXT         NOT NULL
                      CHECK (severidad IN ('leve', 'moderado', 'fuerte')),
    con_alarma        BOOLEAN      NOT NULL DEFAULT true,  -- false: registro silencioso (modo noche, «sin_alarma»)
    confirmado        BOOLEAN      NOT NULL DEFAULT false,
    confirmado_por    TEXT         CHECK (confirmado_por IN ('boton', 'dashboard', 'consola')),
    escalado          BOOLEAN      NOT NULL DEFAULT false,
    payload           JSONB,                               -- mensaje original del ESP32
    CONSTRAINT eventos_fin_valido  CHECK (fin IS NULL OR fin >= inicio),
    CONSTRAINT eventos_confirmador CHECK (confirmado OR confirmado_por IS NULL),
    CONSTRAINT eventos_silencioso  CHECK (con_alarma OR NOT (confirmado OR escalado))
);

COMMENT ON TABLE  eventos                  IS 'Eventos sísmicos validados (duración mínima cumplida).';
COMMENT ON COLUMN eventos.intensidad_max_g IS 'Pico máximo del evento, en g (campo "pico" del JSON).';
COMMENT ON COLUMN eventos.duracion_s       IS 'Duración del evento, en s (campo "duracion" del JSON).';
COMMENT ON COLUMN eventos.escalado         IS 'true si la alarma escaló por no confirmarse en escalamiento_s.';
COMMENT ON COLUMN eventos.con_alarma       IS 'false si el evento se registró en silencio (modo noche); no queda pendiente de confirmar.';

CREATE INDEX idx_eventos_disp_inicio ON eventos (dispositivo_id, inicio DESC);
CREATE INDEX idx_eventos_pendientes  ON eventos (dispositivo_id) WHERE con_alarma AND NOT confirmado;
CREATE INDEX idx_eventos_intensidad  ON eventos (intensidad_max_g DESC);


-- ---------------------------------------------------------------------
-- 3. configuracion: umbrales y ajustes vigentes de cada equipo
--    La modifica el dashboard; el backend publica el cambio en …/comandos
--    (set_umbrales, set_duracion, modo_noche, armar).
-- ---------------------------------------------------------------------
CREATE TABLE configuracion (
    id               SERIAL       PRIMARY KEY,
    dispositivo_id   TEXT         NOT NULL UNIQUE,
    umbral_leve      REAL         NOT NULL DEFAULT 0.03,
    umbral_moderado  REAL         NOT NULL DEFAULT 0.08,
    umbral_fuerte    REAL         NOT NULL DEFAULT 0.15,
    duracion_min_s   REAL         NOT NULL DEFAULT 2
                     CHECK (duracion_min_s BETWEEN 0.4 AND 10),
    enfriamiento_s   REAL         NOT NULL DEFAULT 30 CHECK (enfriamiento_s >= 0),
    escalamiento_s   REAL         NOT NULL DEFAULT 60 CHECK (escalamiento_s > 0),
    modo_noche       BOOLEAN      NOT NULL DEFAULT false,
    armado           BOOLEAN      NOT NULL DEFAULT true,
    actualizado      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT configuracion_umbrales_orden
        CHECK (0 < umbral_leve AND umbral_leve < umbral_moderado AND umbral_moderado < umbral_fuerte)
);

COMMENT ON TABLE configuracion IS 'Ajustes vigentes por dispositivo; los cambia el dashboard.';

-- Actualiza «actualizado» automáticamente en cada cambio
CREATE FUNCTION fn_marcar_actualizado() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.actualizado := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_configuracion_actualizado
    BEFORE UPDATE ON configuracion
    FOR EACH ROW EXECUTE FUNCTION fn_marcar_actualizado();


-- ---------------------------------------------------------------------
-- 4. estado_dispositivo: reporte cada 10 s y en cada cambio
--    Viene del tópico …/estado. El Last Will llega como {"online": false}:
--    se guarda con online = false y el resto de campos en NULL.
-- ---------------------------------------------------------------------
CREATE TABLE estado_dispositivo (
    id              SERIAL       PRIMARY KEY,
    dispositivo_id  TEXT         NOT NULL,
    ts              TIMESTAMPTZ  NOT NULL DEFAULT now(),
    online          BOOLEAN      NOT NULL,
    uptime_s        INTEGER      CHECK (uptime_s  >= 0),
    mem_libre       INTEGER      CHECK (mem_libre >= 0),
    rssi            INTEGER,                               -- dBm, negativo
    armado          BOOLEAN,
    modo_noche      BOOLEAN,
    estado_alarma   TEXT         CHECK (estado_alarma IN ('reposo', 'leve', 'moderado', 'fuerte', 'confirmada')),
    fuente          TEXT         CHECK (fuente IN ('simulador', 'sensor')),
    pendientes      INTEGER      CHECK (pendientes   >= 0),  -- mensajes guardados sin enviar
    reconexiones    INTEGER      CHECK (reconexiones >= 0),
    payload         JSONB                                  -- mensaje original, con los umbrales vigentes
);

COMMENT ON TABLE estado_dispositivo IS 'Reportes de estado del ESP32 (…/estado) y Last Will.';

CREATE INDEX idx_estado_disp_ts ON estado_dispositivo (dispositivo_id, ts DESC);


-- ---------------------------------------------------------------------
-- 5. usuarios: acceso al dashboard (no viene del ESP32)
-- ---------------------------------------------------------------------
CREATE TABLE usuarios (
    id          SERIAL       PRIMARY KEY,
    usuario     TEXT         NOT NULL UNIQUE,
    hash_clave  TEXT         NOT NULL,                     -- bcrypt; nunca la clave en texto plano
    rol         TEXT         NOT NULL DEFAULT 'operador'
                CHECK (rol IN ('administrador', 'operador')),
    creado      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

COMMENT ON TABLE usuarios IS 'Cuentas del dashboard web.';


-- =====================================================================
--  Datos iniciales
-- =====================================================================

-- Configuración inicial del equipo (valores del documento)
INSERT INTO configuracion (dispositivo_id) VALUES ('esp32-01');

-- Usuario administrador inicial. CAMBIEN LA CLAVE antes de la demo.
-- El hash es bcrypt ($2a$), compatible con la librería bcrypt de Python.
INSERT INTO usuarios (usuario, hash_clave, rol)
VALUES ('admin', crypt('contra123', gen_salt('bf', 10)), 'administrador');


-- =====================================================================
--  Vistas para el dashboard
--  Las fechas por día se agrupan en hora de Panamá.
-- =====================================================================

-- Último estado conocido de cada dispositivo (tarjeta «Estado del ESP32-01»)
CREATE VIEW v_estado_actual AS
SELECT DISTINCT ON (dispositivo_id)
       dispositivo_id, ts, online, uptime_s, mem_libre, rssi,
       armado, modo_noche, estado_alarma, fuente, pendientes, reconexiones,
       now() - ts AS hace
FROM   estado_dispositivo
ORDER  BY dispositivo_id, ts DESC;

-- Alarmas que siguen sin confirmar
CREATE VIEW v_alarmas_pendientes AS
SELECT id, dispositivo_id, inicio, fin, severidad, intensidad_max_g, escalado,
       now() - inicio AS tiempo_sin_confirmar
FROM   eventos
WHERE  con_alarma AND NOT confirmado
ORDER  BY inicio DESC;

-- Top 5 de vibraciones (fecha, pico, RMS, duración y severidad).
-- El RMS del evento es el mayor RMS de las ventanas que caen dentro del evento.
CREATE VIEW v_top5_eventos AS
SELECT e.id, e.dispositivo_id, e.inicio, e.intensidad_max_g AS pico_g,
       r.rms_max_g AS rms_g, e.duracion_s, e.severidad, e.confirmado
FROM   eventos e
LEFT   JOIN LATERAL (
         SELECT max(l.rms_g) AS rms_max_g
         FROM   lecturas l
         WHERE  l.dispositivo_id = e.dispositivo_id
           AND  l.ts BETWEEN e.inicio AND COALESCE(e.fin, now())
       ) r ON true
ORDER  BY e.intensidad_max_g DESC
LIMIT  5;

-- Frecuencia y severidad por día (gráfica de barras y distribución)
CREATE VIEW v_eventos_por_dia AS
SELECT dispositivo_id,
       (inicio AT TIME ZONE 'America/Panama')::date       AS dia,
       count(*)                                           AS total,
       count(*) FILTER (WHERE severidad = 'leve')         AS leves,
       count(*) FILTER (WHERE severidad = 'moderado')     AS moderados,
       count(*) FILTER (WHERE severidad = 'fuerte')       AS fuertes,
       count(*) FILTER (WHERE confirmado)                 AS confirmados
FROM   eventos
GROUP  BY dispositivo_id, dia;

-- Estadísticas generales: RMS promedio, intensidad máxima, duración promedio,
-- total de eventos, severidad más frecuente y día con más actividad.
CREATE VIEW v_estadisticas AS
SELECT c.dispositivo_id,
       (SELECT round(avg(rms_g)::numeric, 4)
          FROM lecturas l WHERE l.dispositivo_id = c.dispositivo_id)          AS rms_promedio_g,
       (SELECT max(intensidad_max_g)
          FROM eventos e WHERE e.dispositivo_id = c.dispositivo_id)           AS intensidad_maxima_g,
       (SELECT round(avg(duracion_s)::numeric, 2)
          FROM eventos e WHERE e.dispositivo_id = c.dispositivo_id)           AS duracion_promedio_s,
       (SELECT count(*)
          FROM eventos e WHERE e.dispositivo_id = c.dispositivo_id)           AS total_eventos,
       (SELECT mode() WITHIN GROUP (ORDER BY severidad)
          FROM eventos e WHERE e.dispositivo_id = c.dispositivo_id)           AS severidad_frecuente,
       (SELECT d.dia FROM v_eventos_por_dia d
         WHERE d.dispositivo_id = c.dispositivo_id
         ORDER BY d.total DESC, d.dia DESC LIMIT 1)                           AS dia_mas_actividad
FROM   configuracion c;

COMMIT;
