ANALYTIX P2P CONTROL — PWA + RENDER WEB SERVICE

ESTA VERSION INCLUYE
- Aplicación PWA adaptable a móvil y PC.
- Registro local de compras, ventas parciales, lotes, gastos y distribución de ganancias.
- Estadísticas personales basadas en los datos que se registran en el dispositivo.
- Exportación/importación JSON y exportación CSV.
- Servidor Node.js ligero para publicar la PWA en Render.
- Endpoint de salud /healthz para Render y un monitor externo.
- render.yaml para crear el Web Service mediante Blueprint.

DESPLIEGUE EN RENDER
1. Descomprime el ZIP y sube TODO su contenido a un repositorio de GitHub (mejor desde una PC).
   package.json y render.yaml deben quedar en la raíz, con la carpeta public al lado.
2. Si es nuevo: en Render elige New > Blueprint, conecta el repositorio y aplica.
   Si ya tienes el servicio: sube los archivos a su mismo repositorio. Se publica solo y la URL no cambia.
3. Comprueba https://TU-SERVICIO.onrender.com/healthz. Debe responder ok:true.
4. Abre la URL en el teléfono e instala la app.

ALTERNATIVA SIN PAUSAS (solo si aún no hay usuarios): New > Static Site,
Build Command: npm install, Publish Directory: public. No usa server.js ni /healthz.

IMPORTANTE SOBRE RENDER FREE
- Los Web Services gratuitos se duermen después de 15 minutos sin solicitudes HTTP entrantes y pueden tardar alrededor de un minuto en despertar.
- Un monitor externo frecuente puede reducir las pausas por inactividad, pero NO garantiza disponibilidad permanente. Render puede reiniciar o suspender servicios gratuitos y sus límites pueden cambiar.
- No hay un bot autónomo dentro de este ZIP. El monitor se configura externamente después de obtener la URL pública de Render.
- El sistema no debe depender de un proceso interno para despertarse a sí mismo.

IMPORTANTE SOBRE DATOS
- Las compras, ventas y lotes actuales se guardan en el navegador del dispositivo mediante localStorage. No se sincronizan automáticamente entre teléfonos o navegadores.
- El disco del Web Service gratuito de Render es efímero. No guardes el libro contable ni el histórico de mercado en archivos del servidor como almacenamiento permanente.
- Antes de activar la recopilación histórica continua de mercado, conectar una base de datos persistente externa y definir el proveedor/API P2P disponible. Esta versión NO consulta todavía Binance ni genera señales reales de mercado.
- El endpoint /healthz solo informa el estado del servidor; no realiza operaciones ni consulta cuentas de Binance.

SEGURIDAD
- No introducir claves API ni credenciales bancarias en la PWA.
- Nunca publicar una API Secret en el frontend, GitHub o archivos ZIP.
- Para una futura importación privada de historial Binance, usar backend protegido y permisos de solo lectura, si el endpoint y los permisos vigentes lo permiten.

INSTALACIÓN PWA
1. Publicar con HTTPS en Render.
2. Abrir la URL en Chrome desde el móvil.
3. Elegir Instalar aplicación o Añadir a pantalla de inicio.
4. Abrir al menos una vez con internet para guardar los recursos offline.

ARCHIVOS PRINCIPALES
- index.html: aplicación.
- server.js: servidor HTTP y endpoint /healthz.
- render.yaml: Blueprint de Render.
- package.json: comandos de Node.
- manifest.webmanifest: identidad instalable.
- sw.js: caché offline; excluye /healthz y /api/ del caché.
- icons/: iconos PWA.
