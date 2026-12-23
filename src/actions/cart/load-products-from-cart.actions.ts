// src/actions/load-products-from-cart.action.ts
import type { CartProductItem } from '@/interfaces';
import { defineAction } from 'astro:actions';
import { z } from 'astro:schema';
import { 
  db, 
  eq, 
  inArray, 
  Product, 
  ProductImage 
} from 'astro:db';
import { parseCustomizationFields, getCustomizationExtra, hydrateCustomization } from '@/utils/customization';
import { cartLineId, decodeCart } from '@/utils/cart-codec';
import { loadVariantCatalog, requiresVariant, resolveVariant } from '@/utils/variant-selection';

/**
 * El carrito de la cookie, con todo lo que hace falta para mostrarlo y cobrarlo.
 *
 * Devuelve también lo que ya no se puede comprar, marcado en `unavailable`: el
 * carrito lo enseña con su motivo y el checkout lo deja fuera. Antes, un
 * producto que faltara en la base vaciaba el carrito completo, y uno borrado o
 * agotado se veía normal hasta que el pago lo rechazaba.
 */
export const loadProductsFromCart = defineAction({
    input: z.any().optional(),
    handler: async(_input, {cookies}): Promise<CartProductItem[]> => {
        const cart = decodeCart(cookies.get('cart')?.value);
        if (cart.length === 0) return [];

        const productIds = [...new Set(cart.map(item => item.productId))];

        // ✅ OBTENER IMÁGENES
        const allImages = await db
            .select()
            .from(ProductImage)
            .where(inArray(ProductImage.productId, productIds));

        // ✅ OBTENER PRODUCTOS
        const dbProducts = await db
            .select()
            .from(Product)
            .where(inArray(Product.id, productIds));

        // Variantes y combinaciones: las resuelve el mismo código que cobra, para
        // que el carrito nunca muestre un precio distinto del que se va a pagar.
        const catalog = await loadVariantCatalog(productIds);

        // ✅ PROCESAR CADA ITEM DEL CARRITO
        const productsWithDetails: CartProductItem[] = cart.map((item): CartProductItem => {
            const dbProduct = dbProducts.find(p => p.id === item.productId);
            if (!dbProduct) {
                return {
                    lineId: cartLineId(item),
                    unavailable: 'Ya no está en la tienda.',
                    productId: item.productId, name: 'Producto retirado', category: '', slug: '',
                    quantity: item.quantity, price: 0, stock: 0, hasVariant: false,
                    image: 'https://placehold.co/400x400/1a1a1a/eab308?text=Sin+Imagen',
                };
            }

            const { name, price: basePrice, slug, category, stock: baseStock } = dbProduct;

            // ✅ OBTENER IMÁGENES DE ESTE PRODUCTO
            const productImages = allImages.filter(img => img.productId === item.productId);
            
            // Imagen general: cover image → primera sin variantId → cualquier imagen del producto.
            // El último fallback cubre productos cuyas imágenes están todas ligadas a variantes.
            const coverImageId = (dbProduct as any).coverImageId;
            const coverImage = coverImageId 
                ? productImages.find(img => img.id === coverImageId)
                : null;
            const generalImage = coverImage
                || productImages.find(img => !img.variantId)
                || productImages[0];
            const baseImageUrl = generalImage?.image || 'https://placehold.co/400x400/1a1a1a/eab308?text=Sin+Imagen';

            const elegida = resolveVariant(
                { ...item, variantCombination: item.variantName },
                basePrice,
                catalog
            );
            const stock = elegida ? elegida.stock : baseStock;
            const unavailable =
                (dbProduct as any).isDeleted ? 'Ya no está en la tienda.'
                : !elegida && dbProduct.hasVariants && requiresVariant(dbProduct.id, catalog)
                    ? 'La opción que elegiste ya no está disponible.'
                : stock <= 0 ? 'Se agotó.'
                : undefined;

            // Foto propia de lo que eligió, si la tiene.
            const variantImageUrl = elegida
                ? productImages.find((img: any) =>
                    (elegida.kind === 'combination' ? img.combinationId : img.variantId) === elegida.id
                  )?.image
                : undefined;

            // Prefijo del sitio: si PUBLIC_URL no está definida en el entorno,
            // usar '' para que la ruta quede como /images/products/... (mismo dominio)
            // en lugar de "undefined/images/products/..." (404).
            const publicUrl = import.meta.env.PUBLIC_URL ?? '';

            // ✅ FORMATEAR URL DE IMAGEN GENERAL
            const formattedBaseImage = baseImageUrl.startsWith('http')
                ? baseImageUrl
                : `${publicUrl}/images/products/${baseImageUrl}`;

            // ✅ FORMATEAR URL DE IMAGEN DE VARIANTE (si existe)
            const formattedVariantImage = variantImageUrl 
                ? (variantImageUrl.startsWith('http')
                    ? variantImageUrl
                    : `${publicUrl}/images/products/${variantImageUrl}`)
                : undefined;

            const variantPrice = elegida?.unitPrice;

            // Costo extra por personalización (número de piezas/dijes), igual
            // que lo cobra el servidor en el checkout. Si el valor no es válido
            // aquí no se suma nada; el checkout lo rechaza con su mensaje.
            const fields = parseCustomizationFields((dbProduct as any).customizationFields);
            const { extra } = getCustomizationExtra(fields, item.customizationValues);
            const customizationValues = hydrateCustomization(fields, item.customizationValues);

            // El ticket y el detalle del pedido leen la imagen para grabar de
            // `engraving`. Sale de la personalización; antes iba repetida en la cookie.
            const imagen = customizationValues.find(v => v.type === 'image');
            const engraving = imagen && {
                id: imagen.fieldId,
                imageUrl: imagen.value,
                notes: customizationValues.filter(v => v.type === 'text').map(v => `${v.label}: ${v.value}`).join(', '),
            };

            // ✅ RETORNAR OBJETO COMPLETO CON IMAGEN DE VARIANTE
            return {
                lineId: cartLineId(item),
                unavailable,
                productId: item.productId,
                name: name,
                category: category,
                // No más de las que hay: el carrito y el checkout muestran, y
                // cobran, la misma cantidad.
                quantity: stock > 0 ? Math.min(item.quantity, stock) : item.quantity,
                // Un producto borrado ya no tiene ficha a donde llevar.
                slug: (dbProduct as any).isDeleted ? '' : slug,
                
                // ✅ Imagen general (siempre presente)
                image: formattedBaseImage,
                
                // ✅ Imagen de variante (opcional)
                variantImage: formattedVariantImage,
                
                price: basePrice + extra,
                variantPrice: variantPrice !== undefined ? variantPrice + extra : undefined,
                
                variantId: item.variantId,
                combinationId: item.combinationId,
                variantName: item.variantName,
                variantCombination: elegida?.label ?? item.variantName,
                variantSku: elegida?.sku ?? undefined,
                
                stock,
                hasVariant: !!(item.combinationId || item.variantId),

                customizationValues,
                engraving,
            };
        });
        
        return productsWithDetails;
    },
});