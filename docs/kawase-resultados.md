# Dual Kawase dinámico · resultados de la serie v81

Se conserva el modo asimétrico a 30 FPS por vista, con captura limitada cuando
la entrada lo permite, caché de salida, procesamiento parcial y detección
temprana de daño global. El mayor ahorro de GPU apareció al actualizar una
región pequeña. En ventanas entre monitores, reducir las texturas ahorró
trabajo de GPU y reutilizar la configuración de cada vista redujo el tiempo de
preparación en las 16 parejas de mediciones.

## Cómo interpretar las cifras

Se compararon variantes en intervalos de cinco segundos. Cada tabla usa su
propia referencia. Las fases se ejecutaron en momentos distintos y con
diferentes cargas. **Los porcentajes no se suman** y no se midió un ahorro
acumulado frente a v81 ni el consumo eléctrico.

La CPU corresponde al proceso de GNOME Shell de la sesión de prueba, con
100 % por núcleo. La GPU se expresa en milisegundos de motor de renderizado
por segundo según los contadores DRM del compositor. En ambos casos, menos
es mejor. Los resultados son medias de los intervalos, incluido el promedio
de sus percentiles 95 de pintado. Las cifras dependen del equipo y la carga.

La [guía de pruebas](kawase-benchmark.md) describe la escena y los contadores.
Se usaron copias instrumentadas de la extensión para alternar variantes y
cronometrar métodos internos. El benchmark habitual permite comprobar la
configuración final. Las variantes temporales y sus cronómetros se retiraron.

## Una pantalla

En la prueba inicial con una ventana de 880 × 540, el filtro pasó de
297–299 actualizaciones por intervalo sin límite a 149–150 con el límite
activo durante la animación estable. Se eligió el modo asimétrico tras la
comparación visual de las tres reconstrucciones. Se descartó la resolución
adaptativa porque la prueba no estableció una ventaja clara.

### Procesamiento de regiones dañadas

Se alternó el procesamiento completo y el parcial con el límite y la caché
activos. La escena local animaba una franja de 240 × 144 píxeles. La ruta
global evita planificar todas las regiones del filtro cuando el daño ya
alcanza el umbral del 60 %.

| Escala y animación | Intervalos por variante | CPU completa → parcial (%) | GPU completa → parcial (ms/s) |
| --- | ---: | ---: | ---: |
| 100 % local | 6 | 17,05 → 14,32 | 68,26 → 19,92 |
| 100 % global | 6 | 10,96 → 10,49 | 86,76 → 83,15 |
| 125 % local | 4 | 16,98 → 17,06 | 67,41 → 25,91 |
| 125 % global | 2 | 8,49 → 9,89 | 96,53 → 98,96 |
| 150 % local | 4 | 15,78 → 16,18 | 89,57 → 29,84 |
| 150 % global | 2 | 8,89 → 9,09 | 116,97 → 108,63 |

El tiempo de GPU bajó entre un 62 % y un 71 % con daño local. Los resultados
globales fueron variables, con solo dos intervalos por variante a escala
fraccionaria. Durante la prueba de redimensionamiento, la caché cambió de
tamaño útil 20 veces sin nuevas reservas en cinco intervalos tras el
calentamiento. Se mantuvo la respuesta al cambio de tamaño sin añadir otro
límite de frecuencia.

### Reutilización de pipelines y salida válida

En la escena local de 1280 × 768 se probaron las dos mejoras por separado
y juntas, con ocho intervalos por variante. La última columna mide tiempo
de reloj dentro del pintado del efecto por segundo.

| Variante | CPU (%) | GPU (ms/s) | Pintado del efecto (ms/s) |
| --- | ---: | ---: | ---: |
| Referencia | 15,53 | 20,16 | 22,99 |
| Sin copias repetidas de pipelines | 14,73 | 20,06 | 18,95 |
| Ruta rápida de caché válida | 15,22 | 20,18 | 20,13 |
| Ambas | 14,26 | 19,99 | 16,14 |

Las dos mejoras juntas redujeron el tiempo de pintado del efecto alrededor
de un 30 %. En la comparación global de la ruta rápida, el coste medio por
captura aplazada pasó de 232 a 163 µs, con ocho intervalos por variante.

## Ventana entre dos monitores

