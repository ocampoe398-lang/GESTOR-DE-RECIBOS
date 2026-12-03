# Gestor de Recibos de Sueldo

Aplicación local para Windows diseñada para automatizar el ciclo completo de emisión, firma y envío de recibos de sueldo:

- **Lectura inteligente de PDF multipágina:** detecta automáticamente **Nombre y Apellido**, **CUIT/CUIL**, **N° de Legajo**, **Período de pago**, **Sueldo Neto** y el recuadro **`FIRMA DEL EMPLEADOR`**.
- **Firma transparente con calibración en vivo (60 FPS):** remueve el fondo blanco de la firma/sello PNG, permite arrastrarla con el mouse o ajustar posición y tamaño en directo sobre el recibo y aplica el estampado a todas las hojas.
- **División y archivo ordenado:** genera PDFs individuales renombrados automáticamente (`NOMBRE - PERÍODO.pdf`) y permite descargar todos en `.ZIP` o abrir la carpeta local.
- **Padrón de empleados multi-empresa:** importación masiva desde Excel/CSV (`Nombre y Apellido`, `CUIT / CUIL`, `Teléfono`) o carga individual.
- **Envío por WhatsApp (arquitectura dual):**
  - **WhatsApp por Código QR** *(reemplaza envío manual; reconexión automática en segundo plano, selección automática de Chrome/Edge y pausas aleatorias humanas)*.
  - **Meta WhatsApp Business Cloud API oficial** *(listo para escalar a un chip dedicado de RRHH)*.
- **Modo ventana de escritorio sin consolas:** se inicia de forma silenciosa (`Iniciar_App.vbs`) en una ventana dedicada sin barra de navegador, sin ventanas negras de CMD/PowerShell y 100% compatible con Control Inteligente de Aplicaciones de Windows 11.

## Stack tecnológico

- **Backend:** Node.js + Express
- **Procesamiento PDF e Imágenes:** `pdf-lib`, `pdfjs-dist`, `pngjs`, `jszip`
- **Planillas:** SheetJS (`xlsx`)
- **Mensajería:** `whatsapp-web.js` + `qrcode` / Meta WhatsApp Business Cloud API
- **Frontend:** HTML5, CSS3 (*Glassmorphism Aurora*), JavaScript vanilla + renderizado en vivo con PDF.js

## Instalación en Windows

1. Descomprimí el proyecto en una carpeta local.
2. Ejecutá **`Instalar_en_PC_nueva.bat`** (instala Node.js si falta, instala dependencias y crea el ícono **Gestor de Recibos** en el Escritorio).
3. Abrí la aplicación desde el ícono del Escritorio (o con doble clic en **`Iniciar_App.vbs`**). Al terminar, usá el botón **`⏻ Salir`** en la barra superior para apagar el servidor limpio.

## Privacidad

Las carpetas `data/` y `output/` están excluidas en `.gitignore` para no exponer jamás datos personales, CUILs, teléfonos, firmas ni recibos reales.
