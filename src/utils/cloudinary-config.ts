// src/utils/cloudinary-config.ts
//
// Las credenciales de Cloudinary para lo que corre fuera de image-upload.
//
// Las tres variables van escritas completas, import.meta.env.NOMBRE, y no a
// través de un objeto intermedio: Vite las sustituye buscando ese texto exacto
// al compilar. Con `const env = import.meta?.env` no sustituye nada y en
// producción las tres llegan como undefined. Peor: la configuración del SDK es
// global, así que ese undefined también tumbaba las subidas de fotos del panel
// en el mismo servidor.
//
// Es una función, y no código suelto en el módulo, para que las funciones
// puras de la limpieza se puedan importar y probar sin credenciales.

import { v2 as cloudinary } from 'cloudinary';

export function configurarCloudinary(): void {
  cloudinary.config({
    cloud_name: import.meta.env.CLOUDINARY_CLOUD_NAME,
    api_key: import.meta.env.CLOUDINARY_API_KEY,
    api_secret: import.meta.env.CLOUDINARY_API_SECRET,
  });
}
