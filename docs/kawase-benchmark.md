# Comparar el blur dinámico

Los [resultados de la serie v81](kawase-resultados.md) resumen las mediciones
de CPU y GPU, las comprobaciones visuales y las decisiones finales.

Desde la raíz del proyecto, ejecuta `make benchmark`. Requiere el devkit de GNOME,
Python 3, PyGObject, GTK 4 y Pycairo. Crea una sesión temporal con ajustes propios
y abre dos ventanas Wayland. Solo la ventana «Kawase Lab» tiene activado el blur
de aplicaciones. La barra superior y los menús también usan blur dinámico.
La sesión de prueba y la instalación de usuario usan por defecto Asimétrico
a 30 FPS con captura limitada, caché final y procesamiento parcial con detección
temprana de daño global. Los ajustes explícitos se conservan.
La prueba empieza con una franja animada en una zona de 240 × 144 píxeles.

| Tecla en la escena | Acción |
| --- | --- |
| 1 | Reconstrucción original de v81. Desactiva el límite con F para comparar con v81 |
| 2 | Asimétrico, omite la subida a media resolución |
| 3 | Single-pass, mezcla los dos últimos niveles en la salida |
| F | Alterna el límite de 30 FPS y la frecuencia libre sin cambiar de algoritmo |
| B | Con el límite activo, alterna entre capturas a 30 FPS y capturas libres |
| C | Con el límite activo, activa o desactiva la caché de salida |
| D | Alterna entre procesamiento parcial y completo |
| L | Cambia entre movimiento local y animación de todo el fondo |
| M | Maximiza o restaura la ventana de prueba |
| Espacio | Alterna animación y una posición de referencia fija |

En los tres casos se mantienen la reducción inicial, el dithering y la máscara.
Con un nivel los tres modos coinciden. Con dos niveles los dos experimentos
coinciden. Ambos omiten la lectura del original si la intensidad es 100 % y
hay más de un nivel. Para aislar el efecto de la reconstrucción, compara
también con una intensidad inferior al 100 %.

## Protocolo

1. Mantén visible el devkit y enfoca la ventana de prueba. Si ves la vista
   general, pulsa Super para salir de ella.
2. Pausa con Espacio y alterna 1, 2 y 3. Compara los bordes de los círculos,
   el texto, los bloques de alto contraste y el degradado. Repite con movimiento
   para detectar parpadeo. Puedes redimensionar la ventana entre series.
3. Para comparar el procesamiento parcial, mantén la escena local en modo 2,
   a 30 FPS, con captura limitada y caché. Alterna con D. Pulsa L para comprobar
   que el fondo completo sigue actualizándose y Espacio para comprobar el reposo.
   Busca bordes inmóviles o rastros alrededor de la franja. Para
   comparar frecuencias mantén el modo 2 y alterna solo con F. Para medir
   cada optimización a 30 FPS, usa la secuencia C, B, C, B. Espera
   30 segundos por modo, descarta la transición y el primer intervalo, y repite
   en orden inverso. Filtra la salida con
   `make benchmark 2>&1 | grep --line-buffered BMS-Kawase`.
4. Sal del devkit con Alt+F2, `debugexit`, Intro. Los ajustes temporales se
   eliminan. Para probar la instalación de usuario, abre las preferencias de
   Blur my Shell y selecciona Kawase tras volver a iniciar sesión.

## Interpretación de los intervalos de cinco segundos

- Divide `updates` por `seconds` para obtener la frecuencia de cálculo del
  blur. El límite se aplica por superficie, así que la suma puede superar 30.
  `throttled` cuenta reutilizaciones debidas al límite y `unchanged` las que
  se deben a que no se copiaron nuevos píxeles.
  El límite actúa cuando Dual Kawase recibe el fondo directamente como primer
  efecto, con una captura válida de una sola vista. Cambios de geometría,
  clones y superficies que cruzan monitores pueden requerir más actualizaciones.
- `deferredCaptures` cuenta capturas aplazadas. Para cambios locales se pide
  repintar la región y los píxeles vecinos necesarios para el filtro. Compara
  `copiedPx` para medir cuánto se reduce realmente el área copiada.
- `partialUpdates` cuenta recálculos parciales. La ruta requiere una entrada
  directa estable, una sola vista y caché válida. Con escala fraccionaria,
  el recorte solicitado incluye un margen para compensar el redondeo y
  la erosión de los bordes de captura. Si el repintado de ese margen llega
  fragmentado o no cubre la zona del filtro, se solicita un repintado completo.
  Se usa la ruta completa al cambiar la geometría, cuando el rectángulo que engloba los
  daños cubre al menos el 60 % o cuando la salida ampliada cubre al menos el
  75 % de la superficie.
- `globalBypasses` cuenta las veces que se alcanza el 60 % antes de planificar
  el filtro parcial, incluidas las capturas aplazadas. En ese punto se deja
  de ampliar el rectángulo. La copia sigue limitada a los píxeles repintados
  por Mutter, incluso si hay huecos entre las regiones.
