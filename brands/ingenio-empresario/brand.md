# Ingenio Empresario — identidad

Idea en una frase: **una buena idea que da dinero**. La bombilla (la idea) lleva un billete dentro (el negocio).

## Paleta (del logo)
| Uso | Hex |
|---|---|
| Amarillo marca (fondo del logo, rótulos) | `#FFE000` |
| Cristal claro (brillo de la bombilla) | `#FFF39C` / `#FFFDEB` |
| Naranja brillo (borde del cristal, acentos) | `#F7A21B` |
| Verde billete (cifras de dinero, "sí") | `#3FCF5A` |
| Verde oscuro (detalle del billete) | `#1F7A36` |
| Gris rosca (casquillo) | `#7186A0` / `#AEBDCE` |
| Azul noche (base, pies) | `#2C3846` |
| Tinta (todos los contornos, rayos) | `#161616` |
| Blanco (ojos, manos, brillos) | `#FFFFFF` |

Cifras de dinero en pantalla: verde billete con contorno tinta. Resto del texto: blanco o amarillo marca con contorno tinta.

## Formas y línea
- Contorno tinta grueso y redondo en todo (unos 10 px a 720 px). Nada de líneas finas: se tiene que leer en un móvil.
- Formas redondas y blandas, esquinas redondeadas. Un brillo blanco curvo arriba a la izquierda, como en el logo.
- Rayos del logo: 5 trazos cortos de tinta alrededor de la cabeza = "idea / momento clave".
- Plano, estilo pegatina: sin texturas ni 3D.

## Tono
Listo, directo, con chispa. Habla de números concretos, no de humo. Celebra el ingenio, no la ostentación.

## Mascota: **Chispa**
La bombilla del logo, viva. Billete en la barriga (sujeto por el filamento), cara grande en el cristal, brazos de alambre con guantes blancos, casquillo de rosca y dos pies.
- **Personalidad:** espabilado, pillo, entusiasta.
- **Gesto de firma:** "¡Ding!": se enciende, brilla y le salen los rayos del logo. Una ceja levantada de pillo en reposo.
- **Nunca:** se pone triste ni llora por dinero; se burla del invitado; tapa la cara de quien habla o los subtítulos; aparece más de 3 veces en un mismo clip.

### Poses y cuándo usarlas
| Pose | Duración | Momento del clip |
|---|---|---|
| `surprised` | 1,5 s | Gancho, en los 2 primeros segundos: salta, ojos enormes, "¡Ding!" con rayos. Contra el swipe. |
| `point` | 2 s | Cuando sale la cifra clave (precio, facturación, %). Señala arriba a la derecha: poner la cifra ahí. |
| `thinking` | 3 s | Justo antes de la revelación ("¿cuánto gana?"): mano al mentón, burbujas, la bombilla parpadea. |
| `celebrate` | 2,5 s | El remate / payoff: salta dos veces, puños arriba, se enciende y suelta billetes. |
| `wave` | 2,5 s | Final o llamada a seguir: saluda y guiña. |
| `idle` | 3 s | Relleno entre poses; respira y parpadea. |

Colocación: esquina inferior, a un tercio del ancho del vídeo como máximo, fuera de la cara del invitado y de los subtítulos. Todas las poses empiezan y acaban en la misma postura neutra, así que se pueden encadenar.

## Estilo v2: anime / cel-shading (PROPUESTA, pendiente de aprobación)
Mismo Chispa (silueta, proporciones, poses y personalidad). Solo cambia el acabado. Archivos: `brands/ingenio-empresario-v2/mascot/` (variante A) y `brands/ingenio-empresario-v2b/mascot/` (variante B). La mascota v1 de esta carpeta sigue siendo la oficial hasta que se apruebe.

**Reglas comunes (A y B)**
- Rellenos planos. Por color: 1 tono de sombra de borde duro y, como mucho, 1 brillo. Sin degradados, sin halos difusos, sin texturas, sin transparencias que se desvanecen.
- Luz fija arriba a la izquierda: la sombra siempre cae abajo a la derecha (media luna en el cristal, banda en cada anillo de la rosca, borde en los guantes).
- "Encendido" = el cristal cambia a su tono claro plano + los 5 rayos del logo. Nada de resplandor difuso.
- Menos detalle: rosca de 3 anillos (antes 4), billete sin marco interior ni puntos (solo el "$"), guantes de una sola pieza sin líneas entre los dedos, sin brillos en la rosca.

