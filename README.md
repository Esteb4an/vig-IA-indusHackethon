# vig-IA-INDUSTRIAL

Sistema de vigilancia industrial con inteligencia artificial. Detecta en tiempo real el uso de equipos de protección personal (EPP), monitorea emergencias sonoras y emite alertas de voz por tipo de infracción.

---

## Características

### Detección visual de EPP
- Detecta casco, chaleco de seguridad y mascarilla en tiempo real
- Seguimiento por trabajador con ByteTrack — cada persona tiene su propio ID
- Infracción confirmada solo después de varios segundos sin EPP (sin falsas alarmas por frames sueltos)
- Soporte para múltiples cámaras simultáneas (webcam, archivo de video, RTSP, HTTP)
- Zonas configurables: áreas donde se requiere EPP o zonas de acceso restringido
- Evidencia automática: captura de imagen y clip de video por cada infracción
- Etiquetas en español sobre cada trabajador detectado (Casco, Chaleco, Mascarilla)

### Alertas de voz por tipo de infracción
- Suena `sin_casco.mp3` cuando se detecta un trabajador sin casco
- Suena `sin_chaleco.mp3` cuando falta el chaleco
- Suena `sin_barbijo.mp3` cuando falta la mascarilla
- Suena `sin_epp_completo.mp3` cuando faltan dos o más elementos
- Cola de reproducción: los sonidos no se superponen, suenan uno a la vez
- Cooldown de 15 segundos por tipo para evitar repetición excesiva
- Botón ON/OFF en el dashboard para activar o desactivar las alertas de voz
- Compatible con todos los navegadores (Windows, Linux, Mac)

### Monitor de audio — Emergencias
- Escucha el micrófono en tiempo real
- Detecta gritos, explosiones, disparos y ruidos fuertes
- Clasificación semántica con YAMNet (Google) — distingue el tipo de sonido
- Guarda un clip de audio WAV de ~5 segundos por cada emergencia (3s antes + 2s después)
- Página de Emergencias dedicada con reproductor de audio integrado
- Badge en el menú con contador de emergencias sin revisar

### Dashboard web — completamente en español
- Vista en vivo de todas las cámaras con anotaciones de EPP
- Página de Infracciones con historial, capturas y clips de video
- Página de Emergencias con historial de alertas de audio y reproductor WAV
- Analíticas: tasa de cumplimiento, heatmap por hora/día, estadísticas por cámara
- Reportes diarios y semanales imprimibles
- Botón "Iniciar todas" y "Detener todas" las cámaras con un solo click
- WebSocket para actualizaciones en tiempo real sin recargar la página
- Funciona en móvil y tablet
- Conexión remota desde celular o laptop via QR

### Configuración
- Grabación de clips desactivable (requiere alertas de voz activas como condición)
- Sensibilidad, cooldown y umbral de volumen configurables por cámara y micrófono
- Webhook configurable (Telegram, Slack, Discord, JSON genérico)
- API REST completa con documentación interactiva en `/docs`

---

## Requisitos

- Python 3.11 o superior
- `pip install -e .`
- `pip install sounddevice tensorflow tensorflow-hub` (para monitor de audio con YAMNet)

---

## Instalación

```bash
# Crear entorno virtual
python -m venv ppe-env311
ppe-env311\Scripts\Activate.ps1   # Windows

# Instalar dependencias
pip install -e .
pip install sounddevice tensorflow tensorflow-hub

# Correr el servidor
ppe-guard serve
```

Abrir **http://localhost:8000**

Para acceder desde otros dispositivos en la misma red:
```bash
ppe-guard serve --host 0.0.0.0
```

---

## Uso rápido

### Agregar una cámara
1. Configuración → Cámaras → Agregar cámara
2. Fuente: `0` para webcam, ruta a video, o URL RTSP
3. Iniciar

### Activar alertas de voz
1. Click en el botón 🔔 en la barra lateral
2. Las alertas suenan automáticamente cuando se detecta una infracción

### Activar monitor de audio
1. Audio → Start microphone monitor
2. Seleccionar micrófono y activar YAMNet para clasificación semántica
3. Start listening

### Ver infracciones y emergencias
- **Infracciones** — historial de EPP faltante con capturas y clips de video
- **Emergencias** — eventos de audio detectados con reproductor WAV

---

## Desplegar en Render

El repositorio trae `render.yaml`, así que Render configura todo solo:

1. Entrar a [render.com](https://render.com) con la cuenta de GitHub que tiene acceso a este repositorio.
2. **New → Blueprint** y elegir este repositorio.
3. Escribir la contraseña del panel cuando la pida (`PPE_GUARD_PASSWORD`) y confirmar.
4. Esperar el primer despliegue (10–15 min). El panel queda en `https://vigia-industrial.onrender.com`.

Después, cada `git push` a `main` vuelve a desplegar solo.

- **Plan:** `standard` (2 GB de RAM, de pago). La IA sola usa ~0,5 GB, así que los planes de 512 MB (free y starter) se quedan sin memoria.
- **Disco** de 2 GB en `/data`: guarda la configuración, la bitácora, las fotos y los clips entre despliegues.
- **Cámaras:** en un servidor en la nube no hay webcam. Se usan celulares o laptops con el QR de **En vivo** (el QR ya apunta a la dirección pública de Render) o cámaras IP con una URL `rtsp://` accesible desde internet.
- **Telegram:** el token y el chat se configuran de nuevo en **Configuración → Alertas** del panel en Render.
- En la nube no hay GPU: la IA corre en CPU y procesa menos cuadros por segundo que una laptop.

---

## Clases que detecta el modelo

| Clase | Descripción |
|---|---|
| `Hardhat` / `NO-Hardhat` | Casco de seguridad |
| `Safety Vest` / `NO-Safety Vest` | Chaleco de alta visibilidad |
| `Mask` / `NO-Mask` | Mascarilla |
| `Person` | Trabajador |
| `Machinery` / `Vehicle` / `Cone` | Objetos del entorno |

## Eventos de audio detectados

| Evento | Tipo |
|---|---|
| Grito, alarido | `scream` |
| Grito de niño | `scream` |
| Llanto | `scream` |
| Explosión, detonación | `explosion` |
| Disparo | `explosion` |
| Fuegos artificiales | `explosion` |
| Ruido fuerte genérico | `loud` |

---

## Estructura del proyecto

```
src/ppe_guard/
  audio.py              monitor de audio, detección y grabación de clips WAV
  camera.py             captura de video, detección YOLO, compliance
  compliance.py         lógica de EPP por trabajador, zonas, infracciones
  detector.py           wrapper YOLO + tracker (etiquetas en español)
  storage.py            SQLite: infracciones, emergencias, evidencia, analytics
  alerts.py             webhook de alertas
  server/
    api_audio.py          endpoints del monitor de audio
    api_emergencies.py    endpoints de emergencias
    api_cameras.py        endpoints de cámaras
    api_violations.py     endpoints de infracciones
    static/
      sounds/             audios de alerta por tipo de EPP faltante
      js/views/           vistas del dashboard (español)
      css/app.css         estilos del dashboard
```

---

## Stack tecnológico

| Componente | Tecnología |
|---|---|
| Backend | Python, FastAPI, Uvicorn |
| Detección visual | Ultralytics YOLO + ByteTrack |
| Detección de audio | sounddevice + YAMNet (TensorFlow Hub) |
| Alertas de voz | Web Audio API (navegador) |
| Base de datos | SQLite |
| Frontend | HTML, CSS, JavaScript (sin frameworks, sin build step) |
| Comunicación en vivo | WebSocket |
