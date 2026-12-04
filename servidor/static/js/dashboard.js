// dashboard.js — Lógica del tablero del sismógrafo (sin librerías externas)
"use strict";

const $ = (id) => document.getElementById(id);
const esAdmin = document.querySelector(".tablero").dataset.rol === "administrador";

let estado = {};
let eventos = [];
let lecturas = [];
let umbralesEditados = false;
let duracionEditada = false;
const bloqueoInterruptor = { armado: 0, noche: 0 };

// ---------------- Utilidades ----------------
async function pedir(url, opciones) {
  const r = await fetch(url, opciones);
  if (r.status === 401) { location.href = "/login"; throw new Error("sesión vencida"); }
  return r.json();
}

function g(valor, decimales = 3) {
  return valor == null ? "–" : Number(valor).toFixed(decimales) + " g";
}

function hace(fechaIso) {
  if (!fechaIso) return "–";
  const s = Math.max(0, Math.round((Date.now() - new Date(fechaIso).getTime()) / 1000));
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return new Date(fechaIso).toLocaleDateString("es-PA");
}

function duracionTexto(seg) {
  if (seg == null) return "–";
  const h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60), s = seg % 60;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${s} s`;
  return `${s} s`;
}

function esc(t) {
  return String(t ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function aviso(texto, tipo = "normal") {
  const el = document.createElement("div");
  el.className = "aviso" + (tipo === "error" ? " aviso-error" : "");
  el.textContent = texto;
  const caja = $("avisos");
  while (caja.children.length >= 3) caja.firstChild.remove();   // máximo 3 avisos
  caja.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

async function comando(cuerpo, textoOk) {
  try {
    const d = await pedir("/api/comando", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
    });
    if (d.ok) aviso(textoOk);
    else aviso(d.error || "El servidor no pudo enviar el comando.", "error");
    return d.ok;
  } catch (e) {
    aviso("No hay conexión con el servidor. Revisa que app.py siga corriendo.", "error");
    return false;
  }
}

// ---------------- Estado principal ----------------
const TEXTOS = {
  reposo: ["Reposo", "Sin vibración relevante. El sistema está vigilando."],
  leve: ["Vibración leve", "Alarma activa. Confírmala cuando la hayas revisado."],
  moderado: ["Vibración moderada", "Alarma activa con buzzer intermitente. Confírmala para silenciarla."],
  fuerte: ["Vibración fuerte", "Alarma activa con buzzer continuo. Sigue el protocolo de evacuación si es un sismo real."],
};

// Color de todo el panel: verde en reposo, amarillo en leve/moderado, rojo en fuerte.
const TEMA_DE = {
  reposo: "verde", leve: "amarillo", moderado: "amarillo", "confirmada-ambar": "amarillo", "silencio-ambar": "amarillo",
  fuerte: "rojo", escalada: "rojo", "confirmada-rojo": "rojo", "silencio-rojo": "rojo", fuera: "gris",
};
const NIVELES = ["leve", "moderado", "fuerte"];

// Vibración registrada SIN alarma (enfriamiento, modo noche o desarmado).
// El ESP32 igual prende su LED amarillo o rojo, así que el panel también se pinta.
function nivelSilencioso() {
  if (estado.online === false || (estado.estado_alarma || "reposo") !== "reposo") return null;
  if ("silencio_nivel" in estado) return NIVELES.includes(estado.silencio_nivel) ? estado.silencio_nivel : null;
  // Firmware anterior (sin silencio_nivel): evento abierto, sin alarma y reciente
  const ev = eventos[0];
  if (ev && !ev.fin && ev.con_alarma === false && Date.now() - new Date(ev.inicio).getTime() < 120000) return ev.severidad;
  return null;
}

function pintarEstado() {
  const cajaEstado = $("estado");
  const e = estado.estado_alarma || "reposo";
  let nivel = e, titulo, detalle;

  if (estado.online === false) {
    nivel = "fuera";
    titulo = "Sin conexión";
    detalle = "El equipo no reporta hace más de 35 s. Revisa que esté encendido y conectado al Wi-Fi.";
  } else if (estado.escalada && TEXTOS[e] && e !== "reposo") {
    nivel = "escalada";
    titulo = "Alarma sin confirmar";
    detalle = "Pasaron más de 60 s y la alarma escaló. Confírmala aquí o con el botón del equipo.";
  } else if (e === "confirmada") {
    const ultimo = NIVELES.includes(estado.alarma_nivel) ? estado.alarma_nivel : (eventos[0] && eventos[0].severidad);
    nivel = ultimo === "fuerte" ? "confirmada-rojo" : "confirmada-ambar";
    titulo = "Alarma confirmada";
    detalle = "Buzzer silenciado. El equipo vuelve a reposo cuando termine la vibración.";
  } else {
    [titulo, detalle] = TEXTOS[e] || TEXTOS.reposo;
    const silencio = nivelSilencioso();
    if (silencio) {
      nivel = silencio === "fuerte" ? "silencio-rojo" : "silencio-ambar";
      titulo = `${NIVEL_TEXTO[silencio]} · sin alarma`;
      detalle = estado.armado === false ? "Sistema desarmado: el evento se registra, pero no suena la alarma."
        : estado.modo_noche ? "Modo noche: solo una vibración fuerte hace sonar la alarma."
        : "Registro silencioso: hubo una alarma hace poco (enfriamiento), así que esta vibración solo se guarda.";
    } else if (e === "reposo" && estado.armado === false) {
      titulo = "Desarmado";
      detalle = "Los eventos se registran, pero la alarma no suena. Ármalo desde Ajustes.";
    } else if (e === "reposo" && estado.modo_noche) {
      detalle = "Modo noche activo: solo una vibración fuerte hará sonar la alarma.";
    }
  }

  cajaEstado.dataset.nivel = nivel;
  const tema = TEMA_DE[nivel] || "verde";
  if (document.body.dataset.tema !== tema) { document.body.dataset.tema = tema; pintarMapa(); }
  aplicarAlerta(nivelDeAlerta());
  $("estado-titulo").textContent = titulo;
  $("estado-detalle").textContent = detalle;

  const alarmaActiva = ["leve", "moderado", "fuerte"].includes(e) && estado.online !== false;
  $("btn-confirmar").disabled = !alarmaActiva;
  $("btn-confirmar").textContent = alarmaActiva ? "Confirmar / silenciar alarma"
    : e === "confirmada" ? "Alarma ya confirmada" : "Sin alarma que confirmar";

  const ult = eventos[0];
  $("estado-ultimo").textContent = ult
    ? `Último evento: ${ult.severidad}, ${hace(ult.inicio)}`
    : "Sin eventos registrados";

  // Conexión en la barra superior
  const con = $("conexion");
  if (estado.online === true) { con.dataset.estado = "en-linea"; con.textContent = "Conectado"; }
  else if (estado.online === false) { con.dataset.estado = "fuera"; con.textContent = "Desconectado"; }

  // Barra lateral: estado del sensor
  const caja = $("sb-caja");
  if (estado.online === true) { caja.dataset.estado = "en-linea"; $("sb-estado").textContent = "Sensor en línea"; }
  else if (estado.online === false) { caja.dataset.estado = "fuera"; $("sb-estado").textContent = "Sensor sin conexión"; }
}

function pintarEquipo() {
  const online = estado.online;
  $("e-online").innerHTML = online ? '<span class="ok">En línea</span>' : '<span class="mal">Desconectado</span>';
  $("e-ultima").textContent = hace(estado.ultima_conexion);
  if (estado.sensor_ok === false) $("e-sensor").innerHTML = '<span class="mal">Revisar cables</span>';
  else $("e-sensor").innerHTML = '<span class="ok">Respondiendo</span>';
  if (estado.rssi != null) {
    const calidad = estado.rssi > -55 ? "excelente" : estado.rssi > -65 ? "buena" : estado.rssi > -75 ? "aceptable" : "débil";
    $("e-rssi").textContent = `${estado.rssi} dBm (${calidad})`;
    $("sb-senal").textContent = online === false ? "Última señal" : `Señal ${calidad}`;
    $("sb-rssi").textContent = `${estado.rssi} dBm`;
  } else {
    $("e-rssi").textContent = "–";
    $("sb-senal").textContent = online === false ? "Sin señal" : "Señal –";
    $("sb-rssi").textContent = "";
  }
  $("d-modo").textContent = estado.armado === false ? "Desarmado" : estado.modo_noche ? "Modo noche" : estado.armado ? "Normal" : "–";
  $("e-uptime").textContent = duracionTexto(estado.uptime_s);
  $("e-mem").textContent = estado.mem_libre != null ? `${Math.round(estado.mem_libre / 1024)} KB` : "–";
  $("e-pend").textContent = estado.pendientes ?? "–";
  $("e-recon").textContent = estado.reconexiones ?? "–";
  $("e-fuente").textContent = estado.fuente === "simulador" ? "Simulador" : estado.fuente === "sensor" ? "Sensor MPU-6050" : "–";
  $("e-broker").innerHTML = estado.broker_conectado ? '<span class="ok">Sí</span>' : '<span class="mal">No</span>';
}

function pintarAjustes() {
  if (!esAdmin) return;
  const ahora = Date.now();
  if (ahora > bloqueoInterruptor.armado) $("sw-armado").checked = estado.armado !== false;
  if (ahora > bloqueoInterruptor.noche) $("sw-noche").checked = !!estado.modo_noche;
  if (!umbralesEditados && estado.umbral_leve_g != null) {
    $("u-leve").value = estado.umbral_leve_g;
    $("u-mod").value = estado.umbral_moderado_g;
    $("u-fuerte").value = estado.umbral_fuerte_g;
  }
  if (!duracionEditada && estado.duracion_min_s != null) $("d-valor").value = estado.duracion_min_s;
  $("caja-simulador").hidden = estado.fuente !== "simulador";
}

// ---------------- Sismograma (helicorder) ----------------
const lienzo = $("sismograma");
const ctx = lienzo.getContext("2d");
const VENTANA_S = 60;

// Desplazamiento suave: la traza avanza en tiempo real entre una consulta y otra,
// siempre con el borde derecho sobre la última muestra (nunca queda vacío).
const reloj = { fin: null, ancla: null, objetivo: null, tAncla: 0 };
const sinMovimiento = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function finDeVentana() {
  if (reloj.objetivo == null) return null;
  if (sinMovimiento || reloj.ancla == null) return reloj.objetivo;
  const avanzado = reloj.ancla + (performance.now() - reloj.tAncla);
  return Math.min(reloj.objetivo, avanzado);
}

function actualizarReloj() {
  if (!lecturas.length) return;
  const objetivo = new Date(lecturas[lecturas.length - 1].ts).getTime();   // hora del ESP32
  const actual = finDeVentana();
  if (actual == null || objetivo - actual > 5000 || objetivo < actual - 1000) {
    reloj.ancla = objetivo - 1000;                 // primera vez o salto grande: arranca 1 s atrás
  } else {
    reloj.ancla = actual;
  }
  reloj.tAncla = performance.now();
  reloj.objetivo = objetivo;
}

function dibujar() {
  const dpr = window.devicePixelRatio || 1;
  const W = lienzo.clientWidth, H = lienzo.clientHeight;
  if (!W || !H) return;
  if (lienzo.width !== Math.round(W * dpr) || lienzo.height !== Math.round(H * dpr)) {
    lienzo.width = Math.round(W * dpr);
    lienzo.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const css = getComputedStyle(document.body);
  const c = (v) => css.getPropertyValue(v).trim();
  const angosto = W < 520;
  const NEGRO = c("--sismo-tinta") || "#151A18";
  const margenIzq = angosto ? 46 : 62, margenDer = angosto ? 8 : 14, margenSup = 26, margenInf = 30;
  const ancho = W - margenIzq - margenDer, alto = H - margenSup - margenInf;
  const izq = margenIzq, der = margenIzq + ancho, arriba = margenSup, abajo = margenSup + alto;
  const centro = arriba + alto / 2, semi = alto / 2 - 6;
  const sinConexion = estado.online === false;

  // ---- Muestras con su hora absoluta (hora del ESP32) ----
  const fin = finDeVentana() ?? Date.now();
  const inicio = fin - VENTANA_S * 1000;
  const X = (t) => izq + ((t - inicio) / (VENTANA_S * 1000)) * ancho;
  const muestras = [];
  for (const l of lecturas) {
    const f = new Date(l.ts).getTime();
    const serie = l.serie_g || [];
    serie.forEach((v, i) => {
      const t = f - 1000 + (i + 0.5) * (1000 / serie.length);
      if (t >= inicio - 1000 && t <= fin && Number.isFinite(v)) muestras.push({ t, v: Math.max(0, v) });
    });
  }
  muestras.sort((a, b) => a.t - b.t);
  $("sismograma-vacio").hidden = muestras.length > 0;

  const leve = estado.umbral_leve_g ?? 0.03;
  const mod = estado.umbral_moderado_g ?? 0.08;
  const fuerte = estado.umbral_fuerte_g ?? 0.15;

  // ---- Escala simétrica ajustada a la señal ----
  const vis = muestras.filter((m) => m.t >= inicio).map((m) => m.v).sort((a, b) => a - b);
  const p99 = vis.length ? vis[Math.floor(vis.length * 0.99)] : 0;
  const maxV = vis.length ? vis[vis.length - 1] : 0;
  const objetivoEsc = Math.max(leve * 2, Math.min(maxV, Math.max(p99 * 1.6, leve * 2)) * 1.2);
  const paso = pasoEje(objetivoEsc / 2);
  const escala = Math.ceil(objetivoEsc / paso) * paso;
  const dy = (v) => Math.min(semi, (v / escala) * semi);

  // ---- Cuadrícula punteada (horizontal en cada marca de g, vertical cada 5 s) ----
  ctx.lineWidth = 1;
  ctx.strokeStyle = c("--sismo-grilla") || "#AEB8B3";
  ctx.setLineDash([1, 3]);
  for (let v = paso; v <= escala + 1e-9; v += paso) {
    for (const sg of [1, -1]) {
      const y = Math.round(centro - sg * dy(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(izq, y); ctx.lineTo(der, y); ctx.stroke();
    }
  }
  ctx.beginPath(); ctx.moveTo(izq, Math.round(centro) + 0.5); ctx.lineTo(der, Math.round(centro) + 0.5); ctx.stroke();
  for (let t = Math.ceil(inicio / 5000) * 5000; t <= fin; t += 5000) {
    const x = Math.round(X(t)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, arriba); ctx.lineTo(x, abajo); ctx.stroke();
  }
  ctx.setLineDash([]);

  // ---- Umbrales (suaves, para no tapar la traza) ----
  const umbrales = [[leve, c("--verde")], [mod, c("--ambar")], [fuerte, c("--rojo")]];
  ctx.font = `600 10px ${c("--f-texto")}`;
  ctx.textAlign = "left";
  for (const [v, color] of umbrales) {
    if (v > escala) continue;
    ctx.strokeStyle = color; ctx.globalAlpha = 0.45; ctx.setLineDash([6, 4]);
    for (const sg of [1, -1]) {
      const y = Math.round(centro - sg * dy(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(izq, y); ctx.lineTo(der, y); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    ctx.fillText(`${v.toFixed(2)} g`, izq + 4, Math.round(centro - dy(v)) - 3);
  }

  // ---- Traza negra continua alrededor del cero ----
  // La amplitud de cada pico es la magnitud medida; se alterna arriba y abajo.
  // Sin huecos: si falta un tramo de datos, la línea sigue por el cero.
  const pts = [];
  let signo = 1;
  const primerT = muestras.length ? muestras[0].t : fin;
  if (primerT > inicio) { pts.push([X(inicio), centro]); pts.push([X(primerT), centro]); }
  for (let k = 0; k < muestras.length; k++) {
    const m = muestras[k];
    if (k > 0 && m.t - muestras[k - 1].t > 2000) {
      pts.push([X(muestras[k - 1].t + 100), centro]);
      pts.push([X(m.t - 100), centro]);
    }
    pts.push([X(m.t), centro - signo * Math.max(0.6, dy(m.v))]);
    signo = -signo;
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(izq, arriba, ancho, alto); ctx.clip();
  ctx.lineJoin = "round";
  ctx.strokeStyle = sinConexion ? c("--sismo-grilla") : (c("--traza") || NEGRO);
  ctx.lineWidth = angosto ? 1 : 1.3;
  if (!sinConexion && !angosto) { ctx.shadowColor = ctx.strokeStyle; ctx.shadowBlur = 6; }   // brillo suave de la traza
  ctx.beginPath();
  pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
  ctx.restore();

  // ---- Marcas de cada evento: roja al inicio y verde en el pico máximo ----
  const eventos = [];
  let ultimoAlto = -Infinity, actual = null;
  for (const m of muestras) {
    if (m.v >= leve) {
      if (!actual || m.t - ultimoAlto > 2000) { actual = { t: m.t, tPico: m.t, max: m.v }; eventos.push(actual); }
      if (m.v > actual.max) { actual.max = m.v; actual.tPico = m.t; }
      ultimoAlto = m.t;
    }
  }
  ctx.font = `700 12px ${c("--f-texto")}`;
  for (const e of eventos) {
    const marcas = [[e.t, c("--marca-inicio") || "#D9302A", "Inicio"], [e.tPico, c("--marca-pico") || "#14B83C", `Pico ${e.max.toFixed(3)} g`]];
    marcas.forEach(([t, color, texto], n) => {
      if (t < inicio) return;
      if (n === 1 && X(e.tPico) - X(e.t) < 3) return;        // pico en el mismo instante que el inicio
      const x = Math.round(X(t)) + 0.5;
      ctx.strokeStyle = color; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, arriba); ctx.lineTo(x, abajo); ctx.stroke();
      ctx.fillStyle = color;
      ctx.textAlign = x > der - 110 ? "right" : "left";
      ctx.fillText(texto, x + (ctx.textAlign === "left" ? 4 : -4), n === 0 ? abajo - 8 : arriba + 16);
    });
  }
  ctx.lineWidth = 1;

  // Picos fuera de escala
  ctx.fillStyle = c("--marca-inicio") || "#D9302A";
  for (const m of muestras) {
    if (m.v <= escala || m.t < inicio) continue;
    const x = X(m.t);
    ctx.beginPath(); ctx.moveTo(x - 4, arriba + 7); ctx.lineTo(x + 4, arriba + 7); ctx.lineTo(x, arriba); ctx.closePath(); ctx.fill();
  }

  // ---- Recuadro, marcas y números del eje vertical ----
  ctx.strokeStyle = NEGRO; ctx.lineWidth = 1;
  ctx.strokeRect(izq + 0.5, arriba + 0.5, ancho - 1, alto - 1);
  ctx.font = `11px ${c("--f-texto")}`;
  ctx.fillStyle = NEGRO; ctx.textAlign = "right";
  for (let v = 0; v <= escala + 1e-9; v += paso) {
    for (const sg of v === 0 ? [1] : [1, -1]) {
      const y = Math.round(centro - sg * dy(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(izq - 5, y); ctx.lineTo(izq, y); ctx.stroke();
      ctx.fillText(v === 0 ? "0" : (sg > 0 ? "" : "−") + v.toFixed(paso < 0.01 ? 3 : 2), izq - 8, y + 4);
    }
  }
  if (!angosto) {                                           // título del eje
    ctx.save();
    ctx.translate(14, centro); ctx.rotate(-Math.PI / 2);
    ctx.font = `700 12px ${c("--f-texto")}`; ctx.textAlign = "center";
    ctx.fillText("Aceleración (g)", 0, 0);
    ctx.restore();
  }

  // Marcas de tiempo abajo (cada segundo) y hora real cada 10 s
  for (let t = Math.ceil(inicio / 1000) * 1000; t <= fin; t += 1000) {
    const x = Math.round(X(t)) + 0.5;
    const mayor = t % 10000 === 0;
    ctx.beginPath(); ctx.moveTo(x, abajo); ctx.lineTo(x, abajo + (mayor ? 6 : 3)); ctx.stroke();
    if (mayor && !(angosto && t % 20000 !== 0)) {
      ctx.fillStyle = c("--tinta-2"); ctx.textAlign = "center";
      ctx.fillText(new Date(t).toLocaleTimeString("es-PA", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }), x, abajo + 19);
    }
  }

  // Etiqueta del canal (arriba a la derecha)
  ctx.font = `700 12px ${c("--f-texto")}`;
  ctx.fillStyle = NEGRO; ctx.textAlign = "right";
  ctx.fillText("Magnitud · MPU-6050", der, arriba - 9);       // encima del recuadro: no choca con las marcas

  // Barra de escala de 10 segundos
  if (!angosto) {
    const xb2 = der - 16, xb1 = xb2 - (10000 / (VENTANA_S * 1000)) * ancho, yb = abajo - 12;
    ctx.strokeStyle = ctx.fillStyle = c("--barra-escala") || "#2F4FD8";
    ctx.setLineDash([2, 2]);
    ctx.beginPath(); ctx.moveTo(xb1, yb); ctx.lineTo(xb2, yb); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(xb1, yb - 4); ctx.lineTo(xb1, yb + 4); ctx.moveTo(xb2, yb - 4); ctx.lineTo(xb2, yb + 4); ctx.stroke();
    ctx.font = `600 11px ${c("--f-texto")}`; ctx.textAlign = "center";
    ctx.fillText("10 segundos", (xb1 + xb2) / 2, yb - 6);
  }

  if (sinConexion && muestras.length) {
    ctx.font = `600 13px ${c("--f-texto")}`;
    ctx.fillStyle = c("--tinta-2"); ctx.textAlign = "center";
    ctx.fillText("Equipo sin conexión: último minuto registrado", izq + ancho / 2, arriba + 36);
  }

  // Punto en la muestra más reciente
  const ult = muestras.length ? muestras[muestras.length - 1] : null;
  if (ult && !sinConexion) {
    const [x, y] = pts[pts.length - 1];
    ctx.fillStyle = ult.v >= fuerte ? c("--rojo") : ult.v >= leve ? c("--ambar") : c("--verde");
    ctx.beginPath(); ctx.arc(Math.min(x, der - 3), y, 3, 0, Math.PI * 2); ctx.fill();
  }
  $("ley-actual").textContent = ult ? `${ult.v.toFixed(3)} g` : "–";
  $("ley-leve").textContent = `${leve.toFixed(2)} g`;
  $("ley-mod").textContent = `${mod.toFixed(2)} g`;
  $("ley-fuerte").textContent = `${fuerte.toFixed(2)} g`;
}

new ResizeObserver(dibujar).observe(lienzo);

// Animación: unas 30 actualizaciones por segundo mientras la pestaña está visible
let ultimoCuadro = 0;
function animar(ts) {
  if (ts - ultimoCuadro > 33) { ultimoCuadro = ts; dibujar(); }
  requestAnimationFrame(animar);
}
if (!sinMovimiento) requestAnimationFrame(animar);

const NIVEL_TEXTO = { reposo: "En reposo", leve: "Leve", moderado: "Moderado", fuerte: "Fuerte" };

function pintarLecturas() {
  const u = lecturas[lecturas.length - 1];
  // Intensidad actual: pico de la última ventana de 1 s
  $("l-pico").textContent = u ? Number(u.pico_g).toFixed(3) : "–";
  $("l-nivel").textContent = u ? (NIVEL_TEXTO[u.nivel] || u.nivel) : "Sin lecturas";
  $("k-nivel-punto").dataset.nivel = u ? u.nivel : "reposo";
  $("k-ultima").textContent = u
    ? "Lectura " + new Date(u.ts).toLocaleTimeString("es-PA", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
    : "";
  // Promedio de vibración: RMS de la última ventana y promedio del último minuto
  $("l-rms").textContent = u ? Number(u.rms_g).toFixed(3) : "–";
  if (lecturas.length) {
    const prom = lecturas.reduce((a, l) => a + (l.rms_g || 0), 0) / lecturas.length;
    $("k-rms-sub").textContent = `Promedio del último minuto: ${prom.toFixed(3)} g`;
  } else $("k-rms-sub").textContent = "Ventana de 1 s";
  $("d-picorms").textContent = u ? `${Number(u.pico_g).toFixed(3)} / ${Number(u.rms_g).toFixed(3)} g` : "–";
  // Eventos detectados hoy
  const hoy = new Date().toDateString();
  const deHoy = eventos.filter((e) => new Date(e.inicio).toDateString() === hoy);
  $("l-hoy").textContent = deHoy.length;
  const ult = eventos[0];
  $("k-eventos-sub").textContent = ult ? `Último: ${ult.severidad}, ${hace(ult.inicio)}` : "Sin eventos registrados";
}

// ---------------- Eventos y actividad ----------------
const ORIGEN = { boton: "Botón", dashboard: "Dashboard", consola: "Consola" };

const historial = { rango: "semana", pagina: 0, total: 0, filas: [] };

function textoAlarma(e) {
  if (e.estado_alarma === "silenciosa") return '<span class="alarma-estado alarma-silenciosa">Sin alarma</span>';
  if (e.estado_alarma === "pendiente") return '<span class="alarma-estado alarma-pendiente">Pendiente</span>';
  const quien = ORIGEN[e.confirmado_por] ? " · " + ORIGEN[e.confirmado_por] : "";
  return `<span class="alarma-estado alarma-confirmada">Confirmada${esc(quien)}</span>`;
}

function pintarEventos() {
  const filas = historial.filas;
  $("eventos-vacio").hidden = filas.length > 0;
  $("eventos").innerHTML = filas.map((e) => {
    const inicio = new Date(e.inicio);
    const fecha = inicio.toLocaleDateString("es-PA", { day: "2-digit", month: "2-digit" });
    const hora = inicio.toLocaleTimeString("es-PA", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    return `<tr>
      <td>${fecha} ${hora}</td>
      <td>${e.duracion_s != null ? e.duracion_s.toFixed(1) + " s" : "en curso"}</td>
      <td>${g(e.pico_g)}</td>
      <td><span class="nivel nivel-${esc(e.severidad)}">${esc(e.severidad)}</span></td>
      <td>${textoAlarma(e)}</td>
      <td>${e.escalado ? "Sí" : "No"}</td>
    </tr>`;
  }).join("");
  const desde = historial.pagina * 10;
  $("h-cuenta").textContent = historial.total
    ? `${desde + 1}–${desde + filas.length} de ${historial.total} eventos`
    : "";
  $("h-ant").disabled = historial.pagina === 0;
  $("h-sig").disabled = desde + filas.length >= historial.total;
}

async function cargarHistorial() {
  const d = await pedir(`/api/historial?rango=${historial.rango}&pagina=${historial.pagina}`);
  if (d.eventos.length === 0 && historial.pagina > 0) {   // la página quedó vacía
    historial.pagina = Math.max(0, Math.ceil(d.total / 10) - 1);
    return cargarHistorial();
  }
  historial.total = d.total; historial.filas = d.eventos;
  pintarEventos();
}

function segmentos(id, alCambiar) {
  const caja = $(id);
  caja.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b || b.getAttribute("aria-pressed") === "true") return;
    caja.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", x === b ? "true" : "false"));
    alCambiar(b.dataset.valor);
  });
}

segmentos("h-rango", (v) => { historial.rango = v; historial.pagina = 0; cargarHistorial().catch(() => {}); });
$("h-ant").addEventListener("click", () => { historial.pagina--; cargarHistorial().catch(() => {}); });
$("h-sig").addEventListener("click", () => { historial.pagina++; cargarHistorial().catch(() => {}); });

// ---------------- Estadísticas ----------------
let stats = null;
let vistaRms = "semana";
const SEV = { leve: "Leves", moderado: "Moderados", fuerte: "Fuertes" };

function preparar(lienzoG) {
  const dpr = window.devicePixelRatio || 1;
  const W = lienzoG.clientWidth, H = lienzoG.clientHeight;
  if (lienzoG.width !== Math.round(W * dpr) || lienzoG.height !== Math.round(H * dpr)) {
    lienzoG.width = Math.round(W * dpr); lienzoG.height = Math.round(H * dpr);
  }
  const c2 = lienzoG.getContext("2d");
  c2.setTransform(dpr, 0, 0, dpr, 0, 0);
  c2.clearRect(0, 0, W, H);
  const css = getComputedStyle(document.body);
  return { c2, W, H, v: (n) => css.getPropertyValue(n).trim() };
}

function pasoEje(max) {
  const bruto = max / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(bruto || 1)));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((p) => p >= bruto);
}

function ejeY(c2, v, W, top, alto, max, paso, formato, izq) {
  c2.font = `11px ${v("--f-texto")}`; c2.fillStyle = v("--tinta-2"); c2.textAlign = "right";
  for (let k = 0; k <= max + 1e-9; k += paso) {
    const y = top + alto - (k / max) * alto;
    c2.strokeStyle = v("--sismo-grilla") || v("--linea"); c2.lineWidth = 1;
    c2.beginPath(); c2.moveTo(izq, Math.round(y) + 0.5); c2.lineTo(W - 8, Math.round(y) + 0.5); c2.stroke();
    c2.fillText(formato(k), izq - 6, y + 4);
  }
}

function dibujarDias() {
  const { c2, W, H, v } = preparar($("g-dias"));
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const dias = [];
  for (let k = 13; k >= 0; k--) { const d = new Date(hoy); d.setDate(d.getDate() - k); dias.push(d); }
  const clave = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const mapa = Object.fromEntries((stats?.por_dia || []).map((f) => [f.dia.slice(0, 10), f]));
  const max = Math.max(2, ...dias.map((d) => mapa[clave(d)]?.total || 0));
  const paso = Math.max(1, Math.ceil(pasoEje(max)));
  const tope = Math.ceil(max / paso) * paso;
  const izq = 30, top = 10, abajo = 22, alto = H - top - abajo, ancho = W - izq - 8;
  ejeY(c2, v, W, top, alto, tope, paso, (k) => String(k), izq);
  const col = ancho / dias.length, barra = Math.max(4, Math.min(22, col * 0.62));
  const colores = { leves: "#F5C27F", moderados: v("--ambar"), fuertes: v("--rojo") };
  dias.forEach((d, i) => {
    const f = mapa[clave(d)];
    const x = izq + i * col + (col - barra) / 2;
    let y = top + alto;
    if (f) for (const k of ["leves", "moderados", "fuertes"]) {
      const h = (f[k] / tope) * alto;
      if (!h) continue;
      c2.fillStyle = colores[k]; c2.fillRect(x, y - h, barra, h); y -= h;
    }
    const cada = col < 22 ? 3 : col < 34 ? 2 : 1;
    if ((dias.length - 1 - i) % cada === 0) {
      c2.fillStyle = v("--tinta-2"); c2.textAlign = "center"; c2.font = `11px ${v("--f-texto")}`;
      c2.fillText(i === dias.length - 1 ? "hoy" : String(d.getDate()), x + barra / 2, H - 6);
    }
  });
}

function dibujarRms() {
  const { c2, W, H, v } = preparar($("g-rms"));
  const datos = (stats?.curva || []).map((f) => ({ t: new Date(f.periodo).getTime(), rms: f.rms_promedio_g, pico: f.pico_max_g }));
  const izq = 46, top = 10, abajo = 22, alto = H - top - abajo, ancho = W - izq - 10;
  const horas = vistaRms === "dia";
  const fin = Date.now();
  const ini = fin - (horas ? 24 : vistaRms === "semana" ? 7 * 24 : 30 * 24) * 3600e3;
  const max = Math.max(0.01, ...datos.map((d) => d.pico || 0)) * 1.1;
  const paso = pasoEje(max), tope = Math.ceil(max / paso) * paso;
  ejeY(c2, v, W, top, alto, tope, paso, (k) => k.toFixed(paso < 0.01 ? 3 : 2), izq);
  const x = (t) => izq + ((t - ini) / (fin - ini)) * ancho;
  const y = (val) => top + alto - (val / tope) * alto;
  // Etiquetas del eje X
  c2.fillStyle = v("--tinta-2"); c2.font = `11px ${v("--f-texto")}`; c2.textAlign = "center";
  const marcas = Math.max(2, Math.min(horas ? 6 : vistaRms === "semana" ? 7 : 6, Math.floor(ancho / 62)));
  for (let k = 0; k <= marcas; k++) {
    const t = ini + (k / marcas) * (fin - ini);
    const d = new Date(t);
    const txt = horas ? d.toLocaleTimeString("es-PA", { hour: "numeric" }) : d.toLocaleDateString("es-PA", { day: "numeric", month: "short" });
    if (k > 0 && k < marcas) c2.fillText(txt, x(t), H - 6);
  }
  if (!datos.length) {
    c2.textAlign = "center"; c2.font = `13px ${v("--f-texto")}`;
    c2.fillText("Sin lecturas en este periodo", izq + ancho / 2, top + alto / 2);
    return;
  }
  // Pico máximo (línea punteada) y RMS promedio (línea con puntos)
  c2.setLineDash([4, 3]); c2.strokeStyle = v("--rojo"); c2.lineWidth = 1.5;
  c2.beginPath(); datos.forEach((d, i) => (i ? c2.lineTo : c2.moveTo).call(c2, x(d.t), y(d.pico))); c2.stroke();
  c2.setLineDash([]); c2.strokeStyle = v("--verde"); c2.lineWidth = 2;
  c2.beginPath(); datos.forEach((d, i) => (i ? c2.lineTo : c2.moveTo).call(c2, x(d.t), y(d.rms))); c2.stroke();
  c2.fillStyle = v("--verde");
  if (datos.length < 60) datos.forEach((d) => { c2.beginPath(); c2.arc(x(d.t), y(d.rms), 2.5, 0, Math.PI * 2); c2.fill(); });
}

function pintarEstadisticas() {
  if (!stats) return;
  const r = stats.resumen || {};
  $("s-total").textContent = r.total_eventos ?? 0;
  $("s-frecuente").textContent = r.severidad_frecuente ? `La mayoría ${SEV[r.severidad_frecuente].toLowerCase()}` : "";
  $("s-pend").textContent = stats.pendientes;
  $("s-pend-caja").dataset.hay = stats.pendientes > 0 ? "si" : "no";
  $("s-max").textContent = r.intensidad_maxima_g != null ? g(r.intensidad_maxima_g) : "–";
  $("k-max").textContent = r.intensidad_maxima_g != null ? Number(r.intensidad_maxima_g).toFixed(3) : "–";
  const mayor = stats.top5[0];
  $("k-max-nivel").hidden = !mayor;
  if (mayor) { $("k-max-nivel").textContent = mayor.severidad.charAt(0).toUpperCase() + mayor.severidad.slice(1); $("k-max-nivel").dataset.nivel = mayor.severidad; }
  $("k-max-sub").textContent = mayor ? "pico registrado" : "aún sin eventos";
  $("s-dur").textContent = r.duracion_promedio_s != null ? `${r.duracion_promedio_s.toFixed(1)} s` : "–";
  $("s-rms").textContent = r.rms_promedio_g != null ? g(r.rms_promedio_g, 4) : "–";
  $("s-dia").textContent = r.dia_mas_actividad
    ? new Date(r.dia_mas_actividad + "T12:00:00").toLocaleDateString("es-PA", { day: "numeric", month: "short" })
    : "–";

  $("top5-vacio").hidden = stats.top5.length > 0;
  $("top5").innerHTML = stats.top5.map((e) => {
    const f = new Date(e.inicio).toLocaleString("es-PA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const dur = e.duracion_s != null ? `${e.duracion_s.toFixed(1)} s` : "en curso";
    const rms = e.rms_g != null ? ` · RMS ${e.rms_g.toFixed(3)} g` : "";
    return `<li><span class="top5-pico">${g(e.pico_g)}</span><span class="nivel nivel-${esc(e.severidad)}">${esc(e.severidad)}</span>
      <span class="top5-detalle">${f} · ${dur}${rms}</span></li>`;
  }).join("");
  dibujarDias(); dibujarRms();
}

async function cargarEstadisticas() {
  stats = await pedir(`/api/estadisticas?vista=${vistaRms}`);
  pintarEstadisticas(); pintarMapa();
}

segmentos("g-vista", (v) => { vistaRms = v; cargarEstadisticas().catch(() => {}); });
new ResizeObserver(() => { if (stats) { dibujarDias(); dibujarRms(); } }).observe($("g-dias"));

function describir(n) {
  const nivel = n.nivel || "";
  switch (n.tipo) {
    case "evento_inicio": return [`Evento ${nivel} validado (pico ${g(n.pico)})`, "m-aviso"];
    case "evento_sube": return [`El evento subió a ${nivel}`, "m-aviso"];
    case "evento_fin": return [`Terminó el evento ${nivel}, duró ${n.duracion} s`, ""];
    case "descartado": return [`Vibración descartada: ${n.duracion} s sobre el umbral`, ""];
    case "alarma": return [`Alarma ${nivel} activada`, "m-alerta"];
    case "sin_alarma": return [`Registro sin alarma: ${n.motivo}`, ""];
    case "escalamiento": return [`La alarma ${nivel} escaló por falta de confirmación`, "m-alerta"];
    case "confirmada": return [`Alarma confirmada desde ${ORIGEN[n.origen] || n.origen}`, "m-ok"];
    case "alarma_fin": return ["Alarma cerrada, el equipo vuelve a reposo", "m-ok"];
    case "comando":
      return n.ok
        ? [`El equipo aplicó «${n.cmd}»${n.detalle ? ": " + n.detalle : ""}`, "m-ok"]
        : [`El equipo rechazó «${n.cmd}»: ${n.detalle}`, "m-alerta"];
    default: return [n.tipo, ""];
  }
}

let ultimaVista = null;      // última notificación que el usuario ya vio
function pintarActividad(lista) {
  const clave = lista[0] ? `${lista[0].recibido}|${lista[0].tipo}|${lista[0].ev_id ?? ""}` : null;
  if (ultimaVista === null) ultimaVista = clave;               // al abrir, lo anterior cuenta como visto
  $("campana-punto").hidden = !clave || clave === ultimaVista;
  $("btn-campana").onclick = () => { ultimaVista = clave; $("campana-punto").hidden = true; };
  $("actividad-vacio").hidden = lista.length > 0;
  $("actividad").innerHTML = lista.map((n) => {
    const [texto, marca] = describir(n);
    const li = document.createElement("li");
    li.innerHTML = `<time>${esc(n.recibido)}</time><span><span class="marca ${marca}"></span></span>`;
    li.lastChild.append(texto);   // texto como nodo: evita inyectar HTML
    return li.outerHTML;
  }).join("");
}

// ---------------- Controles ----------------
$("btn-confirmar").addEventListener("click", () =>
  comando({ cmd: "confirmar" }, "Confirmación enviada al equipo."));

if (esAdmin) {
  $("sw-armado").addEventListener("change", (ev) => {
    bloqueoInterruptor.armado = Date.now() + 4000;
    const v = ev.target.checked;
    comando({ cmd: "armar", valor: v }, v ? "Armando el sistema…" : "Desarmando el sistema…");
  });
  $("sw-noche").addEventListener("change", (ev) => {
    bloqueoInterruptor.noche = Date.now() + 4000;
    const v = ev.target.checked;
    comando({ cmd: "modo_noche", valor: v }, v ? "Activando modo noche…" : "Desactivando modo noche…");
  });

  ["u-leve", "u-mod", "u-fuerte"].forEach((id) => $(id).addEventListener("input", () => {
    umbralesEditados = true; $("u-error").hidden = true;
    ["u-leve", "u-mod", "u-fuerte"].forEach((i) => $(i).removeAttribute("aria-invalid"));
  }));
  $("form-umbrales").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const leve = parseFloat($("u-leve").value), mod = parseFloat($("u-mod").value), fuerte = parseFloat($("u-fuerte").value);
    let error = "";
    if ([leve, mod, fuerte].some((v) => isNaN(v))) error = "Completa los tres umbrales.";
    else if (!(leve > 0 && leve < mod && mod < fuerte && fuerte <= 2)) error = "Cada umbral debe ser mayor que el anterior: leve < moderado < fuerte, y fuerte como máximo 2 g.";
    if (error) {
      $("u-error").textContent = error; $("u-error").hidden = false;
      ["u-leve", "u-mod", "u-fuerte"].forEach((i) => $(i).setAttribute("aria-invalid", "true"));
      return;
    }
    if (await comando({ cmd: "set_umbrales", leve, moderado: mod, fuerte }, "Umbrales enviados al equipo.")) umbralesEditados = false;
  });

  $("d-valor").addEventListener("input", () => { duracionEditada = true; $("d-error").hidden = true; $("d-valor").removeAttribute("aria-invalid"); });
  $("form-duracion").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const v = parseFloat($("d-valor").value);
    if (isNaN(v) || v < 0.4 || v > 10) {
      $("d-error").textContent = "Escribe un valor entre 0.4 y 10 segundos.";
      $("d-error").hidden = false; $("d-valor").setAttribute("aria-invalid", "true");
      return;
    }
    if (await comando({ cmd: "set_duracion", valor: v }, `Duración mínima de ${v} s enviada.`)) duracionEditada = false;
  });

  let temporizadorCalibrar = null;
  $("btn-calibrar").addEventListener("click", (ev) => {
    const b = ev.currentTarget;
    if (b.dataset.confirmar !== "si") {
      b.dataset.confirmar = "si"; b.textContent = "Confirmar: el sensor está quieto";
      temporizadorCalibrar = setTimeout(() => { b.dataset.confirmar = ""; b.textContent = "Calibrar sensor"; }, 5000);
      return;
    }
    clearTimeout(temporizadorCalibrar);
    b.dataset.confirmar = ""; b.textContent = "Calibrar sensor";
    comando({ cmd: "calibrar" }, "Calibrando el sensor…");
  });

  $("btn-escenario").addEventListener("click", () => {
    const nombre = $("sel-escenario").value;
    comando({ cmd: "escenario", nombre }, `Escenario «${nombre}» enviado al simulador.`);
  });
}


// ================= Alerta: fondo, sonido y mapa =================
// Nivel que se muestra en toda la página: null (sin alerta), leve, moderado, fuerte o escalada.
function nivelDeAlerta() {
  if (estado.online === false) return null;
  const e = estado.estado_alarma;
  if (!["leve", "moderado", "fuerte"].includes(e)) return null;   // reposo o confirmada: sin alerta
  return estado.escalada ? "escalada" : e;
}

let alertaActual = undefined;
function aplicarAlerta(nivel) {
  if (nivel === alertaActual) return;
  alertaActual = nivel;
  if (nivel) document.body.dataset.alerta = nivel;
  else delete document.body.dataset.alerta;
  sonido.poner(nivel);
  pintarMapa();
}

// ---------------- Alarma sonora (Web Audio, sin archivos) ----------------
const sonido = {
  ctx: null, maestro: null, nivel: null, nodos: [], temporizador: null, prueba: null,
  activo: (() => { try { return localStorage.getItem("sonido") === "si"; } catch (e) { return false; } })(),
  volumen: (() => { try { return Number(localStorage.getItem("volumen") ?? 70); } catch (e) { return 70; } })(),

  preparar() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      this.maestro = this.ctx.createGain();
      this.maestro.gain.value = this.volumen / 100;
      this.maestro.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
    return true;
  },
  fijarVolumen(v) {
    this.volumen = v;
    try { localStorage.setItem("volumen", String(v)); } catch (e) { /* sin almacenamiento */ }
    if (this.maestro) this.maestro.gain.setTargetAtTime(v / 100, this.ctx.currentTime, 0.05);
  },
  detener() {
    clearInterval(this.temporizador); this.temporizador = null;
    for (const n of this.nodos) { try { n.stop ? n.stop() : n.disconnect(); } catch (e) { /* ya detenido */ } }
    this.nodos = [];
  },
  tono(frec, inicio, dur, tipo, ganancia) {           // un pitido con ataque y caída suaves
    const t = this.ctx.currentTime + inicio;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = tipo; o.frequency.value = frec;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(ganancia, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.maestro);
    o.start(t); o.stop(t + dur + 0.05);
  },
  tocar(nivel) {
    this.detener();
    if (!nivel || !this.preparar()) return;
    if (nivel === "leve") {                         // aviso suave: campanita cada 3.5 s
      const ding = () => { this.tono(880, 0, 0.9, "sine", 0.35); this.tono(1320, 0, 0.6, "sine", 0.12); };
      ding(); this.temporizador = setInterval(ding, 3500);
    } else if (nivel === "moderado") {              // pitido doble intermitente cada 1 s
      const bip = () => { this.tono(740, 0, 0.16, "square", 0.16); this.tono(988, 0.22, 0.16, "square", 0.16); };
      bip(); this.temporizador = setInterval(bip, 1000);
    } else {                                        // fuerte / escalada: sirena continua con retumbe grave
      const c = this.ctx, t = c.currentTime;
      const salida = c.createGain(); salida.gain.value = 0.0001;
      salida.gain.exponentialRampToValueAtTime(0.32, t + 0.2);
      const filtro = c.createBiquadFilter(); filtro.type = "lowpass"; filtro.frequency.value = 3200;
      filtro.connect(salida).connect(this.maestro);
      const lfo = c.createOscillator(), prof = c.createGain();
      lfo.type = "triangle"; lfo.frequency.value = nivel === "escalada" ? 3.2 : 1.6; prof.gain.value = 380;
      lfo.connect(prof);
      for (const desv of [0, 9]) {
        const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = 760; o.detune.value = desv * 10;
        prof.connect(o.frequency); o.connect(filtro); o.start(); this.nodos.push(o);
      }
      const grave = c.createOscillator(), gGrave = c.createGain(), pulso = c.createOscillator(), pProf = c.createGain();
      grave.type = "square"; grave.frequency.value = 58; gGrave.gain.value = 0.10;
      pulso.type = "square"; pulso.frequency.value = nivel === "escalada" ? 6 : 3; pProf.gain.value = 0.08;
      pulso.connect(pProf).connect(gGrave.gain);
      grave.connect(gGrave).connect(salida);
      lfo.start(); grave.start(); pulso.start();
      this.nodos.push(lfo, grave, pulso, salida);
    }
  },
  poner(nivel) {                                    // sigue el estado real del equipo
    this.nivel = nivel;
    if (this.prueba) return;                        // una prueba en curso termina sola
    if (this.activo) this.tocar(nivel); else this.detener();
    pintarBotonSonido();
  },
  probar(nivel) {
    clearTimeout(this.prueba);
    this.tocar(nivel);
    this.prueba = setTimeout(() => { this.prueba = null; this.poner(this.nivel); }, 3000);
  },
};

function pintarBotonSonido() {
  const b = $("btn-sonido");
  b.setAttribute("aria-pressed", sonido.activo ? "true" : "false");
  b.dataset.sonando = sonido.activo && sonido.nivel ? "si" : "no";
  $("sonido-texto").textContent = !sonido.activo ? "Activar sonido"
    : sonido.nivel ? "Alarma sonando" : "Sonido activado";
}

$("btn-sonido").addEventListener("click", () => {
  sonido.activo = !sonido.activo;
  try { localStorage.setItem("sonido", sonido.activo ? "si" : "no"); } catch (e) { /* sin almacenamiento */ }
  if (sonido.activo) sonido.preparar();
  sonido.poner(sonido.nivel);
  aviso(sonido.activo ? "Alarma sonora del dashboard activada." : "Alarma sonora del dashboard silenciada.");
});
// Los navegadores solo permiten sonar después de un clic: si quedó activado de antes, se habilita al primer clic.
document.addEventListener("pointerdown", () => { if (sonido.activo) { sonido.preparar(); if (sonido.nivel && !sonido.nodos.length && !sonido.temporizador) sonido.tocar(sonido.nivel); } }, { passive: true });
document.querySelectorAll("[data-probar]").forEach((b) => b.addEventListener("click", () => sonido.probar(b.dataset.probar)));
$("sonido-volumen").value = sonido.volumen;
$("sonido-volumen").addEventListener("input", (ev) => sonido.fijarVolumen(Number(ev.target.value)));
pintarBotonSonido();

// ---------------- Mapa del campus (mapa de Google incrustado) ----------------
const lugar = Object.assign({ campus: "Campus Víctor Levi Sasso", lugar: "Campus Víctor Levi Sasso", lat: 9.0230, lng: -79.5310, zoom: 17 },
  window.UBICACION_SENSOR || {});
const vistaMapa = { tipo: "m", zoom: Math.min(20, Math.max(14, lugar.zoom || 17)) };
// Desfase del punto respecto al centro del mapa (px a zoom 17); se escala con el zoom
const ajuste = Object.assign({ x: 0, y: 0 }, lugar.ajuste || {});
try {
  const guardado = JSON.parse(localStorage.getItem("ajustePunto") || "null");
  if (guardado && Number.isFinite(guardado.x) && Number.isFinite(guardado.y)) Object.assign(ajuste, guardado);
} catch (e) { /* sin almacenamiento */ }

function ubicarPunto() {
  const f = Math.pow(2, vistaMapa.zoom - 17);
  $("punto-sensor").style.left = `calc(50% + ${ajuste.x * f}px)`;
  $("punto-sensor").style.top = `calc(50% + ${ajuste.y * f}px)`;
}

function cargarMapa() {
  // El mapa queda centrado en el sensor, así el punto que late siempre cae encima de él.
  // Con "busqueda", Google ubica el lugar por su nombre; si no, se usan las coordenadas.
  const q = lugar.busqueda ? encodeURIComponent(lugar.busqueda) : `${lugar.lat},${lugar.lng}`;
  $("mapa").dataset.capa = vistaMapa.tipo;
  $("mapa-google").src = `https://maps.google.com/maps?q=${q}&t=${vistaMapa.tipo}&z=${vistaMapa.zoom}&hl=es&output=embed`;
  $("mapa-abrir").href = `https://www.google.com/maps/search/?api=1&query=${q}`;
  ubicarPunto();
}

