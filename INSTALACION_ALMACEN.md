# Guía de instalación de Vig.IA Industrial en un almacén

Esta guía explica cómo funciona Vig.IA junto al sistema de cámaras que ya tiene la empresa, qué hace falta tener, y los pasos para instalarlo y entregarlo funcionando.

---

## 1. Cómo funciona

Vig.IA **no se instala dentro del software de cámaras** (VMS/NVR) ni lo reemplaza. Funciona **al lado**: los dos leen las mismas cámaras al mismo tiempo.

```
                    ┌──────────────────────────────────────────┐
                    │  NVR / software de cámaras de la empresa │
  Cámaras IP ──────►│  Graba 24/7 con el stream PRINCIPAL      │
      │             │  (sigue igual que antes)                 │
      │             └──────────────────────────────────────────┘
      │
      │  RTSP, stream SECUNDARIO (baja resolución)
      ▼
  ┌──────────────────────────────┐        ┌──────────────────────────┐
  │  PC / servidor Vig.IA        │───────►│ Panel web (supervisores) │
  │  · detecta casco/chaleco     │        │ Telegram (alertas+foto)  │
  │  · registra infracciones     │        │ Voz en celulares/laptops │
  │  · guarda foto + clip corto  │        └──────────────────────────┘
  └──────────────────────────────┘
```

Puntos clave:

- **La grabación oficial la sigue haciendo el software de cámaras.** Vig.IA solo guarda evidencia de cada infracción: una foto y un clip de unos 20 segundos.
- **Vig.IA se conecta a cada cámara por RTSP**, con su IP, un usuario y una clave. Las cámaras IP permiten varias conexiones a la vez.
- **La IA usa el stream secundario (sub-stream)**, de baja resolución. Así no le quita ancho de banda a la grabación y la detección es más rápida.
- **Las cámaras se pueden leer directo o a través del NVR.** Si las cámaras están en una red cerrada detrás del NVR, Vig.IA lee el canal del NVR.

---

## 2. Qué necesitamos tener

### 2.1 Datos que nos debe dar la empresa

| Dato | Para qué | Ejemplo |
|---|---|---|
| Marca y modelo del software de cámaras / NVR | Saber el formato de las URLs RTSP y las opciones de integración | Hikvision HikCentral, Dahua DSS, Milestone… |
| Marca y modelo de las cámaras | Formato RTSP, códec y límite de conexiones | Hikvision DS-2CD2043 |
| Lista de cámaras con IP y ubicación | Una fila por cámara en Vig.IA | 192.168.1.64 · Puerta de carga |
| ¿Cámaras directas a la red o detrás del NVR? | Decidir si leemos la cámara o el canal del NVR | NVR con PoE, canales 1–8 |
| Usuario de solo lectura (cámaras o NVR) | Que Vig.IA entre sin permisos de administrador | `vigia` / clave larga |
| Qué EPP se exige y en qué zonas | Configurar EPP obligatorio y zonas | Casco + chaleco en muelle de carga |
| Quién recibe las alertas | Grupo de Telegram y celulares para voz | Jefe de almacén, prevencionista |
| Contacto de TI / redes | Puertos, IP fija, firewall | — |

### 2.2 Equipo (PC o servidor de Vig.IA)

Vig.IA debe estar **en la misma red que las cámaras**, en el almacén. No conviene usar la nube: habría que exponer las cámaras a internet y el video viajaría por la conexión de la empresa.

| Tamaño | Cámaras con IA | Equipo recomendado |
|---|---|---|
| Piloto | 1–3 | PC con Intel i5/i7 o Ryzen 5/7 de 10.ª gen o más nueva, 16 GB RAM, SSD 256 GB. Solo CPU. |
| Mediano | 4–12 | Igual + **GPU NVIDIA** (RTX 3060 12 GB o superior), 32 GB RAM, SSD 512 GB. |
| Grande | 12+ | Servidor con GPU NVIDIA de 16 GB o más, o varias PCs de Vig.IA repartiendo cámaras. |

Notas:

- **Estas cifras son estimaciones.** Antes de cerrar la compra, mide en el equipo real con `scripts/stress.py`, que reporta FPS por cámara, CPU, RAM y GPU:
  ```bash
  python scripts/stress.py --videos samples/*.mp4 --cameras 8 --duration 180
  ```
- **Cada cámara carga su propia copia del modelo de IA**, unos 0,5 GB de RAM, o de memoria de la GPU si hay. Con muchas cámaras, la RAM manda.
- **Usa Windows 10/11 Pro, o Linux con Docker.** El equipo debe quedar **siempre encendido**, con la suspensión desactivada y conectado a un UPS.
- **Usa red por cable, no Wi-Fi.**