**Paleta v2 (13 colores, todos planos; v1 usaba 16 más degradados)**
| Uso | Base | Sombra | Brillo |
|---|---|---|---|
| Cristal | `#FFE34A` | `#F7A21B` | `#FFFFFF` (trazo curvo del logo) |
| Cristal encendido | `#FFF5A0` | `#FFE34A` | `#FFFFFF` |
| Billete | `#3FCF5A` | — | — ("$" en `#1F7A36`) |
| Rosca | `#AEBDCE` | `#7186A0` | — |
| Casquillo y pies | `#2C3846` | — | — |
| Guantes, ojos | `#FFFFFF` | `#AEBDCE` (solo A) | — |
| Boca / lengua / rubor | `#5A1A28` / `#FF7A6B` / `#FF9A6B` | — | — |
| Tinta (líneas, brazos, rayos) | `#161616` | | |

**Variante A: línea uniforme**
- Un solo grosor de línea: 10 px (a 720 px de lienzo) en todos los contornos y rasgos (ojos, boca, cejas, filamento).
- Brazos de alambre y rayos: trazo de 18 px.
- Sombra estrecha (desplazamiento 26/16 px en el cristal). Guantes con sombra.

**Variante B: silueta gruesa**
- Contorno exterior de toda la figura ≈14 px de tinta (línea de 6 px + 8 px de silueta), líneas interiores de 6 px, cejas 10 px.
- Brazos 16 px, rayos 16 px.
- Sombra amplia (desplazamiento 62/30 px: casi un tercio del cristal en naranja). Guantes planos sin sombra.
- Ventaja: la silueta se separa mejor de cualquier vídeo. Coste: menos limpia de cerca.

### Poses de overlay (solo v2b, 2026-10-31)
Para la secuencia de apertura (entra volando → se para en el centro → dice el hook en un bocadillo), las apariciones a mitad de clip y el cierre con CTA. Archivos: `brands/ingenio-empresario-v2b/mascot/poses/<pose>.webm|.png` (720x720, alfa, 30 fps).

| Pose | Duración | Qué hace |
|---|---|---|
| `fly` | 1 s (bucle) | En vuelo hacia la DERECHA: inclinado, puño delante, mano de atrás ondeando, encendido. Estela de chispas (estrellas de 4 puntas) y 3 líneas de velocidad ya dentro del sprite. NO es neutra: es un bucle para mantener mientras se desplaza. |
| `land` | 3 s | 0–1,08 s frena (derrapa ~44 px hacia delante), cae y aterriza con chispas en los pies. **1,08–1,65 s: postura neutra exacta** (fotogramas 33–49): cortar aquí a `talk`/`idle`/otra pose. 1,65–3 s: se agacha, despega y vuelve a la postura de `fly` (desde 2,4 s ya es `fly`). Empieza y acaba igual que `fly` t=0. |
| `talk` | 3 s (bucle) | Habla a cámara (~4-5 sílabas/s, no sincronizado), gesto con la mano izquierda y luego "presenta" hacia arriba a la derecha (donde va el bocadillo). Neutra en los extremos: repetir para hooks largos. |
| `cta` | 2,5 s | Salta con "¡Ding!" (rayos), flota soltando chispas y señala 3 veces abajo a la derecha (columna de seguir/comentar de TikTok), mirando hacia allí. Aterriza a 2,25 s. Neutra en los extremos. |

Cómo encadenarlas (developer):
- Entrada: `fly` en bucle mientras se traslada de izquierda a derecha → al llegar, cambiar a `land` justo en un final de bucle de `fly` (fly t=0 = land t=0) y parar la traslación en ese instante (el frenazo ya va dentro) → `land` hasta ~1,2 s → `talk`.
- Salida: desde neutra, `land` desde 1,65 s hasta el final → `fly` en bucle trasladándolo fuera por la derecha.
- Mirarlo en espejo para entrar por la derecha invierte el "$" del billete: preferir entrar por la izquierda.
- Bocadillo: arriba a la derecha de la cabeza; la boca en reposo está en ~(360, 389) del lienzo 720, apuntar la cola hacia ~(450, 330). No tapar la cara del invitado ni los subtítulos.
- Chispas extra (si se quiere una estela más larga fuera del sprite): estrellas de 4 puntas en `#FFF5A0` / `#FFE34A` / `#FFFFFF` / `#F7A21B` con contorno `#161616` de ~14 px; nacen en ~(260, 580) del lienzo en `fly`.
- Regla de la marca: máximo 3 apariciones por clip (entrada, mitad, cierre = 3).