const TEXTO_NIVEL = { reposo: "Reposo", leve: "Vibración leve", moderado: "Vibración moderada", fuerte: "Vibración fuerte", escalada: "Alarma sin confirmar", fuera: "Sin conexión" };
function pintarMapa() {
  const silencio = alertaActual ? null : nivelSilencioso();
  const nivel = estado.online === false ? "fuera" : (alertaActual || silencio || "reposo");
  $("punto-sensor").dataset.nivel = nivel;
  $("lugar-nombre").textContent = lugar.lugar;
  $("lugar-estado").textContent = silencio ? `${TEXTO_NIVEL[nivel]} (sin alarma)`
    : nivel === "reposo" && estado.estado_alarma === "confirmada" ? "Alarma confirmada" : TEXTO_NIVEL[nivel];
  $("lugar-icono").className = "kpi-icono " + (nivel === "leve" || nivel === "moderado" ? "icono-ambar" : nivel === "fuerte" || nivel === "escalada" ? "icono-rojo" : "icono-verde");
  const ult = eventos[0];
  $("lugar-evento").textContent = ult ? `${ult.severidad.charAt(0).toUpperCase() + ult.severidad.slice(1)}, ${hace(ult.inicio)}` : "Sin eventos";
  $("lugar-pico").textContent = ult ? g(ult.intensidad_max_g) : "–";
  $("lugar-total").textContent = stats?.resumen?.total_eventos ?? "–";
  $("lugar-coords").textContent = lugar.busqueda ? "Según Google Maps" : `${lugar.lat.toFixed(5)}, ${lugar.lng.toFixed(5)}`;
}