Se usó GNOME Shell 51.2 con dos monitores virtuales de 1920 × 1080 a 60 Hz.
El izquierdo permaneció al 100 %. La ventana de 880 × 540 unidades lógicas
se centró en la unión, con animación global en el monitor derecho.

### Caché independiente y tamaño de las texturas

En la primera serie, activar la caché independiente redujo el total de
actualizaciones del filtro de unas 90 a unas 60 por segundo, unas 30 por
vista. En cuatro intervalos por variante y escala, la GPU pasó de 115,32 a
98,76 ms/s al 100 %, de 166,61 a 139,30 al 125 % y de 171,71 a 141,96 al 150 %.

En otra serie se mantuvieron las dos cachés y se compararon tres formas de
procesar el fondo compartido. Cada celda muestra **CPU (%) / GPU (ms/s)**,
con cuatro intervalos por variante y escala.

| Escala derecha | Superficie completa | Recorte con `ClipNode` | Framebuffers reducidos |
| --- | ---: | ---: | ---: |
| 100 % | 11,82 / 84,19 | 12,38 / 87,39 | 12,88 / 78,07 |
| 125 % | 14,98 / 129,57 | 14,77 / 115,42 | 13,29 / 111,23 |
| 150 % | 13,41 / 143,60 | 13,33 / 127,04 | 13,62 / 112,70 |

La anchura útil con margen pasó de 880 a 512 píxeles al 100 % y de 1760 a
1024 con escalado mixto. Esto reduce un 41,8 % el área útil de la entrada
compuesta en esta posición. La memoria total incluye también capturas y
cachés. La GPU mejoró en promedio en las tres escalas. La CPU subió ligeramente
en dos de ellas frente a `ClipNode`. Se conserva ese recorte durante los
primeros 500 ms de estabilidad o si la alineación impide reducir siquiera
uno de los ejes.

### Configuración de salida por vista

Ambas variantes usaron framebuffers reducidos. Se alternó la preparación
anterior con la reutilización del rectángulo, la proyección y el pipeline de
salida por vista. Se invirtió el orden en la repetición al 125 %. Se excluyeron
la inicialización y las transiciones. La preparación mide el tiempo de reloj
por llamada a `drawView()`, antes del renderizado posterior de Clutter.

| Escala derecha | Parejas | CPU (%) | GPU (ms/s) | Preparación (µs) | P95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 % | 4 | 14,57 → 12,83 | 89,58 → 92,26 | 205 → 134 | 2,35 → 1,92 |
| 125 % | 8 | 15,97 → 13,50 | 118,97 → 122,51 | 258 → 158 | 2,74 → 2,15 |
| 150 % | 4 | 14,22 → 14,08 | 133,47 → 130,84 | 201 → 159 | 2,26 → 2,19 |

La preparación bajó un 34,7 %, 38,5 % y 20,9 %, respectivamente. La CPU
total mejoró en 2 de 4, 7 de 8 y 2 de 4 parejas. La GPU mejoró en la mitad
de las parejas de cada escala, sin un ahorro consistente en esta fase.
Se mantuvieron unas 30 actualizaciones por segundo en cada monitor. En los
intervalos estables no hubo nuevas copias del pipeline por vista, proyecciones
de salida ni reservas de texturas. La proyección de entrada todavía cambia
al alternar entre recortes de la textura compartida.

### Comprobación de la unión y cierre

El recorte con `ClipNode` coincidió con la superficie completa en 6 comparaciones
estáticas y 48 en movimiento. Se hicieron otras 12 comparaciones estáticas
entre los framebuffers reducidos y la superficie completa. Las cuatro con
ambas pantallas al 100 % coincidieron píxel a píxel. En
escalado mixto la diferencia máxima por canal dentro de los 16 píxeles
contiguos a cada lado de la unión fue de 3 sobre 255. La caché de configuración
posterior coincidió byte a byte con los framebuffers reducidos en las 14
comparaciones, incluidas posiciones desplazadas y la restauración tras
maximizar. Se compararon texturas de salida en pantallas virtuales.

Por último, en cinco intervalos al 100 % + 150 %, construir los nodos
intermedios consumió 7,34 ms/s de tiempo de reloj y el conjunto de nodos
10,95 ms/s, incluidos los intermedios. El cronómetro excluye la ejecución
posterior de Clutter. No se midió una ruta alternativa de renderizado directo.
Se decidió conservar el árbol de pintado actual.