### 2.3 Red

- **IP fija** para la PC de Vig.IA.
- **La PC debe poder llegar a las cámaras o al NVR por el puerto RTSP** (por defecto **554**).
- **Abre el puerto 8000** (panel web) en el firewall de la PC, solo para la red interna. Si se usa HTTPS, también el **8443**.
- **Ancho de banda:** cada sub-stream usa unos 0,5–1 Mbps, así que 10 cámaras son unos 10 Mbps. No es problema en una red de cable.
- **Recomendado:** las cámaras en una VLAN propia y la PC de Vig.IA con acceso a esa VLAN.
- **No expongas el panel a internet sin VPN.** Para ver alertas fuera del almacén ya está Telegram.

---

## 3. Preparar las cámaras / NVR

Se hace en el software o en la página web de cada cámara o del NVR.

1. **Crear un usuario de solo lectura** (por ejemplo `vigia`) con permiso de "vista en vivo" y nada más. No usar `admin`.
2. **Activar RTSP** si viene apagado. En algunos equipos Hikvision o Dahua hay que activar también la "autenticación digest/basic" para RTSP.
3. **Configurar el sub-stream** (stream secundario / "sub stream" / "extra stream"):
   - **Códec: H.264.** H.265 también funciona, pero consume más CPU para decodificar.
   - **Resolución:** 640×360, 704×480 o 704×576. Más no mejora la detección y sí cuesta más.
   - **Cuadros por segundo:** 10–15.
   - **Bitrate:** 512–1024 kbps.
4. **Revisar el límite de conexiones.** Algunas cámaras aceptan pocas conexiones RTSP simultáneas. Grabación + Vig.IA + alguien mirando desde el celular pueden ser 3. Si una cámara rechaza la conexión, lee el canal desde el NVR.
5. **Ubicación y ángulo de las cámaras:**
   - **Que se vea a las personas de cuerpo entero o de la cintura para arriba.** Cámaras muy altas o muy lejanas dan cascos de pocos píxeles y la IA falla.
   - **Evitar contraluces fuertes**, como portones abiertos al sol.
   - **Iluminación suficiente** en turnos de noche. En modo infrarrojo (blanco y negro) la detección del color del chaleco es menos fiable.

### 3.1 URLs RTSP por marca

Reemplaza `usuario:clave@IP` con los datos reales. **Usa el sub-stream para Vig.IA.**

| Marca | Stream principal (grabación) | **Sub-stream (Vig.IA)** |
|---|---|---|
| Hikvision (cámara) | `rtsp://usuario:clave@IP:554/Streaming/Channels/101` | `rtsp://usuario:clave@IP:554/Streaming/Channels/102` |
| Hikvision (NVR, canal N) | `.../Streaming/Channels/N01` | `.../Streaming/Channels/N02` (canal 4 → `402`) |
| Dahua (cámara) | `rtsp://usuario:clave@IP:554/cam/realmonitor?channel=1&subtype=0` | `...?channel=1&subtype=1` |
| Dahua (NVR, canal N) | `...?channel=N&subtype=0` | `...?channel=N&subtype=1` |
| Otras / ONVIF | Ver manual o usar ONVIF Device Manager | — |

Si la clave tiene caracteres especiales (`@`, `:`, `/`, `#`), hay que escribirlos codificados (`@` → `%40`, `#` → `%23`) o, mejor, usar una clave sin esos caracteres.

### 3.2 Probar la URL antes de cargarla

Abre la URL en **VLC** (Medio → Abrir ubicación de red), desde la misma PC donde va Vig.IA. Si VLC muestra la imagen, Vig.IA también la podrá leer. Si no, el problema está en la URL, el usuario, la clave o la red, no en Vig.IA.

---

## 4. Instalar Vig.IA

### Opción A: Windows (recomendada para el piloto)

1. Instalar **Python 3.11** (marcar "Add to PATH").
2. Copiar el proyecto a la PC, por ejemplo en `C:\VigIA`.
3. En PowerShell:
   ```powershell
   cd C:\VigIA
   python -m venv venv
   venv\Scripts\Activate.ps1
   pip install -e .
   # Solo si se usará el monitor de audio (gritos/explosiones):
   pip install sounddevice tensorflow tensorflow-hub
   ```