segmentos("mapa-capa", (v) => { vistaMapa.tipo = v; cargarMapa(); });
$("mapa-mas").addEventListener("click", () => { if (vistaMapa.zoom < 20) { vistaMapa.zoom++; cargarMapa(); } });
$("mapa-menos").addEventListener("click", () => { if (vistaMapa.zoom > 14) { vistaMapa.zoom--; cargarMapa(); } });
// Ajuste manual del punto (administrador): se arrastra sobre el mapa
if ($("btn-ajustar-punto")) {
  const caja = $("mapa"), punto = $("punto-sensor");
  const mostrarValor = () => { $("ajuste-valor").textContent = `ajuste: { x: ${Math.round(ajuste.x)}, y: ${Math.round(ajuste.y)} }`; };
  $("btn-ajustar-punto").addEventListener("click", (ev) => {
    const activo = caja.dataset.ajustando !== "si";
    caja.dataset.ajustando = activo ? "si" : "no";
    ev.currentTarget.setAttribute("aria-pressed", activo ? "true" : "false");
    ev.currentTarget.textContent = activo ? "Listo, guardar punto" : "Ajustar punto en el mapa";
    $("ajuste-ayuda").hidden = !activo;
    mostrarValor();
    if (!activo) aviso("Punto guardado en este navegador.");
  });
  let arrastrando = false;
  punto.addEventListener("pointerdown", (ev) => {
    if (caja.dataset.ajustando !== "si") return;
    arrastrando = true; punto.setPointerCapture(ev.pointerId); ev.preventDefault();
  });
  punto.addEventListener("pointermove", (ev) => {
    if (!arrastrando) return;
    const r = caja.getBoundingClientRect(), f = Math.pow(2, vistaMapa.zoom - 17);
    ajuste.x = (ev.clientX - (r.left + r.width / 2)) / f;
    ajuste.y = (ev.clientY - (r.top + r.height / 2)) / f;
    ubicarPunto(); mostrarValor();
  });
  punto.addEventListener("pointerup", () => {
    if (!arrastrando) return;
    arrastrando = false;
    try { localStorage.setItem("ajustePunto", JSON.stringify({ x: Math.round(ajuste.x), y: Math.round(ajuste.y) })); } catch (e) { /* sin almacenamiento */ }
  });
}