## Concepto: mascota hook maker / formato reacción (idea, 2026-11-04, NO aprobado para construir)
Idea del humano: "nuestra mascota es un hook maker profesional y el formato del vídeo acaba siendo mascot reaction". Solo registro: no hay código ni render. Se apoya en la intro de mascota (`src/mascot_intro.ts`: 1,5-3 s de pre-roll, Chispa entra volando junto al tema en texto pegatina, dice "¡Ding!" y da paso al clip).

**Persona: Chispa, hook maker profesional**
- Es quien "sirve" el gancho. La frase de apertura en pantalla sale de Chispa, como un profesional que te vende el mejor momento antes de enseñarlo.
- Voz: primera persona hacia el espectador, frases cortas, la cifra o el lugar delante ("60-80k€ y 4-5 años…"). Seguro, pillo, rápido. Nada de "hoy os traigo…".
- Actitud: ya ha visto el clip entero y sabe dónde está lo bueno. Promete solo lo que el invitado cumple (el tono de marca: números, no humo).
- Cómo entrega el hook: "¡Ding!" (se enciende, rayos) → señala el texto del hook → se aparta para que hable el invitado. El texto del hook lo escribe el hookmaster; Chispa solo lo presenta.
- Guiño posible (por decidir): "gancho" = hook; un anzuelo/gancho como accesorio de firma del oficio.

**Formato: cada clip = reacción de la mascota**
Abre con el hook → aparece en momentos clave para reaccionar → (quizá) cierra.

| Momento | Pose necesaria | v1 (esta carpeta) | v2b (activa en overlays) | Hueco |
|---|---|---|---|---|
| Hook pitch (0-3 s) | presenta el gancho a cámara | `surprised` (¡Ding!) | `fly` → `land` → `talk` + `surprised` | Falta un "pitch" de vendedor: mano abierta hacia el texto, guiño |
| Shock con una cifra | se echa atrás, ojos enormes | `surprised` (parcial: es de alegría) | `surprised` (parcial) | Falta un susto de verdad (sí existe `shock` en la edición anime) |
| Cifra clave | señala el número | `point` | `point` | — |
| Asiente al payoff | gesto pequeño de "esto es" | `celebrate` (demasiado grande) | `celebrate` (demasiado grande) | Falta un asentimiento corto y discreto |
| Pensando antes de revelar | mano al mentón | `thinking` | `thinking` | — |
| Despedida | saluda / manda a seguir | `wave` | `cta`, `wave` | — |

**Conflicto con la regla actual:** "máximo 3 apariciones por clip". Hook + 2 reacciones + cierre = 4. Lo decide el humano (opciones: mantener 3 = hook, 1 reacción, cierre; o subir a 4 solo en clips de más de ~60 s).

**Por qué encaja con los datos (confianza baja: clips de 0-4 días)**
- Originalidad: si el clip reutiliza metraje del invitado, TikTok pide edición o comentario visible para contarlo como original (note_5d0d074c, conocimiento general, no verificado). 7 de 20 clips no tuvieron nada de For You (ins_ced1e80d, causa desconocida). Una mascota que reacciona es comentario visible en cada clip.
- Primeros segundos: los clips Reental "poco capital / desde cero" pierden un 28-43 % en el primer segundo; el problema es la apertura, no la duración (ins_0b6f7cda). A los 3 s quedan solo 22-23 % en clip_b2e669d6 / clip_1a4bba80, frente a 70 % en clip_49bfe5c4, que abre con una pregunta de precio concreta. El hook servido por Chispa ataca justo esos 1-3 s.
- Riesgo a medir: el pre-roll retrasa la primera frase del invitado. Probar con intro vs sin intro, un cambio por clip, y comparar % que sigue a 1 s y 3 s a las 48 h y 7 d.
