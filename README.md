# vig-IA-INDUSTRIAL

Sistema de vigilancia industrial con inteligencia artificial. Detecta en tiempo real el uso de equipos de protección personal (EPP) y monitorea emergencias sonoras como gritos y explosiones.

---

## Características

### Detección visual de EPP
- Detecta casco, chaleco de seguridad y mascarilla en tiempo real
- Seguimiento por trabajador con ByteTrack — cada persona tiene su propio ID
- Alertas de violación solo cuando el EPP lleva varios segundos faltando (sin falsas alarmas por frames sueltos)
- Soporte para múltiples cámaras simultáneas (webcam, archivo de video, RTSP, HTTP)
- Zonas configurables: define áreas donde se requiere EPP o zonas de no acceso
- Captura de evidencia: snapshot y clip de video por cada violación

### Monitor de audio — Emergencias
- Escucha el micrófono en tiempo real
- Detecta gritos, explosiones, disparos y ruidos fuertes
- Clasificación semántica con YAMNet (Google) — distingue el tipo de sonido
- Guarda un clip de audio WAV de ~5 segundos por cada emergencia (3s antes + 2s después)
- Página de Emergencias dedicada con reproductor de audio integrado

### Dashboard web
- Vista en vivo de todas las cámaras con anotaciones de EPP
- Página de Violaciones con historial, snapshots y clips de video
- Página de Emergencias con historial de alertas de audio y reproductor WAV
- Analytics: tasa de cumplimiento, heatmap por hora/día, estadísticas por cámara
- Reportes diarios y semanales imprimibles
- WebSocket para actualizaciones en tiempo real sin recargar la página
- Funciona en móvil

### Alertas
- Webhook configurable (Slack, Discord, JSON genérico)
- API REST completa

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

---

## Uso rápido

### Agregar una cámara
1. Settings → Cameras → Add Camera
2. Source: `0` para webcam, ruta a video, o URL RTSP
3. Start

### Activar monitor de audio
1. Audio → Start microphone monitor
2. Seleccionar micrófono
3. Start listening

### Ver emergencias
- Sección **Emergencias** en el menú lateral
- Cada evento muestra tipo, hora, confianza y reproductor de audio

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
| Explosión, detonación | `explosion` |
| Disparo | `explosion` |
| Ruido fuerte genérico | `loud` |

---

## Estructura del proyecto

```
src/ppe_guard/
  audio.py        monitor de audio, detección y grabación de clips WAV
  camera.py       captura de video, detección YOLO, compliance
  compliance.py   lógica de EPP por trabajador, zonas, violaciones
  detector.py     wrapper YOLO + tracker
  storage.py      SQLite: violaciones, emergencias, evidencia, analytics
  alerts.py       webhook de alertas
  server/
    api_audio.py          endpoints del monitor de audio
    api_emergencies.py    endpoints de emergencias
    api_cameras.py        endpoints de cámaras
    api_violations.py     endpoints de violaciones
    static/               dashboard (HTML, CSS, JS vanilla)
```

---

## Stack tecnológico

| Componente | Tecnología |
|---|---|
| Backend | Python, FastAPI, Uvicorn |
| Detección visual | Ultralytics YOLO + ByteTrack |
| Detección de audio | sounddevice + YAMNet (TensorFlow Hub) |
| Base de datos | SQLite |
| Frontend | HTML, CSS, JavaScript (sin frameworks) |
| Comunicación en vivo | WebSocket |