cargarMapa();
pintarMapa();

// ---------------- Ciclo de actualización ----------------
let pidiendoEstado = false;
async function cicloEstado() {
  if (pidiendoEstado) return;                 // evita acumular pedidos si la red está lenta
  pidiendoEstado = true;
  try {
    estado = await pedir("/api/estado");
    pintarEstado(); pintarEquipo(); pintarAjustes();
  } catch (err) {
    $("conexion").dataset.estado = "fuera";
    $("conexion").textContent = "Sin servidor";
    $("sb-caja").dataset.estado = "fuera";
    $("sb-estado").textContent = "Servidor sin respuesta";
  } finally { pidiendoEstado = false; }
}

let pidiendoVivo = false;
async function cicloRapido() {
  if (pidiendoVivo) return;
  pidiendoVivo = true;
  try {
    lecturas = await pedir("/api/vivo?segundos=60");
    actualizarReloj();
    pintarLecturas(); dibujar();
  } catch (err) {
    $("conexion").dataset.estado = "fuera";
    $("conexion").textContent = "Sin servidor";
    $("sb-caja").dataset.estado = "fuera";
    $("sb-estado").textContent = "Servidor sin respuesta";
  } finally { pidiendoVivo = false; }
}

async function cicloLento() {
  try {
    const [ev, act] = await Promise.all([pedir("/api/eventos?limite=200"), pedir("/api/notificaciones"), cargarHistorial()]);
    eventos = ev;
    pintarActividad(act); pintarLecturas(); pintarMapa();
  } catch (err) { /* el ciclo rápido ya informa la caída */ }
}