4. **Con GPU NVIDIA:** instalar PyTorch con CUDA **antes** del paso anterior (ver https://pytorch.org/get-started/locally/) y comprobar con:
   ```powershell
   ppe-guard doctor
   ```
5. **Poner contraseña al panel** (obligatorio en una empresa):
   ```powershell
   ppe-guard password
   ```
6. Arrancar el servidor, accesible desde la red interna:
   ```powershell
   ppe-guard serve --host 0.0.0.0 --port 8000
   ```
   El panel queda en `http://IP-DE-LA-PC:8000`.
7. **Que arranque solo al encender la PC.** Crea una tarea en el **Programador de tareas** de Windows:
   - Desencadenador: "Al iniciar el sistema".
   - Acción: `C:\VigIA\venv\Scripts\ppe-guard.exe` con argumentos `serve --host 0.0.0.0 --port 8000` e "Iniciar en": `C:\VigIA`.
   - Marcar "Ejecutar tanto si el usuario inició sesión como si no" y "Ejecutar con los privilegios más altos".
   - En la pestaña Configuración, activar "Si la tarea no se ejecuta, reiniciar cada 1 minuto".

   Otra opción es instalarlo como servicio con [NSSM](https://nssm.cc/).

### Opción B: Linux con Docker

```bash
docker compose up -d --build
```

- En `docker-compose.yml`: definir `PPE_GUARD_PASSWORD` y `TZ: America/La_Paz` (o la zona horaria del cliente).
- Con GPU NVIDIA: seguir los comentarios del mismo archivo.
- `restart: unless-stopped` ya hace que se levante solo después de un corte de luz.

---

## 5. Configurar en el panel

1. **Configuración → General:** nombre del sitio (sale en reportes y alertas).
2. **Configuración → Cámaras → Agregar cámara**, una por cada cámara:
   - **Nombre:** "Muelle de carga 1".
   - **Área:** "Almacén 1". Las cámaras de la misma área comparten las alertas de voz.
   - **Fuente:** la URL RTSP del **sub-stream**.
   - Marcar **"Iniciar con el servidor"**.
   - La clave de la cámara queda guardada en el servidor. En el panel siempre se ve como `usuario:***@IP`. Al editar la cámara, si dejas `***` se conserva la clave; si escribes una nueva, se reemplaza.
3. **Zonas** (en cada cámara → "Agregar zonas"): dibujar dónde se exige EPP y dónde está prohibido entrar. Fuera de las zonas no se generan infracciones. Así se evitan alertas por personas en pasillos u oficinas.
4. **Configuración → Detección y reglas:**
   - EPP obligatorio: casco y chaleco (mascarilla según la empresa).
   - "Demora de violación" (por defecto 2 s): subirlo a 3–5 s si hay falsas alarmas por gente que pasa rápido.
   - "FPS máx. por cámara" en 10 es suficiente para EPP. Bajarlo a 5 si la PC no da abasto.
5. **Configuración → Alertas:** token del bot de Telegram y chat del grupo. Usar **"Enviar alerta de prueba"**.
6. **Configuración → General → "Conservar violaciones (días)":** días que se guardan infracciones, fotos y clips (por ejemplo 90). Con 0 no se borra nunca y el disco se llena.
7. **Celulares / laptops para voz:** En vivo → Conectar celular (QR), en el puesto del supervisor.

---

## 6. Pruebas de aceptación (día de entrega)

Hacerlas con el encargado de seguridad de la empresa y dejarlas firmadas.

| # | Prueba | Resultado esperado |
|---|---|---|
| 1 | Todas las cámaras en "En vivo" | Imagen con recuadros, estado "running", 8–10 fps |
| 2 | Persona **con** casco y chaleco cruza la zona | Sin infracción |
| 3 | Persona **sin casco** se queda 5 s en la zona | Infracción registrada, foto, clip, Telegram y voz |
| 4 | Persona sin chaleco fuera de cualquier zona | Sin infracción |
| 5 | Desconectar el cable de red de una cámara 1 min y reconectarlo | Pasa a "reconnecting" y vuelve sola a "running" |
| 6 | Reiniciar la PC de Vig.IA | Al volver, las cámaras arrancan solas |
| 7 | Comparar la hora del video con un reloj | Retraso menor a 2 s, sin acumularse con el tiempo |
| 8 | El software de cámaras sigue grabando normal | Grabación sin cortes durante todas las pruebas |
| 9 | Entrar al panel sin contraseña | No deja pasar |

---

## 7. Seguridad

- **Panel con contraseña** (`ppe-guard password`) y **solo en la red interna**.
- **Usuario de solo lectura** en cámaras y NVR, nunca `admin`.
- **Las claves de las cámaras nunca se envían al navegador.** Tampoco aparecen en los mensajes de error, que las muestran como `***`. Solo están en `data/settings.json`: **ese archivo no se sube a GitHub ni se comparte.**
- **Tokens de Telegram:** uno por cliente. Si un token se filtró, revocarlo en @BotFather y poner el nuevo.
- **Datos personales:** las fotos y clips muestran trabajadores identificables. Hay que acordar con la empresa cuánto tiempo se guardan, quién los ve, y avisar al personal con carteles de videovigilancia con IA, según la normativa local de protección de datos.

---

## 8. Integración de alertas con el software de cámaras (fase 2)

**Hoy:** las alertas salen en el panel de Vig.IA, por Telegram y por voz. El software de cámaras no se entera.

**Opcional:** que cada infracción aparezca **como evento o alarma dentro del software de cámaras**, para que el operador la vea en su misma pantalla y quede marcada en la grabación. Depende de la marca:

| Software | Cómo recibe eventos externos |
|---|---|
| Hikvision HikCentral | OpenAPI / eventos genéricos |
| Milestone XProtect | "Generic events" por TCP/UDP o MIP SDK |
| Dahua DSS | API de eventos de terceros |
| Nx Witness | API REST `createEvent` |
| iVMS-4200 / SmartPSS (gratuitos) | Normalmente **no** aceptan eventos externos |

Vig.IA ya tiene un **webhook genérico** (Configuración → Alertas) que envía cada infracción en JSON. La integración consiste en traducir ese JSON al formato que pide cada software. **Para esto necesitamos saber qué software compraron.**

---

## 9. Mantenimiento

- **Semanal:** revisar en Infracciones que no haya falsas alarmas repetidas en una misma cámara. Si las hay, ajustar zonas o el retraso.
- **Mensual:** espacio en disco, que todas las cámaras sigan en "running", y respaldo de la carpeta `data/` (configuración, base de datos y evidencias).
- **Si cambian la clave de una cámara o del NVR:** actualizarla en Configuración → Cámaras, o la cámara quedará en "reconnecting".
- **Si mueven o giran una cámara:** volver a dibujar sus zonas.

---

## 10. Problemas comunes

| Síntoma | Causa probable | Solución |
|---|---|---|
| "no se pudo conectar a 'rtsp://…'" | URL, usuario, clave o red | Probar la misma URL en VLC desde esa PC (sección 3.2) |
| Conecta en VLC pero no en Vig.IA | Clave con `@ : / #` | Codificar los caracteres o cambiar la clave |
| Imagen gris, cortada o con manchas | Pérdida de paquetes | Vig.IA ya usa RTSP por TCP; revisar cable o switch, bajar el bitrate del sub-stream |
| Cámara pasa a "reconnecting" seguido | Límite de conexiones o red inestable | Leer el canal desde el NVR; revisar el switch o PoE |
| FPS muy bajos (menos de 5) | PC sin potencia | Bajar "FPS máx. por cámara", usar sub-stream de menor resolución, agregar GPU |
| Muchas falsas alarmas | Zonas muy amplias o retraso corto | Ajustar zonas; subir el retraso a 3–5 s |
| No detecta cascos lejanos | Personas muy pequeñas en la imagen | Acercar o reubicar la cámara; en Detección y reglas subir "Tamaño de imagen" a 640 (más carga) |
| No llegan los Telegram | Token o chat incorrecto, o sin internet | "Enviar alerta de prueba"; revisar internet de la PC |

---

## 11. Checklist rápido

**Antes de ir:**
- [ ] Marca y modelo del software de cámaras, NVR y cámaras
- [ ] Lista de cámaras con IP y ubicación
- [ ] Usuario de solo lectura creado
- [ ] PC con las especificaciones (sección 2.2), IP fija y UPS
- [ ] Bot de Telegram creado y grupo de alertas

**En el almacén:**
- [ ] Sub-streams configurados (H.264, ~640×360, 10–15 fps)
- [ ] URLs probadas en VLC desde la PC de Vig.IA
- [ ] Vig.IA instalado, con contraseña, arranque automático y firewall
- [ ] Cámaras cargadas con área, zonas y "Iniciar con el servidor"
- [ ] Alertas de Telegram y voz probadas
- [ ] Retención de evidencias configurada
- [ ] Pruebas de aceptación (sección 6) firmadas
- [ ] Respaldo de `data/` y entrega de accesos al cliente
