import { v2 as cloudinary } from 'cloudinary'
import { publicIdDesdeUrl } from './subida-publica';

cloudinary.config({
    cloud_name: import.meta.env.CLOUDINARY_CLOUD_NAME,
    api_key: import.meta.env.CLOUDINARY_API_KEY,
    api_secret: import.meta.env.CLOUDINARY_API_SECRET,
});

export interface OpcionesSubida {
    /** Carpeta en Cloudinary. Sin ella la imagen cae en la raíz, revuelta con todo. */
    folder?: string;
    /** Etiquetas; la limpieza de huérfanas las usa para no tocar lo que no debe. */
    tags?: string[];
    /**
     * Tipo real del archivo, ya comprobado por sus bytes. Si no se pasa se usa
     * el que declara el navegador, que es lo que se hacía antes y vale solo
     * para las subidas del panel, donde quien sube es la dueña.
     */
    tipoReal?: string;
}

export class ImageUpload {
    static async upload(file: File, opciones: OpcionesSubida = {}) {

        const buffer = await file.arrayBuffer();
        const base64Image = Buffer.from(buffer).toString('base64');
        const tipo = opciones.tipoReal || file.type;
        const imageType = tipo.split('/')[1];

        const resp = await cloudinary.uploader.upload(
            `data:image/${imageType};base64,${base64Image}`,
            {
                ...(opciones.folder ? { folder: opciones.folder } : {}),
                ...(opciones.tags?.length ? { tags: opciones.tags } : {}),
            }
        );

        return resp.secure_url;
    }

    /**
     * Borra por URL.
     *
     * El identificador sale de publicIdDesdeUrl y no de un split a mano. La
     * versión anterior tomaba el último trozo de la ruta, lo que devuelve el
     * nombre suelto en cuanto la imagen vive en una carpeta: Cloudinary no
     * encuentra ese identificador, responde 'not found' y el borrado falla sin
     * que nadie se entere, porque el error se tragaba.
     */
    static async delete(image: string) {
        try {
            const imageId = publicIdDesdeUrl(image);
            if (!imageId) {
                console.warn('[Cloudinary] No se pudo sacar el identificador de:', image);
                return false;
            }

            const resp = await cloudinary.uploader.destroy(imageId);
            if (resp?.result !== 'ok' && resp?.result !== 'not found') {
                console.warn('[Cloudinary] Borrado sin confirmar:', imageId, resp);
                return false;
            }
            return true;
        } catch (err) {
            console.error('[Cloudinary] Error al borrar:', err);
            return false;
        }
    }
}