async function cicloEstadisticas() {
  try { await cargarEstadisticas(); } catch (err) { /* se reintenta en el siguiente ciclo */ }
}

// ---------------- Fecha y hora del encabezado ----------------
function pintarFecha() {
  const t = new Date();
  const fecha = t.toLocaleDateString("es-PA", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const hora = t.toLocaleTimeString("es-PA", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  $("h-fecha").textContent = `${fecha.charAt(0).toUpperCase() + fecha.slice(1)} · ${hora}`;
}
pintarFecha();
setInterval(pintarFecha, 1000);

// ---------------- Menú lateral: sección visible ----------------
const enlacesMenu = [...document.querySelectorAll(".menu-item")];
function marcarSeccion() {
  const limite = 140;                     // px desde arriba de la ventana
  let actual = "panel";
  for (const a of enlacesMenu) {
    const sec = document.getElementById(a.dataset.seccion);
    if (sec && sec.getBoundingClientRect().top <= limite) actual = a.dataset.seccion;
  }
  // al llegar al final de la página se marca la última sección
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) actual = enlacesMenu[enlacesMenu.length - 1].dataset.seccion;
  enlacesMenu.forEach((a) => a.setAttribute("aria-current", a.dataset.seccion === actual ? "true" : "false"));
}
window.addEventListener("scroll", marcarSeccion, { passive: true });
window.addEventListener("resize", marcarSeccion);
marcarSeccion();

cicloEstado(); cicloRapido(); cicloLento(); cicloEstadisticas();
setInterval(cicloEstado, 500);
setInterval(cicloRapido, 1000);
setInterval(cicloLento, 3000);
setInterval(cicloEstadisticas, 15000);
