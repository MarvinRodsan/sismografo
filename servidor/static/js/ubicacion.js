// ubicacion.js — Dónde está el sensor ESP32-01 dentro del campus.
//
// "busqueda": lugar que Google Maps centra en el mapa.
// "ajuste": dónde cae el punto respecto al centro del mapa, en píxeles con zoom 17
//   (x: positivo a la derecha, y: positivo hacia abajo). Se escala solo con el zoom.
//   La forma fácil de obtenerlo: botón "Ajustar punto" del dashboard (usuario admin),
//   arrastra el punto al lugar exacto y copia aquí los números que aparecen.
//
// Si prefieres coordenadas exactas: busqueda: "", pon lat y lng, y ajuste: { x: 0, y: 0 }.
window.UBICACION_SENSOR = {
  campus: "Campus Víctor Levi Sasso",
  lugar: "Universidad Tecnológica de Panamá",
  busqueda: "Universidad Tecnológica de Panamá, Campus Víctor Levi Sasso",
  lat: 9.0230,
  lng: -79.5310,
  zoom: 17,
  ajuste: { x: -8, y: 96 },
};