- `byView` agrupa los pintados, actualizaciones y reutilizaciones de la caché
  multimonitor por origen lógico de cada vista. Divide `updates` de cada vista
  por `seconds` para comprobar su límite. El total suma todas las superficies.
- Con una ventana estable entre pantallas, el modo limitado con caché mantiene
  una salida por vista. El filtro recorta la composición del fondo y las
  pasadas intermedias a la parte visible más un margen para las muestras del
  otro monitor. Conserva la posición de los píxeles en la superficie completa.
  Las capturas siguen disponibles a la frecuencia del compositor.
  Para comparar, coloca la ventana entre pantallas, usa L para animar todo el
  fondo y alterna C sin mover la ventana. Al volver a una pantalla se recupera
  el procesamiento parcial si el daño es local.
- `clippedViews` cuenta las actualizaciones que omiten parte de la superficie
  multimonitor. `compactViews` cuenta el subconjunto que usa texturas reducidas.
  Tras 500 ms sin cambios de geometría, las vistas comparten una cadena de
  texturas dimensionada para el mayor recorte con margen. Solo se reduce un
  eje si su tamaño en píxeles es divisible por dos en cada bajada. Durante
  el movimiento o si no se puede reducir ningún eje se conserva el recorte
  con `ClipNode` sobre texturas completas.
  Para estimar la fracción omitida, calcula
  `1 - intermediatePx / fullIntermediatePx` con la ventana inmóvil entre
  pantallas. El contador usa los tamaños reales de los niveles reducidos
  y estima el área de los recortes con `ClipNode` antes del redondeo.
- Tras estabilizarse la ventana, cada vista reutiliza su rectángulo, la
  proyección de salida y un pipeline con sus uniformes de salida. La entrada
  compartida cambia de proyección si la vista necesita otro recorte. Para
  verificar la invalidación, desplaza la ventana sin cambiar su tamaño,
  devuélvela a la posición anterior y alterna M dos veces. Comprueba la unión
  y las esquinas en ambas pantallas. Repite tras cambiar la escala.
- `fastOutputs` cuenta las reutilizaciones de `cachedOutputs` que omiten la
  preparación del filtro. Requieren una captura directa aplazada, una salida
  válida y que sigan iguales la geometría, escala, opacidad, máscara y efectos.
- `cacheResizes` cuenta cambios del tamaño útil de la caché sin reservar otra
  textura. Para medirlos alterna M cada 750 ms con la animación activa. Al
  permanecer dos segundos en un tamaño menor, el siguiente pintado ajusta
  la reserva al tamaño real. Comprueba `allocations` y `allocatedPx`.
- `cacheWrites` cuenta renders de la salida hacia una textura RGBA adicional
  y `cachedOutputs` sus reutilizaciones. La textura ocupa unos 1,81 MiB
  para 880 × 540 píxeles. El compositor sigue dibujándola en cada pintado.
- `outputs` cuenta dibujos de Dual Kawase dinámico. `largest` da el mayor
  tamaño de entrada en píxeles. Descarta muestras sin dibujos o tamaños distintos.
- `down`, `up`, `skippedUp` y `reused` cuentan bajadas, subidas intermedias,
  subidas omitidas respecto a v81 y reutilizaciones. `sourceLayers` cuenta
  las capas de entrada auxiliares. Divide por `outputs` para comparar por dibujo.
- Compara `intermediatePx` con `fullIntermediatePx` para las bajadas y subidas
  y `cachePx` con `fullCachePx` para la escritura de la caché. `outputPx` suma
  el área de composición. Son áreas programadas, no medidas de tráfico de memoria.
- `captures`, `blits` y `copiedPx` describen intentos de captura, rectángulos
  copiados y su área. `allocations` y `allocatedPx` incluyen las texturas
  principales de captura y los destinos de Dual Kawase dinámico creados en el intervalo.
- `paintP95ms` mide el percentil 95 del tiempo transcurrido entre las señales
  de inicio y fin de pintado de cada vista de Shell. `viewPaints` cuenta esas vistas.
- La línea Shell mide el proceso completo del compositor del devkit en otra
  ventana de cinco segundos. CPU usa 100 % por núcleo. GPU render expresa
  milisegundos de motor de render por segundo según DRM. Puede aparecer N/A
  si faltan contadores. No atribuyas todo el tiempo al shader.

Para comprobar las transiciones de radio sin iniciar GNOME ejecuta
`node scripts/test-kawase.mjs`.

Para verificar que el recorte conserva la cobertura del filtro en ventanas
desplazadas y de tamaño impar, ejecuta `gjs -m scripts/test-fractional-damage.js`
con las rutas de Mutter en `GI_TYPELIB_PATH` y `LD_LIBRARY_PATH`. Este ejemplo
usa Mutter 51 instalado en `/usr/lib/mutter-51`.

```sh
GI_TYPELIB_PATH=/usr/lib/mutter-51 LD_LIBRARY_PATH=/usr/lib/mutter-51 \
    gjs -m scripts/test-fractional-damage.js
```
